/* HTML for the admin panel.
 *
 * Kept apart from admin.js so the authentication logic is readable on its own:
 * the part that decides who gets in should not be buried in markup.
 *
 * Every value that reaches a template goes through esc(). Email addresses and
 * referrer hostnames are supplied by other people and are data, never markup.
 */

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const CSS = `
:root{--bg:#faf8f4;--surface:#fff;--ink:#16191d;--soft:#555d66;--faint:#8b9298;
--line:#e4e0d8;--accent:#15594a;--amber:#9a4f14;--red:#9c2b2b;
--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);
font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent)}
.wrap{max-width:72rem;margin:0 auto;padding:0 1.5rem}
header{border-bottom:1px solid var(--line);background:var(--surface)}
header .wrap{display:flex;align-items:center;justify-content:space-between;
gap:1rem;flex-wrap:wrap;padding-top:1rem;padding-bottom:1rem}
h1{font-size:1.125rem;margin:0;letter-spacing:-.01em}
h1 span{color:var(--faint);font-weight:400}
h2{font-size:.8125rem;text-transform:uppercase;letter-spacing:.07em;
color:var(--faint);margin:2.25rem 0 .75rem}
nav{display:flex;gap:.75rem;align-items:center;font-size:.875rem}
nav .on{font-weight:600;color:var(--ink);text-decoration:none}
main{padding:1.5rem 0 4rem}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:.75rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:.9rem 1rem}
.card b{display:block;font-size:1.75rem;font-weight:700;letter-spacing:-.02em;line-height:1.1}
.card span{display:block;font-size:.8125rem;color:var(--soft);margin-top:.15rem}
.card.warn{border-color:#e5c3c3;background:#fbeeee}
.card.warn b{color:var(--red)}
table{width:100%;border-collapse:collapse;background:var(--surface);
border:1px solid var(--line);border-radius:6px;overflow:hidden;font-size:.875rem}
th{text-align:left;font-weight:600;color:var(--soft);font-size:.75rem;
text-transform:uppercase;letter-spacing:.05em;padding:.55rem .75rem;
border-bottom:1px solid var(--line);background:#fcfbf8}
td{padding:.5rem .75rem;border-bottom:1px solid #efece5;vertical-align:top}
tr:last-child td{border-bottom:0}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
code{font-family:var(--mono);font-size:.8125rem}
.muted{color:var(--faint)}
.bar{display:block;height:4px;background:var(--accent);border-radius:2px;min-width:2px;opacity:.75}
.empty{background:var(--surface);border:1px dashed var(--line);border-radius:6px;
padding:1.5rem;color:var(--soft);font-size:.9375rem}
.two{display:grid;grid-template-columns:1fr 1fr;gap:1.5rem;align-items:start}
@media(max-width:760px){.two{grid-template-columns:1fr}}
.tag{font-size:.6875rem;font-weight:600;padding:.1rem .4rem;border-radius:3px;
text-transform:uppercase;letter-spacing:.04em}
.t-trial{background:#f1efe9;color:var(--soft)}
.t-paid{background:#eef6f2;color:var(--accent)}
.t-bad{background:#fbeeee;color:var(--red)}
.login{max-width:21rem;margin:12vh auto;padding:0 1.5rem}
.login form{background:var(--surface);border:1px solid var(--line);
border-radius:8px;padding:1.5rem}
.login label{display:block;font-size:.8125rem;color:var(--soft);margin:0 0 .25rem}
.login input{width:100%;padding:.5rem .6rem;font-size:1rem;margin-bottom:.9rem;
border:1px solid var(--line);border-radius:4px;background:var(--bg);color:var(--ink)}
.login input:focus{outline:2px solid var(--accent);outline-offset:1px}
.login button{width:100%;padding:.55rem;font-size:.9375rem;font-weight:600;
background:var(--accent);color:#fff;border:0;border-radius:4px;cursor:pointer}
.err{background:#fbeeee;border:1px solid #e5c3c3;color:var(--red);
border-radius:4px;padding:.5rem .7rem;font-size:.875rem;margin-bottom:.9rem}
.note{font-size:.8125rem;color:var(--faint);margin-top:1rem;line-height:1.5}
`;

/* Annual list price per tier, in US dollars. Used only to total up what has
 * been sold: the merchant of record is the authority on what was actually
 * collected, after its fee and after tax. Keep in step with site/index.html
 * and docs/pricing.md. */
const TIER_PRICE = { single: 299, multi: 1500, site: 12000 };

const money = (n) =>
  '$' + Math.round(n).toLocaleString('en-US');

const shell = (title, body) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body>${body}</body></html>`;

const when = (ts) =>
  ts ? new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16) : '—';

const ago = (ts) => {
  if (!ts) return '';
  const d = Math.floor(Date.now() / 1000) - ts;
  if (d < 3600) return `${Math.max(1, Math.floor(d / 60))}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
};

/* An expiry in the past is the difference between a customer and a former
 * customer, which is the single most actionable fact on the page. */
const expiry = (exp) => {
  if (!exp) return '<span class="muted">—</span>';
  const left = Math.floor((exp - Date.now() / 1000) / 86400);
  if (left < 0) return `<span class="tag t-bad">expired</span> ${esc(when(exp))}`;
  if (left <= 14) return `<span class="tag t-bad">${left}d left</span> ${esc(when(exp))}`;
  return `${esc(when(exp))} <span class="muted">(${left}d)</span>`;
};

const table = (headers, rows, emptyMessage) => {
  if (!rows.length) return `<p class="empty">${esc(emptyMessage)}</p>`;
  const head = headers
    .map((h) => `<th${h.num ? ' class="num"' : ''}>${esc(h.label ?? h)}</th>`)
    .join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
};

/** Width relative to the largest row, so a list of counts reads at a glance. */
const bar = (n, max) =>
  `<span class="bar" style="width:${max > 0 ? Math.round((n / max) * 100) : 0}%"></span>`;

// ------------------------------------------------------------------- pages

export function login(error) {
  return shell('Sign in — Provenate admin', `
<div class="login">
  <form method="POST" action="/admin/login">
    <h1 style="margin:0 0 1.1rem">Provenate <span>admin</span></h1>
    ${error ? `<p class="err">${esc(error)}</p>` : ''}
    <label for="u">Username</label>
    <input id="u" name="user" autocomplete="username" autofocus required>
    <label for="p">Password</label>
    <input id="p" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Sign in</button>
  </form>
  <p class="note">Sessions last 12 hours. Failed attempts are rate limited and
    logged with the country they came from.</p>
</div>`);
}

export function notConfigured() {
  return shell('Admin not configured — Provenate', `
<div class="login">
  <form onsubmit="return false">
    <h1 style="margin:0 0 1rem">Admin not configured</h1>
    <p class="err">Three secrets are missing on this Worker.</p>
    <p class="note">Set them, then reload:</p>
    <p class="note"><code>node worker/scripts/hash-password.mjs</code></p>
    <p class="note"><code>npx wrangler secret put ADMIN_USER</code><br>
      <code>npx wrangler secret put ADMIN_PASSWORD_HASH</code><br>
      <code>npx wrangler secret put ADMIN_SESSION_SECRET</code></p>
    <p class="note">Until all three are set the admin refuses every request,
      rather than falling back to a default password.</p>
  </form>
</div>`);
}

export function dashboard({ licences, traffic, logins, days, user }) {
  const paid = licences.licences.filter((l) => l.tier && l.tier !== 'trial');
  const activeTrials = licences.trials.filter((t) => (t.exp || 0) > Date.now() / 1000);
  const t = traffic?.totals;

  // Annualised value of what has been sold. Not takings: Creem's fee and tax
  // come out of this, and a refunded order still appears until it is removed.
  const booked = paid.reduce((sum, l) => sum + (TIER_PRICE[l.tier] || 0), 0);
  const converted = licences.trials.filter((t2) =>
    paid.some((l) => l.email === t2.email)).length;
  const conversion = licences.trials.length
    ? Math.round((converted / licences.trials.length) * 100) : 0;

  const cards = [
    ['Booked', money(booked), 'list price, before fees and tax'],
    ['Paid licences', paid.length, ''],
    ['Trials', licences.trials.length, `${activeTrials.length} still active`],
    ['Trial to paid', `${conversion}%`, `${converted} of ${licences.trials.length}`],
    traffic
      ? ['Visitors', t.visitors ?? 0, `${t.views ?? 0} views · ${days}d`]
      : null,
    traffic ? ['Bot hits', t.bots ?? 0, `excluded from totals`] : null,
    licences.undelivered.length
      ? ['Undelivered', licences.undelivered.length, 'paid but no email', true]
      : null,
  ].filter(Boolean);

  const maxPath = Math.max(1, ...(traffic?.topPaths ?? []).map((p) => p.views));
  const maxRef = Math.max(1, ...(traffic?.topRefs ?? []).map((r) => r.views));
  const maxCountry = Math.max(1, ...(traffic?.countries ?? []).map((c) => c.views));
  const maxDay = Math.max(1, ...(traffic?.byDay ?? []).map((d) => d.views));

  const range = (n, label) =>
    `<a href="/admin?days=${n}"${days === n ? ' class="on"' : ''}>${esc(label)}</a>`;

  return shell('Provenate admin', `
<header><div class="wrap">
  <h1>Provenate <span>admin</span></h1>
  <nav>
    ${range(7, '7 days')} ${range(30, '30 days')} ${range(90, '90 days')}
    <a href="/admin/data.json?days=${days}">JSON</a>
    <span class="muted">${esc(user)}</span>
    <a href="/admin/logout">Sign out</a>
  </nav>
</div></header>

<main><div class="wrap">

  <div class="cards">
    ${cards.map(([label, value, sub, warn]) => `
      <div class="card${warn ? ' warn' : ''}">
        <b>${esc(value)}</b><span>${esc(label)}${sub ? ` · ${esc(sub)}` : ''}</span>
      </div>`).join('')}
  </div>

  ${licences.undelivered.length ? `
    <h2>Paid, but the licence email did not arrive</h2>
    ${table(['Order', 'Email', 'Tier', 'When'], licences.undelivered.map((o) => `
      <tr><td><code>${esc(o.orderId)}</code></td><td>${esc(o.email)}</td>
        <td>${esc(o.tier)}</td><td>${esc(when(o.issued))}</td></tr>`),
      '')}
    <p class="note">These customers paid and have nothing. Re-send from the
      stored token before they ask for a refund.</p>
  ` : ''}

  <h2>Licences</h2>
  ${table(
    ['Email', 'Tier', 'Expires', 'Order'],
    licences.licences.map((l) => `
      <tr><td>${esc(l.email)}</td>
        <td><span class="tag ${l.tier === 'trial' ? 't-trial' : 't-paid'}">${esc(l.tier)}</span></td>
        <td>${expiry(l.exp)}</td>
        <td><code class="muted">${esc(l.orderId || '—')}</code></td></tr>`),
    'No paid licences yet. They appear here the moment a Creem webhook is accepted.',
  )}

  <h2>Trials</h2>
  ${table(
    ['Email', 'Started', 'Expires'],
    licences.trials.slice(0, 50).map((t2) => `
      <tr><td>${esc(t2.email)}</td>
        <td>${esc(when(t2.issued))} <span class="muted">${esc(ago(t2.issued))}</span></td>
        <td>${expiry(t2.exp)}</td></tr>`),
    'No trials yet.',
  )}

  ${traffic ? `
    <h2>Traffic · last ${esc(days)} days</h2>
    ${table(
      ['Day', { label: 'Visitors', num: true }, { label: 'Views', num: true }, ''],
      traffic.byDay.map((d) => `
        <tr><td><code>${esc(d.day)}</code></td>
          <td class="num">${esc(d.visitors)}</td>
          <td class="num">${esc(d.views)}</td>
          <td style="width:40%">${bar(d.views, maxDay)}</td></tr>`),
      'No visits recorded yet. The beacon reports once the site is redeployed.',
    )}

    <div class="two">
      <div>
        <h2>Pages</h2>
        ${table(
          ['Path', { label: 'Visitors', num: true }, ''],
          traffic.topPaths.map((p) => `
            <tr><td><code>${esc(p.path)}</code></td>
              <td class="num">${esc(p.visitors)}</td>
              <td style="width:35%">${bar(p.views, maxPath)}</td></tr>`),
          'Nothing yet.',
        )}
      </div>
      <div>
        <h2>Where they came from</h2>
        ${table(
          ['Referrer', { label: 'Views', num: true }, ''],
          traffic.topRefs.map((r) => `
            <tr><td>${esc(r.ref_host)}</td>
              <td class="num">${esc(r.views)}</td>
              <td style="width:35%">${bar(r.views, maxRef)}</td></tr>`),
          'No external referrers yet — every visit so far was typed in or came from a link with no referrer.',
        )}

        <h2>Countries</h2>
        ${table(
          ['Country', { label: 'Visitors', num: true }, ''],
          traffic.countries.map((c) => `
            <tr><td><code>${esc(c.country)}</code></td>
              <td class="num">${esc(c.visitors)}</td>
              <td style="width:35%">${bar(c.views, maxCountry)}</td></tr>`),
          'Nothing yet.',
        )}

        <h2>Devices</h2>
        ${table(
          ['Device', { label: 'Views', num: true }],
          traffic.devices.map((d) => `
            <tr><td>${esc(d.device)}</td><td class="num">${esc(d.views)}</td></tr>`),
          'Nothing yet.',
        )}
      </div>
    </div>
  ` : `
    <h2>Traffic</h2>
    <p class="empty">No analytics database is bound to this Worker. Create one
      with <code>wrangler d1 create provenate-analytics</code>, apply
      <code>worker/schema.sql</code>, and add the binding to
      <code>wrangler.toml</code>.</p>
  `}

  ${logins?.length ? `
    <h2>Recent sign-in attempts</h2>
    ${table(['When', 'Result', 'From'], logins.map((l) => `
      <tr><td>${esc(when(l.ts))} <span class="muted">${esc(ago(l.ts))}</span></td>
        <td>${l.ok
          ? '<span class="tag t-paid">ok</span>'
          : `<span class="tag t-bad">failed</span> <span class="muted">${esc(l.reason || '')}</span>`}</td>
        <td><code>${esc(l.country || '—')}</code></td></tr>`), '')}
  ` : ''}

  <p class="note">Licence tokens are never shown here. The dashboard needs to
    know a licence exists, not how to use it.<br>
    There is no "currently in use" figure: the engine validates offline and
    never calls home, which is what lets regulated and air-gapped customers buy
    it. Reporting usage would mean giving that up.</p>

</div></main>`);
}
