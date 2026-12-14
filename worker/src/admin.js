/* Admin panel: who holds a licence, what was sold, and who is visiting.
 *
 * Served by the Worker rather than as a static page on Vercel, so that an
 * unauthenticated request gets a 401 instead of an HTML shell that then asks
 * for data. Nothing about the admin is reachable without the password.
 *
 * What this deliberately does NOT report
 * --------------------------------------
 * There is no "who is using the engine right now". Licences validate offline
 * against a compiled-in key and the engine never calls home — that is the
 * property that lets an air-gapped or regulated buyer use it at all, and it is
 * a large part of what the top tier is sold on. Adding usage telemetry would
 * trade a selling point for a chart. What can be known honestly is what this
 * Worker already sees: trials issued, orders paid, licences minted, mail
 * delivered or not.
 */

import * as page from './admin-view.js';

const SESSION_COOKIE = 'pv_admin';
const SESSION_HOURS = 12;

/* Login attempts allowed per IP per window. Generous enough to survive a
 * mistyped password, tight enough that guessing is hopeless. */
const LOGIN_LIMIT = 8;
const LOGIN_WINDOW_S = 900;

/* Matches the retention stated in the privacy policy. Changing one without the
 * other makes the policy false. */
const RETENTION_DAYS = 730;

const enc = new TextEncoder();

// --------------------------------------------------------------- primitives

const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64e = (u8) => btoa(String.fromCharCode(...u8));
const b64url = (u8) => b64e(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urld = (s) =>
  b64d(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));

/** Compare without leaking, through timing, how much of the value matched. */
function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

/* Workers refuses more than 100,000 PBKDF2 iterations in a single call, which
 * is below the 600,000 OWASP asks for. The work factor is restored by feeding
 * each pass's output in as the next pass's input: six chained passes of
 * 100,000 cost an attacker the same 600,000 as one uncapped call would.
 *
 * The stored format carries both numbers, so a hash made under one setting
 * still verifies after the setting changes:
 *   pbkdf2$<iterations>$<rounds>$<salt b64>$<digest b64>
 */
const MIN_TOTAL_ITERATIONS = 100_000;

/* Workers throws NotSupportedError above this, and a throw inside the login
 * handler is a 500 rather than a refusal. Checked before the call so a hash
 * stored with a larger value is rejected cleanly instead of breaking login. */
const MAX_ITERATIONS_PER_CALL = 100_000;

async function deriveChained(passwordBytes, salt, iterations, rounds) {
  let input = passwordBytes;
  for (let i = 0; i < rounds; i++) {
    const key = await crypto.subtle.importKey(
      'raw', input, 'PBKDF2', false, ['deriveBits'],
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256,
    );
    input = new Uint8Array(bits);
  }
  return input;
}

async function checkPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 5 || parts[0] !== 'pbkdf2') return false;

  const iterations = Number(parts[1]);
  const rounds = Number(parts[2]);
  if (!Number.isInteger(iterations) || !Number.isInteger(rounds)) return false;
  if (iterations < 1 || rounds < 1 || rounds > 20) return false;
  if (iterations > MAX_ITERATIONS_PER_CALL) return false;
  // Refuse a hash that was made too cheaply to be worth checking.
  if (iterations * rounds < MIN_TOTAL_ITERATIONS) return false;

  const digest = await deriveChained(
    enc.encode(password), b64d(parts[3]), iterations, rounds,
  );
  return equalBytes(digest, b64d(parts[4]));
}

// ----------------------------------------------------------------- sessions

async function issueSession(env, user) {
  const body = b64url(enc.encode(JSON.stringify({
    u: user, exp: Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600,
  })));
  return `${body}.${b64url(await hmac(env.ADMIN_SESSION_SECRET, body))}`;
}

async function readSession(env, request) {
  const raw = (request.headers.get('cookie') || '')
    .split(/;\s*/)
    .find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!raw) return null;

  const [body, sig] = raw.slice(SESSION_COOKIE.length + 1).split('.');
  if (!body || !sig) return null;

  // Signature first: never parse a payload that has not been authenticated.
  const expected = await hmac(env.ADMIN_SESSION_SECRET, body);
  if (!equalBytes(b64urld(sig), expected)) return null;

  try {
    const claims = JSON.parse(new TextDecoder().decode(b64urld(body)));
    if (claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

function sessionCookie(value, maxAge) {
  // HttpOnly: unreadable by script, so an XSS anywhere on the domain cannot
  // steal it. SameSite=Strict: not sent on cross-site requests, so no CSRF.
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

// ---------------------------------------------------------------- analytics

/** Daily-rotating salt: counts uniques within a day, cannot link across days. */
async function visitorHash(env, request) {
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get('cf-connecting-ip') || '';
  const ua = request.headers.get('user-agent') || '';
  const h = await hmac(env.ADMIN_SESSION_SECRET, `${day}|${ip}|${ua}`);
  return b64url(h).slice(0, 22);
}

function deviceClass(ua = '') {
  const s = ua.toLowerCase();
  if (/bot|crawler|spider|curl|wget|headless|lighthouse|preview/.test(s)) return 'bot';
  if (/ipad|tablet|playbook|silk/.test(s)) return 'tablet';
  if (/mobi|android|iphone|ipod/.test(s)) return 'mobile';
  return 'desktop';
}

/** 1x1 transparent GIF, so the beacon needs no JavaScript and no cookie. */
const PIXEL = Uint8Array.from(
  atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
  (c) => c.charCodeAt(0),
);

export async function handlePixel(request, env, ctx) {
  const headers = {
    'content-type': 'image/gif',
    'cache-control': 'no-store, no-cache, must-revalidate',
    'content-length': String(PIXEL.length),
  };

  // Counting a visit must never be able to break the page being visited. Any
  // failure below is swallowed and the pixel is served regardless.
  try {
    await recordVisit(request, env, ctx);
  } catch (err) {
    console.error('visit not recorded:', err?.message || err);
  }

  return new Response(PIXEL, { headers });
}

async function recordVisit(request, env, ctx) {
  // Without the salt there is no way to identify a repeat visit without
  // storing something that identifies the person, so nothing is recorded at
  // all. Views are not counted either, rather than filling the table with rows
  // whose unique-visitor column is meaningless.
  if (!env.ADMIN_SESSION_SECRET) {
    console.warn('ADMIN_SESSION_SECRET is not set; visits are not being counted');
    return;
  }

  if (env.ANALYTICS) {
    const url = new URL(request.url);
    // Path only, capped. Query strings carry tokens and email addresses.
    const path = (url.searchParams.get('p') || '/').split('?')[0].slice(0, 200);

    let refHost = null;
    const ref = url.searchParams.get('r') || request.headers.get('referer') || '';
    try {
      const h = new URL(ref).hostname;
      // Our own pages are not referrers worth counting.
      if (h && !/(^|\.)provenate\.dev$/.test(h)) refHost = h.slice(0, 120);
    } catch { /* no referrer, or not a URL: leave null */ }

    const ua = request.headers.get('user-agent') || '';
    const write = env.ANALYTICS.prepare(
      'INSERT INTO pageview (ts, path, ref_host, country, device, visitor) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(
      Math.floor(Date.now() / 1000),
      path,
      refHost,
      request.headers.get('cf-ipcountry') || null,
      deviceClass(ua),
      await visitorHash(env, request),
    ).run();

    // Never make the visitor wait on our bookkeeping, and never fail their
    // page because the database hiccupped.
    if (ctx?.waitUntil) ctx.waitUntil(write.catch(() => {}));
    else await write.catch(() => {});
  }
}

/* The privacy policy promises visit records are deleted after 24 months. This
 * is that promise in code; without it the policy would be a claim we do not
 * keep, which for a compliance product is the one unrecoverable mistake.
 * Driven by the Worker's cron trigger, see wrangler.toml. */
export async function pruneAnalytics(env) {
  if (!env.ANALYTICS) return { deleted: 0 };
  const cutoff = Math.floor(Date.now() / 1000) - RETENTION_DAYS * 86400;
  const r = await env.ANALYTICS.prepare('DELETE FROM pageview WHERE ts < ?')
    .bind(cutoff).run();
  // Sign-in attempts are security records, not analytics, and are kept for a
  // much shorter window since their only use is spotting an attack in progress.
  await env.ANALYTICS.prepare('DELETE FROM admin_login WHERE ts < ?')
    .bind(Math.floor(Date.now() / 1000) - 90 * 86400).run();
  return { deleted: r.meta?.changes ?? 0 };
}

// ------------------------------------------------------------------ reports

async function licenceReport(env) {
  const out = { trials: [], licences: [], orders: [], undelivered: [] };
  if (!env.LICENCES) return out;

  const read = async (prefix, into, map) => {
    let cursor;
    do {
      const page = await env.LICENCES.list({ prefix, cursor, limit: 1000 });
      for (const k of page.keys) {
        const v = await env.LICENCES.get(k.name, 'json');
        if (v) into.push(map(k.name, v));
      }
      cursor = page.list_complete ? null : page.cursor;
    } while (cursor);
  };

  // The token is a bearer credential. It is never sent to the browser: the
  // dashboard only needs to know a licence exists, not how to use it.
  await read('trial:', out.trials, (name, v) => ({
    sub: name.slice(6), email: v.email, issued: v.issued, exp: v.exp,
  }));
  await read('licence:', out.licences, (name, v) => ({
    sub: name.slice(8), email: v.email, tier: v.tier, exp: v.exp, orderId: v.orderId,
  }));
  await read('order:', out.orders, (name, v) => ({
    orderId: name.slice(6), email: v.email, tier: v.tier,
    issued: v.issued, delivered: v.delivered !== false,
  }));

  out.orders.sort((a, b) => (b.issued || 0) - (a.issued || 0));
  out.trials.sort((a, b) => (b.issued || 0) - (a.issued || 0));
  out.undelivered = out.orders.filter((o) => !o.delivered);
  return out;
}

async function trafficReport(env, days) {
  if (!env.ANALYTICS) return null;
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  // Bots are recorded but excluded from every total: a dashboard that counts
  // crawlers as visitors tells you nothing you can act on.
  const human = "device != 'bot'";

  const q = (sql, ...binds) => env.ANALYTICS.prepare(sql).bind(...binds).all();

  const [totals, byDay, topPaths, topRefs, countries, devices] = await Promise.all([
    q(`SELECT COUNT(*) views, COUNT(DISTINCT visitor) visitors,
              SUM(device = 'bot') bots
         FROM pageview WHERE ts >= ?`, since),
    q(`SELECT date(ts, 'unixepoch') day, COUNT(*) views,
              COUNT(DISTINCT visitor) visitors
         FROM pageview WHERE ts >= ? AND ${human}
        GROUP BY day ORDER BY day`, since),
    q(`SELECT path, COUNT(*) views, COUNT(DISTINCT visitor) visitors
         FROM pageview WHERE ts >= ? AND ${human}
        GROUP BY path ORDER BY views DESC LIMIT 25`, since),
    q(`SELECT ref_host, COUNT(*) views FROM pageview
        WHERE ts >= ? AND ${human} AND ref_host IS NOT NULL
        GROUP BY ref_host ORDER BY views DESC LIMIT 15`, since),
    q(`SELECT country, COUNT(*) views, COUNT(DISTINCT visitor) visitors
         FROM pageview WHERE ts >= ? AND ${human} AND country IS NOT NULL
        GROUP BY country ORDER BY views DESC LIMIT 15`, since),
    q(`SELECT device, COUNT(*) views FROM pageview
        WHERE ts >= ? AND ${human} GROUP BY device ORDER BY views DESC`, since),
  ]);

  return {
    totals: totals.results[0] || { views: 0, visitors: 0, bots: 0 },
    byDay: byDay.results,
    topPaths: topPaths.results,
    topRefs: topRefs.results,
    countries: countries.results,
    devices: devices.results,
  };
}

async function loginHistory(env) {
  if (!env.ANALYTICS) return [];
  const since = Math.floor(Date.now() / 1000) - 30 * 86400;
  const r = await env.ANALYTICS.prepare(
    `SELECT ts, ok, country, reason FROM admin_login
      WHERE ts >= ? ORDER BY ts DESC LIMIT 20`,
  ).bind(since).all();
  return r.results;
}

// ------------------------------------------------------------------- routes

async function rateLimited(env, request) {
  if (!env.LICENCES) return false;
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const key = `loginfail:${ip}`;
  const n = Number((await env.LICENCES.get(key)) || 0);
  return n >= LOGIN_LIMIT;
}

async function noteLoginFailure(env, request) {
  if (!env.LICENCES) return;
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const key = `loginfail:${ip}`;
  const n = Number((await env.LICENCES.get(key)) || 0) + 1;
  await env.LICENCES.put(key, String(n), { expirationTtl: LOGIN_WINDOW_S });
}

async function logLogin(env, request, ok, reason) {
  if (!env.ANALYTICS) return;
  await env.ANALYTICS.prepare(
    'INSERT INTO admin_login (ts, ok, country, reason) VALUES (?, ?, ?, ?)',
  ).bind(
    Math.floor(Date.now() / 1000), ok ? 1 : 0,
    request.headers.get('cf-ipcountry') || null, reason || null,
  ).run().catch(() => {});
}

function configured(env) {
  return Boolean(env.ADMIN_USER && env.ADMIN_PASSWORD_HASH && env.ADMIN_SESSION_SECRET);
}

export async function handleAdmin(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/admin\/?/, '');

  if (!configured(env)) {
    return html(page.notConfigured(), 503);
  }

  // ---- login -------------------------------------------------------------
  if (path === 'login' && request.method === 'POST') {
    if (await rateLimited(env, request)) {
      await logLogin(env, request, false, 'rate limited');
      return html(page.login('Too many attempts. Wait 15 minutes.'), 429);
    }

    const form = await request.formData();
    const user = String(form.get('user') || '');
    const pass = String(form.get('password') || '');

    // Always run the hash, even when the username is wrong, so that a wrong
    // username and a wrong password take the same time to reject.
    const passOk = await checkPassword(pass, env.ADMIN_PASSWORD_HASH);
    const userOk = equalBytes(enc.encode(user), enc.encode(env.ADMIN_USER));

    if (!userOk || !passOk) {
      await noteLoginFailure(env, request);
      await logLogin(env, request, false, 'bad credentials');
      return html(page.login('Wrong username or password.'), 401);
    }

    await logLogin(env, request, true, null);
    return new Response(null, {
      status: 303,
      headers: {
        location: '/admin',
        'set-cookie': sessionCookie(await issueSession(env, user), SESSION_HOURS * 3600),
      },
    });
  }

  if (path === 'logout') {
    return new Response(null, {
      status: 303,
      headers: { location: '/admin', 'set-cookie': sessionCookie('', 0) },
    });
  }

  // ---- everything below needs a session ----------------------------------
  const session = await readSession(env, request);
  if (!session) return html(page.login(null), 401);

  const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));

  if (path === 'data.json') {
    const [licences, traffic] = await Promise.all([
      licenceReport(env), trafficReport(env, days),
    ]);
    return new Response(JSON.stringify({ licences, traffic, days }, null, 2), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  const [licences, traffic, logins] = await Promise.all([
    licenceReport(env), trafficReport(env, days), loginHistory(env),
  ]);
  return html(page.dashboard({ licences, traffic, logins, days, user: session.u }));
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // The admin must never be cached by a proxy or left in a back-button
      // cache after logout.
      'cache-control': 'no-store, no-cache, must-revalidate, private',
      'x-robots-tag': 'noindex, nofollow, noarchive',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
