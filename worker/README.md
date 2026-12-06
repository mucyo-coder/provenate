# Licence issuer

The only server in the product. Everything else runs on the customer's machine.

## Generating the production signing key

The engine validates licences against a compiled-in **public** key. The private
half must exist in exactly one place: this Worker's secret store.

```bash
# Private key, PKCS#8, for the Worker
openssl genpkey -algorithm ed25519 -out vendor.pem
openssl pkey -in vendor.pem -outform DER | base64 | tr -d '\n' > vendor.pkcs8.b64

# Public key, raw base64, for the Rust constant
openssl pkey -in vendor.pem -pubout -outform DER | tail -c 32 | base64
```

Then:

1. Paste the public key into `VENDOR_PUBKEY_B64` in
   `crates/provenate-license/src/lib.rs`.
2. Set `VENDOR_PUBKEY_IS_PLACEHOLDER = false` in the same file.
3. `wrangler secret put SIGNING_KEY_PKCS8` and paste `vendor.pkcs8.b64`.
4. Delete `vendor.pem` from your machine once step 3 succeeds.

Until step 2 is done, the engine refuses to run without `PROVENATE_DEV=1`. That
guard exists because shipping the development key would let anyone mint their
own licences.

## Deploying

```bash
npx wrangler kv namespace create LICENCES   # paste the id into wrangler.toml
npx wrangler secret put SIGNING_KEY_PKCS8
npx wrangler secret put CREEM_WEBHOOK_SECRET
npx wrangler secret put RESEND_API_KEY
npx wrangler deploy
```

## Wiring up Creem

Point the Creem webhook at `https://<worker>/webhook/creem` and map your product
ids in `PRODUCT_TIERS`. Retries are idempotent via the `order:<id>` KV key, so a
duplicate delivery cannot mint a second licence.

## Testing locally

```bash
npx wrangler dev
curl -X POST localhost:8787/trial -H 'content-type: application/json' \
  -d '{"email":"you@example.com"}'
```

With no `RESEND_API_KEY` set, the licence is logged rather than emailed.
