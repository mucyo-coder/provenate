//! Separable tent-filter resampling of a single-channel float plane.
//!
//! This exists so that the watermark can be read out of an image that has been
//! resized. The watermark is carried in 8x8 DCT blocks laid out on the pixel
//! grid, and before this module the grid was anchored to absolute pixel
//! coordinates: the block at (0,0) started at pixel (0,0) and the bit a block
//! carried was `(row * blocks_per_row + col) % CODE_BITS`. Resizing an image
//! moved every block boundary *and* changed `blocks_per_row`, so the reader
//! both sampled across block edges and attributed each block to the wrong bit.
//! A one per cent resize was enough to destroy detection outright.
//!
//! The fix is to stop anchoring to pixels. Both the embedder and the extractor
//! now resample the luma plane to one fixed canonical size and work there, so
//! the block grid is a property of the *marking*, not of the delivered file.
//! Any uniform rescale maps back onto the same grid.
//!
//! That only holds if both sides resample identically, which is why this lives
//! in the shared crate and not in either caller. The extractor is public and
//! the embedder is not; if they ever disagreed about geometry by a single pixel
//! the mark would become unreadable and nothing in either repo's tests would
//! necessarily say so. `watermark::tests` and the engine's
//! `embed_then_core_extracts` both run through this code for that reason.
//!
//! # Why a tent filter with scale-aware support
//!
//! Plain bilinear sampling is correct when enlarging and wrong when shrinking:
//! it reads one source neighbourhood per destination pixel and ignores every
//! other source pixel, so a 4000px image reduced to 512px aliases badly, and
//! aliasing in the mid-band is exactly where the watermark lives. Widening the
//! filter support in proportion to the reduction averages the source pixels
//! that fall under each destination pixel instead of point-sampling them.
//! Enlarging keeps unit support, where the tent degenerates to bilinear.

/// Edge of the canonical square both sides work on, in pixels.
///
/// 512 gives 64x64 = 4096 blocks, so 25 votes per bit after the 160-bit code
/// repeats. Larger would buy more votes but forces a bigger share of real
/// images to be enlarged into canonical space, and enlarging invents no signal.
pub const CANON: usize = 512;

/// One axis of a separable resample.
///
/// `src_n`/`dst_n` are lengths along the axis being resampled. Each plane needs
/// two strides: how far apart samples are *along* that axis, and how far apart
/// the parallel lines are. Keeping all four explicit is what lets the same
/// routine run the horizontal and vertical passes over row-major planes.
#[allow(clippy::too_many_arguments)]
fn axis(
    src: &[f32],
    src_n: usize,
    dst_n: usize,
    lines: usize,
    src_step: usize,
    src_line: usize,
    dst_step: usize,
    dst_line: usize,
    out: &mut [f32],
) {
    let ratio = src_n as f32 / dst_n as f32;
    // Shrinking widens the filter so every source pixel under a destination
    // pixel contributes; enlarging leaves it at unit width (plain bilinear).
    let support = ratio.max(1.0);
    let inv = 1.0 / support;

    for d in 0..dst_n {
        // Destination pixel centres map to source centres, hence the halves.
        let centre = (d as f32 + 0.5) * ratio - 0.5;
        let first = ((centre - support).ceil() as isize).max(0) as usize;
        let last = ((centre + support).floor() as isize)
            .min(src_n as isize - 1)
            .max(0) as usize;

        // Weights depend only on the position along the axis, so compute them
        // once per destination sample rather than once per line.
        let mut taps: Vec<(usize, f32)> = Vec::new();
        let mut wsum = 0f32;
        for s in first..=last {
            let t = ((s as f32 - centre) * inv).abs();
            if t >= 1.0 {
                continue;
            }
            let weight = 1.0 - t; // tent
            taps.push((s, weight));
            wsum += weight;
        }
        // Empty only if the window caught no sample, which the clamping above
        // makes impossible; guard rather than emit a NaN that would propagate
        // silently through the DCT.
        if wsum <= 0.0 {
            taps.push((centre.round().clamp(0.0, src_n as f32 - 1.0) as usize, 1.0));
            wsum = 1.0;
        }

        for l in 0..lines {
            let mut acc = 0f32;
            for &(s, weight) in &taps {
                acc += src[l * src_line + s * src_step] * weight;
            }
            out[l * dst_line + d * dst_step] = acc / wsum;
        }
    }
}

/// Resample a `sw x sh` plane to `dw x dh`.
pub fn plane(src: &[f32], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<f32> {
    debug_assert_eq!(src.len(), sw * sh);
    if sw == dw && sh == dh {
        return src.to_vec();
    }
    // Horizontal into a dw-wide, sh-tall intermediate, then vertical.
    let mut mid = vec![0f32; sh * dw];
    axis(src, sw, dw, sh, 1, sw, 1, dw, &mut mid);
    let mut out = vec![0f32; dh * dw];
    axis(&mid, sh, dh, dw, dw, 1, dw, 1, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_when_sizes_match() {
        let src: Vec<f32> = (0..64).map(|i| i as f32).collect();
        assert_eq!(plane(&src, 8, 8, 8, 8), src);
    }

    #[test]
    fn preserves_a_constant_plane() {
        // A flat field must stay flat at any size: if the weights did not sum
        // to one the watermark residual would gain a DC offset and tint the image.
        let src = vec![128.0f32; 40 * 30];
        for (dw, dh) in [(13, 9), (80, 61), (40, 30)] {
            for v in plane(&src, 40, 30, dw, dh) {
                assert!((v - 128.0).abs() < 1e-3, "{v} at {dw}x{dh}");
            }
        }
    }

    #[test]
    fn round_trip_keeps_low_frequency_structure() {
        // A gentle gradient survives a shrink and a regrow; this is the
        // property the watermark relies on, since its carrier is mid-band.
        let (w, h) = (64usize, 64usize);
        let src: Vec<f32> = (0..w * h)
            .map(|i| 128.0 + 60.0 * ((i % w) as f32 / w as f32 - 0.5))
            .collect();
        let small = plane(&src, w, h, 32, 32);
        let back = plane(&small, 32, 32, w, h);
        let err: f32 = src
            .iter()
            .zip(&back)
            .map(|(a, b)| (a - b).abs())
            .sum::<f32>()
            / (w * h) as f32;
        assert!(err < 2.0, "mean abs error {err}");
    }

    #[test]
    fn downsampling_averages_rather_than_point_samples() {
        // Alternating columns must average to the mean, not alias to one of the
        // two values. Point sampling would return 0 or 255 here.
        let (w, h) = (64usize, 4usize);
        let src: Vec<f32> = (0..w * h)
            .map(|i| if (i % w) % 2 == 0 { 0.0 } else { 255.0 })
            .collect();
        for v in plane(&src, w, h, 8, 4) {
            assert!((v - 127.5).abs() < 20.0, "aliased to {v}");
        }
    }
}
