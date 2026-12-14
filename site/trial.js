/* Self-serve trial licences.
 *
 * The licence Worker has always been able to issue a trial in one second. Until
 * this file existed the site told people to send an email instead, which meant
 * a human had to answer every lead -- the one thing this business is built not
 * to need.
 *
 * The request goes to /api/trial, same-origin, which Vercel rewrites to the
 * Worker. Same-origin on purpose: it keeps connect-src pinned to 'self' and
 * means the Worker needs no CORS surface at all.
 */
'use strict';

const ENDPOINT = '/api/trial';

/* Studio reads this key on load, so a new trial can go straight to work
 * instead of being copied out of an email. Must match LS_TOKEN in studio.js. */
const LS_TOKEN = 'provenate.licence';

const $ = (id) => document.getElementById(id);

const form = $('trial-form');
const email = $('trial-email');
const button = $('trial-submit');
const result = $('trial-result');

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function show(html, tone) {
  result.className = `trial-result trial-${tone}`;
  result.innerHTML = html;
  result.hidden = false;
}

function busy(on) {
  button.disabled = on;
  button.textContent = on ? 'Issuing…' : 'Email me a trial licence';
}

/** Hand the key to Studio and go there, already unlocked. */
function openInStudio(token) {
  try {
    localStorage.setItem(LS_TOKEN, token);
  } catch {
    /* Storage denied: Studio's own paste box still works. */
  }
  window.location.href = '/studio';
}

async function submit(event) {
  event.preventDefault();
  const address = email.value.trim();
  if (!address) return;

  busy(true);
  result.hidden = true;

  let res;
  let body;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: address }),
    });
    body = await res.json();
  } catch (e) {
    busy(false);
    show(
      `<p>Could not reach the licence service. Check your connection and try again,
        or email <a href="mailto:hello@provenate.dev">hello@provenate.dev</a> and a
        key will be sent by hand.</p>`,
      'bad'
    );
    return;
  }

  busy(false);

  if (!res.ok || !body.ok) {
    // 409 means this address already has a trial. That is not an error the
    // visitor can act on by trying again, so say what to do instead.
    const already = res.status === 409;
    show(
      already
        ? `<p><strong>This address already has a trial.</strong> Each address gets one.
             Check your inbox for the original key, or email
             <a href="mailto:hello@provenate.dev?subject=Trial%20licence">hello@provenate.dev</a>
             if it never arrived.</p>`
        : `<p><strong>That did not work.</strong> ${esc(body.error || 'Please try again.')}</p>`,
      'bad'
    );
    return;
  }

  const days = Math.max(
    0,
    Math.round((body.expires - Math.floor(Date.now() / 1000)) / 86400)
  );

  // The key is shown as well as emailed. Mail is the part most likely to be
  // slow or filtered, and a visitor who has just asked for a trial should not
  // have to wait on an inbox to start using it.
  show(
    `<p><strong>Your trial licence is ready.</strong> It is on its way to
       ${esc(address)}, and it works for ${days} days.</p>
     <label class="field">
       <span class="field-label">Your licence key</span>
       <textarea class="field-input mono-sm" rows="3" readonly
                 aria-label="Your licence key">${esc(body.token)}</textarea>
     </label>
     <div class="form-actions">
       <button type="button" class="btn btn-primary" id="trial-open">
         Open Studio with this key</button>
       <a class="btn btn-ghost" href="/docs/quickstart">Use it from the command line</a>
     </div>
     <p class="field-help">No card was taken and there is nothing to cancel.
       On day ${days + 1} the key stops working and that is the end of it.</p>`,
    'good'
  );

  $('trial-open').addEventListener('click', () => openInStudio(body.token));
  if (!body.emailed) {
    // Delivery failed but the licence is valid and shown above. Say so rather
    // than letting them wait for mail that is not coming.
    result.insertAdjacentHTML(
      'beforeend',
      `<p class="field-help"><strong>The email could not be sent.</strong> Copy the key
        above &mdash; it is the same key. Tell us at
        <a href="mailto:hello@provenate.dev">hello@provenate.dev</a> so the fault gets
        fixed.</p>`
    );
  }
}

if (form) form.addEventListener('submit', submit);
