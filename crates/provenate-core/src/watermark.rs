//! Invisible watermarking in the DCT mid-band of the luma channel.
//!
//! This is the layer that makes the Article 50 compliance claim actually hold.
//! A C2PA-style manifest lives in metadata, and metadata is stripped by CDNs,
//! CMSs and image pipelines as a matter of routine. A watermark written into the
//! pixels survives that, and survives re-encoding.
//!
//! # How it works
//!
//! The payload is 128 bits plus a 32-bit CRC, so 160 bits on the wire. The image
//! is divided into 8x8 blocks; each block carries exactly one bit, chosen by
//! `block_index % 160`. A bit is encoded as an *ordering* of two mid-frequency
//! coefficients that have near-identical perceptual weight: `(u=3, v=1)` and
//! `(u=1, v=3)`. A one means the first is larger, a zero means the second is.
//!
//! Encoding an ordering rather than a magnitude is what makes this survive
//! lossy re-encoding: JPEG quantisation scales both coefficients similarly, so
//! which one is larger tends to be preserved even when the values are not.
//!
//! Extraction reads every block, votes per bit position, and accepts the result
//! only if the CRC matches. Redundancy is therefore `blocks / 160`, so a
//! 1024x1024 image carries about 102 votes per bit.
//!
//! # Strength is adaptive
//!
//! Forcing a fixed separation would be visible in flat regions such as sky and
//! invisible in textured ones. So the separation is scaled by the block's own
//! standard deviation and clamped. Extraction compares only the ordering, so
//! varying the strength per block costs nothing on the way back out.

use crate::crc::crc32;
use crate::dct;
use crate::error::{Error, Result};

/// Payload carried by the watermark, in bytes.
pub const PAYLOAD_BYTES: usize = 16;
/// Payload plus CRC32, in bits. This is the repeat period across blocks.
pub const CODE_BITS: usize = PAYLOAD_BYTES * 8 + 32;

/// Coefficient pair. Indices into a row-major 8x8 block: `(v * 8 + u)`.
///
/// Written as explicit `v * N + u` on both lines, `1 *` included, because the
/// mirror symmetry between the two is what makes them perceptually equivalent
/// and therefore safe to reorder. Collapsing one side hides that.
#[allow(clippy::identity_op)]
pub const COEF_A: usize = 1 * dct::N + 3; // u=3, v=1
pub const COEF_B: usize = 3 * dct::N + 1; // u=1, v=3

pub const MIN_BLOCKS: usize = CODE_BITS * 2;
/// Smallest side length we accept, so that `MIN_BLOCKS` is reachable.
pub const MIN_SIDE: u32 = 160;

/// Collapse a 160-bit code word back to a payload, verifying the CRC.
fn decode_bits(bits: &[u8; CODE_BITS]) -> Option<[u8; PAYLOAD_BYTES]> {
    let mut all = [0u8; PAYLOAD_BYTES + 4];
    for (i, &bit) in bits.iter().enumerate() {
        if bit != 0 {
            all[i / 8] |= 1 << (7 - (i % 8));
        }
    }
    let mut payload = [0u8; PAYLOAD_BYTES];
    payload.copy_from_slice(&all[..PAYLOAD_BYTES]);
    let expect = u32::from_be_bytes([
        all[PAYLOAD_BYTES],
        all[PAYLOAD_BYTES + 1],
        all[PAYLOAD_BYTES + 2],
        all[PAYLOAD_BYTES + 3],
    ]);
    if crc32(&payload) == expect {
        Some(payload)
    } else {
        None
    }
}

/// An RGB8 image as a flat buffer, carried around without the `image` crate's types
/// so that this module stays testable in isolation.
///
/// Embedding lives in the commercial engine, not here. This crate reads
/// watermarks; writing them is the licensed capability. The shared primitives
/// below are public so the engine can build on them without duplicating logic
/// that would then be free to drift away from the extractor.
pub struct Rgb<'a> {
    pub w: u32,
    pub h: u32,
    pub data: &'a mut [u8],
}

#[inline]
pub fn rgb_to_y(r: f32, g: f32, b: f32) -> f32 {
    0.299 * r + 0.587 * g + 0.114 * b
}

pub fn block_count(w: u32, h: u32) -> (usize, usize) {
    ((w / dct::N as u32) as usize, (h / dct::N as u32) as usize)
}

pub fn check_size(w: u32, h: u32) -> Result<(usize, usize)> {
    let (bx, by) = block_count(w, h);
    if bx * by < MIN_BLOCKS {
        return Err(Error::TooSmall {
            w,
            h,
            min: MIN_SIDE,
        });
    }
    Ok((bx, by))
}

/// Result of attempting to read a watermark back out.
#[derive(Debug, Clone)]
pub struct Extracted {
    pub payload: [u8; PAYLOAD_BYTES],
    /// Mean agreement across voters, 0.5 (noise) to 1.0 (unanimous).
    pub confidence: f32,
    pub votes_per_bit: usize,
}

/// Read a watermark out of an image's pixels, or `None` if the CRC never validates.
pub fn extract(w: u32, h: u32, data: &[u8]) -> Option<Extracted> {
    let (bx, by) = block_count(w, h);
    if bx * by < CODE_BITS {
        return None;
    }
    let stride = w as usize * 3;

    let mut ones = [0u32; CODE_BITS];
    let mut total = [0u32; CODE_BITS];

    for byi in 0..by {
        for bxi in 0..bx {
            let mut blk = [0f32; dct::N * dct::N];
            for y in 0..dct::N {
                for x in 0..dct::N {
                    let off = (byi * dct::N + y) * stride + (bxi * dct::N + x) * 3;
                    let px = &data[off..off + 3];
                    blk[y * dct::N + x] = rgb_to_y(px[0] as f32, px[1] as f32, px[2] as f32);
                }
            }
            let coef = dct::forward(&blk);
            let idx = (byi * bx + bxi) % CODE_BITS;
            total[idx] += 1;
            if coef[COEF_A] > coef[COEF_B] {
                ones[idx] += 1;
            }
        }
    }

    let mut bits = [0u8; CODE_BITS];
    let mut agreement = 0f32;
    for i in 0..CODE_BITS {
        if total[i] == 0 {
            return None;
        }
        let frac = ones[i] as f32 / total[i] as f32;
        bits[i] = if frac >= 0.5 { 1 } else { 0 };
        agreement += if frac >= 0.5 { frac } else { 1.0 - frac };
    }

    decode_bits(&bits).map(|payload| Extracted {
        payload,
        confidence: agreement / CODE_BITS as f32,
        votes_per_bit: (bx * by) / CODE_BITS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_image(w: u32, h: u32) -> Vec<u8> {
        // Deterministic pseudo-texture; a flat image would be an unrealistically
        // easy target because adaptive strength floors out.
        let mut v = vec![0u8; (w * h * 3) as usize];
        let mut seed = 0x2545_F491u32;
        for px in v.chunks_mut(3) {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let n = (seed >> 24) as u8;
            px[0] = n;
            px[1] = n.wrapping_add(40);
            px[2] = n.wrapping_sub(25);
        }
        v
    }

    /// The framing the embedder must produce: payload, then its CRC32, MSB
    /// first. Written out here rather than imported so that this crate tests
    /// the decoder against the *specification* and not against whatever the
    /// encoder in the engine happens to do.
    fn frame(payload: &[u8; PAYLOAD_BYTES]) -> [u8; CODE_BITS] {
        let mut all = [0u8; PAYLOAD_BYTES + 4];
        all[..PAYLOAD_BYTES].copy_from_slice(payload);
        all[PAYLOAD_BYTES..].copy_from_slice(&crate::crc::crc32(payload).to_be_bytes());
        let mut bits = [0u8; CODE_BITS];
        for (i, bit) in bits.iter_mut().enumerate() {
            *bit = (all[i / 8] >> (7 - (i % 8))) & 1;
        }
        bits
    }

    #[test]
    fn unmarked_image_yields_nothing() {
        let (w, h) = (320u32, 320u32);
        let data = test_image(w, h);
        // The CRC makes a false positive a 1-in-4-billion event.
        assert!(extract(w, h, &data).is_none());
    }

    #[test]
    fn rejects_images_below_minimum() {
        let err = check_size(64, 64).unwrap_err();
        assert!(matches!(err, Error::TooSmall { .. }));
        assert!(check_size(320, 320).is_ok());
    }

    #[test]
    fn crc_catches_corruption() {
        let payload = [7u8; PAYLOAD_BYTES];
        let mut bits = frame(&payload);
        assert_eq!(decode_bits(&bits), Some(payload));
        bits[3] ^= 1;
        assert_eq!(decode_bits(&bits), None);
    }

    /// Geometry is shared with the embedder in the commercial crate. If these
    /// numbers move, marks written by the engine land in the wrong blocks.
    #[test]
    // Same deliberate `1 *` symmetry as the constants themselves; collapsing
    // it here would hide what the assertion is checking.
    #[allow(clippy::identity_op)]
    fn block_geometry_is_stable() {
        assert_eq!(block_count(320, 320), (40, 40));
        assert_eq!(COEF_A, 1 * dct::N + 3);
        assert_eq!(COEF_B, 3 * dct::N + 1);
        assert_eq!(CODE_BITS, 160);
    }
}
