# Go-live

Ordered by dependency, not by effort. Each stage names who does it.
`RELEASE.md` is the mechanical checklist; this is the sequence it sits inside.

The rule that sets the order: **you get one moment of attention.** If the money
rail is not already tested when it arrives, that moment is spent.

---

## Stage 0 — Buy the domain — DONE 13 Dec 2026

- [x] Domain bought
- [ ] Nameservers on Cloudflare

## Stage 0b — Put the site up (built; you deploy)

`site/` is built and committed. Four pages, static, no build step. Deploy
instructions and the email-routing step are in `site/README.md`.

Creem will not review an application without a live site carrying visible
pricing, licence terms, a refund policy, a privacy policy and a working
contact address. All five exist. Two things are still yours:

- [ ] Fill `[LEGAL NAME]`, `[ADDRESS]`, `[JURISDICTION]` in `site/terms.html`
      and delete the yellow banner
- [ ] Email forwarding so `hello@provenate.dev` receives (see `site/README.md`)
- [ ] Deploy the `site/` directory (Vercel — the domain is already there)
- [ ] Add the custom domain

## Stage 1 — Money rail (you, weeks of waiting, start now)

Verified against Creem's own docs on 13 Dec 2026:

- **Rwanda is a supported merchant country.** It appears in the list of 143
  with no restriction marker. No US or EU entity is needed.
- **Minimum payout is $50**, not any amount. Payouts run twice a month, on the
  1st and the 15th, and payments are held 7–12 days for risk assessment first.
  Payout fee is $7 or 1%, whichever is greater.
- **Payout goes to a bank account**, or to USDC on Polygon (2%). Wise is *not*
  listed as a payout method. Creem's bank-transfer partner restrictions link to
  Wise's own country list, which suggests Wise is the rail underneath, but the
  docs never say a seller may nominate a Wise account. Ask support before
  assuming it.
- Creem is Armitage Labs OÜ, Estonia. They are the seller of record, so they
  calculate and remit EU VAT and US sales tax, not you.

Make the repo public (Stage 4) *before* submitting to Creem — the site's
footer links to GitHub, and a reviewer who clicks a 404 is a reviewer who
declines.

- [ ] Register an Individual Enterprise at **org.rdb.rw** — free, same day.
      Gives you a business name, a registered address that is not your home,
      and a TIN. Needed for Creem's KYC and for any enterprise buyer's vendor
      onboarding.
- [ ] Ask Creem support two questions *before* applying: can payouts go to a
      Wise USD/EUR account, and does a tool that marks and verifies images
      (generating nothing) fall outside the Generative AI restriction. Their
      docs scope that restriction to products that generate or edit images and
      video, so it should not apply, but get it in writing.
- [ ] Bank account that can receive USD or EUR. USDC on Polygon is the
      documented fallback where bank setup is hard.
- [ ] Creem: apply. Verification is KYC/KYB and typically 1–2 working days,
      but the account review is the strictest in the category.
- [ ] Creem: create the products, copy the ids into `PRODUCT_TIERS`
      in `worker/src/index.js` — the placeholders are `prod_single` etc.
- [ ] **Push about $60 through Creem to money landed in your bank.** Not $5:
      you cannot withdraw below $50. Budget three weeks for the full cycle —
      risk hold, then the next 1st or 15th. This is the gate on launching.
- [ ] Resend: verify the domain (SPF + DKIM). An unverified sender means
      licence keys arrive in spam, and a buyer who cannot find their key
      asks for a refund.

## Stage 2 — Split the repo (before public)

One repo currently holds the free verifier and the paid engine. Public as-is
means a stranger can `cargo build` the product.

- [ ] Public `provenate`: core, license, verify, the free `provenate` binary
- [ ] Private `provenate-engine`: the engine, `embed()`, `provenate-mark`
- [ ] Private repo depends on the public crates from crates.io

## Stage 3 — Production keys (before any binary ships)

From `RELEASE.md`. Irreversible once a binary is published: the compiled-in
public key is what every customer's licence validates against, so changing it
later invalidates every licence sold.

- [ ] Generate the production Ed25519 keypair
- [ ] Public half into `VENDOR_PUBKEY_B64`
- [ ] `VENDOR_PUBKEY_IS_PLACEHOLDER = false`
- [ ] `wrangler secret put SIGNING_KEY_PKCS8`, then delete the local copy
- [ ] `rm -rf .dev-keys/`
- [ ] Deploy the worker; `POST /trial` with your own address; confirm the
      emailed token validates in a release build with `PROVENATE_DEV` unset

## Stage 4 — Make it public

- [ ] History is clean: one commit, no key material, `.dev-keys` never tracked
- [ ] GitHub → Settings → General → bottom → Change visibility → Public
- [ ] Description, topics (`c2pa`, `eu-ai-act`, `watermarking`, `provenance`)
- [ ] Docs to GitHub Pages on the domain; confirm `llms.txt` is served

## Stage 5 — Distribution

Three channels, ranked by how much intent the person already has.

- [ ] `git tag v0.1.0 && git push --tags` — CI builds the binaries
- [ ] npm + PyPI wrappers → `npx provenate verify x.png` with zero install
- [ ] **GitHub Action → Marketplace.** Highest intent: someone adding a
      compliance check to CI already has the obligation. Free to list.
- [ ] **MCP server named in the docs.** The forward channel — the people
      generating AI content are increasingly doing it inside agents.

Ship `provenate-mark` as a freely downloadable binary. The licence gate is
inside it, so there is nothing to gate the download behind — no accounts,
no human.

## Stage 6 — Launch

The free verifier is the marketing. Every channel has one job: get someone to
run one command against their own file and see `FRAGILE`.

- [ ] A one-page Article 50 brief in the docs, written for a lawyer, not an
      engineer. The engineer finds you; their compliance lead approves the
      spend. Give the engineer the page they can forward.
- [ ] Show HN, Tue–Thu, 08:00–10:00 US Eastern. As an engineer sharing a
      tool, not a vendor
- [ ] r/MachineLearning, r/LocalLLaMA, Lobsters, dev.to
- [ ] No ads. No SEO content. No cold email.

## The buyer path, end to end, with no human in it

```
finds the tool  →  npx provenate verify their.png  →  FRAGILE
                →  docs  →  POST /trial  →  14-day key by email
                →  expiry  →  Creem checkout
                →  webhook  →  signed year key by email
                →  Creem payout  →  Wise
```
