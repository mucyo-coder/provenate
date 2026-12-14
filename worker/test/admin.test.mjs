// Drives the real admin through the Worker's default export.
//
// The admin is the only thing standing between a password guess and every
// customer email address the business holds, so the cases that matter here are
// the negative ones: a forged cookie, an expired one, a wrong password, a
// missing configuration. A test suite that only proves the happy path works
// would be worse than none, because it would be reassuring.
import worker from "../src/index.js";

const enc = new TextEncoder();
const b64 = (u8) => Buffer.from(u8).toString("base64");

// ---------------------------------------------------------------- fixtures

// Cloudflare Workers rejects a single PBKDF2 call above 100,000 iterations.
// Node has no such cap, which is exactly why the original 600,000 passed every
// local test and then threw on the first real login. These are the numbers
// that actually run in production, so the suite exercises the real thing.
const ITERATIONS = 100_000;
const ROUNDS = 6;

async function derive(password, salt) {
  let input = enc.encode(password);
  for (let i = 0; i < ROUNDS; i++) {
    const key = await crypto.subtle.importKey("raw", input, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256,
    );
    input = new Uint8Array(bits);
  }
  return input;
}

async function makeHash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const digest = await derive(password, salt);
  return `pbkdf2$${ITERATIONS}$${ROUNDS}$${b64(salt)}$${b64(digest)}`;
}

const PASSWORD = "correct horse battery staple";

const store = new Map();
const LICENCES = {
  get: async (k, type) => {
    if (!store.has(k)) return null;
    const raw = store.get(k);
    return type === "json" ? JSON.parse(raw) : raw;
  },
  put: async (k, v) => void store.set(k, v),
  list: async ({ prefix }) => ({
    keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
    list_complete: true,
  }),
};

// D1 stand-in: records writes, answers reads with empty result sets.
const rowsWritten = [];
const ANALYTICS = {
  prepare: (sql) => ({
    bind: (...args) => ({
      run: async () => {
        rowsWritten.push({ sql, args });
        return { success: true };
      },
      all: async () => ({ results: [] }),
      // Surfaced so the retention sweep can be checked rather than trusted.
      meta: { changes: 0 },
    }),
  }),
};

const env = {
  ADMIN_USER: "MosesCoder",
  ADMIN_PASSWORD_HASH: await makeHash(PASSWORD),
  ADMIN_SESSION_SECRET: "a-random-session-secret-for-tests",
  LICENCES,
  ANALYTICS,
};

const ctx = { waitUntil: (p) => p };

const req = (path, init = {}) =>
  new Request(`https://provenate.dev${path}`, {
    headers: { "cf-connecting-ip": "203.0.113.9", ...(init.headers || {}) },
    ...init,
  });

const form = (user, password) => {
  const fd = new FormData();
  fd.set("user", user);
  fd.set("password", password);
  return fd;
};

const login = (user, password, headers) =>
  worker.fetch(req("/admin/login", { method: "POST", body: form(user, password), headers }), env, ctx);

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

// ------------------------------------------------------------------ runner

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// -------------------------------------------------------------------- tests

console.log("\nauthentication");

{
  const res = await worker.fetch(req("/admin"), env, ctx);
  const body = await res.text();
  check("dashboard without a cookie is refused", res.status === 401, `got ${res.status}`);
  check("refusal shows a login form, not data", body.includes("Sign in"));
  check("no customer data leaks in the 401 body", !/[\w.]+@[\w.]+\.\w+/.test(body));
}

{
  const res = await login("MosesCoder", "wrong password entirely");
  check("wrong password is refused", res.status === 401, `got ${res.status}`);
  check("no session is issued on failure", !res.headers.get("set-cookie"));
}

{
  const res = await login("NotMoses", PASSWORD);
  check("wrong username is refused even with the right password", res.status === 401);
}

{
  const res = await login("MosesCoder", PASSWORD);
  check("correct credentials are accepted", res.status === 303, `got ${res.status}`);
  const cookie = res.headers.get("set-cookie") || "";
  check("session cookie is HttpOnly", /HttpOnly/i.test(cookie));
  check("session cookie is Secure", /Secure/i.test(cookie));
  check("session cookie is SameSite=Strict", /SameSite=Strict/i.test(cookie));
}

console.log("\nsessions");

const good = cookieFrom(await login("MosesCoder", PASSWORD));

{
  const res = await worker.fetch(req("/admin", { headers: { cookie: good } }), env, ctx);
  const body = await res.text();
  check("a valid session reaches the dashboard", res.status === 200, `got ${res.status}`);
  check("dashboard renders the admin heading", body.includes("Provenate"));
}

{
  // Flip one character of the signature. The payload is untouched, so this
  // only passes if the signature is actually being checked.
  const [name, value] = good.split("=");
  const [body, sig] = value.split(".");
  const tampered = `${name}=${body}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
  const res = await worker.fetch(req("/admin", { headers: { cookie: tampered } }), env, ctx);
  check("a cookie with a broken signature is refused", res.status === 401, `got ${res.status}`);
}

{
  // Re-sign nothing: swap in a payload claiming a far-future expiry, keeping
  // the original signature. This is the attack the signature exists to stop.
  const forgedBody = Buffer.from(
    JSON.stringify({ u: "MosesCoder", exp: 9_999_999_999 }),
  ).toString("base64url");
  const sig = good.split("=")[1].split(".")[1];
  const res = await worker.fetch(
    req("/admin", { headers: { cookie: `pv_admin=${forgedBody}.${sig}` } }), env, ctx,
  );
  check("a forged payload with a stale signature is refused", res.status === 401);
}

{
  const res = await worker.fetch(req("/admin", { headers: { cookie: "pv_admin=garbage" } }), env, ctx);
  check("a malformed cookie is refused, not crashed on", res.status === 401, `got ${res.status}`);
}

{
  const res = await worker.fetch(req("/admin/logout", { headers: { cookie: good } }), env, ctx);
  const cookie = res.headers.get("set-cookie") || "";
  check("logout clears the cookie", /Max-Age=0/.test(cookie), cookie);
}

console.log("\nrefusing to run unconfigured");

{
  const bare = { LICENCES, ANALYTICS };
  const res = await worker.fetch(req("/admin"), bare, ctx);
  const body = await res.text();
  check("an unconfigured admin is unavailable, not open", res.status === 503, `got ${res.status}`);
  check("it says what is missing", body.includes("ADMIN_PASSWORD_HASH"));

  const attempt = await worker.fetch(
    req("/admin/login", { method: "POST", body: form("MosesCoder", PASSWORD) }), bare, ctx,
  );
  check("no password can log in when none is configured", attempt.status === 503);
}

{
  const broken = { ...env, ADMIN_PASSWORD_HASH: "not-a-valid-hash" };
  const res = await worker.fetch(
    req("/admin/login", { method: "POST", body: form("MosesCoder", PASSWORD) }), broken, ctx,
  );
  check("a malformed stored hash refuses rather than accepts", res.status === 401, `got ${res.status}`);
}

{
  const zeroSalt = b64(new Uint8Array(16));
  const zeroDigest = b64(new Uint8Array(32));
  const weak = {
    ...env,
    ADMIN_PASSWORD_HASH: `pbkdf2$1$1$${zeroSalt}$${zeroDigest}`,
  };
  const res = await worker.fetch(
    req("/admin/login", { method: "POST", body: form("MosesCoder", PASSWORD) }), weak, ctx,
  );
  check("a hash with too little total work is rejected outright", res.status === 401);
}

{
  // The cap that broke production: no single PBKDF2 call may exceed 100,000
  // iterations on Workers. A hash demanding more would throw at login time,
  // which is a 500 rather than a refusal, so it is refused up front instead.
  const overCap = {
    ...env,
    ADMIN_PASSWORD_HASH: `pbkdf2$600000$1$${b64(new Uint8Array(16))}$${b64(new Uint8Array(32))}`,
  };
  const res = await worker.fetch(
    req("/admin/login", { method: "POST", body: form("MosesCoder", PASSWORD) }), overCap, ctx,
  );
  check("a hash above the platform's per-call iteration cap is refused, not crashed on",
    res.status === 401, `got ${res.status}`);
}

{
  // Chaining is what restores the work factor, so prove the rounds are really
  // applied: a digest made with one round must not verify against six.
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const oneRound = await (async () => {
    const key = await crypto.subtle.importKey("raw", enc.encode(PASSWORD), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, key, 256,
    );
    return new Uint8Array(bits);
  })();
  const mismatched = {
    ...env,
    ADMIN_PASSWORD_HASH: `pbkdf2$${ITERATIONS}$6$${b64(salt)}$${b64(oneRound)}`,
  };
  const res = await worker.fetch(
    req("/admin/login", { method: "POST", body: form("MosesCoder", PASSWORD) }), mismatched, ctx,
  );
  check("the round count genuinely changes the digest", res.status === 401);
}

console.log("\nrate limiting");

{
  const ip = { "cf-connecting-ip": "198.51.100.7" };
  let lastStatus = 0;
  for (let i = 0; i < 12; i++) lastStatus = (await login("MosesCoder", `guess-${i}`, ip)).status;
  check("repeated guesses are eventually rate limited", lastStatus === 429, `got ${lastStatus}`);

  const res = await login("MosesCoder", PASSWORD, ip);
  check("the lockout applies even to the correct password", res.status === 429, `got ${res.status}`);

  const other = await login("MosesCoder", PASSWORD, { "cf-connecting-ip": "203.0.113.200" });
  check("a different address is unaffected", other.status === 303, `got ${other.status}`);
}

console.log("\nanalytics beacon");

{
  rowsWritten.length = 0;
  const res = await worker.fetch(
    req("/px?p=/check", {
      headers: {
        "cf-ipcountry": "RW",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
        referer: "https://news.ycombinator.com/item?id=1",
      },
    }), env, ctx,
  );
  check("beacon returns an image", res.headers.get("content-type") === "image/gif");
  check("beacon is never cached", /no-store/.test(res.headers.get("cache-control") || ""));
  check("beacon records a row", rowsWritten.length === 1, `${rowsWritten.length} rows`);

  const [, path, refHost, country, device, visitor] = rowsWritten[0].args;
  check("path is recorded", path === "/check", path);
  check("referrer host only, not the full URL", refHost === "news.ycombinator.com", refHost);
  check("country is recorded", country === "RW", country);
  check("device is classified", device === "mobile", device);
  check("visitor is a hash, not an address", !/\d+\.\d+\.\d+\.\d+/.test(visitor));
  check("no IP address is stored anywhere in the row",
    !rowsWritten[0].args.some((a) => String(a).includes("203.0.113")));
}

{
  rowsWritten.length = 0;
  await worker.fetch(
    req("/px?p=/pricing", { headers: { referer: "https://provenate.dev/" } }), env, ctx,
  );
  check("our own pages are not counted as referrers", rowsWritten[0].args[2] === null);
}

{
  rowsWritten.length = 0;
  await worker.fetch(
    req("/px?p=/secret?token=abc123&email=a@b.com"), env, ctx,
  );
  check("query strings are stripped from the recorded path",
    !String(rowsWritten[0].args[1]).includes("token"), rowsWritten[0].args[1]);
}

{
  rowsWritten.length = 0;
  await worker.fetch(
    req("/px?p=/", { headers: { "user-agent": "Googlebot/2.1" } }), env, ctx,
  );
  check("bots are labelled so they can be excluded", rowsWritten[0].args[4] === "bot");
}

{
  // A daily-rotating salt means the same person cannot be followed across
  // days, which is what keeps this out of scope for consent requirements.
  rowsWritten.length = 0;
  const h = { "cf-connecting-ip": "203.0.113.55", "user-agent": "same-browser" };
  await worker.fetch(req("/px?p=/a", { headers: h }), env, ctx);
  await worker.fetch(req("/px?p=/b", { headers: h }), env, ctx);
  check("the same visitor hashes alike within a day",
    rowsWritten[0].args[5] === rowsWritten[1].args[5]);

  rowsWritten.length = 0;
  await worker.fetch(req("/px?p=/a", { headers: h }), env, ctx);
  await worker.fetch(req("/px?p=/a", {
    headers: { ...h, "cf-connecting-ip": "203.0.113.56" },
  }), env, ctx);
  check("different visitors hash differently",
    rowsWritten[0].args[5] !== rowsWritten[1].args[5]);
}

{
  const noDb = { ...env, ANALYTICS: undefined };
  const res = await worker.fetch(req("/px?p=/"), noDb, ctx);
  check("the beacon still serves an image with no database bound", res.status === 200);
}

{
  // This is the case that reached production: TextEncoder.encode(undefined)
  // returns an EMPTY array rather than the string "undefined", so HMAC was
  // handed a zero-length key and threw. Every page on the site requested this
  // beacon, so a 500 here was a 500 on every page load.
  rowsWritten.length = 0;
  const noSecret = { ...env, ADMIN_SESSION_SECRET: undefined };
  const res = await worker.fetch(req("/px?p=/"), noSecret, ctx);
  check("the beacon serves an image before the admin is configured", res.status === 200,
    `got ${res.status}`);
  check("it is still an image, not an error page",
    res.headers.get("content-type") === "image/gif");
  check("nothing is recorded without the salt that keeps visitors anonymous",
    rowsWritten.length === 0, `${rowsWritten.length} rows`);
}

{
  // Any storage failure at all must stay invisible to the visitor.
  rowsWritten.length = 0;
  const brokenDb = {
    ...env,
    ANALYTICS: { prepare: () => { throw new Error("D1 unavailable"); } },
  };
  const res = await worker.fetch(req("/px?p=/"), brokenDb, ctx);
  check("a database failure never reaches the visitor", res.status === 200, `got ${res.status}`);
}

console.log("\nlicence data never exposes tokens");

{
  store.set("licence:cust_1", JSON.stringify({
    email: "buyer@acme.com", tier: "single", exp: 2_000_000_000,
    orderId: "ord_1", token: "SUPER-SECRET-TOKEN-VALUE",
  }));
  store.set("trial:cust_2", JSON.stringify({
    email: "tester@example.com", issued: 1_700_000_000, exp: 2_000_000_000,
    token: "ANOTHER-SECRET-TOKEN",
  }));

  const res = await worker.fetch(req("/admin", { headers: { cookie: good } }), env, ctx);
  const body = await res.text();
  check("the dashboard shows the customer", body.includes("buyer@acme.com"));
  check("the dashboard never renders a licence token",
    !body.includes("SUPER-SECRET-TOKEN-VALUE"));

  const api = await worker.fetch(req("/admin/data.json", { headers: { cookie: good } }), env, ctx);
  const json = await api.text();
  check("the JSON export omits tokens too", !json.includes("SUPER-SECRET-TOKEN-VALUE"));
  check("the JSON export omits trial tokens too", !json.includes("ANOTHER-SECRET-TOKEN"));

  const anon = await worker.fetch(req("/admin/data.json"), env, ctx);
  check("the JSON export needs a session", anon.status === 401, `got ${anon.status}`);
}

console.log("\nreporting");

{
  store.clear();
  store.set("licence:a", JSON.stringify({ email: "a@x.de",  tier: "multi",  exp: 2e9, orderId: "o1" }));
  store.set("licence:b", JSON.stringify({ email: "b@y.io",  tier: "single", exp: 2e9, orderId: "o2" }));
  store.set("licence:c", JSON.stringify({ email: "c@z.fr",  tier: "site",   exp: 2e9, orderId: "o3" }));
  store.set("trial:t1",  JSON.stringify({ email: "a@x.de",  issued: 1, exp: 2e9 }));
  store.set("trial:t2",  JSON.stringify({ email: "new@q.com", issued: 1, exp: 2e9 }));

  const body = await (await worker.fetch(req("/admin", { headers: { cookie: good } }), env, ctx)).text();

  // 1500 + 299 + 12000. A wrong total here is a wrong decision about the
  // business, so it is pinned rather than eyeballed.
  check("booked revenue totals the tiers", body.includes("$13,799"),
    (body.match(/\$[\d,]+/) || [])[0]);
  check("conversion counts a trial that became a licence", body.includes("50%"));
  check("all three paid tiers are counted", body.includes("<b>3</b>"));
}

console.log("\nretention");

{
  rowsWritten.length = 0;
  await worker.scheduled({}, env, ctx);

  const deletes = rowsWritten.filter((r) => /^DELETE/.test(r.sql));
  check("the cron deletes old visit records", deletes.some((d) => /pageview/.test(d.sql)));
  check("the cron deletes old sign-in records", deletes.some((d) => /admin_login/.test(d.sql)));

  const pageviewCutoff = deletes.find((d) => /pageview/.test(d.sql))?.args[0];
  const days = (Math.floor(Date.now() / 1000) - pageviewCutoff) / 86400;
  // The privacy policy says 24 months. A sweep that used a different number
  // would make the published policy false.
  check("the cutoff matches the 24 months the privacy policy states",
    Math.round(days) === 730, `${Math.round(days)} days`);
}

{
  const noDb = { ...env, ANALYTICS: undefined };
  let threw = false;
  try { await worker.scheduled({}, noDb, ctx); } catch { threw = true; }
  check("the sweep is a no-op with no database bound", !threw);
}

console.log("\nheaders");

{
  const res = await worker.fetch(req("/admin", { headers: { cookie: good } }), env, ctx);
  check("admin is not indexable", /noindex/.test(res.headers.get("x-robots-tag") || ""));
  check("admin is not cacheable", /no-store/.test(res.headers.get("cache-control") || ""));
  check("admin cannot be framed", res.headers.get("x-frame-options") === "DENY");
  check("admin sends no referrer", res.headers.get("referrer-policy") === "no-referrer");
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
