//! The free verifier. MIT licensed, and deliberately good.
//!
//! This crate is the whole marketing budget. It answers one question — "is this
//! file marked, and will the marking survive?" — and it answers it about files the
//! caller produced with any tool, not only with Provenate.
//!
//! The commercially important behaviour is [`Verdict::Fragile`]. A file carrying a
//! valid manifest and no watermark is marked *today* and unmarked the moment a CDN
//! touches it. Most implementations are in exactly that state and do not know,
//! because nothing in the ecosystem tells them. Saying so plainly, for free, in a
//! tool anyone can run in CI, is more persuasive than any sales claim.

use provenate_core::{container, fingerprint, manifest, watermark, Error};
use serde::{Deserialize, Serialize};

/// Overall outcome. Maps onto the CLI's exit code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    /// Marked in a way that survives metadata stripping.
    Durable,
    /// Marked, but the marking is metadata-only and will not survive a CDN.
    Fragile,
    /// Not detectably marked at all.
    Unmarked,
    /// Marking is present but broken: bad signature, failed binding, untrusted signer.
    Invalid,
}

impl Verdict {
    pub fn exit_code(&self) -> i32 {
        match self {
            Verdict::Durable => 0,
            Verdict::Fragile => 1,
            Verdict::Unmarked => 2,
            Verdict::Invalid => 3,
        }
    }

    pub fn headline(&self) -> &'static str {
        match self {
            Verdict::Durable => "DURABLE — marked, and the marking survives metadata stripping",
            Verdict::Fragile => "FRAGILE — marked only in metadata; a CDN will erase this",
            Verdict::Unmarked => "UNMARKED — no Article 50 marking detected",
            Verdict::Invalid => "INVALID — marking is present but does not validate",
        }
    }
}

/// One machine-readable observation. Every `code` has its own docs page.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Finding {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remedy: Option<String>,
}

impl Finding {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            remedy: None,
        }
    }
    fn with_remedy(mut self, remedy: impl Into<String>) -> Self {
        self.remedy = Some(remedy.into());
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestReport {
    pub present: bool,
    pub signature_valid: bool,
    pub signer_trusted: bool,
    pub hard_binding_ok: bool,
    /// The binding failed, but the watermark named in this manifest is still in
    /// the pixels, so the manifest is this file's own, merely out of date.
    pub binding_stale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declares_ai_generated: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatermarkReport {
    pub present: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload_hex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub votes_per_bit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    pub schema: &'static str,
    pub verdict: Verdict,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub manifest: ManifestReport,
    pub watermark: WatermarkReport,
    pub fingerprint: String,
    pub findings: Vec<Finding>,
}

/// Verify a file's marking. `trust` may be empty, in which case signer trust is
/// reported as unverified rather than failed.
pub fn verify(bytes: &[u8], trust: &manifest::TrustList) -> Result<Report, Error> {
    let format = match container::detect(bytes)? {
        container::Format::Png => "png",
        container::Format::Jpeg => "jpeg",
    };
    let decoded = provenate_core::decode(bytes)?;
    let mut findings = Vec::new();

    // ---- layer 1: the manifest
    let store = manifest::NativeStore;
    let mut mr = ManifestReport {
        present: false,
        signature_valid: false,
        signer_trusted: false,
        hard_binding_ok: false,
        binding_stale: false,
        signer: None,
        created: None,
        generator: None,
        declares_ai_generated: None,
    };
    let mut manifest_broken = false;
    // A hard-binding failure is kept apart from the other manifest faults.
    // The others mean the record cannot be trusted; this one only means the
    // pixels moved after signing, which is what every resize and re-encode
    // does. Which of those it is cannot be decided until the watermark has
    // been read, so the decision is deferred to the verdict.
    let mut binding_stale = false;
    let mut manifest_watermark_id: Option<String> = None;

    match manifest::ManifestStore::read(&store, bytes) {
        Ok(sm) => {
            mr.present = true;
            mr.signer = Some(sm.manifest.signer.clone());
            mr.created = Some(sm.manifest.created.clone());
            mr.generator = Some(sm.manifest.generator.clone());
            mr.declares_ai_generated = Some(sm.manifest.claim.ai_generated);
            manifest_watermark_id = Some(sm.manifest.watermark_id.clone());

            match manifest::verify_signature(&sm) {
                Ok(()) => mr.signature_valid = true,
                Err(_) => {
                    manifest_broken = true;
                    findings.push(
                        Finding::new("M003", "manifest signature is not valid")
                            .with_remedy("the file was altered after signing, or the manifest was copied from another file"),
                    );
                }
            }

            if trust.is_empty() {
                findings.push(Finding::new(
                    "M006",
                    "no trust list supplied, so the signer's identity was not checked",
                ));
            } else if trust.contains(&sm.manifest.signer) {
                mr.signer_trusted = true;
            } else {
                manifest_broken = true;
                findings.push(
                    Finding::new("M004", "manifest signer is not in the supplied trust list")
                        .with_remedy("add the signer's public key to the trust list, or re-mark with a trusted key"),
                );
            }

            match manifest::verify_hard_binding(&sm, decoded.w, decoded.h, &decoded.rgb) {
                Ok(()) => mr.hard_binding_ok = true,
                // The finding is raised later: whether this is damage or
                // just a processed file cannot be told without the watermark.
                Err(_) => binding_stale = true,
            }

            if sm.manifest.claim.ai_generated {
                findings.push(Finding::new(
                    "M007",
                    format!(
                        "manifest declares AI-generated content: \"{}\"",
                        sm.manifest.claim.disclosure
                    ),
                ));
            }
        }
        Err(Error::NoManifest) => {
            findings.push(
                Finding::new("M001", "no manifest found in this file").with_remedy(
                    "metadata may have been stripped in transit, or the file was never marked",
                ),
            );
        }
        Err(e) => {
            manifest_broken = true;
            findings.push(
                Finding::new("M002", format!("a manifest is present but unreadable: {e}"))
                    .with_remedy("the metadata record is corrupt; re-mark the original"),
            );
        }
    }

    // ---- layer 2: the watermark
    let wm = watermark::extract(decoded.w, decoded.h, &decoded.rgb);
    let wr = match &wm {
        Some(e) => WatermarkReport {
            present: true,
            payload_hex: Some(manifest::hex(&e.payload)),
            confidence: Some(e.confidence),
            votes_per_bit: Some(e.votes_per_bit),
        },
        None => WatermarkReport {
            present: false,
            payload_hex: None,
            confidence: None,
            votes_per_bit: None,
        },
    };

    if wm.is_some() {
        findings.push(Finding::new(
            "W002",
            "an invisible watermark is present in the pixels",
        ));
    } else {
        findings.push(
            Finding::new("W001", "no invisible watermark found in the pixels")
                .with_remedy(
                    "metadata-only marking is erased by most CDNs and CMSs. \
                     Add a pixel watermark so the marking survives: https://provenate.dev/docs/why-metadata-is-not-enough",
                ),
        );
    }

    // ---- layer 3: the fingerprint, always computable
    let fp = fingerprint::compute(decoded.w, decoded.h, &decoded.rgb);

    // ---- a stale binding: whose manifest is this?
    //
    // The verdict is INVALID either way, and deliberately so. Once the
    // watermark began surviving resizes it became tempting to treat a stale
    // binding as harmless whenever the watermark still matched -- a resized
    // file would then stay DURABLE. The trouble is that a repainted file looks
    // exactly the same from here: binding broken, watermark intact. Nothing
    // available at this layer tells the two apart. The perceptual fingerprint
    // cannot: it is 64 bits and does not move for a black square covering a
    // tenth of the image.
    //
    // So this stays conservative. A compliance tool that passes an edited file
    // is worse than one that fails a resized file, because the first failure is
    // silent and the second comes with instructions.
    //
    // What the watermark can settle is *whose* manifest it is, which decides
    // what the operator should do about it.
    if binding_stale {
        manifest_broken = true;
        let belongs = match (&wm, &manifest_watermark_id) {
            (Some(e), Some(id)) => manifest::hex(&e.payload).eq_ignore_ascii_case(id),
            _ => false,
        };
        if belongs {
            mr.binding_stale = true;
            findings.push(
                Finding::new(
                    "M008",
                    "the manifest is this file's own, but the pixels have changed since \
                     it was signed",
                )
                .with_remedy(
                    "the file was resized, re-encoded or edited after marking. Mark last, \
                     or re-mark this rendition. The watermark is still readable, so the \
                     content remains marked even while the manifest does not validate",
                ),
            );
        } else {
            findings.push(
                Finding::new("M005", "hard binding failed: pixels changed after signing")
                    .with_remedy("re-mark the file after any resize, crop or re-encode"),
            );
        }
    }

    // ---- verdict
    let verdict = if manifest_broken {
        Verdict::Invalid
    } else if wm.is_some() {
        Verdict::Durable
    } else if mr.present {
        Verdict::Fragile
    } else {
        Verdict::Unmarked
    };

    Ok(Report {
        schema: "provenate.verify/0.1",
        verdict,
        format: format.to_string(),
        width: decoded.w,
        height: decoded.h,
        manifest: mr,
        watermark: wr,
        fingerprint: fingerprint::to_hex(fp),
        findings,
    })
}

/// Human-readable rendering, answer first.
pub fn render_text(r: &Report, path: &str) -> String {
    let mut s = String::new();
    s.push_str(&format!("{}\n\n", r.verdict.headline()));
    s.push_str(&format!("  file         {path}\n"));
    s.push_str(&format!(
        "  format       {} {}x{}\n",
        r.format, r.width, r.height
    ));
    s.push_str(&format!(
        "  manifest     {}\n",
        if r.manifest.present {
            format!(
                "present (signature {}, binding {})",
                if r.manifest.signature_valid {
                    "valid"
                } else {
                    "INVALID"
                },
                if r.manifest.hard_binding_ok {
                    "ok"
                } else if r.manifest.binding_stale {
                    "stale, file processed since signing"
                } else {
                    "FAILED"
                }
            )
        } else {
            "absent".to_string()
        }
    ));
    s.push_str(&format!(
        "  watermark    {}\n",
        match (r.watermark.present, r.watermark.confidence) {
            (true, Some(c)) => format!("present (confidence {:.1}%)", c * 100.0),
            (true, None) => "present".to_string(),
            _ => "absent".to_string(),
        }
    ));
    s.push_str(&format!("  fingerprint  {}\n", r.fingerprint));
    if !r.findings.is_empty() {
        s.push('\n');
        for f in &r.findings {
            s.push_str(&format!("  [{}] {}\n", f.code, f.message));
            if let Some(rem) = &f.remedy {
                s.push_str(&format!("        -> {rem}\n"));
            }
        }
    }
    s
}
