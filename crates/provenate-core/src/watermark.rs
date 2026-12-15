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
use crate::resample;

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
/// Smallest side length we will even look at.
///
/// This is a floor, not a promise. The mark lives on a fixed canonical plane
/// and is projected onto the image's own resolution, so an image comfortably
/// above this floor can still be too small to hold the carrier: around
/// 256x168 the projection loses it entirely. The engine settles the question
/// the only way that is sound, by reading its own mark back out of the encoded
/// output and refusing when it cannot find it.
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

/// Blocks per side of the canonical plane, and the bit each one carries.
///
/// Both are constants now, which is the entire point: before the canonical
/// plane existed they were derived from the delivered image's width, so a
/// resized file disagreed with its own marking about which block held which bit.
pub const CANON_BLOCKS: usize = resample::CANON / dct::N;

/// Lift an RGB8 buffer to a luma plane at its native size.
pub fn luma_plane(w: u32, h: u32, data: &[u8]) -> Vec<f32> {
    let stride = w as usize * 3;
    let mut plane = vec![0f32; (w as usize) * (h as usize)];
    for y in 0..h as usize {
        for x in 0..w as usize {
            let px = &data[y * stride + x * 3..y * stride + x * 3 + 3];
            plane[y * w as usize + x] = rgb_to_y(px[0] as f32, px[1] as f32, px[2] as f32);
        }
    }
    plane
}

/// Resample a native-size luma plane onto the canonical square the marking
/// lives on. Embedder and extractor must both go through here.
pub fn to_canonical(plane: &[f32], w: u32, h: u32) -> Vec<f32> {
    resample::plane(
        plane,
        w as usize,
        h as usize,
        resample::CANON,
        resample::CANON,
    )
}

/// Enough repeats of the code word for the per-bit majority vote to mean
/// something. Measured: at fourteen votes per bit detection collapses, because
/// the vote stops correcting errors. Asserted at compile time rather than in a
/// test, since shrinking the canonical plane is exactly the kind of change
/// someone makes while tuning and does not think to run the suite for.
const _: () = assert!((CANON_BLOCKS * CANON_BLOCKS) / CODE_BITS >= 25);

/// Which bit of the code word a canonical block carries.
#[inline]
pub fn bit_index(bxi: usize, byi: usize) -> usize {
    (byi * CANON_BLOCKS + bxi) % CODE_BITS
}

/// Read one 8x8 block out of the canonical plane.
#[inline]
pub fn canonical_block(plane: &[f32], bxi: usize, byi: usize) -> [f32; dct::N * dct::N] {
    let mut blk = [0f32; dct::N * dct::N];
    for y in 0..dct::N {
        for x in 0..dct::N {
            blk[y * dct::N + x] = plane[(byi * dct::N + y) * resample::CANON + bxi * dct::N + x];
        }
    }
    blk
}

/// Read a watermark out of an image's pixels, or `None` if the CRC never validates.
///
/// The image is normalised to the canonical plane first, so a file that has
/// been resized (or had its aspect ratio changed) still presents the same block
/// grid the mark was written on.
pub fn extract(w: u32, h: u32, data: &[u8]) -> Option<Extracted> {
    if w < MIN_SIDE || h < MIN_SIDE {
        return None;
    }
    let canon = to_canonical(&luma_plane(w, h, data), w, h);

    let mut ones = [0u32; CODE_BITS];
    let mut total = [0u32; CODE_BITS];

    for byi in 0..CANON_BLOCKS {
        for bxi in 0..CANON_BLOCKS {
            let coef = dct::forward(&canonical_block(&canon, bxi, byi));
            let idx = bit_index(bxi, byi);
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
        votes_per_bit: (CANON_BLOCKS * CANON_BLOCKS) / CODE_BITS,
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

    /// Normalising to a canonical plane means every image is now resampled
    /// before the detector sees it, and resampling creates correlations that
    /// were not in the original pixels. Those must not be mistaken for a mark:
    /// a false DURABLE on unmarked content is the worst failure this code has,
    /// because it would tell someone they are compliant when they are not.
    #[test]
    fn no_false_positives_at_any_delivered_size() {
        for (w, h) in [(320u32, 320u32), (1432, 939), (640, 360), (200, 2000)] {
            let data = test_image(w, h);
            assert!(extract(w, h, &data).is_none(), "false positive at {w}x{h}");
        }
    }

    /// Too small to carry a mark is a refusal, not a silent empty answer.
    #[test]
    fn undersized_images_are_not_examined() {
        let data = test_image(MIN_SIDE - 1, MIN_SIDE - 1);
        assert!(extract(MIN_SIDE - 1, MIN_SIDE - 1, &data).is_none());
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
        // u=3,v=1 and its mirror. A lower pair survives resampling better and
        // was tried, but low frequencies are what the eye finds in a smooth
        // gradient: it put visible patterning into flat sky. Robustness that
        // costs invisibility is not a trade this product can make.
        assert_eq!(COEF_A, 1 * dct::N + 3);
        assert_eq!(COEF_B, 3 * dct::N + 1);
        assert_eq!(CODE_BITS, 160);
        assert_eq!(resample::CANON, 512);
        assert_eq!(CANON_BLOCKS, 64);
    }

    /// The property the canonical plane exists to provide: the block grid is a
    /// property of the marking, not of the delivered file. Two very different
    /// deliveries of the same marked image must agree about which block holds
    /// which bit, which is what a resize used to break.
    #[test]
    fn block_grid_is_independent_of_delivered_size() {
        // Before the canonical plane this index was `(row * (width / 8) + col)`,
        // so it changed whenever the width did.
        assert_eq!(bit_index(0, 1), CANON_BLOCKS % CODE_BITS);
        assert_eq!(bit_index(3, 0), 3);
        let sizes = [(1432u32, 939u32), (716, 470), (2864, 1878), (1280, 720)];
        for (w, h) in sizes {
            let plane = vec![128.0f32; (w * h) as usize];
            assert_eq!(
                to_canonical(&plane, w, h).len(),
                resample::CANON * resample::CANON,
                "{w}x{h} did not normalise to the canonical plane"
            );
        }
    }
}
