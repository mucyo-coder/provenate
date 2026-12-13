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
 *
 * Secrets (wrangler secret put <NAME>)
 *   SIGNING_KEY_PKCS8   base64 PKCS#8 Ed25519 private key
 *
 * Vars (optional, wrangler.toml)
 *   MAIL_FROM           default "Provenate <licences@send.provenate.dev>"
 *   MAIL_REPLY_TO       default "hello@provenate.dev"
 *   CREEM_WEBHOOK_SECRET
 *   RESEND_API_KEY
 */

const TRIAL_DAYS = 14;
const DAY = 86400;

/** Map a Creem product id to a licence tier. Extend as tiers are added. */
const PRODUCT_TIERS = {
  prod_single: { tier: "single", days: 365 },
  prod_multi: { tier: "multi", days: 365 },
  prod_site: { tier: "site", days: 365 },
};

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
async function issueLicence(env, { sub, tier, days, note }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub, tier, iat: now, exp: now + days * DAY };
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

async function sendLicenceEmail(env, email, token, claims) {
  if (!env.RESEND_API_KEY) {
    console.log(`[dev] licence for ${email}: ${token}`);
    return { delivered: false, reason: "no mail provider configured" };
  }
  const expires = new Date(claims.exp * 1000).toISOString().slice(0, 10);
  const body = [
    `Your Provenate licence (${claims.tier}), valid until ${expires}:`,
    ``,
    token,
    ``,
    `Install it with either of:`,
    `  export PROVENATE_LICENSE="<the token above>"`,
    `  mkdir -p ~/.provenate && pbpaste > ~/.provenate/license`,
    ``,
    `Check it worked:   provenate-mark license`,
    `Docs:              https://provenate.dev/docs`,
  ].join("\n");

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
      text: body,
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

  if (event.eventType !== "checkout.completed") {
    return json({ ok: true, ignored: event.eventType });
  }

  const email = (event.object?.customer?.email || "").trim().toLowerCase();
  const productId = event.object?.product?.id;
  const orderId = event.object?.order?.id || event.id;

  if (!validEmail(email)) return json({ error: "no usable customer email on the event" }, 400);

  const plan = PRODUCT_TIERS[productId];
  if (!plan) return json({ error: `unknown product ${productId}` }, 400);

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
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return json({ ok: true, service: "provenate-licences" });
    }
    if (request.method !== "POST") {
      return json({ error: "method not allowed" }, 405);
    }
    try {
      if (url.pathname === "/trial") return await handleTrial(request, env);
      if (url.pathname === "/webhook/creem") return await handleCreemWebhook(request, env);
    } catch (err) {
      console.error(err);
      return json({ error: "internal error" }, 500);
    }
    return json({ error: "not found" }, 404);
  },
};
