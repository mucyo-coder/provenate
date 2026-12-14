/* Provenate Studio — marking, in the browser.
 *
 * The marking is done by the real engine compiled to WebAssembly, so a file
 * marked here and a file marked by `provenate-mark` at the command line are
 * the same file. This script is the plumbing and the UI around it.
 *
 * Nothing is uploaded. There is no request to any endpoint other than the
 * .wasm module itself, which is a static file on this domain, and the page's
 * Content-Security-Policy pins connect-src to 'self' so the browser would
 * block one even if this script tried.
 *
 * Two things the engine deliberately refuses to invent, because a browser is
 * not a machine it can make assumptions about:
 *   - randomness, for watermark payloads and signing keys: comes from
 *     crypto.getRandomValues
 *   - the time: comes from Date.now()
 * Both are passed in on every call.
 */
'use strict';

const WASM_URL = '/studio/provenate-studio.wasm';

/* Mirrors MIN_SIDE in provenate-core::watermark: below this there are too few
 * 8x8 blocks to carry the payload redundantly. */
const MIN_SIDE = 160;

/* localStorage keys. The signing key is a secret living in a browser, which is
 * a real trade and is stated plainly in the UI: the alternative is holding
 * customers' private keys on a server, which is worse in every way that
 * matters. */
const LS_TOKEN = 'provenate.licence';
const LS_KEY = 'provenate.signingKey';

/* A stored ZIP has a 4 GiB ceiling before Zip64 is required, which is not
 * worth implementing for a browser tool. Past this the files are offered
 * individually instead. */
const ZIP_LIMIT = 3.5 * 1024 * 1024 * 1024;

/* ---------------------------------------------------------------- runtime */

let runtime = null;

async function getRuntime() {
  if (runtime) return runtime;
  const res = await fetch(WASM_URL);
  if (!res.ok) throw new Error(`could not load the engine (HTTP ${res.status})`);
  let instance;
  try {
    ({ instance } = await WebAssembly.instantiateStreaming(res, {}));
  } catch {
    // Hosts that serve .wasm as octet-stream reject instantiateStreaming.
    const bytes = await (await fetch(WASM_URL)).arrayBuffer();
    ({ instance } = await WebAssembly.instantiate(bytes, {}));
  }
  runtime = instance.exports;
  return runtime;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/* Every one of these re-reads w.memory.buffer after the call: marking grows
 * linear memory, and growing it detaches every existing view. */

function putBytes(w, bytes) {
  const ptr = w.pv_alloc(bytes.length);
  if (!ptr && bytes.length) throw new Error('out of memory');
  new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

/** Read a `[u32 length][bytes]` buffer out of linear memory and free it. */
function takeBuffer(w, ptr) {
  const len = new DataView(w.memory.buffer).getUint32(ptr, true);
  const copy = new Uint8Array(w.memory.buffer, ptr + 4, len).slice();
  w.pv_free(ptr, 4 + len);
  return copy;
}

/** A Rust panic traps; the instance is unusable afterwards, so it is dropped. */
function onTrap(e) {
  runtime = null;
  return e;
}

async function callJson(fnName, request) {
  const w = await getRuntime();
  const req = enc.encode(JSON.stringify(request));
  const ptr = putBytes(w, req);
  let out = 0;
  try {
    out = w[fnName](ptr, req.length);
    return JSON.parse(dec.decode(takeBuffer(w, out)));
  } catch (e) {
    throw onTrap(e);
  } finally {
    if (runtime) w.pv_free(ptr, req.length);
  }
}

/**
 * Mark one image.
 *
 * The request and the image go in as two separate buffers so a 20 MB PNG is
 * never base64'd into a JSON string, and the marked image comes back in its
 * own buffer for the same reason.
 */
async function markBytes(request, image) {
  const w = await getRuntime();
  const req = enc.encode(JSON.stringify(request));
  const reqPtr = putBytes(w, req);
  const imgPtr = putBytes(w, image);
  try {
    const out = w.pv_mark(reqPtr, req.length, imgPtr, image.length);
    const summary = JSON.parse(dec.decode(takeBuffer(w, out)));
    if (!summary.ok) return { summary, bytes: null };
    return { summary, bytes: takeBuffer(w, w.pv_take_output()) };
  } catch (e) {
    throw onTrap(e);
  } finally {
    if (runtime) {
      w.pv_free(imgPtr, image.length);
      w.pv_free(reqPtr, req.length);
    }
  }
}

/* -------------------------------------------------------------- licensing */

const nowSeconds = () => Math.floor(Date.now() / 1000);

/* ------------------------------------------------------------ key storage */

const b64 = {
  encode(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  },
  decode(str) {
    const bin = atob(str.trim());
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  },
};

function randomB64(n) {
  return b64.encode(crypto.getRandomValues(new Uint8Array(n)));
}

function loadKey() {
  try {
    return localStorage.getItem(LS_KEY);
  } catch {
    return null;
  }
}

function storeKey(key) {
  try {
    localStorage.setItem(LS_KEY, key);
  } catch {
    /* Private browsing with storage denied: Studio still marks, the key just
     * does not survive a reload. Better than refusing to work. */
  }
}

/* ----------------------------------------------------------- zip (stored) */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a ZIP with the stored (uncompressed) method.
 *
 * No compression because every payload is a PNG or JPEG, which is already
 * compressed — deflating them would cost CPU and a library to save nothing.
 * Stored entries are a few hundred bytes of header each, which is why this is
 * worth 60 lines instead of a dependency.
 *
 * Browsers block a page from triggering many downloads in a row, so for a
 * batch this is not a nicety: it is the only way the user gets their files.
 */
function buildZip(entries) {
  const files = entries.map((e) => {
    const name = enc.encode(e.name);
    return { name, bytes: e.bytes, crc: crc32(e.bytes) };
  });

  const now = new Date();
  const dosTime =
    (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate =
    ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const parts = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true); // version needed
    head.setUint16(6, 0x0800, true); // bit 11: the name is UTF-8
    head.setUint16(8, 0, true); // method: stored
    head.setUint16(10, dosTime, true);
    head.setUint16(12, dosDate, true);
    head.setUint32(14, f.crc, true);
    head.setUint32(18, f.bytes.length, true);
    head.setUint32(22, f.bytes.length, true);
    head.setUint16(26, f.name.length, true);
    head.setUint16(28, 0, true);
    parts.push(new Uint8Array(head.buffer), f.name, f.bytes);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true); // version made by
    cd.setUint16(6, 20, true); // version needed
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, f.crc, true);
    cd.setUint32(20, f.bytes.length, true);
    cd.setUint32(24, f.bytes.length, true);
    cd.setUint16(28, f.name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), f.name);

    offset += 30 + f.name.length + f.bytes.length;
  }

  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);

  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], {
    type: 'application/zip',
  });
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked late: Safari has been known to cancel a download whose object URL
  // is released in the same tick as the click.
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ------------------------------------------------------------------- view */

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const gate = $('gate');
const gateError = $('gate-error');
const studio = $('studio');
const licenceBar = $('licence-bar');
const keyState = $('key-state');
const keyActions = $('key-actions');
const keyError = $('key-error');
const drop = $('drop');
const input = $('file');
const busy = $('busy');
const busyText = $('busy-text');
const queue = $('queue');
const batchActions = $('batch-actions');
const qualityField = $('quality-field');
const qualityInput = $('quality');
const qualityOut = $('quality-out');

/** State for the current batch. */
let marked = [];
let licence = null;

function showGateError(message) {
  gateError.textContent = message;
  gateError.hidden = false;
}

function isoDay(unix) {
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

function renderLicence() {
  const daysLeft = Math.max(0, Math.floor((licence.expires - nowSeconds()) / 86400));
  const expiring = daysLeft <= 7;
  licenceBar.innerHTML = `
    <div class="licence-info">
      <span class="flag flag-yes">${esc(licence.tier)} licence</span>
      <span class="licence-meta">${esc(licence.licensee)} &middot;
        ${expiring
          ? `<strong>expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}</strong>`
          : `valid to ${esc(isoDay(licence.expires))}`}</span>
    </div>
    <button type="button" class="btn btn-ghost btn-sm" id="sign-out">Use another licence</button>
  `;
  $('sign-out').addEventListener('click', () => {
    try {
      localStorage.removeItem(LS_TOKEN);
    } catch { /* nothing to remove */ }
    location.reload();
  });
}

async function renderKey() {
  const key = loadKey();

  if (!key) {
    keyState.innerHTML =
      `<p class="key-none">No signing key on this device yet.</p>`;
    keyActions.innerHTML =
      `<button type="button" class="btn btn-primary" id="key-new">Create my signing key</button>`;
    $('key-new').addEventListener('click', async () => {
      storeKey(randomB64(32));
      await renderKey();
    });
    return;
  }

  let pub = null;
  try {
    const r = await callJson('pv_public_key', { signing_key: key });
    if (r.ok) pub = r.public_key;
  } catch {
    /* Shown as unavailable below rather than breaking the page. */
  }

  keyState.innerHTML = `
    <dl class="kv">
      <div class="kv-row">
        <dt>Your public key</dt>
        <dd>${pub
          ? `<code class="mono-sm">${esc(pub)}</code>`
          : '<span class="flag flag-no">could not be derived</span>'}</dd>
      </div>
    </dl>
    <p class="field-help">Give the public key to anyone who needs to confirm that a
      file is yours. It is safe to publish. The private half stays here.</p>
    <p class="key-warn"><strong>Back it up.</strong> It exists only in this browser.
      Clearing site data, or switching to another machine without the backup, loses
      it &mdash; files you already marked still verify, but new ones will be signed
      by a different identity.</p>
  `;
  keyActions.innerHTML = `
    <button type="button" class="btn btn-ghost" id="key-save">Download backup</button>
    <button type="button" class="btn btn-ghost" id="key-replace">Replace key</button>
  `;

  $('key-save').addEventListener('click', () => {
    // Base64 plus a newline: exactly what `provenate-mark --key <file>` reads,
    // so the backup is also a working CLI key file.
    saveBlob(new Blob([`${key}\n`], { type: 'text/plain' }), 'provenate-signing.key');
  });

  $('key-replace').addEventListener('click', async () => {
    const ok = window.confirm(
      'Replace your signing key?\n\n' +
        'Files you have already marked keep verifying. Anything you mark from now ' +
        'on will be signed by a new identity, and anyone trusting the old key will ' +
        'not recognise it.\n\n' +
        'If you have not downloaded a backup, the current key is gone for good.'
    );
    if (!ok) return;
    storeKey(randomB64(32));
    await renderKey();
  });
}

function renderQueue() {
  if (!marked.length) {
    queue.hidden = true;
    batchActions.hidden = true;
    return;
  }
  queue.hidden = false;
  batchActions.hidden = false;

  const okCount = marked.filter((m) => m.ok).length;
  queue.innerHTML = `
    <p class="queue-head">${okCount} of ${marked.length} marked</p>
    <ul class="queue-list">
      ${marked
        .map(
          (m) => `<li class="queue-item ${m.ok ? 'is-ok' : 'is-bad'}">
            <span class="queue-name">${esc(m.name)}</span>
            ${m.ok
              ? `<span class="queue-detail">watermark
                   <code class="mono-sm">${esc(m.summary.watermark_id.slice(0, 12))}…</code>
                   &middot; ${Math.round(m.bytes.length / 1024)} KB</span>`
              : `<span class="queue-detail queue-err">${esc(m.error)}</span>`}
          </li>`
        )
        .join('')}
    </ul>
  `;
}

/* ----------------------------------------------------------------- driver */

function receipt() {
  return JSON.stringify(
    {
      schema: 'provenate.receipt/0.1',
      produced_by: 'Provenate Studio',
      licensee: licence.licensee,
      tier: licence.tier,
      marked_at: new Date().toISOString(),
      files: marked
        .filter((m) => m.ok)
        .map((m) => ({
          file: m.name,
          watermark_id: m.summary.watermark_id,
          fingerprint: m.summary.fingerprint,
          pixel_hash: m.summary.pixel_hash,
          bytes: m.summary.bytes,
        })),
      note:
        'Keep this with your records. It states which files were marked, when, ' +
        'and with which watermark payload. Verify any of them with `provenate ' +
        'verify` or at https://provenate.dev/check',
    },
    null,
    2
  );
}

function outputName(name, format) {
  const stem = name.replace(/\.[^.]+$/, '');
  return `${stem}.marked.${format === 'jpeg' ? 'jpg' : 'png'}`;
}

async function handleFiles(files) {
  const list = Array.from(files).filter((f) => /^image\/(png|jpeg)$/.test(f.type));
  const skipped = files.length - list.length;
  if (!list.length) {
    busy.hidden = true;
    marked = [
      {
        ok: false,
        name: `${skipped} file${skipped === 1 ? '' : 's'}`,
        error: 'not a PNG or JPEG',
      },
    ];
    renderQueue();
    return;
  }

  const format = document.querySelector('input[name="fmt"]:checked').value;
  const key = loadKey();
  if (!key) {
    busy.hidden = true;
    window.alert('Create your signing key first.');
    return;
  }

  marked = [];
  renderQueue();

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    busyText.textContent =
      list.length > 1
        ? `Marking ${i + 1} of ${list.length} — ${file.name}…`
        : `Marking ${file.name}…`;
    busy.hidden = false;

    // Yield so the browser paints this file's name before the engine takes the
    // main thread for the next second or two.
    await new Promise((r) => setTimeout(r, 0));

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { summary, bytes: out } = await markBytes(
        {
          token: licence.token,
          now: nowSeconds(),
          signing_key: key,
          watermark_id: randomB64(16),
          generator: 'provenate-studio',
          model: $('model').value.trim() || null,
          disclosure: $('disclosure').value.trim() || 'Generated by an AI system',
          format,
          jpeg_quality: Number(qualityInput.value),
        },
        bytes
      );

      if (!summary.ok) {
        marked.push({ ok: false, name: file.name, error: summary.error });
      } else {
        marked.push({
          ok: true,
          name: outputName(file.name, format),
          summary,
          bytes: out,
        });
      }
    } catch (e) {
      marked.push({
        ok: false,
        name: file.name,
        error: `${e && e.message ? e.message : e}`,
      });
    }

    renderQueue();
  }

  if (skipped > 0) {
    marked.push({
      ok: false,
      name: `${skipped} other file${skipped === 1 ? '' : 's'}`,
      error: 'skipped: not a PNG or JPEG',
    });
  }

  busy.hidden = true;
  drop.querySelector('.dz-main').textContent = 'Mark more images';
  renderQueue();
}

function downloadAll() {
  const ok = marked.filter((m) => m.ok);
  if (!ok.length) return;

  const total = ok.reduce((n, m) => n + m.bytes.length, 0);

  if (ok.length === 1 && total < ZIP_LIMIT) {
    saveBlob(new Blob([ok[0].bytes], { type: 'application/octet-stream' }), ok[0].name);
    saveBlob(new Blob([receipt()], { type: 'application/json' }), 'provenate-receipt.json');
    return;
  }

  if (total >= ZIP_LIMIT) {
    window.alert(
      'That is more than 3.5 GB of output, past what a plain ZIP can hold. ' +
        'Mark these in two batches, or use the command-line tool for a run this size.'
    );
    return;
  }

  // Deduplicate names: two source folders can hold the same filename, and a
  // ZIP with two identical entries is a ZIP that silently loses one.
  const seen = new Map();
  const entries = ok.map((m) => {
    const n = (seen.get(m.name) || 0) + 1;
    seen.set(m.name, n);
    const name = n === 1 ? m.name : m.name.replace(/(\.[^.]+)$/, `-${n}$1`);
    return { name, bytes: m.bytes };
  });
  entries.push({ name: 'provenate-receipt.json', bytes: enc.encode(receipt()) });

  saveBlob(buildZip(entries), 'provenate-marked.zip');
}

/* ------------------------------------------------------------------- init */

async function unlock(token, { fromStorage } = {}) {
  gateError.hidden = true;
  try {
    const r = await callJson('pv_check_licence', { token, now: nowSeconds() });
    if (!r.ok) {
      if (fromStorage) {
        // A stored key that has since expired should not strand the user on a
        // blank gate with no explanation.
        showGateError(`The licence key saved on this device is no longer valid: ${r.error}`);
        try {
          localStorage.removeItem(LS_TOKEN);
        } catch { /* already gone */ }
      } else {
        showGateError(r.error || 'That licence key was not accepted.');
      }
      return false;
    }

    licence = { token, tier: r.tier, licensee: r.licensee, expires: r.expires };
    try {
      localStorage.setItem(LS_TOKEN, token);
    } catch { /* works for this session only */ }

    gate.hidden = true;
    studio.hidden = false;
    renderLicence();
    await renderKey();
    return true;
  } catch (e) {
    showGateError(
      `The engine could not be loaded: ${e && e.message ? e.message : e}. ` +
        'Reload the page, or mark from the command line if this persists.'
    );
    return false;
  }
}

$('unlock').addEventListener('click', () => {
  const token = $('token').value.trim();
  if (!token) {
    showGateError('Paste your licence key first.');
    return;
  }
  unlock(token);
});

$('token').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('unlock').click();
});

$('key-import-go').addEventListener('click', async () => {
  keyError.hidden = true;
  const value = $('key-import').value.trim();
  try {
    const raw = b64.decode(value);
    if (raw.length !== 32) throw new Error(`that key is ${raw.length} bytes, not 32`);
  } catch (e) {
    keyError.textContent = `Not a valid signing key: ${e && e.message ? e.message : e}`;
    keyError.hidden = false;
    return;
  }
  storeKey(value);
  $('key-import').value = '';
  await renderKey();
});

document.querySelectorAll('input[name="fmt"]').forEach((el) =>
  el.addEventListener('change', () => {
    qualityField.hidden = document.querySelector('input[name="fmt"]:checked').value !== 'jpeg';
  })
);

qualityInput.addEventListener('input', () => {
  qualityOut.textContent = qualityInput.value;
});

drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    input.click();
  }
});
input.addEventListener('change', () => {
  if (input.files.length) handleFiles(input.files);
  input.value = '';
});

['dragenter', 'dragover'].forEach((ev) =>
  drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('is-over');
  })
);
['dragleave', 'drop'].forEach((ev) =>
  drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.remove('is-over');
  })
);
drop.addEventListener('drop', (e) => {
  if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
});

$('download-all').addEventListener('click', downloadAll);
$('clear').addEventListener('click', () => {
  marked = [];
  drop.querySelector('.dz-main').textContent = 'Drop images here';
  renderQueue();
});

/* A licence already on this device unlocks without a round trip, because
 * there is no round trip to make. */
(() => {
  let saved = null;
  try {
    saved = localStorage.getItem(LS_TOKEN);
  } catch { /* storage denied; the gate handles it */ }
  if (saved) unlock(saved, { fromStorage: true });
})();
