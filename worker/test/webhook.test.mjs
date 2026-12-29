// Drives the real worker through its default export. Generates a throwaway
// signing key; touches nothing in .dev-keys.
import worker from "../src/index.js";

const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(buf).toString("base64");

const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const SIGNING_KEY_PKCS8 = b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
const SECRET = "whsec_test";

// Minimal KV stand-in.
const store = new Map();
const LICENCES = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => void store.set(k, v),
};

// Controllable Resend stand-in.
let mailOk = false;
const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).includes("api.resend.com")) {
    sent.push(JSON.parse(init.body));
    return new Response("{}", { status: mailOk ? 200 : 502 });
  }
  throw new Error("unexpected fetch " + url);
};

const env = {
  CREEM_WEBHOOK_SECRET: SECRET,
  SIGNING_KEY_PKCS8,
  RESEND_API_KEY: "re_test",
  LICENCES,
};

const body = JSON.stringify({
  eventType: "checkout.completed",
  object: {
    customer: { email: "buyer@acme.com" },
    product: { id: "prod_single" },
    order: { id: "ord_123" },
  },
});

async function sign(raw) {
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(raw));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const post = async () => worker.fetch(new Request("https://w/webhook/creem", {
  method: "POST",
  headers: { "creem-signature": await sign(body), "content-type": "application/json" },
  body,
}), env);

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { console.log(`  PASS  ${name}`); pass++; }
  else { console.log(`  FAIL  ${name} ${extra}`); fail++; }
};

console.log("\n1. Mail provider is down on the first delivery");
let r = await post();
let j = await r.json();
check("returns 500 so Creem will retry", r.status === 500, `got ${r.status}`);
check("reports it was not emailed", j.emailed === false);
const rec1 = JSON.parse(store.get("order:ord_123"));
check("order recorded as undelivered", rec1.delivered === false);
check("token persisted for recovery", typeof rec1.token === "string" && rec1.token.length > 20);
check("exactly one send attempted", sent.length === 1, `got ${sent.length}`);
check("from = verified sending subdomain",
  sent[0].from === "Provenate <licences@send.provenate.dev>", sent[0].from);
check("reply_to = human inbox", sent[0].reply_to === "hello@provenate.dev", sent[0].reply_to);

console.log("\n2. Creem retries, mail provider is back");
mailOk = true;
r = await post();
j = await r.json();
check("returns 200", r.status === 200, `got ${r.status}`);
check("reports delivered", j.emailed === true);
check("a second send was attempted", sent.length === 2, `got ${sent.length}`);
check("SAME token re-sent, not a new one", sent[1].text === sent[0].text);
const rec2 = JSON.parse(store.get("order:ord_123"));
check("order now marked delivered", rec2.delivered === true);
check("stored token unchanged", rec2.token === rec1.token);

console.log("\n3. Creem retries again after success");
r = await post();
j = await r.json();
check("short-circuits as idempotent", j.idempotent === true);
check("no third send", sent.length === 2, `got ${sent.length}`);

console.log("\n4. Creem's real product ids, supplied as configuration");
{
  // Creem mints ids like prod_3xK9vQ..., which cannot be known before the
  // products exist. This is the path that runs the first time a stranger pays,
  // so it is worth more than a comment in wrangler.toml.
  const REAL_ID = "prod_3xK9vQmZ1aBcDeFg";

  const payload = JSON.stringify({
    eventType: "checkout.completed",
    object: {
      customer: { email: "configured@acme.com" },
      product: { id: REAL_ID },
      order: { id: "ord_cfg_1" },
    },
  });
  const sig = await sign(payload);

  // Unmapped: must refuse rather than silently issue the wrong tier.
  let res = await worker.fetch(
    new Request("https://x/webhook/creem", {
      method: "POST",
      headers: { "creem-signature": sig },
      body: payload,
    }),
    env
  );
  let out = await res.json();
  check("an unmapped product id is refused", res.status === 400, `got ${res.status}`);
  check("the refusal names the id", String(out.error).includes(REAL_ID), out.error);
  check("and says where to fix it", String(out.hint || "").includes("CREEM_PRODUCT"), out.hint);

  // Mapped through the environment: the same event must now be honoured.
  const before = sent.length;
  res = await worker.fetch(
    new Request("https://x/webhook/creem", {
      method: "POST",
      headers: { "creem-signature": sig },
      body: payload,
    }),
    { ...env, CREEM_PRODUCT_MULTI: REAL_ID }
  );
  out = await res.json();
  check("configuring the id makes it work", res.status === 200, `got ${res.status}`);
  check("a licence was sent", sent.length === before + 1);
  check("issued at the configured tier",
    JSON.parse(store.get("order:ord_cfg_1")).claims.tier === "multi",
    JSON.parse(store.get("order:ord_cfg_1")).claims.tier);
  check("the default fixture ids still resolve",
    JSON.parse(store.get("order:ord_123")).claims.tier === "single");
}

// -------------------------------------------------------------------------
// 5. Renewals. Without this a customer is charged a year from now, receives
//    no new key, and their licence expires while they are still paying.
// -------------------------------------------------------------------------
console.log("\n5. A yearly subscription, first payment and renewal");
{
  mailOk = true;

  const postEvent = async (payload) => {
    const sig = await sign(payload);
    const res = await worker.fetch(
      new Request("https://x/webhook/creem", {
        method: "POST",
        headers: { "creem-signature": sig },
        body: payload,
      }),
      env
    );
    return { res, out: await res.json() };
  };

  const periodEnd = "2027-12-29T10:00:00.000Z";

  // The checkout event for a subscription product carries the period, and the
  // transaction id that subscription.paid will repeat.
  const checkout = JSON.stringify({
    eventType: "checkout.completed",
    object: {
      customer: { email: "sub@acme.com" },
      product: { id: "prod_single" },
      order: { id: "ord_sub_1", transaction: "tran_first" },
      subscription: { current_period_end_date: periodEnd },
    },
  });

  let before = sent.length;
  let { res, out } = await postEvent(checkout);
  check("the first payment issues a licence", res.status === 200 && out.emailed === true);
  check("one email", sent.length === before + 1);

  const first = JSON.parse(store.get("order:tran_first"));
  check("keyed on the transaction, not the order",
    store.has("order:tran_first") && !store.has("order:ord_sub_1"));

  const wantExp = Math.floor(Date.parse(periodEnd) / 1000) + 7 * 86400;
  check("expires at the end of the paid period, plus grace",
    first.claims.exp === wantExp, `${first.claims.exp} vs ${wantExp}`);

  // Creem fires subscription.paid for the SAME first payment. It must not
  // produce a second licence or a second email.
  const samePayment = JSON.stringify({
    eventType: "subscription.paid",
    object: {
      customer: { email: "sub@acme.com" },
      product: { id: "prod_single" },
      last_transaction_id: "tran_first",
      current_period_end_date: periodEnd,
    },
  });

  before = sent.length;
  ({ res, out } = await postEvent(samePayment));
  check("the matching subscription.paid is idempotent", out.idempotent === true);
  check("no second email for one payment", sent.length === before);

  // A year later: a real renewal, a new transaction, a later period end.
  const renewalEnd = "2028-12-29T10:00:00.000Z";
  const renewal = JSON.stringify({
    eventType: "subscription.paid",
    object: {
      customer: { email: "sub@acme.com" },
      product: { id: "prod_single" },
      last_transaction_id: "tran_renewal",
      current_period_end_date: renewalEnd,
    },
  });

  before = sent.length;
  ({ res, out } = await postEvent(renewal));
  check("a renewal issues a fresh licence", res.status === 200 && out.emailed === true);
  check("and emails it", sent.length === before + 1);

  const second = JSON.parse(store.get("order:tran_renewal"));
  check("the renewed licence runs a year longer",
    second.claims.exp > first.claims.exp,
    `${second.claims.exp} vs ${first.claims.exp}`);
  check("same customer id across the renewal",
    second.claims.sub === first.claims.sub);

  // An event we do not act on must be acknowledged, not retried forever.
  const cancelled = JSON.stringify({
    eventType: "subscription.canceled",
    object: { customer: { email: "sub@acme.com" } },
  });
  ({ res, out } = await postEvent(cancelled));
  check("an unhandled event is acknowledged, not retried",
    res.status === 200 && out.ignored === "subscription.canceled");

  // A one-off purchase has no period and must still get the fixed term.
  const oneOff = JSON.stringify({
    eventType: "checkout.completed",
    object: {
      customer: { email: "once@acme.com" },
      product: { id: "prod_single" },
      order: { id: "ord_once", transaction: "tran_once" },
    },
  });
  ({ res, out } = await postEvent(oneOff));
  const once = JSON.parse(store.get("order:tran_once"));
  const span = once.claims.exp - once.claims.iat;
  check("a purchase with no period falls back to the fixed term",
    span === 365 * 86400, `${span}s`);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
