# site

The public website. Static: no framework, no build step, no JavaScript.
Four pages, one stylesheet. Deploys as-is.

```
index.html     the sales page
terms.html     licence terms        <- has a [LEGAL NAME] placeholder to fill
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
   Output directory: **`site`**.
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

Sending is separate. Resend needs the same domain verified with SPF and DKIM
TXT records, also added in Vercel DNS. ImprovMX's free plan does not send.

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

- [ ] Fill `[LEGAL NAME]`, `[ADDRESS]` and `[JURISDICTION]` in `terms.html`,
      then delete the yellow box
- [ ] Email forwarding live, so `hello@provenate.dev` actually receives
- [ ] The GitHub link in the footer resolves — it 404s while the repo is private
