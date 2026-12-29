<h1 align="center">provenate</h1>

<p align="center">
  <strong>Your AI images are marked. Your CDN is about to erase it.</strong><br>
  Durable, machine-readable AI marking for EU AI Act Article 50.
</p>

<p align="center">
  <strong><a href="https://provenate.dev/check">Check an image in your browser</a></strong>
  — no install, nothing uploaded
</p>

<p align="center">
  Not a developer? <strong><a href="https://provenate.dev/studio">Provenate Studio</a></strong>
  marks images in the browser too — same engine, no terminal.
</p>

<p align="center">
  <a href="#install">Install</a> •
  <a href="#the-problem">The problem</a> •
  <a href="https://provenate.dev/docs">Docs</a> •
  <a href="https://provenate.dev/#pricing">Pricing</a>
</p>

---

```console
$ npx provenate verify hero-image.png

FRAGILE — marked only in metadata; a CDN will erase this

  file         hero-image.png
  format       png 1024x1024
  manifest     present (signature valid, binding ok)
  watermark    absent
  fingerprint  8b1d4e77a0c3f2e9

  [W001] no invisible watermark found in the pixels
        -> metadata-only marking is erased by most CDNs and CMSs.
           Add a pixel watermark so the marking survives.
```

**Checking costs nothing and always will.** The verifier is MIT licensed, needs no
account, and works on files produced by any tool.

## The problem

Since **2 August 2026**, Article 50 of the EU AI Act has required providers to mark
synthetic output in a machine-readable, detectable format. Systems already on the
market got a grace period that **expired on 2 December 2026**. Penalties reach
**€15 million or 3% of global annual turnover**.

Most teams implemented this by writing a C2PA-style manifest into file metadata, and
most of those teams are not compliant, because:

> **CDNs, CMSs, image pipelines and social platforms strip metadata as a matter of
> routine.** Once stripped, the output is no longer detectable, and the obligation is
> breached — even though the code "implements C2PA."

Nothing in the ecosystem currently tells you this has happened. That is what the free
verifier is for.

## Three layers, because one is not enough

| Layer | Survives metadata stripping | Survives re-encoding | Travels with the file |
|---|:--:|:--:|:--:|
| Signed manifest | ✗ | ✗ | ✓ |
| **Invisible watermark** | **✓** | **✓** | ✓ |
| Perceptual fingerprint | ✓ | ✓ | ✗ |

`provenate-mark` writes all three. The watermark is the layer that makes the
compliance claim hold in production: it lives in the DCT mid-band of the luma
channel, measured at **49.7 dB PSNR** on photographic content — visually lossless —
and it survives JPEG re-encoding down to quality 80.

## Install

```bash
npm  install -g provenate     # or: npx provenate verify image.png
pip  install provenate
cargo install provenate-cli
```

### In CI

```yaml
- uses: mucyo-coder/provenate/action@v0.1.0
  with:
    files: "dist/**/*.png"
    fail-on: fragile
```

Exit codes: `0` durable · `1` fragile · `2` unmarked · `3` invalid.

### For coding agents

```json
{ "mcpServers": { "provenate": { "command": "npx", "args": ["-y", "@provenate/mcp"] } } }
```

## Applying the marking

`provenate-mark` is the commercial half, distributed as a signed binary from
the releases page; its source lives in a separate private repository. It runs
**entirely on your machine** — your

```bash
provenate-mark keygen -o signing.key
provenate-mark mark input.png -o output.png -k signing.key \
    --model "your-model-v2" --evidence evidence.jsonl
```

```console
marked input.png -> output.png
  watermark    6dcb18be47e0cb4132450a32f116703b
  fingerprint  14e1dc618b8b7396
  evidence     entry 0 (f02447713c5b4f08...)
```

Then prove it survives the trip:

```bash
provenate strip output.png -o cdn-simulated.png   # what a CDN does to your file
provenate verify cdn-simulated.png                # DURABLE
```

**14-day trial, then it stops.** [Start one](https://provenate.dev/#trial) ·
[Pricing](https://provenate.dev/#pricing)

## Evidence for the regulator

Marking is only half the obligation; the other half is showing you did it. Every
marking operation can append to a **hash-chained, append-only** log, so an entry
cannot be edited or removed without breaking every entry after it.

```bash
provenate-mark evidence verify evidence.jsonl
# VALID — 1,284 entries, chain intact
```

## Honest limitations

A compliance tool that overstates itself is worse than none, so:

- **This is not C2PA-conformant.** It is a Provenate-native signed manifest. Full
  conformance needs JUMBF, COSE_Sign1 and an X.509 chain to the C2PA Trust List,
  which is a certificate-authority relationship rather than a piece of code. The
  `ManifestStore` trait is the seam where a `c2pa-rs` backend drops in.
- **Images only, PNG and JPEG.** Video and audio are not supported.
- **Minimum 160×160 pixels**, since the watermark needs enough 8×8 blocks to carry
  redundancy.
- **The watermark is not adversarially robust.** It survives ordinary pipelines —
  stripping, re-encoding, mild noise. It is not designed to defeat someone
  deliberately removing it.
- **Whether Article 50(2) also requires a human-visible label is unsettled.**
  `--visible-label` and `--overlay` exist so the answer is a flag, not a rewrite.

## Licence

The verifier (`provenate`, `provenate-core`, `provenate-verify`, wrappers, action,
MCP server) is **MIT**, and is all of the source in this repository. The marking
engine's source (`provenate-engine`, `provenate-mark`) is not here; it is
**commercial** — see [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).

One compiled artifact is an exception: `site/studio/provenate-studio.wasm` is a
WebAssembly build of the commercial engine, committed because [Provenate
Studio](https://provenate.dev/studio) marks images inside the browser and
therefore has to serve the engine to it. It is **not** MIT. See
[site/studio/NOTICE.txt](site/studio/NOTICE.txt). Being downloadable is a
consequence of client-side marking, not a licence to redistribute it or to run
it without a key.
