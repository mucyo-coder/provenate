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
npx wrangler deploy
npx wrangler secret put SIGNING_KEY_PKCS8
npx wrangler secret put CREEM_WEBHOOK_SECRET
npx wrangler secret put RESEND_API_KEY
./check-secrets.sh
```

### Load secrets from a file, never by pasting at the prompt

```bash
npx wrangler secret put SIGNING_KEY_PKCS8 < ~/provenate-keys/vendor.pkcs8.b64
```

wrangler reads the value from stdin when stdin is not a terminal. The key
never reaches a shell history or a command line, so the mistake described
below cannot happen. Prefer this form always.

For a secret that only exists in a web dashboard, copy it there and pipe the
clipboard straight in — still no prompt, still no command line:

```bash
pbpaste | tr -d '\r\n' | npx wrangler secret put RESEND_API_KEY
```

The `tr` matters: a trailing newline picked up with the copy becomes part of
the secret, and an API key with a newline in it fails authentication in a way
the error message will not explain.

### The name goes on the command line, the value at the prompt

`wrangler secret put SIGNING_KEY_PKCS8` then prints `Enter a secret value:`,
and *that* is where the key is pasted. Give it the other way round and
wrangler will happily create a secret whose **name** is your private key.

Names are metadata, not secrets: they appear in `wrangler secret list`, in the
dashboard, and in logs. So the mistake leaks the signing key and leaves the
Worker non-functional at the same time — and the 500 you get sends you looking
at the code rather than at the leak.

`./check-secrets.sh` exists to catch it. It fails if any secret is *named*
like key material, if a name is implausibly long, or if an expected secret is
missing. Run it after every change to the Worker's secrets.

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

---

## The admin panel

`https://provenate.dev/admin` — who holds a licence, what sold, who visited.

Vercel proxies `/admin` and `/px` to this Worker, so the admin is same-origin
with the site and its session cookie is a first-party cookie. The panel is
served by the Worker rather than by Vercel so that an unauthenticated request
gets a `401` instead of an HTML shell that then asks for data.

### Setting it up

The database and its schema are already created. What remains is the password,
and it is deliberately the one step that cannot be done for you.

**1. Hash your password locally.** The password itself never leaves your
machine; only a hash does, and a hash cannot be reversed.

```sh
node worker/scripts/hash-password.mjs
```

It prompts twice without echoing and prints one `pbkdf2$...` line.

**2. Set the three secrets.** Each takes the NAME on the command line and the
value at the prompt:

```sh
cd worker
npx wrangler secret put ADMIN_USER             # e.g. MosesCoder
npx wrangler secret put ADMIN_PASSWORD_HASH    # the pbkdf2$... line
npx wrangler secret put ADMIN_SESSION_SECRET   # openssl rand -base64 32
```

`ADMIN_SESSION_SECRET` signs session cookies and salts the daily visitor hash.
Changing it signs everyone out and resets visitor counting for that day; it
does not lose any stored data.

**Until all three are set the admin refuses every request with a 503.** There
is no default password and no fallback, because a fallback is a way in.

### What protects it

| | |
|---|---|
| Password storage | PBKDF2-HMAC-SHA256, 600,000 iterations, 16-byte random salt. The hash is checked even when the username is wrong, so both failures take the same time and neither can be told apart by timing. |
| Sessions | HMAC-SHA256 signed, `HttpOnly`, `Secure`, `SameSite=Strict`, 12 hours. The signature is verified before the payload is parsed. |
| Guessing | 8 attempts per IP per 15 minutes. The lockout applies to the correct password too, so an attacker cannot use success to probe. |
| Exposure | `noindex`, `no-store`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and its own CSP. |
| Tokens | Licence tokens are never rendered and never appear in the JSON export. The dashboard needs to know a licence exists, not how to use it. |

If you forget the password, run `hash-password.mjs` again and overwrite
`ADMIN_PASSWORD_HASH`. There is nothing to recover because nothing recoverable
is stored.

### What it deliberately will not tell you

There is no "licences currently in use". The engine validates offline against a
key compiled into the binary and never calls home. That is what lets an
air-gapped or regulated customer buy it, and it is a large part of what the top
tier is sold on. Adding usage telemetry would trade a selling point for a
chart.

What can be known honestly is what this Worker already sees: trials issued,
orders paid, licences minted, and whether the email was delivered.

### Visit counting

A one-pixel image on each page, served from `/px`. No cookie, no JavaScript, no
third party — it works with scripts disabled and needs no change to the site's
strict CSP.

Recorded: the path without its query string, the referring hostname only,
a two-letter country, a coarse device type, and a visitor hash. The hash is
HMAC(IP + user agent, a salt that changes daily), so visits can be counted
within a day and the same person cannot be recognised the next. **No IP address
is ever stored.** Nothing retained identifies anyone, which is why there is no
consent banner.

A daily cron deletes visit records older than 24 months and sign-in records
older than 90 days, which is the retention the privacy policy states. The test
suite asserts the cutoff matches the published figure, because a policy the
code does not honour is worse than no policy.
