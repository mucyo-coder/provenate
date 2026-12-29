# Quickstart

## Check a file — free, no account

Easiest, and nothing to install: drop the file on
<https://provenate.dev/check>. It runs the verifier in your browser, so the
file never leaves your machine.

From a terminal:

```bash
npx provenate verify image.png
```

Both produce the same verdict from the same code — the browser build is the
verifier compiled to WebAssembly, not a reimplementation.

If you see `FRAGILE`, your marking lives only in metadata and will not survive a
CDN. See [why that matters](why-metadata-is-not-enough.md).

## Mark a file

Start a trial at <https://provenate.dev/#trial>, then:

```bash
export PROVENATE_LICENSE="<the token you were emailed>"

provenate-mark keygen -o signing.key          # your identity as a signer
provenate-mark mark in.png -o out.png -k signing.key \
    --model "your-model-v2" \
    --evidence evidence.jsonl
```

## Prove it survives the trip

Reproduce what a CDN does, then check the file again:

```bash
provenate strip out.png -o stripped.png
provenate verify stripped.png
# DURABLE — marked, and the marking survives metadata stripping
```

## Verify against a trust list

`keygen` prints a public key. Give it to whoever verifies your output:

```json
{ "keys": ["nmYXZ8i/6sADtzsCsdPQ7wB8HMYz8qDgtsvY3fw7llY="] }
```

```bash
provenate verify out.png --trust trust.json
```

Without a trust list the signature is still checked, but the signer's identity is
not — the report says so with code `M006`.

## In CI

```yaml
- uses: mucyo-coder/provenate/action@v0.1.0
  with:
    files: "dist/**/*.png"
    fail-on: fragile
```
