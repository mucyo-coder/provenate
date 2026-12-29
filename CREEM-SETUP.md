# Turning on payments

**Status, 29 December 2026: live.** Creem has approved the store and enabled
payouts. The three products exist, their ids are in `worker/wrangler.toml`, the
webhook is registered and its secret is set, and the pricing page carries the
checkout links. A signed `checkout.completed` was put through the production
Worker end to end: signature verified, product mapped to `single`, licence
minted and emailed, retries and the duplicate `subscription.paid` both refused
as idempotent. The test records were deleted afterwards.

Steps 1 to 4 below are therefore done, and kept as the record of how. **Step 5,
buying your own licence, has not been done** — that is what proves the money
reaches the bank.

---

Live payments are blocked until Creem approves the store. This file is the whole
sequence: what to have ready, how to get through the dashboard, and what to wire
up so a purchase actually delivers a licence.

Nothing here is guesswork about how the code behaves: the webhook path is covered
by `worker/test/webhook.test.mjs`, including the unmapped-product case that this
setup exists to avoid. Everything about Creem's own process was read from their
documentation on 2026-12-29 and is cited below.

---

## 0. Before you apply

Have ready:

- **The physical national ID card.** Not a scan, not a printout, not a photo of
  a photo — Creem says those can end the check with no retry. Photograph the
  card itself on a plain dark surface in good light, all four corners in frame,
  front and back as two separate shots.
- **A phone with a camera**, for the ID photos and the selfie. Starting on a
  laptop is fine; choose the option to continue on the phone.
- **Sell as an individual.** No company is required and forming one is a trap at
  this stage. Creem: "You can sell as an individual or a registered business."
- **Full legal name exactly as printed on the ID** — the Latin spelling on the
  document, not a brand or a short form.
- **Residential address** — the one already published on the site,
  `1 KN 78 St, Kigali, Rwanda`.
- **Bank account details.** Rwanda is on Creem's supported list with bank
  transfer payouts and no footnote restriction.
- **Tax residency: Rwanda.**

**The name on your ID must match the name on the bank account exactly.** Creem
re-checks this before every payout and refuses on mismatch. Sort out any
difference between `MUCYO Moses` and `Moses Mucyo` before you apply, not after
someone has paid.

**Verify once, on one account.** An identity can only be verified on a single
Creem account. A second account verified with the same ID is rejected as a
duplicate, and that rejection is final. A second product later goes in as a new
*store* inside the same account, with no second ID check.

**Turn off anything that looks like a VPN** before the ID check: iCloud Private
Relay, Cloudflare WARP, proxies. Open the link in Safari or Chrome, not inside
another app. Creem flags this even for people who do not use a VPN.

**Describe the product precisely.** Creem restricts generative-AI products, but
the restriction is scoped to tools that *generate or edit* images and video, and
those must integrate the Moderation API and Customer Credits. Provenate does
neither, so neither applies. Say so plainly rather than letting a reviewer infer
from the word "AI":

> A compliance tool for EU AI Act Article 50. It adds a machine-readable
> marking to images and verifies them. It does not generate, edit or alter
> image content.

Onboarding order: **Business details → identity verification → payout account
→ review → payments enabled.** Selling stays locked until review clears. The
review itself starts at **Balance → Payout Account → Set up Payout Account**,
which is only available in live mode.

### What the reviewer checks, against what the site does

| Creem requirement | Provenate |
|---|---|
| Product live, not still being built | Studio, verifier and docs all live |
| Website on your own custom domain | `provenate.dev` — owned, not a `.vercel.app` |
| Privacy Policy and Terms of Service visible | `/privacy`, `/terms`, `/refunds` |
| Pricing clearly displayed | `/#pricing`, three tiers |
| No fake reviews, testimonials or user counts | none on the site — keep it that way |
| Support email, branded, on site and receipts | `hello@provenate.dev`, 72 places |
| Support email matches Business Details | **use `hello@provenate.dev`, not a Gmail** |
| Moderation API (AI image/video generation only) | does not apply |
| Subscriptions cancellable from the product | see step 4 |

Two of these are worth acting on before submitting:

1. **Confirm `hello@provenate.dev` actually reaches you.** It forwards through
   ImprovMX. Send yourself a message and watch it arrive. "Support email
   mismatch" and "website not accessible" are the two most common requests for
   changes, and both are silent failures.
2. **The site must stay up for the whole review.** Vercel's free plan forbids
   commercial use and has disabled this project once already. A reviewer who
   loads `provenate.dev` and gets `402 Payment Required` files it as "website
   not accessible". Load the site once a day until approval comes through.

### Creem may buy the product itself

From their documentation: as part of onboarding they "may perform a limited test
purchase to verify the customer experience and product functionality", applying a
one-time 100% discount code. A zero-value order appears, and the reviewer uses
the licence.

That order goes through the same webhook as a real one. The handler does not
look at the amount, so a 100% discount is delivered normally — **but only if the
product id is mapped** (step 2). An unmapped id is refused with HTTP 400 and the
reviewer gets nothing, which reads as a product that does not work.

**So do steps 1 to 3 as soon as the dashboard lets you, rather than waiting for
approval.** Creating products and setting a webhook does not require an approved
account; taking money does.

---

## 1. Create the three products

In the Creem dashboard, matching the pricing page exactly:

| Product | Price | Billing type | Billing period |
|---|---|---|---|
| Provenate Single | **$299** | Recurring | Yearly |
| Provenate Multi  | **$1,500** | Recurring | Yearly |
| Provenate Site   | **$12,000** | Recurring | Yearly |

Creem assigns each an id like `prod_3xK9vQmZ1aBcDeFg`. Copy all three.

**Recurring, not one-time.** The site says "annual licence", the refund policy
describes renewals, and the business only works unattended if it renews without
anyone doing anything. Recurring is also what obliges the cancellation path now
linked from the pricing footnote, the footer, the refund policy and the licence
email.

**Leave Creem's own licence-key feature switched off.** Creem can mint keys of
the form `ABCDE-FGHIJ-KLMNO-PQRST-UVWXY` and attach them to a product. Those are
not Provenate licences, the engine will not accept them, and a buyer who
receives both will try the wrong one first. The key customers need is the
Ed25519 token this Worker issues and emails.

**Tax category: SaaS or software.** Creem calculates and remits VAT on that
basis as merchant of record.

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

In Creem, under **Developers → Webhooks**, add an endpoint:

```
https://provenate-licences.provenate.workers.dev/webhook/creem
```

Use the Worker URL directly rather than proxying `/webhook/creem` through
Vercel. The signature is an HMAC over the **raw request body**, so every hop
that could re-encode it is a way for a paying customer's licence to silently
fail. No customer ever sees this URL, and the direct route is one hop faster.

Subscribe to **both**:

- **`checkout.completed`** — the first payment.
- **`subscription.paid`** — the first payment *and every renewal*.

Both are needed and subscribing to both is safe. The renewal event is the
important one: without it a customer is charged a year from now, receives no new
key, and their licence expires while they are still paying. Creem sends both for
the first payment, carrying the same transaction id, and the handler keys
idempotency on that transaction — so one payment issues one licence and sends
one email, however many events arrive. `worker/test/webhook.test.mjs` proves it.

Creem will show a signing secret (`whsec_...`). Load it into the Worker without
it touching your shell history:

```sh
cd worker
pbpaste | npx wrangler secret put CREEM_WEBHOOK_SECRET
```

> If the Worker is ever moved behind the `provenate.dev` zone, note that
> Cloudflare's Bot Fight Mode challenges automated server-to-server requests and
> **cannot** be skipped with a custom rule. Creem publishes no static source IPs,
> so an IP allowlist is not an option either. The `workers.dev` route avoids
> both problems.

## 4. Put the checkout links on the site

Creem gives each product a hosted checkout URL. In `site/index.html`, the three
paid tiers currently say **"Start a 14-day trial"**. Keep that as the secondary
action and add the buy link as the primary one, so the page offers both a
no-risk path and a way to pay.

**If the tiers are sold as yearly subscriptions rather than one-off annual
purchases, a cancellation path is mandatory.** Creem requires that customers can
cancel from inside the product, either through the Cancel Subscription API or by
a link to the Creem Customer Portal. A link in the licence email and on the site
satisfies it. Creem may refund on your behalf if a support request goes
unanswered for three business days, so this is not a formality.

Rebuild and deploy:

```sh
python3 build-docs.py && ./scripts/check-site.sh && git add -A && git commit && git push
```

## 5. Buy your own licence

**Do this before telling anyone the product is for sale.** Put roughly **$75**
through.

The figure is not arbitrary. Creem pays out only above a **$50 balance**, and
takes **3.9% + 40¢** on the sale plus a payout fee of **$7 or 1%, whichever is
higher**. So $75 nets about $65 after the platform fee and about $58 in the
bank — clear of the threshold. A $60 test lands at roughly $50.26, which is
close enough to the line to fail on a rounding difference, and a $5 test proves
nothing at all because it can never be withdrawn.

Check, in order:

1. The checkout charges the price the page advertises.
2. A licence email arrives.
3. The key unlocks <https://provenate.dev/studio>.
4. `provenate verify` calls a file marked with it **DURABLE**.
5. The order appears in `/admin` with **no** entry under *Undelivered*.
6. The money reaches your bank.

Step 6 is the only one that proves the business works. Everything before it
proves the software works, which is already known.

**Timing.** Payouts run twice a month, on the **1st** and the **15th**, UTC.
Money is held **7–12 days** for risk assessment before it counts as available.
A withdrawal requested between the 1st and the 14th is paid on the 15th; one
requested from the 15th onwards is paid on the 1st of the next month. So first
sale to money in the bank is about three weeks, and the clock does not start
until the sale does.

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
