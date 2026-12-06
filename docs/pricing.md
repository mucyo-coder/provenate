# Pricing

**Verifying is free forever.** The `provenate` verifier is MIT licensed, needs no
account, and works on files produced by any tool. Only *applying* the marking is
paid.

| | Verifier | Single | Multi | Site |
|---|---|---|---|---|
| **Price** | **Free** | **$1,500**/yr | **$4,500**/yr | **$12,000**/yr |
| Production deployments | — | 1 | 5 | Unlimited |
| Verify, fingerprint, strip | ✓ | ✓ | ✓ | ✓ |
| Apply durable marking | — | ✓ | ✓ | ✓ |
| Evidence logs | — | ✓ | ✓ | ✓ |
| Updates & trust-list maintenance | — | ✓ | ✓ | ✓ |
| Support | GitHub issues | Email | Email | Priority email |

[Start a 14-day trial](https://provenate.dev/trial) — no card. When it expires the
engine stops; the verifier keeps working.

## "Adobe's C2PA SDK is free. Why pay?"

Because a manifest alone is stripped by your CDN, and a stripped manifest is not
compliance. The free SDK writes the layer that does not survive delivery. Prove it
on your own file in ten seconds with our free tool:

```bash
provenate verify yours.png && provenate strip yours.png -o s.png && provenate verify s.png
```

## Why it is priced this way

You are not buying code, you are buying removal of an exposure that reaches €15
million or 3% of global turnover, plus the ongoing work of tracking a standard
that is still converging. One deployment costs less than four hours of a
compliance lawyer.

## Questions

- **Does it phone home?** No. Licences validate offline, which is why it works in
  air-gapped builds.
- **What counts as a deployment?** One production environment. Dev, staging and
  test are free and uncounted.
- **Refunds?** 30 days, any reason.
- **Invoice instead of card?** hello@provenate.dev
