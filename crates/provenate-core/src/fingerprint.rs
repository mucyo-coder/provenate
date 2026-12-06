//! 64-bit perceptual fingerprint (pHash).
//!
//! The third marking layer, and the only one that survives an attacker who
//! strips metadata *and* re-encodes hard enough to destroy the watermark. It
//! does not travel with the file at all: it is a property of how the image
//! looks, so a marked image can still be recognised against a record kept
//! elsewhere.
//!
//! Two images are considered the same work when their fingerprints differ by at
//! most a few bits of Hamming distance.

// These are separable 2D transforms: the loop counters are coordinates used
// to index several arrays at once, so an index is the clearest form and
// enumerate() would obscure the maths.
#![allow(clippy::needless_range_loop)]

use std::f32::consts::PI;

const SIDE: usize = 32;
const LOW: usize = 8;

/// Generic DCT-II along one axis for `SIDE`-length rows, orthonormality omitted
/// because only the ordering of coefficients against their median matters here.
fn dct_1d(input: &[f32; SIDE]) -> [f32; SIDE] {
    let mut out = [0f32; SIDE];
    for (u, o) in out.iter_mut().enumerate() {
        let mut s = 0f32;
        for (x, v) in input.iter().enumerate() {
            s += v * (((2 * x + 1) as f32) * (u as f32) * PI / (2.0 * SIDE as f32)).cos();
        }
        *o = s;
    }
    out
}

/// Box-filter downsample of an RGB8 buffer to `SIDE x SIDE` greyscale.
fn to_small_grey(w: u32, h: u32, data: &[u8]) -> [f32; SIDE * SIDE] {
    let mut out = [0f32; SIDE * SIDE];
    let stride = w as usize * 3;
    for (gy, row) in (0..SIDE).zip(0..SIDE) {
        let _ = row;
        let y0 = gy * h as usize / SIDE;
        let y1 = (((gy + 1) * h as usize) / SIDE).max(y0 + 1);
        for gx in 0..SIDE {
            let x0 = gx * w as usize / SIDE;
            let x1 = (((gx + 1) * w as usize) / SIDE).max(x0 + 1);
            let mut sum = 0f32;
            let mut n = 0f32;
            for y in y0..y1.min(h as usize) {
                for x in x0..x1.min(w as usize) {
                    let o = y * stride + x * 3;
                    sum += 0.299 * data[o] as f32
                        + 0.587 * data[o + 1] as f32
                        + 0.114 * data[o + 2] as f32;
                    n += 1.0;
                }
            }
            out[gy * SIDE + gx] = if n > 0.0 { sum / n } else { 0.0 };
        }
    }
    out
}

/// Compute the 64-bit perceptual fingerprint of an RGB8 image.
pub fn compute(w: u32, h: u32, data: &[u8]) -> u64 {
    let small = to_small_grey(w, h, data);

    // Separable 2D DCT.
    let mut rows = [[0f32; SIDE]; SIDE];
    for y in 0..SIDE {
        let mut row = [0f32; SIDE];
        row.copy_from_slice(&small[y * SIDE..(y + 1) * SIDE]);
        rows[y] = dct_1d(&row);
    }
    let mut coef = [[0f32; SIDE]; SIDE];
    for x in 0..SIDE {
        let mut col = [0f32; SIDE];
        for y in 0..SIDE {
            col[y] = rows[y][x];
        }
        let c = dct_1d(&col);
        for y in 0..SIDE {
            coef[y][x] = c[y];
        }
    }

    // Low-frequency 8x8 block, excluding DC which only carries overall brightness.
    let mut vals = Vec::with_capacity(LOW * LOW - 1);
    for y in 0..LOW {
        for x in 0..LOW {
            if x == 0 && y == 0 {
                continue;
            }
            vals.push(coef[y][x]);
        }
    }
    let mut sorted = vals.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = sorted[sorted.len() / 2];

    let mut bits = 0u64;
    for (i, v) in vals.iter().enumerate().take(64) {
        if *v > median {
            bits |= 1 << i;
        }
    }
    bits
}

/// Bits that differ between two fingerprints.
pub fn hamming(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

pub fn to_hex(fp: u64) -> String {
    format!("{fp:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gradient(w: u32, h: u32, shift: u8) -> Vec<u8> {
        let mut v = vec![0u8; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let o = ((y * w + x) * 3) as usize;
                let g = (((x * 255) / w) as u8).wrapping_add(shift);
                v[o] = g;
                v[o + 1] = g / 2;
                v[o + 2] = 255 - g;
            }
        }
        v
    }

    #[test]
    fn identical_images_match_exactly() {
        let a = gradient(256, 256, 0);
        assert_eq!(compute(256, 256, &a), compute(256, 256, &a));
    }

    #[test]
    fn same_image_at_different_scale_stays_close() {
        let big = gradient(512, 512, 0);
        let small = gradient(128, 128, 0);
        let d = hamming(compute(512, 512, &big), compute(128, 128, &small));
        assert!(d <= 6, "hamming distance was {d}, expected a near match");
    }

    #[test]
    fn different_images_are_far_apart() {
        let a = gradient(256, 256, 0);
        let mut b = vec![0u8; 256 * 256 * 3];
        for (i, px) in b.chunks_mut(3).enumerate() {
            let v = (((i / 256) * 255) / 256) as u8;
            px[0] = 255 - v;
            px[1] = v;
            px[2] = v / 3;
        }
        let d = hamming(compute(256, 256, &a), compute(256, 256, &b));
        assert!(d >= 10, "hamming distance was only {d}");
    }
}
