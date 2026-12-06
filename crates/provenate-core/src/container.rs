//! Reading and writing a manifest inside a PNG or JPEG container.
//!
//! Deliberately hand-rolled rather than delegated to an image library, because
//! the whole point is to preserve the original pixel bytes untouched while
//! inserting or removing one metadata record. Re-encoding through a decoder
//! would change the pixels and break the hard binding.
//!
//! `strip` exists so that the test suite, and the demo, can reproduce exactly
//! what a CDN does to a file. That behaviour is the reason this product has a
//! watermark layer at all, so it needs to be reproducible on demand.

use crate::crc::crc32;
use crate::error::{Error, Result};

/// Keyword used for the PNG `iTXt` chunk and the JPEG `APP11` identifier.
pub const MARKER: &str = "provenate";

const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Png,
    Jpeg,
}

pub fn detect(bytes: &[u8]) -> Result<Format> {
    if bytes.len() >= 8 && bytes[..8] == PNG_SIG {
        Ok(Format::Png)
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        Ok(Format::Jpeg)
    } else {
        Err(Error::UnsupportedFormat(
            "file is neither PNG nor JPEG".into(),
        ))
    }
}

// ---------------------------------------------------------------- PNG

fn png_chunks(bytes: &[u8]) -> Result<Vec<(usize, usize, [u8; 4])>> {
    let mut out = Vec::new();
    let mut i = PNG_SIG.len();
    while i + 8 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]) as usize;
        let ty = [bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]];
        let total = 12 + len;
        if i + total > bytes.len() {
            return Err(Error::MalformedPng(format!(
                "chunk at offset {i} claims {len} bytes, past end of file"
            )));
        }
        out.push((i, total, ty));
        if &ty == b"IEND" {
            break;
        }
        i += total;
    }
    if out.is_empty() {
        return Err(Error::MalformedPng("no chunks found".into()));
    }
    Ok(out)
}

fn png_itxt(payload: &str) -> Vec<u8> {
    let mut data = Vec::new();
    data.extend_from_slice(MARKER.as_bytes());
    data.push(0); // keyword terminator
    data.push(0); // compression flag: uncompressed
    data.push(0); // compression method
    data.push(0); // empty language tag
    data.push(0); // empty translated keyword
    data.extend_from_slice(payload.as_bytes());

    let mut chunk = Vec::with_capacity(data.len() + 12);
    chunk.extend_from_slice(&(data.len() as u32).to_be_bytes());
    chunk.extend_from_slice(b"iTXt");
    chunk.extend_from_slice(&data);
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(b"iTXt");
    crc_input.extend_from_slice(&data);
    chunk.extend_from_slice(&crc32(&crc_input).to_be_bytes());
    chunk
}

fn png_is_ours(bytes: &[u8], start: usize, total: usize) -> bool {
    let ty = &bytes[start + 4..start + 8];
    if ty != b"iTXt" {
        return false;
    }
    let data = &bytes[start + 8..start + total - 4];
    data.starts_with(MARKER.as_bytes()) && data.get(MARKER.len()) == Some(&0)
}

// ---------------------------------------------------------------- JPEG

/// Walk JPEG segments up to the start of scan data.
fn jpeg_segments(bytes: &[u8]) -> Result<Vec<(usize, usize, u8)>> {
    let mut out = Vec::new();
    let mut i = 2;
    while i + 1 < bytes.len() {
        if bytes[i] != 0xFF {
            return Err(Error::MalformedJpeg(format!(
                "expected a marker at offset {i}, found {:#04x}",
                bytes[i]
            )));
        }
        let marker = bytes[i + 1];
        // Standalone markers carry no length field.
        if marker == 0x01 || (0xD0..=0xD9).contains(&marker) {
            out.push((i, 2, marker));
            i += 2;
            continue;
        }
        if i + 3 >= bytes.len() {
            break;
        }
        let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
        if len < 2 || i + 2 + len > bytes.len() {
            return Err(Error::MalformedJpeg(format!(
                "segment at offset {i} has implausible length {len}"
            )));
        }
        out.push((i, 2 + len, marker));
        if marker == 0xDA {
            break; // start of scan; entropy-coded data follows
        }
        i += 2 + len;
    }
    Ok(out)
}

fn jpeg_is_ours(bytes: &[u8], start: usize, total: usize, marker: u8) -> bool {
    if marker != 0xEB {
        return false;
    }
    let data = &bytes[start + 4..start + total];
    data.starts_with(MARKER.as_bytes()) && data.get(MARKER.len()) == Some(&0)
}

fn jpeg_app11(payload: &str) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    data.extend_from_slice(MARKER.as_bytes());
    data.push(0);
    data.extend_from_slice(payload.as_bytes());
    let len = data.len() + 2;
    if len > 65_535 {
        return Err(Error::Other(format!(
            "manifest is {} bytes, too large for a single JPEG APP segment",
            data.len()
        )));
    }
    let mut seg = Vec::with_capacity(len + 2);
    seg.extend_from_slice(&[0xFF, 0xEB]);
    seg.extend_from_slice(&(len as u16).to_be_bytes());
    seg.extend_from_slice(&data);
    Ok(seg)
}

// ---------------------------------------------------------------- public API

/// Insert `payload`, replacing any manifest already present.
pub fn embed(bytes: &[u8], payload: &str) -> Result<Vec<u8>> {
    let cleaned = strip(bytes)?;
    match detect(&cleaned)? {
        Format::Png => {
            let chunks = png_chunks(&cleaned)?;
            // Place it immediately before IEND so decoders that stop early are unaffected.
            let (iend_at, _, _) = *chunks
                .last()
                .filter(|(_, _, ty)| ty == b"IEND")
                .ok_or_else(|| Error::MalformedPng("no IEND chunk".into()))?;
            let mut out = Vec::with_capacity(cleaned.len() + payload.len() + 64);
            out.extend_from_slice(&cleaned[..iend_at]);
            out.extend_from_slice(&png_itxt(payload));
            out.extend_from_slice(&cleaned[iend_at..]);
            Ok(out)
        }
        Format::Jpeg => {
            let seg = jpeg_app11(payload)?;
            let mut out = Vec::with_capacity(cleaned.len() + seg.len());
            out.extend_from_slice(&cleaned[..2]); // SOI
            out.extend_from_slice(&seg);
            out.extend_from_slice(&cleaned[2..]);
            Ok(out)
        }
    }
}

/// Read the manifest payload back out, if one is present.
pub fn extract(bytes: &[u8]) -> Result<String> {
    match detect(bytes)? {
        Format::Png => {
            for (start, total, _) in png_chunks(bytes)? {
                if png_is_ours(bytes, start, total) {
                    let data = &bytes[start + 8..start + total - 4];
                    // keyword \0 compflag compmethod lang\0 trans\0
                    let text_at = MARKER.len() + 5;
                    let text = data
                        .get(text_at..)
                        .ok_or_else(|| Error::ManifestParse("iTXt chunk truncated".into()))?;
                    return String::from_utf8(text.to_vec())
                        .map_err(|e| Error::ManifestParse(e.to_string()));
                }
            }
            Err(Error::NoManifest)
        }
        Format::Jpeg => {
            for (start, total, marker) in jpeg_segments(bytes)? {
                if jpeg_is_ours(bytes, start, total, marker) {
                    let data = &bytes[start + 4..start + total];
                    let text = &data[MARKER.len() + 1..];
                    return String::from_utf8(text.to_vec())
                        .map_err(|e| Error::ManifestParse(e.to_string()));
                }
            }
            Err(Error::NoManifest)
        }
    }
}

/// Remove any Provenate manifest, leaving pixels untouched.
///
/// This is what a CDN does to your file. It is public API because customers
/// need to be able to reproduce the failure themselves.
pub fn strip(bytes: &[u8]) -> Result<Vec<u8>> {
    match detect(bytes)? {
        Format::Png => {
            let mut out = Vec::with_capacity(bytes.len());
            out.extend_from_slice(&PNG_SIG);
            for (start, total, _) in png_chunks(bytes)? {
                if !png_is_ours(bytes, start, total) {
                    out.extend_from_slice(&bytes[start..start + total]);
                }
            }
            Ok(out)
        }
        Format::Jpeg => {
            let segs = jpeg_segments(bytes)?;
            let mut out = Vec::with_capacity(bytes.len());
            out.extend_from_slice(&bytes[..2]);
            let mut tail_from = bytes.len();
            for (start, total, marker) in &segs {
                if jpeg_is_ours(bytes, *start, *total, *marker) {
                    continue;
                }
                out.extend_from_slice(&bytes[*start..*start + *total]);
                if *marker == 0xDA {
                    tail_from = *start + *total;
                }
            }
            if tail_from < bytes.len() {
                out.extend_from_slice(&bytes[tail_from..]);
            }
            Ok(out)
        }
    }
}

pub fn has_manifest(bytes: &[u8]) -> bool {
    extract(bytes).is_ok()
}
