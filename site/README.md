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

## Deploy to Cloudflare Pages (free)

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** →
   **Connect to Git** → pick this repo.
2. Build command: **leave empty**. Build output directory: **`site`**.
3. Deploy. You get a `*.pages.dev` URL immediately.
4. **Custom domains** → add `provenate.dev` and `www.provenate.dev`.
   DNS is automatic if the domain is already on Cloudflare.

## Email, before anything links to it

Every page points at `hello@provenate.dev`. That address has to exist or the
contact link is dead, which is a rejection reason on its own.

Cloudflare dashboard → your domain → **Email** → **Email Routing** → enable,
then add two routes forwarding to your personal inbox:

- `hello@provenate.dev`
- `licences@provenate.dev`

Free, and it covers receiving. For *sending* licence keys, Resend needs the
same domain verified with SPF and DKIM records.

## Local preview

```sh
cd site && python3 -m http.server 8787
```

## Before the payment provider sees it

- [ ] Fill `[LEGAL NAME]`, `[ADDRESS]` and `[JURISDICTION]` in `terms.html`,
      then delete the yellow box
- [ ] Email routing live, so `hello@provenate.dev` actually receives
- [ ] The GitHub link in the footer resolves — it 404s while the repo is private
