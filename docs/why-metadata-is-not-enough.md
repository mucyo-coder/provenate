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

The mark is written on a fixed canonical grid rather than on the delivered pixel
grid, and the verifier normalises an image to that same grid before reading. That
is what makes it survive a resize: the block layout belongs to the marking, not to
the file you happen to receive.

## What it survives

Measured over repeated markings of photographic test images, not a best case.

| Transformation | Result |
|---|---|
| Renaming the file | Survives |
| Stripping every byte of metadata | Survives |
| Resizing, 25% to 200% | Survives |
| Changing the aspect ratio | Survives |
| JPEG re-encoding at quality 75 or above | Survives |
| Resize to 50% **and** JPEG quality 60 | Unreliable |
| Resize to 25% **and** any JPEG re-encode | **Lost** |
| Cropping | **Lost** |
| Rotation | **Lost** |

Image quality: **39 dB PSNR** on photographic content, and **42 dB** across a
large area of flat sky. Smooth gradients are the hardest case for an invisible
mark, because the eye finds faint patterning there long before it sees anything in
foliage or a crowd, so the sky figure is the one worth checking.

### Why cropping is different

A resize changes the scale of the content; a crop changes which content is there.
Normalising to the canonical grid undoes the first and cannot undo the second,
because the verifier has no way to know what was removed. The perceptual
fingerprint is the layer that still helps after a crop: it can match a file back
to your own records even when the watermark is gone.

### If the image is small

Small images may not be able to carry the mark at all. It is written on the
canonical grid and projected onto the image's own resolution, and below roughly
500 pixels there may not be enough resolution left to hold it.

There is no exact threshold, because it depends on the picture as well as its
size: a detailed photograph at 320&times;210 carries the mark, while a smooth
synthetic image at 320&times;320 does not. Rather than publish a number that is
wrong in both directions, `provenate-mark` reads its own watermark back out of
the finished file and **refuses** when it cannot find it. You will never be
handed a file that says it is marked and is not.

## The honest limit

The watermark is built for ordinary pipelines, not adversaries. Someone determined
to remove it, who knows it is there, can. Article 50 is about disclosure to people
acting in good faith, not about defeating attackers.
