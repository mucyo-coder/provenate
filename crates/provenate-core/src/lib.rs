//! # provenate-core
//!
//! Primitives shared by the free verifier and the commercial engine.
//!
//! Three marking layers, in increasing order of survivability:
//!
//! 1. [`manifest`] — a signed record in file metadata. Rich, and stripped by any
//!    CDN that touches the file.
//! 2. [`watermark`] — bits in the DCT mid-band of the luma channel. Survives
//!    metadata stripping and re-encoding.
//! 3. [`fingerprint`] — a perceptual hash that does not travel with the file at
//!    all, so it survives even a determined attacker.
//!
//! Shipping all three together is the product. Layer 1 alone is what most
//! implementations do, and it is why they fail in production.

pub mod container;
pub mod crc;
pub mod dct;
pub mod error;
pub mod fingerprint;
pub mod manifest;
pub mod resample;
pub mod time;
pub mod watermark;

pub use error::{Error, Result};

/// An image decoded to RGB8, which is the only representation the marking layers
/// operate on.
pub struct Decoded {
    pub w: u32,
    pub h: u32,
    pub rgb: Vec<u8>,
}

/// Decode a PNG or JPEG into RGB8.
pub fn decode(bytes: &[u8]) -> Result<Decoded> {
    let img = image::load_from_memory(bytes).map_err(|e| Error::Decode(e.to_string()))?;
    let rgb = img.to_rgb8();
    Ok(Decoded {
        w: rgb.width(),
        h: rgb.height(),
        rgb: rgb.into_raw(),
    })
}

/// Re-encode RGB8 as PNG. Lossless, so the hard binding survives.
pub fn encode_png(d: &Decoded) -> Result<Vec<u8>> {
    let mut out = std::io::Cursor::new(Vec::new());
    let buf = image::RgbImage::from_raw(d.w, d.h, d.rgb.clone())
        .ok_or_else(|| Error::Encode("pixel buffer size does not match dimensions".into()))?;
    image::DynamicImage::ImageRgb8(buf)
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| Error::Encode(e.to_string()))?;
    Ok(out.into_inner())
}
