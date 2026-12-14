# Turning on payments

Everything here is blocked until Creem approves the account. The work below is
what happens *after* approval, in order. It should take under an hour.

Nothing in this file is guesswork about how the code behaves: the webhook path
is covered by `worker/test/webhook.test.mjs`, including the unmapped-product
case that this setup exists to avoid.

---

## 0. Before you apply

Have ready:

- **Government-issued ID** (national ID). Photograph it flat, in daylight, all
  four corners in frame. Blurry or cropped photos are the most common rejection.
- **Sell as an individual.** No company is required and forming one is a trap at
  this stage.
- **Full legal name, date of birth, residential address** — use the address
  already published on the site, `1 KN 78 St, Kigali, Rwanda`.
- **Bank account details.**

**The name on your ID must match the name on the bank account exactly.** Creem
re-checks this before every payout and refuses on mismatch. Sort out any
difference between `MUCYO Moses` and `Moses Mucyo` before you apply, not after
someone has paid.

**Describe the product precisely.** Creem restricts generative-AI products, but
the restriction is scoped to tools that *generate or edit* images and video.
Provenate does neither. Say so plainly rather than letting a reviewer infer from
the word "AI":

> A compliance tool for EU AI Act Article 50. It adds a machine-readable
> marking to images and verifies them. It does not generate, edit or alter
> image content.

Onboarding order is fixed: **Business details → identity verification → payout
account → review → payments enabled.** Selling stays locked until review clears.

---

## 1. Create the three products

In the Creem dashboard, matching the pricing page exactly:

| Product | Price | Billing |
|---|---|---|
| Provenate Single | **$299** | Yearly |
| Provenate Multi  | **$1,500** | Yearly |
| Provenate Site   | **$12,000** | Yearly |

Creem assigns each an id like `prod_3xK9vQmZ1aBcDeFg`. Copy all three.

> Keep the prices identical to `site/index.html`. A visitor who sees $299 and is
> charged something else will refund, and a refund on an early order is far more
> expensive than the sale was worth.

## 2. Point the Worker at those ids

In `worker/wrangler.toml`, uncomment and fill:

```toml
CREEM_PRODUCT_SINGLE = "prod_..."
CREEM_PRODUCT_MULTI  = "prod_..."
CREEM_PRODUCT_SITE   = "prod_..."
```

Then:

```sh
cd worker && npx wrangler deploy
```

Until these are set, a real purchase is **refused with HTTP 400** and the buyer
gets nothing. That is deliberate — issuing a guessed tier to someone who paid is
worse than failing loudly — but it does mean this step is not optional.

## 3. Set the webhook

In Creem, add a webhook endpoint:

```
https://provenate.dev/webhook/creem
```

Subscribe to **`checkout.completed`**. Creem will show a signing secret
(`whsec_...`). Load it into the Worker without it touching your shell history:

```sh
cd worker
pbpaste | npx wrangler secret put CREEM_WEBHOOK_SECRET
```

> `/webhook/creem` is not currently proxied through Vercel. Either add a rewrite
> for it in `site/vercel.json` alongside `/api/trial`, or give Creem the Worker
> URL directly:
> `https://provenate-licences.provenate.workers.dev/webhook/creem`.
> The direct URL is fine and one hop faster; the only cost is that the endpoint
> is visibly on workers.dev.

## 4. Put the checkout links on the site

Creem gives each product a hosted checkout URL. In `site/index.html`, the three
paid tiers currently say **"Start a 14-day trial"**. Keep that as the secondary
action and add the buy link as the primary one, so the page offers both a
no-risk path and a way to pay.

Rebuild and deploy:

```sh
python3 build-docs.py && ./scripts/check-site.sh && git add -A && git commit && git push
```

## 5. Buy your own licence

**Do this before telling anyone the product is for sale.** Put roughly **$60**
through — above Creem's $50 payout minimum, so it can actually be withdrawn. A
$5 test proves nothing because it can never be paid out.

Check, in order:

1. The checkout charges the price the page advertises.
2. A licence email arrives.
3. The key unlocks <https://provenate.dev/studio>.
4. `provenate verify` calls a file marked with it **DURABLE**.
5. The order appears in `/admin` with **no** entry under *Undelivered*.
6. Roughly three weeks later, the money reaches your bank.

Step 6 is the only one that proves the business works. Everything before it
proves the software works, which is already known.

---

## If a purchase fails

| Symptom | Cause | Fix |
|---|---|---|
| 400 `unknown product prod_...` | Product id not in `wrangler.toml` | Step 2, then redeploy |
| 401 `signature mismatch` | Wrong or missing `CREEM_WEBHOOK_SECRET` | Step 3 |
| 500 `webhook secret is not configured` | Secret never set | Step 3 |
| Order shows under *Undelivered* in `/admin` | Resend rejected the send | Check `RESEND_API_KEY`; the licence is already minted, and a Creem retry re-sends the **same** key rather than issuing a second |

A customer never silently gets nothing: every failure above is either refused
outright or recorded as undelivered in the admin panel.

## What is already done

- Webhook handler, signature check, idempotency, and licence issuing —
  `worker/src/index.js`, 22 tests in `worker/test/webhook.test.mjs`.
- Licence email through Resend from the verified `send.provenate.dev`
  subdomain. Confirmed sending on 2026-12-14.
- Self-serve trials at `/api/trial`, no human in the loop.
- `/admin` showing bookings, licences, trials, conversion and undelivered orders.
