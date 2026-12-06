//! 8x8 DCT-II and its inverse.
//!
//! Implemented here rather than pulled from a crate for two reasons: it is forty
//! lines, and it removes a dependency from the one code path that must stay
//! byte-stable across versions. If the DCT changes, every watermark ever written
//! becomes unreadable, so this file should be treated as frozen.

// These are separable 2D transforms: the loop counters are coordinates used
// to index several arrays at once, so an index is the clearest form and
// enumerate() would obscure the maths.
#![allow(clippy::needless_range_loop)]

use std::f32::consts::PI;

pub const N: usize = 8;

/// Precomputed cosine basis: `COS[u][x] = cos((2x+1) u pi / 16)`.
fn basis() -> &'static [[f32; N]; N] {
    use std::sync::OnceLock;
    static B: OnceLock<[[f32; N]; N]> = OnceLock::new();
    B.get_or_init(|| {
        let mut b = [[0f32; N]; N];
        for u in 0..N {
            for x in 0..N {
                b[u][x] = (((2 * x + 1) as f32) * (u as f32) * PI / 16.0).cos();
            }
        }
        b
    })
}

#[inline]
fn alpha(u: usize) -> f32 {
    if u == 0 {
        (1.0f32 / N as f32).sqrt()
    } else {
        (2.0f32 / N as f32).sqrt()
    }
}

/// Forward 2D DCT-II of an 8x8 block, orthonormal scaling.
pub fn forward(block: &[f32; N * N]) -> [f32; N * N] {
    let b = basis();
    // Rows then columns, which is O(2 N^3) instead of O(N^4).
    let mut tmp = [0f32; N * N];
    for y in 0..N {
        for u in 0..N {
            let mut s = 0f32;
            for x in 0..N {
                s += block[y * N + x] * b[u][x];
            }
            tmp[y * N + u] = s * alpha(u);
        }
    }
    let mut out = [0f32; N * N];
    for u in 0..N {
        for v in 0..N {
            let mut s = 0f32;
            for y in 0..N {
                s += tmp[y * N + u] * b[v][y];
            }
            out[v * N + u] = s * alpha(v);
        }
    }
    out
}

/// Inverse 2D DCT-II of an 8x8 coefficient block.
pub fn inverse(coef: &[f32; N * N]) -> [f32; N * N] {
    let b = basis();
    let mut tmp = [0f32; N * N];
    for u in 0..N {
        for y in 0..N {
            let mut s = 0f32;
            for v in 0..N {
                s += coef[v * N + u] * alpha(v) * b[v][y];
            }
            tmp[y * N + u] = s;
        }
    }
    let mut out = [0f32; N * N];
    for y in 0..N {
        for x in 0..N {
            let mut s = 0f32;
            for u in 0..N {
                s += tmp[y * N + u] * alpha(u) * b[u][x];
            }
            out[y * N + x] = s;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_is_identity() {
        let mut block = [0f32; N * N];
        for (i, p) in block.iter_mut().enumerate() {
            *p = ((i * 37) % 256) as f32;
        }
        let back = inverse(&forward(&block));
        for i in 0..N * N {
            assert!(
                (block[i] - back[i]).abs() < 0.01,
                "coefficient {i} drifted: {} vs {}",
                block[i],
                back[i]
            );
        }
    }

    #[test]
    fn flat_block_has_only_dc() {
        let block = [128f32; N * N];
        let c = forward(&block);
        assert!((c[0] - 128.0 * 8.0).abs() < 0.01);
        for i in 1..N * N {
            assert!(c[i].abs() < 0.01, "coefficient {i} should be zero");
        }
    }
}
