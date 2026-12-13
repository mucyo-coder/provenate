# site

The public website. Static: no framework, no build step, no JavaScript.
Four pages, one stylesheet. Deploys as-is.

```
vercel.json    security headers. Vercel reads config from the PROJECT ROOT,
               which for this project is site/ — not the repo root. A copy at
               the repo root deploys but is silently ignored.
index.html     the sales page
terms.html     licence terms        <- names the trader; keep it current
refunds.html   refund policy
privacy.html   privacy policy       <- accurate to what worker/src/index.js stores
style.css      everything visual
_headers       Cloudflare Pages security headers
```

## Deploy to Vercel (free)

The domain is registered at Vercel, so this is the path with nothing to wait
for. Do **not** move the nameservers to Cloudflare: it is possible but
Vercel-registered domains are reported to stall mid-change, and you would be
waiting up to 48 hours for something you do not need.

1. Vercel → **Add New** → **Project** → import this repo.
2. Framework preset: **Other**. Build command: **leave empty**.
   Root Directory: **`site`**.
3. Deploy. You get a `*.vercel.app` URL immediately.
4. Project → **Settings** → **Domains** → add `provenate.dev`. DNS is
   automatic, the domain is already in the account.

## Email, before anything links to it

Every page points at `hello@provenate.dev`. That address has to exist or the
contact link is dead, which is a rejection reason on its own.

Receiving needs MX records. Cloudflare Email Routing is free but requires
Cloudflare nameservers, which you are not using. Use **ImprovMX** instead:
free for one domain, 25 aliases, and it works with Vercel DNS.

1. improvmx.com → add `provenate.dev` → forward to your personal inbox.
2. Add the two MX records it gives you in Vercel → **Domains** → **DNS**.
3. Add the aliases `hello@` and `licences@`.

## DMARC — publish it before anything else sends

Forwarded mail breaks SPF by design: the message reaches Gmail from
ImprovMX's servers while still claiming the original sender's From address.
On a domain with no reputation and no DMARC, Gmail's answer is the spam
folder. Publish this once, in Vercel DNS:

```
Name   _dmarc
Type   TXT
Value  v=DMARC1; p=none; rua=mailto:dmarc@provenate.dev
```

`p=none` is monitor-only — it cannot break delivery, it only asks receivers
to report. Add `dmarc@provenate.dev` as an ImprovMX alias so the daily XML
reports do not land in the inbox you actually read.

Leave it at `p=none` until Resend has been sending for a few weeks and the
reports are clean. Tightening to `quarantine` before then will bounce your
own licence emails.

## Sending (Resend) — use a subdomain, not the root

Sending is a different job from receiving, and mixing them at the root breaks
both. A domain may publish only **one** SPF record, and ImprovMX owns the
root's. So verify `send.provenate.dev` in Resend, not `provenate.dev`:

1. Resend → Domains → Add → **`send.provenate.dev`**.
2. Copy its records from the **Records** tab exactly as shown into Vercel DNS.
   Resend confirms its MX sits on the subdomain and so "will not affect your
   existing records on the root domain".
3. `wrangler secret put RESEND_API_KEY`.

The worker then sends as `Provenate <licences@send.provenate.dev>` with
`Reply-To: hello@provenate.dev`, so replies land in the ImprovMX inbox.
Override either with the `MAIL_FROM` / `MAIL_REPLY_TO` vars.

Free tier is 3,000 emails a month and 100 a day — far above what licence
delivery needs.

### Replying to humans

Resend is for machine mail only. Replies to a customer are just Gmail.

Out of the box your reply goes out from your personal Gmail address, which is
worth fixing before a buyer emails you. When you want that: add
`provenate.dev` as a second Resend domain, merge the two SPF includes into one
root record, and set up Gmail → Settings → Accounts → **Send mail as**. Ten
minutes, and nothing depends on it until a human writes to you.

## The licence worker

`worker/` is a Cloudflare Worker and stays on Cloudflare — it needs no DNS
here. It runs at `<name>.workers.dev`, which is all the Creem webhook and the
CLI need. A custom domain for it would require the zone on Cloudflare, so
leave that until after launch.

## Local preview

```sh
cd site && python3 -m http.server 8787
```

## Before the payment provider sees it

- [ ] Email forwarding live, so `hello@provenate.dev` actually receives
- [ ] The GitHub link in the footer resolves — it 404s while the repo is private
