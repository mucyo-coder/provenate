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
const COEF_A: usize = 1 * dct::N + 3; // u=3, v=1
const COEF_B: usize = 3 * dct::N + 1; // u=1, v=3

const MIN_BLOCKS: usize = CODE_BITS * 2;
/// Smallest side length we accept, so that `MIN_BLOCKS` is reachable.
pub const MIN_SIDE: u32 = 160;

const STRENGTH_SCALE: f32 = 0.35;
const STRENGTH_MIN: f32 = 8.0;
const STRENGTH_MAX: f32 = 40.0;

/// Expand a payload into the 160-bit code word, MSB first.
fn encode_bits(payload: &[u8; PAYLOAD_BYTES]) -> [u8; CODE_BITS] {
    let mut bits = [0u8; CODE_BITS];
    let crc = crc32(payload);
    let mut all = [0u8; PAYLOAD_BYTES + 4];
    all[..PAYLOAD_BYTES].copy_from_slice(payload);
    all[PAYLOAD_BYTES..].copy_from_slice(&crc.to_be_bytes());
    for (i, bit) in bits.iter_mut().enumerate() {
        *bit = (all[i / 8] >> (7 - (i % 8))) & 1;
    }
    bits
}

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
pub struct Rgb<'a> {
    pub w: u32,
    pub h: u32,
    pub data: &'a mut [u8],
}

#[inline]
fn rgb_to_y(r: f32, g: f32, b: f32) -> f32 {
    0.299 * r + 0.587 * g + 0.114 * b
}

/// Replace the luma of a pixel while preserving its chroma, operating directly in RGB.
///
/// Shifting all three channels by the same delta moves Y by that delta exactly
/// (since the luma weights sum to 1) and leaves Cb and Cr untouched, which avoids
/// a full YCbCr round trip and the rounding it would cost.
#[inline]
fn shift_luma(px: &mut [u8], delta: f32) {
    for c in px.iter_mut().take(3) {
        *c = (*c as f32 + delta).clamp(0.0, 255.0).round() as u8;
    }
}

fn block_count(w: u32, h: u32) -> (usize, usize) {
    ((w / dct::N as u32) as usize, (h / dct::N as u32) as usize)
}

fn check_size(w: u32, h: u32) -> Result<(usize, usize)> {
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

/// Write `payload` into the image's pixels. Returns the number of blocks used.
pub fn embed(img: &mut Rgb<'_>, payload: &[u8; PAYLOAD_BYTES]) -> Result<usize> {
    let (bx, by) = check_size(img.w, img.h)?;
    let bits = encode_bits(payload);
    let stride = img.w as usize * 3;

    for byi in 0..by {
        for bxi in 0..bx {
            let bit = bits[(byi * bx + bxi) % CODE_BITS];

            // Lift the block's luma into a float buffer.
            let mut blk = [0f32; dct::N * dct::N];
            for y in 0..dct::N {
                for x in 0..dct::N {
                    let off = (byi * dct::N + y) * stride + (bxi * dct::N + x) * 3;
                    let px = &img.data[off..off + 3];
                    blk[y * dct::N + x] = rgb_to_y(px[0] as f32, px[1] as f32, px[2] as f32);
                }
            }

            // Adaptive strength from this block's own activity.
            let mean = blk.iter().sum::<f32>() / (dct::N * dct::N) as f32;
            let var =
                blk.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / (dct::N * dct::N) as f32;
            let strength = (STRENGTH_SCALE * var.sqrt()).clamp(STRENGTH_MIN, STRENGTH_MAX);

            let mut coef = dct::forward(&blk);
            let mid = (coef[COEF_A] + coef[COEF_B]) / 2.0;
            if bit == 1 {
                coef[COEF_A] = mid + strength / 2.0;
                coef[COEF_B] = mid - strength / 2.0;
            } else {
                coef[COEF_A] = mid - strength / 2.0;
                coef[COEF_B] = mid + strength / 2.0;
            }
            let out = dct::inverse(&coef);

            // Apply the luma difference back onto the original pixels.
            for y in 0..dct::N {
                for x in 0..dct::N {
                    let i = y * dct::N + x;
                    let off = (byi * dct::N + y) * stride + (bxi * dct::N + x) * 3;
                    shift_luma(&mut img.data[off..off + 3], out[i] - blk[i]);
                }
            }
        }
    }
    Ok(bx * by)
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

    #[test]
    fn embed_then_extract_roundtrips() {
        let (w, h) = (320u32, 320u32);
        let mut data = test_image(w, h);
        let payload: [u8; PAYLOAD_BYTES] = *b"provenate-test01";
        let blocks = embed(
            &mut Rgb {
                w,
                h,
                data: &mut data,
            },
            &payload,
        )
        .unwrap();
        assert_eq!(blocks, 40 * 40);

        let got = extract(w, h, &data).expect("watermark should be readable");
        assert_eq!(got.payload, payload);
        assert!(got.confidence > 0.95, "confidence was {}", got.confidence);
    }

    #[test]
    fn unmarked_image_yields_nothing() {
        let (w, h) = (320u32, 320u32);
        let data = test_image(w, h);
        // The CRC makes a false positive a 1-in-4-billion event.
        assert!(extract(w, h, &data).is_none());
    }

    #[test]
    fn survives_mild_noise() {
        let (w, h) = (512u32, 512u32);
        let mut data = test_image(w, h);
        let payload: [u8; PAYLOAD_BYTES] = *b"robustness-test!";
        embed(
            &mut Rgb {
                w,
                h,
                data: &mut data,
            },
            &payload,
        )
        .unwrap();

        let mut seed = 99u32;
        for b in data.iter_mut() {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let n = ((seed >> 16) % 7) as i32 - 3;
            *b = (*b as i32 + n).clamp(0, 255) as u8;
        }

        let got = extract(w, h, &data).expect("should survive +/-3 noise");
        assert_eq!(got.payload, payload);
    }

    #[test]
    fn rejects_images_below_minimum() {
        let (w, h) = (64u32, 64u32);
        let mut data = test_image(w, h);
        let err = embed(
            &mut Rgb {
                w,
                h,
                data: &mut data,
            },
            &[0u8; PAYLOAD_BYTES],
        )
        .unwrap_err();
        assert!(matches!(err, Error::TooSmall { .. }));
    }

    #[test]
    fn crc_catches_corruption() {
        let payload = [7u8; PAYLOAD_BYTES];
        let mut bits = encode_bits(&payload);
        assert_eq!(decode_bits(&bits), Some(payload));
        bits[3] ^= 1;
        assert_eq!(decode_bits(&bits), None);
    }
}
