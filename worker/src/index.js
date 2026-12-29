/**
 * Provenate licence issuer.
 *
 * Runs on the Cloudflare Workers free tier (100k requests/day), which is the
 * entire server-side footprint of the business. There is deliberately nothing
 * else: the engine validates licences offline, so this Worker is only ever
 * touched at purchase time and at trial signup.
 *
 * Routes
 *   POST /trial            email -> 14-day licence, emailed
 *   POST /webhook/creem    paid checkout -> paid licence, emailed
 *   GET  /health
 *   GET  /px               1x1 analytics beacon, no cookie, no JavaScript
 *   ANY  /admin[/...]      password-protected dashboard (see admin.js)
 *
 * Secrets (wrangler secret put <NAME>)
 *   SIGNING_KEY_PKCS8     base64 PKCS#8 Ed25519 private key
 *   ADMIN_USER            admin login name
 *   ADMIN_PASSWORD_HASH   from worker/scripts/hash-password.mjs, never plaintext
 *   ADMIN_SESSION_SECRET  random string; signs session cookies and salts
 *                         the daily visitor hash
 *
 * Vars (optional, wrangler.toml)
 *   MAIL_FROM           default "Provenate <licences@send.provenate.dev>"
 *   MAIL_REPLY_TO       default "hello@provenate.dev"
 *   CREEM_WEBHOOK_SECRET
 *   RESEND_API_KEY
 */

import { handleAdmin, handlePixel, pruneAnalytics } from "./admin.js";

const TRIAL_DAYS = 14;
const DAY = 86400;

/** Map a Creem product id to a licence tier. Extend as tiers are added. */
// Creem mints its own product ids (prod_3xK9...), so the mapping cannot be
// known until the products exist. It is configuration, not code: set
// CREEM_PRODUCT_SINGLE / _MULTI / _SITE in wrangler.toml once Creem is live
// and the names below stay only as test fixtures. Editing this file on
// approval day would mean a code change and a redeploy to take the first
// payment, which is the wrong thing to be doing with a customer waiting.
const DEFAULT_PRODUCT_TIERS = {
  prod_single: { tier: "single", days: 365 },
  prod_multi: { tier: "multi", days: 365 },
  prod_site: { tier: "site", days: 365 },
};

function productTiers(env) {
  const map = { ...DEFAULT_PRODUCT_TIERS };
  for (const [key, tier] of [
    ["CREEM_PRODUCT_SINGLE", "single"],
    ["CREEM_PRODUCT_MULTI", "multi"],
    ["CREEM_PRODUCT_SITE", "site"],
  ]) {
    const id = (env?.[key] || "").trim();
    if (id) map[id] = { tier, days: 365 };
  }
  return map;
}

// ---------------------------------------------------------------- utilities

const enc = new TextEncoder();

function b64uFromBytes(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromB64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Constant-time comparison, so webhook secret checks do not leak by timing. */
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function importSigningKey(env) {
  if (!env.SIGNING_KEY_PKCS8) throw new Error("SIGNING_KEY_PKCS8 is not configured");
  return crypto.subtle.importKey(
    "pkcs8",
    bytesFromB64(env.SIGNING_KEY_PKCS8),
    { name: "Ed25519" },
    false,
    ["sign"]
  );
}

/**
 * Build a licence token.
 *
 * The JSON field order must match the Rust `Claims` struct exactly, because the
 * signature is over these literal bytes and serde serialises struct fields in
 * declaration order. Changing this order silently invalidates every licence.
 */
async function issueLicence(env, { sub, tier, days, expiresAt, note }) {
  const now = Math.floor(Date.now() / 1000);
  // A subscription licence expires when the billing period does, not a fixed
  // number of days after it was minted: otherwise a renewal processed a day
  // late would quietly shorten the term the customer paid for.
  const exp = Number.isFinite(expiresAt) && expiresAt > now ? expiresAt : now + days * DAY;
  const claims = { sub, tier, iat: now, exp };
  if (note) claims.note = note;

  const body = enc.encode(JSON.stringify(claims));
  const key = await importSigningKey(env);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, body));
  return { token: `${b64uFromBytes(body)}.${b64uFromBytes(sig)}`, claims };
}

/** Opaque customer id. Never derived reversibly from an email. */
async function customerId(email) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`provenate:${email}`));
  return "cust_" + [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function validEmail(s) {
  return typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** Minimal escaping for values interpolated into the HTML part. */
function esc(v) {
  return String(v).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

/**
 * The licence email. Every paying customer receives exactly this, and it is
 * the only thing they get for their money, so it has to be unambiguous.
 *
 * Built as tables with inline styles because that is what email clients
 * render reliably; a stylesheet or flexbox would collapse in Outlook. A plain
 * text part is sent alongside, which is what text-only clients show and what
 * keeps the message out of spam filters that distrust HTML-only mail.
 */
function licenceEmailHtml(token, claims, expires) {
  const ink = "#16191d", soft = "#555d66", line = "#e4e0d8";
  const bg = "#faf8f4", accent = "#15594a", panel = "#101316";
  const mono = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
  const sans = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

  const step = (n, title, body) => `
    <tr>
      <td style="padding:0 0 22px 0;vertical-align:top;width:30px">
        <div style="width:24px;height:24px;border-radius:12px;background:${accent};
                    color:#ffffff;font:600 12px/24px ${mono};text-align:center">${n}</div>
      </td>
      <td style="padding:0 0 22px 0;vertical-align:top">
        <div style="font:600 15px/1.4 ${sans};color:${ink};padding:3px 0 6px">${title}</div>
        ${body}
      </td>
    </tr>`;

  const code = (text) => `
    <div style="font:13px/1.6 ${mono};color:#d6dbe0;background:${panel};
                border-radius:6px;padding:11px 14px;word-break:break-all">${text}</div>`;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Your Provenate licence</title></head>
<body style="margin:0;padding:0;background:${bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">
  Your ${esc(claims.tier)} licence key, and the three steps to start marking with it.
</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="background:${bg};padding:32px 16px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="max-width:560px;background:#ffffff;border:1px solid ${line};border-radius:8px">

  <tr><td style="padding:28px 32px 0 32px">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      <td style="padding-right:9px">
        <div style="width:9px;height:9px;border-radius:5px;background:${accent}"></div></td>
      <td style="font:600 16px/1 ${sans};color:${ink};letter-spacing:-0.01em">Provenate</td>
    </tr></table>
  </td></tr>

  <tr><td style="padding:22px 32px 0 32px">
    <h1 style="margin:0 0 10px;font:600 23px/1.25 ${sans};color:${ink};letter-spacing:-0.02em">
      Your licence key</h1>
    <p style="margin:0;font:15px/1.6 ${sans};color:${soft}">
      <strong style="color:${ink}">${esc(claims.tier)}</strong> &middot;
      ${esc(claims.deployments || 1)} production deployment${(claims.deployments || 1) > 1 ? "s" : ""} &middot;
      valid until <strong style="color:${ink}">${esc(expires)}</strong>
    </p>
  </td></tr>

  <tr><td style="padding:20px 32px 0 32px">
    <div style="font:13px/1.65 ${mono};color:#d6dbe0;background:${panel};
                border-radius:6px;padding:16px 18px;word-break:break-all">${esc(token)}</div>
    <p style="margin:9px 0 0;font:13px/1.5 ${sans};color:#8b9298">
      Select the whole block above and copy it.</p>
  </td></tr>

  <tr><td style="padding:28px 32px 0 32px">
    <div style="font:600 11px/1 ${mono};letter-spacing:0.09em;color:${accent};
                text-transform:uppercase;padding-bottom:16px">Getting started</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${step(1, "Open Studio and paste the key",
        `<p style="margin:0;font:13px/1.6 ${sans};color:${soft}">
           Go to <a href="https://provenate.dev/studio" style="color:${accent}">provenate.dev/studio</a>
           and paste the key above into the licence box. There is nothing to install, and
           it only has to be done once on each browser you use.</p>`)}
      ${step(2, "Mark an image",
        `<p style="margin:0;font:13px/1.6 ${sans};color:${soft}">
           Drop an image in, give the model that made it a name, and download the marked
           file. Your images never leave your computer &mdash; the engine runs inside the
           browser, not on a server.</p>`)}
      ${step(3, "Prove the marking survives delivery",
        `<p style="margin:0;font:13px/1.6 ${sans};color:${soft}">
           Resize the marked file, re-save it as a JPEG, rename it &mdash; whatever your
           pipeline does to an image. Then drop it on
           <a href="https://provenate.dev/check" style="color:${accent}">provenate.dev/check</a>:
           it should still say <strong style="color:#116b44">DURABLE</strong>. That is the
           whole point of the product, and it takes a minute to confirm for yourself.</p>`)}
    </table>
  </td></tr>

  <tr><td style="padding:4px 32px 30px 32px">
    <a href="https://provenate.dev/studio"
       style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;
              font:600 14px/1 ${sans};padding:12px 20px;border-radius:6px">
      Open Studio</a>
    <span style="display:inline-block;width:10px"></span>
    <a href="https://provenate.dev/docs/verdicts"
       style="display:inline-block;color:${ink};text-decoration:none;border:1px solid ${line};
              font:600 14px/1 ${sans};padding:11px 19px;border-radius:6px">
      What the verdicts mean</a>
  </td></tr>

  <tr><td style="padding:0 32px 28px 32px;border-top:1px solid #efece5">
    <p style="margin:18px 0 0;font:13px/1.6 ${sans};color:${soft}">
      Keep this key private &mdash; it is yours alone and sharing it breaches the
      <a href="https://provenate.dev/terms.html" style="color:${accent}">licence terms</a>.
      Stuck on anything? Reply to this email; a person reads it.</p>
    <p style="margin:12px 0 0;font:13px/1.6 ${sans};color:${soft}">
      The command-line engine for builds and pipelines is part of this licence and is
      not yet available to download. If you need it, reply and say which platform you
      are on.</p>
    <p style="margin:12px 0 0;font:13px/1.6 ${sans};color:${soft}">
      Invoices, and cancelling before the next renewal, are in the
      <a href="https://www.creem.io/portal/login" style="color:${accent}">customer portal</a>.
      Sign in with this address.</p>
  </td></tr>

</table>

<p style="max-width:560px;margin:18px auto 0;font:12px/1.6 ${sans};color:#8b9298;text-align:center">
  Provenate &middot; a trading name of Moses MUCYO, 1 KN 78 St, Kigali, Rwanda<br>
  <a href="https://provenate.dev" style="color:#8b9298">provenate.dev</a>
</p>

</td></tr></table>
</body></html>`;
}

function licenceEmailText(token, claims, expires) {
  return [
    `Your Provenate licence`,
    `${claims.tier} - ${claims.deployments || 1} production deployment(s) - valid until ${expires}`,
    ``,
    `YOUR KEY`,
    token,
    ``,
    `1. OPEN STUDIO AND PASTE THE KEY`,
    `   https://provenate.dev/studio`,
    ``,
    `   Paste the key above into the licence box. Nothing to install, and`,
    `   only once per browser.`,
    ``,
    `2. MARK AN IMAGE`,
    ``,
    `   Drop an image in, name the model that made it, download the marked`,
    `   file. Your images never leave your computer: the engine runs in the`,
    `   browser, not on a server.`,
    ``,
    `3. PROVE THE MARKING SURVIVES DELIVERY`,
    `   https://provenate.dev/check`,
    ``,
    `   Resize the marked file, re-save it as a JPEG, rename it. Then drop`,
    `   it on the checker: it should still say DURABLE.`,
    ``,
    `Verdicts:  https://provenate.dev/docs/verdicts`,
    ``,
    `The command-line engine for builds and pipelines is part of this licence`,
    `and is not yet available to download. If you need it, reply and say which`,
    `platform you are on.`,
    ``,
    `Keep this key private. Stuck? Reply to this email; a person reads it.`,
    ``,
    `Invoices, and cancelling before the next renewal:`,
    `   https://www.creem.io/portal/login  (sign in with this address)`,
    ``,
    `Provenate - a trading name of Moses MUCYO, 1 KN 78 St, Kigali, Rwanda`,
  ].join("\n");
}

async function sendLicenceEmail(env, email, token, claims) {
  if (!env.RESEND_API_KEY) {
    console.log(`[dev] licence for ${email}: ${token}`);
    return { delivered: false, reason: "no mail provider configured" };
  }
  const expires = new Date(claims.exp * 1000).toISOString().slice(0, 10);

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      // Resend verifies a sending SUBDOMAIN, so the from address lives there.
      // Sending from the root would need an SPF record at the root, and the
      // root's single permitted SPF record belongs to inbound forwarding.
      from: env.MAIL_FROM || "Provenate <licences@send.provenate.dev>",
      to: email,
      // Humans reply to a human inbox, never to the sending subdomain.
      reply_to: env.MAIL_REPLY_TO || "hello@provenate.dev",
      subject: `Your Provenate licence (${claims.tier})`,
      html: licenceEmailHtml(token, claims, expires),
      // Sent alongside the HTML: what text-only clients show, and what stops
      // spam filters marking the message down for being HTML-only.
      text: licenceEmailText(token, claims, expires),
    }),
  });
  if (res.ok) return { delivered: true, reason: null };
  // Include the provider's own message: "domain is not verified" and "invalid
  // API key" are different problems with the same status code.
  let detail = "";
  try {
    detail = (await res.text()).slice(0, 300);
  } catch {
    /* body already consumed or unreadable; the status alone will have to do */
  }
  return {
    delivered: false,
    reason: `mail provider returned ${res.status}${detail ? `: ${detail}` : ""}`,
  };
}

async function record(env, key, value) {
  if (!env.LICENCES) return;
  await env.LICENCES.put(key, JSON.stringify(value));
}

// ---------------------------------------------------------------- handlers

/** One trial per email address, enforced in KV when it is bound. */
async function handleTrial(request, env) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  const email = (payload.email || "").trim().toLowerCase();
  if (!validEmail(email)) return json({ error: "a valid email address is required" }, 400);

  const sub = await customerId(email);

  if (env.LICENCES) {
    const existing = await env.LICENCES.get(`trial:${sub}`);
    if (existing) {
      return json(
        { error: "a trial has already been issued for this address", contact: "hello@provenate.dev" },
        409
      );
    }
  }

  const { token, claims } = await issueLicence(env, {
    sub,
    tier: "trial",
    days: TRIAL_DAYS,
    note: `${TRIAL_DAYS}-day trial`,
  });
  await record(env, `trial:${sub}`, { email, issued: claims.iat, exp: claims.exp, token });
  const mail = await sendLicenceEmail(env, email, token, claims);

  return json({
    ok: true,
    tier: "trial",
    expires: claims.exp,
    emailed: mail.delivered,
    // Say WHY delivery failed. "emailed: false" with no reason sends you
    // reading the worker's code when the answer is almost always an
    // unverified sending domain or a rejected key.
    ...(mail.delivered ? {} : { mail_error: mail.reason }),
    // Returned directly so the docs' copy-paste flow works even if mail is slow.
    token,
  });
}

/**
 * Creem sends two different shapes for "this customer has paid".
 *
 * checkout.completed fires once, when a checkout session finishes.
 * subscription.paid fires for the first payment AND every renewal, which is
 * the one that matters: without it a customer is charged a year from now and
 * receives no new key, so they are paying for a licence that has expired.
 *
 * Both carry the same transaction id for the first payment, so keying
 * idempotency on the transaction means a store subscribed to both events
 * still issues exactly one licence and sends exactly one email.
 */
function paymentFrom(event) {
  const o = event.object || {};

  if (event.eventType === "checkout.completed") {
    return {
      email: o.customer?.email,
      productId: o.product?.id,
      txn: o.order?.transaction || o.order?.id || event.id,
      // Present only when the product is a subscription.
      periodEnd: o.subscription?.current_period_end_date || null,
    };
  }

  // subscription.paid. last_transaction.customer is null on this event, so
  // the customer has to come from the subscription itself.
  return {
    email: o.customer?.email,
    productId: o.product?.id,
    txn: o.last_transaction_id || event.id,
    periodEnd: o.current_period_end_date || null,
  };
}

/**
 * Days of licence beyond the end of the paid period. A renewal webhook that
 * arrives late, or is retried after a failure, must not lock out someone who
 * has already paid. Seven days of over-issue is cheap; an hour of a paying
 * customer being told their licence expired is not.
 */
const RENEWAL_GRACE_DAYS = 7;

async function handleCreemWebhook(request, env) {
  const secret = env.CREEM_WEBHOOK_SECRET;
  if (!secret) return json({ error: "webhook secret is not configured" }, 500);

  const signature = request.headers.get("creem-signature") || "";
  const raw = await request.text();

  const mac = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const expected = [...new Uint8Array(await crypto.subtle.sign("HMAC", mac, enc.encode(raw)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  if (!timingSafeEqual(signature, expected)) {
    return json({ error: "signature mismatch" }, 401);
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return json({ error: "body is not JSON" }, 400);
  }

  if (event.eventType !== "checkout.completed" && event.eventType !== "subscription.paid") {
    return json({ ok: true, ignored: event.eventType });
  }

  const paid = paymentFrom(event);
  const email = (paid.email || "").trim().toLowerCase();
  const productId = paid.productId;
  const orderId = paid.txn;

  if (!validEmail(email)) return json({ error: "no usable customer email on the event" }, 400);

  const plan = productTiers(env)[productId];
  if (!plan) {
    // Name the id. The overwhelmingly likely cause is that a product was
    // created in Creem and its id was never put in wrangler.toml, and that is
    // not deducible from "unknown product".
    console.error(`${event.eventType} for unmapped product ${productId}`);
    return json(
      { error: `unknown product ${productId}`, hint: "set CREEM_PRODUCT_* in wrangler.toml" },
      400
    );
  }

  // A subscription licence runs to the end of the period the customer just
  // paid for, plus grace. A one-off purchase has no period, and falls back to
  // the tier's fixed term.
  const periodEnd = paid.periodEnd ? Date.parse(paid.periodEnd) : NaN;
  const expiresAt = Number.isFinite(periodEnd)
    ? Math.floor(periodEnd / 1000) + RENEWAL_GRACE_DAYS * DAY
    : undefined;

  // Idempotency turns on DELIVERY, not on having seen the order. A retry after
  // a mail-provider outage must still deliver: the customer has paid, and the
  // licence is the entire thing they bought. Guarding on the order alone would
  // make one transient Resend failure a permanent loss, recoverable only by
  // hand — which is the one thing this worker exists to avoid.
  let prior = null;
  if (env.LICENCES && orderId) {
    const seen = await env.LICENCES.get(`order:${orderId}`);
    if (seen) {
      prior = JSON.parse(seen);
      if (prior.delivered) return json({ ok: true, idempotent: true });
    }
  }

  const sub = await customerId(email);

  // Re-send the licence already minted for this order rather than a second
  // one, so an order maps to exactly one token however many retries arrive.
  let token, claims;
  if (prior?.token && prior?.claims) {
    ({ token, claims } = prior);
  } else {
    ({ token, claims } = await issueLicence(env, {
      sub,
      tier: plan.tier,
      days: plan.days,
      expiresAt,
      note: `order ${orderId}`,
    }));
  }

  const mail = await sendLicenceEmail(env, email, token, claims);

  // The token is stored so a lost licence email can be re-sent without
  // minting a new one. It is a bearer credential for one customer's licence
  // and is already delivered to them in plaintext by email.
  await record(env, `order:${orderId}`, {
    email,
    tier: plan.tier,
    issued: claims.iat,
    token,
    claims,
    delivered: mail.delivered,
  });
  await record(env, `licence:${sub}`, {
    email,
    tier: plan.tier,
    exp: claims.exp,
    orderId,
    token,
  });

  // Tell Creem to retry. The guard above makes the retry re-send rather than
  // re-mint, and the stored token means it is recoverable by hand regardless.
  if (!mail.delivered) {
    console.error(`licence for order ${orderId} minted but NOT delivered: ${mail.reason}`);
    return json({ ok: false, tier: plan.tier, emailed: false, reason: mail.reason }, 500);
  }

  return json({ ok: true, tier: plan.tier, emailed: true });
}

export default {
  /** Cron: enforce the retention period the privacy policy states. */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      pruneAnalytics(env)
        .then(({ deleted }) => console.log(`pruned ${deleted} expired visit records`))
        .catch((err) => console.error("prune failed", err)),
    );
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return json({ ok: true, service: "provenate-licences" });
    }

    try {
      // The analytics beacon: a 1x1 GIF, so a page needs no JavaScript to be
      // counted and the site's strict CSP needs no script-src relaxation.
      if (url.pathname === "/px") return await handlePixel(request, env, ctx);

      // The admin handles its own methods and its own authentication. It must
      // be reachable by GET, so it sits above the POST-only gate below.
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
        return await handleAdmin(request, env, ctx);
      }

      if (request.method !== "POST") {
        return json({ error: "method not allowed" }, 405);
      }

      if (url.pathname === "/trial") return await handleTrial(request, env);
      if (url.pathname === "/webhook/creem") return await handleCreemWebhook(request, env);
    } catch (err) {
      console.error(err);
      return json({ error: "internal error" }, 500);
    }
    return json({ error: "not found" }, 404);
  },
};
