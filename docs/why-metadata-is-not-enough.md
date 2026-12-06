# Why metadata is not enough

Most Article 50 implementations write a C2PA-style manifest into file metadata and
stop there. That is enough to pass a local test and not enough to survive
production.

## What happens to your file

```
your service  ->  object storage  ->  CDN  ->  CMS  ->  social platform  ->  user
                       |              |        |            |
                    may strip     may strip  may strip   almost certainly strips
```

CDNs, image-optimisation pipelines, CMS upload handlers and social platforms
routinely re-encode images and discard metadata they do not recognise. It is not
malice, it is bandwidth: metadata is bytes that do not render.

Once stripped, the output is no longer detectable as AI-generated. The obligation
is breached, and nothing in your logs says so, because the stripping happened
downstream of you.

NSA and Five Eyes guidance on content provenance reaches the same conclusion, and
recommends pairing manifests with watermarks and fingerprints.

## Prove it on your own file, right now

```bash
provenate verify your-image.png     # today
provenate strip your-image.png -o stripped.png
provenate verify stripped.png       # after a CDN
```

If the second command says `UNMARKED`, your compliance claim does not survive
delivery. `strip` is in the **free** tool precisely so you can falsify our claim
rather than take our word for it.

## What durable marking looks like

| Layer | Stripped by a CDN? | Survives re-encode? |
|---|---|---|
| Signed manifest | **Yes** | No |
| Invisible watermark | No | **Yes** |
| Perceptual fingerprint | No | **Yes** |

`provenate-mark` writes all three. The watermark encodes the payload as an
*ordering* of two mid-frequency DCT coefficients rather than as a magnitude, which
is why it survives lossy compression: quantisation scales both coefficients
similarly, so which is larger tends to be preserved even when the values are not.

Measured on photographic content: **49.7 dB PSNR** (above 40 dB is considered
visually lossless), surviving JPEG re-encoding to quality 80.

## The honest limit

The watermark is built for ordinary pipelines, not adversaries. Someone determined
to remove it, who knows it is there, can. Article 50 is about disclosure to people
acting in good faith, not about defeating attackers.
