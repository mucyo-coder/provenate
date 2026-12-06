//! The commercial marking engine.
//!
//! Gated on a valid licence at construction time, so there is exactly one place
//! where the gate lives and no code path that marks without passing it.
//!
//! # Order of operations, which matters
//!
//! The manifest is hard-bound to a SHA-256 of the decoded pixels. If the hash
//! were taken before encoding, any lossy encode would invalidate it immediately
//! and every file we produced would fail its own verifier. So the sequence is:
//!
//! 1. embed the watermark into RGB
//! 2. optionally composite a visible label
//! 3. encode to the target format
//! 4. **decode the encoded bytes back** to see the pixels the world will see
//! 5. hash and fingerprint *those* pixels
//! 6. sign the manifest and insert it into the container
//!
//! Step 4 is the one that is easy to leave out and expensive to leave out.

pub mod evidence;

// `Engine as _` keeps the base64 trait in scope without colliding with our own `Engine`.
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use ed25519_dalek::VerifyingKey;

/// Re-exported so callers can hold a signing key without depending on
/// `ed25519-dalek` directly, and so the key type can change without breaking them.
pub use ed25519_dalek::SigningKey;
use provenate_core::{
    container, fingerprint,
    manifest::{self, Claim, ManifestBuilder, ManifestStore, NativeStore},
    watermark, Decoded, Error,
};
use provenate_license::{Claims, LicenseError};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputFormat {
    Png,
    Jpeg { quality: u8 },
}

/// Where a visible disclosure overlay is placed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl Corner {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "top-left" => Some(Corner::TopLeft),
            "top-right" => Some(Corner::TopRight),
            "bottom-left" => Some(Corner::BottomLeft),
            "bottom-right" => Some(Corner::BottomRight),
            _ => None,
        }
    }
}

/// How to mark one file.
pub struct MarkOptions {
    pub generator: String,
    pub claim: Claim,
    pub format: OutputFormat,
    /// Optional RGBA overlay compositing a human-visible disclosure.
    ///
    /// Supplied as an image rather than rendered from text on purpose: bundling a
    /// font to rasterise arbitrary strings is a 0.2 convenience, and every caller
    /// who needs a visible label already has brand assets. The label *text* is
    /// recorded in the manifest either way, so the machine-readable claim and the
    /// human-visible one cannot drift apart.
    pub overlay: Option<PathBuf>,
    pub overlay_corner: Corner,
    pub overlay_margin: u32,
    /// Explicit 16-byte watermark payload. Random when `None`.
    pub watermark_id: Option<[u8; 16]>,
    pub evidence_log: Option<PathBuf>,
}

impl Default for MarkOptions {
    fn default() -> Self {
        Self {
            generator: format!("provenate/{}", env!("CARGO_PKG_VERSION")),
            claim: Claim::default(),
            format: OutputFormat::Png,
            overlay: None,
            overlay_corner: Corner::BottomRight,
            overlay_margin: 16,
            watermark_id: None,
            evidence_log: None,
        }
    }
}

#[derive(Clone)]
pub struct MarkResult {
    pub bytes: Vec<u8>,
    pub watermark_id: [u8; 16],
    pub fingerprint: u64,
    pub pixel_hash: String,
    pub evidence: Option<evidence::Entry>,
}

/// Hand-written so a failed assertion prints the metadata and not several
/// megabytes of pixel data.
impl std::fmt::Debug for MarkResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MarkResult")
            .field("bytes", &format_args!("{} bytes", self.bytes.len()))
            .field(
                "watermark_id",
                &provenate_core::manifest::hex(&self.watermark_id),
            )
            .field("fingerprint", &format_args!("{:016x}", self.fingerprint))
            .field("pixel_hash", &self.pixel_hash)
            .field("evidence", &self.evidence.as_ref().map(|e| e.seq))
            .finish()
    }
}

/// A licensed engine. Construction is the gate.
#[derive(Debug)]
pub struct Engine {
    claims: Claims,
}

impl Engine {
    /// Validate a licence and unlock marking. The only way to obtain an `Engine`.
    pub fn new(token: &str, pubkey: &VerifyingKey, now: i64) -> Result<Self, LicenseError> {
        let claims = provenate_license::verify(token, pubkey, now)?;
        Ok(Self { claims })
    }

    pub fn claims(&self) -> &Claims {
        &self.claims
    }

    /// Mark one image.
    pub fn mark(
        &self,
        input: &[u8],
        signing_key: &SigningKey,
        opts: &MarkOptions,
    ) -> Result<MarkResult, Error> {
        let mut decoded = provenate_core::decode(input)?;

        if decoded.w < watermark::MIN_SIDE || decoded.h < watermark::MIN_SIDE {
            return Err(Error::TooSmall {
                w: decoded.w,
                h: decoded.h,
                min: watermark::MIN_SIDE,
            });
        }

        // 2: visible label first, so the watermark covers the composited result
        // and a cropped-off overlay cannot take the watermark with it.
        if let Some(path) = &opts.overlay {
            composite_overlay(&mut decoded, path, opts.overlay_corner, opts.overlay_margin)?;
        }

        // 1: the watermark
        let wm_id = match opts.watermark_id {
            Some(id) => id,
            None => random_id(),
        };
        watermark::embed(
            &mut watermark::Rgb {
                w: decoded.w,
                h: decoded.h,
                data: &mut decoded.rgb,
            },
            &wm_id,
        )?;

        // 3: encode
        let encoded = encode(&decoded, opts.format)?;

        // 4: decode back, so the manifest binds to what the world will actually see
        let final_px = provenate_core::decode(&encoded)?;

        // 5: hash and fingerprint the real output
        let fp = fingerprint::compute(final_px.w, final_px.h, &final_px.rgb);
        let pixel_hash = manifest::pixel_hash(final_px.w, final_px.h, &final_px.rgb);

        // 6: sign and insert
        let builder = ManifestBuilder {
            generator: opts.generator.clone(),
            claim: opts.claim.clone(),
        };
        let signed = builder.sign(
            signing_key,
            final_px.w,
            final_px.h,
            &final_px.rgb,
            fp,
            &wm_id,
        )?;
        let out = NativeStore.write(&encoded, &signed)?;

        let entry = match &opts.evidence_log {
            Some(path) => Some(
                evidence::append(
                    path,
                    "mark",
                    input,
                    &out,
                    &pixel_hash,
                    &fingerprint::to_hex(fp),
                    &wm_id,
                    &self.claims.sub,
                )
                .map_err(Error::Io)?,
            ),
            None => None,
        };

        Ok(MarkResult {
            bytes: out,
            watermark_id: wm_id,
            fingerprint: fp,
            pixel_hash,
            evidence: entry,
        })
    }
}

fn random_id() -> [u8; 16] {
    use rand_core::RngCore;
    let mut id = [0u8; 16];
    rand_core::OsRng.fill_bytes(&mut id);
    id
}

fn encode(d: &Decoded, format: OutputFormat) -> Result<Vec<u8>, Error> {
    let buf = image::RgbImage::from_raw(d.w, d.h, d.rgb.clone())
        .ok_or_else(|| Error::Encode("pixel buffer does not match dimensions".into()))?;
    let mut out = std::io::Cursor::new(Vec::new());
    match format {
        OutputFormat::Png => {
            image::DynamicImage::ImageRgb8(buf)
                .write_to(&mut out, image::ImageFormat::Png)
                .map_err(|e| Error::Encode(e.to_string()))?;
        }
        OutputFormat::Jpeg { quality } => {
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
            enc.encode(&buf, d.w, d.h, image::ExtendedColorType::Rgb8)
                .map_err(|e| Error::Encode(e.to_string()))?;
        }
    }
    Ok(out.into_inner())
}

fn composite_overlay(
    base: &mut Decoded,
    overlay_path: &Path,
    corner: Corner,
    margin: u32,
) -> Result<(), Error> {
    let bytes = std::fs::read(overlay_path)?;
    let ov = image::load_from_memory(&bytes)
        .map_err(|e| Error::Decode(format!("overlay could not be decoded: {e}")))?
        .to_rgba8();
    let (ow, oh) = (ov.width(), ov.height());

    if ow + margin > base.w || oh + margin > base.h {
        return Err(Error::Other(format!(
            "overlay is {ow}x{oh} with a {margin}px margin, which does not fit a {}x{} image",
            base.w, base.h
        )));
    }

    let (x0, y0) = match corner {
        Corner::TopLeft => (margin, margin),
        Corner::TopRight => (base.w - ow - margin, margin),
        Corner::BottomLeft => (margin, base.h - oh - margin),
        Corner::BottomRight => (base.w - ow - margin, base.h - oh - margin),
    };

    let stride = base.w as usize * 3;
    for y in 0..oh {
        for x in 0..ow {
            let src = ov.get_pixel(x, y).0;
            let a = src[3] as f32 / 255.0;
            if a <= 0.0 {
                continue;
            }
            let off = (y0 + y) as usize * stride + (x0 + x) as usize * 3;
            for (c, &s) in src.iter().take(3).enumerate() {
                let dst = base.rgb[off + c] as f32;
                base.rgb[off + c] = (s as f32 * a + dst * (1.0 - a)).round() as u8;
            }
        }
    }
    Ok(())
}

// ------------------------------------------------------------ signing keys

/// Generate a fresh manifest signing key. The customer's identity, not ours.
pub fn generate_signing_key() -> SigningKey {
    SigningKey::generate(&mut rand_core::OsRng)
}

pub fn encode_signing_key(key: &SigningKey) -> String {
    B64.encode(key.to_bytes())
}

pub fn decode_signing_key(b64: &str) -> Result<SigningKey, Error> {
    let raw = B64
        .decode(b64.trim())
        .map_err(|e| Error::Other(format!("signing key is not base64: {e}")))?;
    let arr: [u8; 32] = raw
        .try_into()
        .map_err(|_| Error::Other("signing key is not 32 bytes".into()))?;
    Ok(SigningKey::from_bytes(&arr))
}

pub fn public_key_b64(key: &SigningKey) -> String {
    B64.encode(key.verifying_key().to_bytes())
}

/// Reproduce what a CDN does: drop the metadata, keep the pixels.
pub fn strip_metadata(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    container::strip(bytes)
}
