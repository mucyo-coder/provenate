//! Hash-chained, append-only evidence log.
//!
//! A regulator's question is not "can you mark files?" but "prove that this
//! output was marked, when you say it was." A plain log answers that only if you
//! trust whoever holds it. Chaining each entry into the previous one means an
//! entry cannot be removed or edited without breaking every hash after it, so
//! the log is evidence rather than an assertion.
//!
//! Stored as JSON Lines so it can be tailed, shipped to a SIEM, and read by
//! anything.

use provenate_core::manifest::hex;
use provenate_core::time::{format_rfc3339, unix_now};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;

pub const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub seq: u64,
    pub at: String,
    pub event: String,
    pub input_sha256: String,
    pub output_sha256: String,
    pub pixel_hash: String,
    pub fingerprint: String,
    pub watermark_id: String,
    pub licensee: String,
    pub prev: String,
    /// SHA-256 over every field above, in canonical order.
    pub hash: String,
}

fn digest_fields(e: &Entry) -> String {
    let mut h = Sha256::new();
    h.update(b"provenate-evidence-v1\n");
    for part in [
        e.seq.to_string().as_str(),
        e.at.as_str(),
        e.event.as_str(),
        e.input_sha256.as_str(),
        e.output_sha256.as_str(),
        e.pixel_hash.as_str(),
        e.fingerprint.as_str(),
        e.watermark_id.as_str(),
        e.licensee.as_str(),
        e.prev.as_str(),
    ] {
        h.update(part.as_bytes());
        h.update(b"\x1f");
    }
    format!("{:x}", h.finalize())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

pub fn read_all(path: &Path) -> std::io::Result<Vec<Entry>> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let f = std::fs::File::open(path)?;
    let mut out = Vec::new();
    for line in BufReader::new(f).lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Entry>(&line) {
            Ok(e) => out.push(e),
            Err(e) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("evidence log line is not a valid entry: {e}"),
                ))
            }
        }
    }
    Ok(out)
}

/// Append an entry, chaining it to whatever is already there.
#[allow(clippy::too_many_arguments)]
pub fn append(
    path: &Path,
    event: &str,
    input: &[u8],
    output: &[u8],
    pixel_hash: &str,
    fingerprint: &str,
    watermark_id: &[u8; 16],
    licensee: &str,
) -> std::io::Result<Entry> {
    let existing = read_all(path)?;
    let (seq, prev) = match existing.last() {
        Some(e) => (e.seq + 1, e.hash.clone()),
        None => (0, GENESIS.to_string()),
    };

    let mut entry = Entry {
        seq,
        at: format_rfc3339(unix_now()),
        event: event.to_string(),
        input_sha256: sha256_hex(input),
        output_sha256: sha256_hex(output),
        pixel_hash: pixel_hash.to_string(),
        fingerprint: fingerprint.to_string(),
        watermark_id: hex(watermark_id),
        licensee: licensee.to_string(),
        prev,
        hash: String::new(),
    };
    entry.hash = digest_fields(&entry);

    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir)?;
        }
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    writeln!(f, "{}", serde_json::to_string(&entry)?)?;
    Ok(entry)
}

#[derive(Debug, PartialEq)]
pub enum ChainStatus {
    Valid { entries: usize },
    Broken { at_seq: u64, reason: String },
}

/// Walk the chain and confirm nothing has been edited or removed.
pub fn verify_chain(entries: &[Entry]) -> ChainStatus {
    let mut prev = GENESIS.to_string();
    for (i, e) in entries.iter().enumerate() {
        if e.seq != i as u64 {
            return ChainStatus::Broken {
                at_seq: e.seq,
                reason: format!("expected sequence {i}, found {}", e.seq),
            };
        }
        if e.prev != prev {
            return ChainStatus::Broken {
                at_seq: e.seq,
                reason: "previous-hash link does not match the entry before it".into(),
            };
        }
        if digest_fields(e) != e.hash {
            return ChainStatus::Broken {
                at_seq: e.seq,
                reason: "entry hash does not match its contents; this entry was edited".into(),
            };
        }
        prev = e.hash.clone();
    }
    ChainStatus::Valid {
        entries: entries.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        p.push(format!(
            "provenate-ev-{}-{}.jsonl",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_file(&p);
        p
    }

    fn add(path: &Path, n: u8) {
        append(path, "mark", &[n], &[n, n], "ph", "fp", &[n; 16], "cust_1").unwrap();
    }

    #[test]
    fn chain_of_appends_validates() {
        let p = tmp("ok");
        for i in 0..5 {
            add(&p, i);
        }
        let entries = read_all(&p).unwrap();
        assert_eq!(entries.len(), 5);
        assert_eq!(entries[0].prev, GENESIS);
        assert_eq!(verify_chain(&entries), ChainStatus::Valid { entries: 5 });
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn editing_an_entry_breaks_the_chain() {
        let p = tmp("edit");
        for i in 0..3 {
            add(&p, i);
        }
        let mut entries = read_all(&p).unwrap();
        entries[1].pixel_hash = "tampered".into();
        match verify_chain(&entries) {
            ChainStatus::Broken { at_seq, .. } => assert_eq!(at_seq, 1),
            other => panic!("expected Broken, got {other:?}"),
        }
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn deleting_an_entry_breaks_the_chain() {
        let p = tmp("del");
        for i in 0..4 {
            add(&p, i);
        }
        let mut entries = read_all(&p).unwrap();
        entries.remove(2);
        assert!(matches!(verify_chain(&entries), ChainStatus::Broken { .. }));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn empty_log_is_valid() {
        assert_eq!(verify_chain(&[]), ChainStatus::Valid { entries: 0 });
    }
}
