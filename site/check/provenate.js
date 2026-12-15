/* Provenate in-browser verifier.
 *
 * The verdict is produced by the same Rust function the command-line verifier
 * calls, compiled to WebAssembly. This file is only the plumbing: move bytes
 * into linear memory, call it, read the JSON back out, and say what it means in
 * words a non-engineer can act on.
 *
 * Nothing here uploads anything. There is no fetch to any endpoint other than
 * the .wasm module itself, which is a static file on this domain.
 */
'use strict';

const WASM_URL = '/check/provenate.wasm';

/* The hard floor below which the engine will not even attempt a mark; mirrors
 * MIN_SIDE in provenate-core::watermark. It is a floor, not a guarantee: images
 * somewhat above it can still fail to carry a durable mark, which the engine
 * detects by reading its own watermark back. Used here only to soften the
 * "no watermark found" message on small files. */
const MIN_SIDE = 160;

/* Generous: a 50 MP PNG is about this. Past it we warn rather than refuse,
 * because the only cost is the user's own patience. */
const BIG_FILE = 48 * 1024 * 1024;

const VERDICTS = {
  durable: {
    label: 'Protected',
    tone: 'good',
    plain:
      'This image carries its marking inside the pixels. It will still be ' +
      'detectable after resizing, re-encoding, or a trip through a CDN.',
    next:
      'Nothing to do. This is what a compliant file looks like.',
  },
  fragile: {
    label: 'At risk',
    tone: 'warn',
    plain:
      'This image is marked, but only in its metadata. The first time it is ' +
      'resized, re-encoded or served through a CDN, that marking will be erased ' +
      'and nothing will be left behind.',
    next:
      'The file is compliant where it sits and will stop being compliant in ' +
      'transit. Marking the pixels as well is what fixes it.',
  },
  unmarked: {
    label: 'Not marked',
    tone: 'bad',
    plain:
      'Nothing in this file says how it was made. If it is AI-generated and ' +
      'shown in the EU, Article 50 requires a marking that a machine can read.',
    next:
      'If a human made this image, no marking is required and this is the ' +
      'correct result. If a model made it, it needs marking.',
  },
  invalid: {
    label: 'Marking is broken',
    tone: 'bad',
    plain:
      'There is a marking, but it does not check out: either the signature is ' +
      'wrong or the pixels changed after it was signed. Either way the ' +
      'declaration cannot be relied on.',
    next:
      'Re-mark from the original. A marking that fails validation is treated ' +
      'as no marking at all by anything checking it.',
  },
};

/* ---------------------------------------------------------------- runtime */

let runtime = null;

async function getRuntime() {
  if (runtime) return runtime;
  const res = await fetch(WASM_URL);
  if (!res.ok) throw new Error(`could not load the verifier (HTTP ${res.status})`);
  // instantiateStreaming needs the right MIME type; fall back for hosts that
  // serve .wasm as octet-stream.
  let instance;
  try {
    ({ instance } = await WebAssembly.instantiateStreaming(res, {}));
  } catch {
    const bytes = await (await fetch(WASM_URL)).arrayBuffer();
    ({ instance } = await WebAssembly.instantiate(bytes, {}));
  }
  runtime = instance.exports;
  return runtime;
}

/* A Rust panic traps and leaves the instance unusable, so it is thrown away and
 * rebuilt on the next run rather than being reused in an unknown state. */
async function verifyBytes(bytes) {
  const w = await getRuntime();
  const n = bytes.length;
  const ptr = w.pv_alloc(n);
  if (!ptr) throw new Error('out of memory');

  let out = 0;
  let total = 0;
  try {
    new Uint8Array(w.memory.buffer, ptr, n).set(bytes);
    out = w.pv_verify(ptr, n);

    // Re-read .buffer: verifying may have grown memory and detached the old one.
    const len = new DataView(w.memory.buffer).getUint32(out, true);
    total = 4 + len;
    const json = new TextDecoder().decode(
      new Uint8Array(w.memory.buffer, out + 4, len)
    );
    return JSON.parse(json);
  } catch (e) {
    runtime = null;
    throw e;
  } finally {
    if (runtime) {
      if (out) w.pv_free(out, total);
      w.pv_free(ptr, n);
    }
  }
}

/* ------------------------------------------------------------------- view */

const $ = (id) => document.getElementById(id);
const drop = $('drop');
const input = $('file');
const busy = $('busy');
const busyText = $('busy-text');
const result = $('result');

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/* Escape first, then linkify: only our own docs host, and only characters that
 * cannot carry markup. Anything else stays as text. */
function linkify(text) {
  return esc(text).replace(
    /https:\/\/provenate\.dev\/[A-Za-z0-9\-._~/#?=&amp;%]+/g,
    (u) => `<a href="${u.replace(/&amp;/g, '&')}">${u}</a>`
  );
}

function row(label, value) {
  return `<div class="kv-row"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
}

function yesNo(b) {
  return b
    ? '<span class="flag flag-yes">yes</span>'
    : '<span class="flag flag-no">no</span>';
}

function showBusy(message) {
  busyText.textContent = message;
  busy.hidden = false;
  result.hidden = true;
}

function showError(title, detail) {
  busy.hidden = true;
  result.hidden = false;
  result.innerHTML =
    `<div class="verdict verdict-bad">
       <p class="verdict-label">${esc(title)}</p>
     </div>
     <p class="verdict-plain">${esc(detail)}</p>`;
}

function render(report, file) {
  busy.hidden = true;
  result.hidden = false;
  document.querySelector('.dz-main').textContent = 'Check another image';

  const v = VERDICTS[report.verdict] || {
    label: report.verdict,
    tone: 'bad',
    plain: '',
    next: '',
  };

  const m = report.manifest || {};
  const wm = report.watermark || {};

  const manifestRows = m.present
    ? [
        row('Signature valid', yesNo(m.signature_valid)),
        row(
          'Pixels unchanged since signing',
          // A stale binding is not a fault. It means the file was resized or
          // re-encoded after signing, which the watermark proves it survived.
          // Showing a bare "No" here read as damage on a perfectly good file.
          m.hard_binding_ok
            ? yesNo(true)
            : m.binding_stale
              ? '<span class="flag flag-ok">processed since signing</span>'
              : yesNo(false),
        ),
        m.generator ? row('Declared generator', esc(m.generator)) : '',
        m.created ? row('Declared created', esc(m.created)) : '',
        m.declares_ai_generated !== null && m.declares_ai_generated !== undefined
          ? row('Declares AI-generated', yesNo(m.declares_ai_generated))
          : '',
        m.signer ? row('Signer key', `<code class="mono-sm">${esc(m.signer)}</code>`) : '',
      ].join('')
    : row('Manifest', '<span class="flag flag-no">none found</span>');

  const wmRows = wm.present
    ? [
        row('Invisible watermark', '<span class="flag flag-yes">found in the pixels</span>'),
        wm.confidence !== null && wm.confidence !== undefined
          ? row('Confidence', `${(wm.confidence * 100).toFixed(1)}%`)
          : '',
        wm.votes_per_bit ? row('Redundant votes per bit', esc(wm.votes_per_bit)) : '',
        wm.payload_hex
          ? row('Payload', `<code class="mono-sm">${esc(wm.payload_hex)}</code>`)
          : '',
      ].join('')
    : row('Invisible watermark', '<span class="flag flag-no">none in the pixels</span>');

  const findings = (report.findings || []).length
    ? `<h3 class="det-h">Findings</h3>
       <ul class="findings">${report.findings
         .map(
           (f) => `<li><a class="fcode" href="/docs/errors/${esc(f.code)}">${esc(
             f.code
           )}</a> ${esc(f.message)}${
             f.remedy ? `<span class="fremedy">${linkify(f.remedy)}</span>` : ''
           }</li>`
         )
         .join('')}</ul>`
    : '';

  // A small file may never have been able to carry a watermark, so "no
  // watermark found" is not evidence that anything was stripped. There is no
  // single side length that decides this: the mark is written on a fixed
  // canonical grid and projected onto the image's own resolution, so what
  // matters is how much of that grid the image can hold. The engine settles it
  // by reading its own mark back and refusing when it cannot, which is why
  // this note is worded as a possibility rather than a rule.
  const tooSmall =
    report.verdict !== 'durable' &&
    (report.width < MIN_SIDE || report.height < MIN_SIDE);
  const sizeNote = tooSmall
    ? `<p class="verdict-note">This image is ${report.width}&times;${report.height}.
       Images this small often cannot carry a pixel watermark at all, so the absence
       of one here says little about whether the file was stripped. Check a
       full-size rendition instead.</p>`
    : '';

  result.innerHTML = `
    <div class="verdict verdict-${v.tone}">
      <p class="verdict-label">${esc(v.label)}</p>
      <p class="verdict-code">${esc(String(report.verdict).toUpperCase())}</p>
    </div>
    <p class="verdict-plain">${esc(v.plain)}</p>
    <p class="verdict-next">${esc(v.next)}</p>
    ${sizeNote}
    ${
      report.verdict === 'durable'
        ? ''
        : `<div class="verdict-cta">
             <a class="btn btn-primary" href="/#pricing">How to mark the pixels</a>
             <a class="btn btn-ghost" href="/docs/quickstart">Quickstart</a>
           </div>`
    }

    <details class="det">
      <summary>Technical detail</summary>
      <dl class="kv">
        ${row('File', esc(file.name))}
        ${row('Format', esc(report.format))}
        ${row('Dimensions', `${esc(report.width)} &times; ${esc(report.height)}`)}
        ${manifestRows}
        ${wmRows}
        ${row('Perceptual fingerprint', `<code class="mono-sm">${esc(report.fingerprint)}</code>`)}
      </dl>
      ${findings}
      <p class="det-foot">This is the same report
        <code>provenate verify</code> prints at the command line, because it is the
        same code. <a href="/docs/verdicts">What the verdicts mean</a>.</p>
    </details>
  `;
}

/* ------------------------------------------------------------------ driver */

async function handle(file) {
  if (!file) return;

  if (!/^image\/(png|jpeg)$/.test(file.type)) {
    showError(
      'Not a PNG or JPEG',
      `This checker reads PNG and JPEG images. "${file.name}" looks like ` +
        `${file.type || 'an unknown type'}.`
    );
    return;
  }

  showBusy(
    file.size > BIG_FILE
      ? 'Large file — reading the pixels, this may take a moment…'
      : 'Reading the pixels…'
  );

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const report = await verifyBytes(bytes);

    if (report.error) {
      showError('Could not read that image', report.error);
      return;
    }

    render(report, file);
  } catch (e) {
    showError(
      'The checker could not read that file',
      `${e && e.message ? e.message : e}. If it is a valid PNG or JPEG, please ` +
        `report it at hello@provenate.dev.`
    );
  }
}

drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    input.click();
  }
});
input.addEventListener('change', () => handle(input.files[0]));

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
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  handle(f);
});

/* Dropping anywhere but the zone would otherwise navigate away from the page
 * and show the raw image, which looks like a crash. */
['dragover', 'drop'].forEach((ev) =>
  window.addEventListener(ev, (e) => e.preventDefault())
);

/* Warm the module while the user is still reaching for a file. */
getRuntime().catch(() => {});
