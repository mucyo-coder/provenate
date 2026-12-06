//! End-to-end proof of the product's central claim.
//!
//! The pitch is: "a manifest alone is erased by your CDN, so we also write the
//! mark into the pixels." That claim has to be demonstrable, not asserted, and
//! these tests are the demonstration. If `survives_metadata_stripping` ever
//! fails, there is no product.

use provenate_core::manifest::{Claim, ManifestBuilder, ManifestStore, NativeStore, TrustList};
use provenate_engine::{
    generate_signing_key, public_key_b64, strip_metadata, Engine, MarkOptions, OutputFormat,
};
use provenate_license::Claims;
use provenate_verify::{verify, Verdict};

const NOW: i64 = 1_765_000_000;

/// A deterministic, textured test image. Flat images are an unrealistically easy
/// target because adaptive watermark strength floors out on them.
fn test_png(w: u32, h: u32) -> Vec<u8> {
    let mut buf = image::RgbImage::new(w, h);
    let mut seed = 0x1234_5678u32;
    for px in buf.pixels_mut() {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let n = (seed >> 24) as u8;
        *px = image::Rgb([n, n.wrapping_add(70), n.wrapping_sub(40)]);
    }
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(buf)
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn dev_vendor_key() -> ed25519_dalek::SigningKey {
    // Matches the committed development public key only in structure; the test
    // mints its own licences, which is the point of injecting the public key.
    ed25519_dalek::SigningKey::from_bytes(&[11u8; 32])
}

fn licensed_engine() -> Engine {
    let vk = dev_vendor_key();
    let token = provenate_license::issue(&vk, &Claims::trial("cust_test", NOW, 14)).unwrap();
    Engine::new(&token, &vk.verifying_key(), NOW).unwrap()
}

fn trust_for(key: &provenate_engine::SigningKey) -> TrustList {
    TrustList {
        keys: vec![public_key_b64(key)],
    }
}

#[test]
fn marking_produces_a_durable_verdict() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let png = test_png(512, 512);

    let res = eng.mark(&png, &key, &MarkOptions::default()).unwrap();
    let report = verify(&res.bytes, &trust_for(&key)).unwrap();

    assert_eq!(report.verdict, Verdict::Durable);
    assert!(report.manifest.present);
    assert!(report.manifest.signature_valid);
    assert!(report.manifest.signer_trusted);
    assert!(report.manifest.hard_binding_ok);
    assert!(report.watermark.present);
    assert_eq!(report.manifest.declares_ai_generated, Some(true));
}

/// The central claim of the entire business.
#[test]
fn survives_metadata_stripping() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let png = test_png(512, 512);

    let marked = eng.mark(&png, &key, &MarkOptions::default()).unwrap();
    let stripped = strip_metadata(&marked.bytes).unwrap();

    // The manifest is gone, exactly as a CDN would leave it.
    assert!(!provenate_core::container::has_manifest(&stripped));

    // The marking is not.
    let report = verify(&stripped, &trust_for(&key)).unwrap();
    assert!(
        !report.manifest.present,
        "manifest should have been stripped"
    );
    assert!(
        report.watermark.present,
        "watermark must survive metadata stripping or there is no product"
    );
    assert_eq!(report.verdict, Verdict::Durable);
    assert_eq!(
        report.watermark.payload_hex,
        Some(provenate_core::manifest::hex(&marked.watermark_id))
    );
}

/// A manifest-only file is what most implementations produce. The verifier has to
/// call that out, because that finding is the product's marketing.
#[test]
fn manifest_without_a_watermark_is_reported_fragile() {
    let key = generate_signing_key();
    let png = test_png(320, 320);
    let d = provenate_core::decode(&png).unwrap();
    let fp = provenate_core::fingerprint::compute(d.w, d.h, &d.rgb);

    let signed = ManifestBuilder {
        generator: "someone-elses-tool/1.0".into(),
        claim: Claim::default(),
    }
    .sign(&key, d.w, d.h, &d.rgb, fp, &[0u8; 16])
    .unwrap();
    let file = NativeStore.write(&png, &signed).unwrap();

    let report = verify(&file, &trust_for(&key)).unwrap();
    assert_eq!(report.verdict, Verdict::Fragile);
    assert!(report.manifest.present && report.manifest.signature_valid);
    assert!(!report.watermark.present);
    assert!(
        report.findings.iter().any(|f| f.code == "W001"),
        "the fragility finding must be present; it is the sales message"
    );
}

#[test]
fn unmarked_file_is_reported_unmarked() {
    let report = verify(&test_png(320, 320), &TrustList::default()).unwrap();
    assert_eq!(report.verdict, Verdict::Unmarked);
    assert!(report.findings.iter().any(|f| f.code == "M001"));
}

/// Lossy re-encoding is the harder robustness case, and the common one.
#[test]
fn watermark_survives_jpeg_encoding() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let png = test_png(640, 640);

    let opts = MarkOptions {
        format: OutputFormat::Jpeg { quality: 90 },
        ..Default::default()
    };
    let marked = eng.mark(&png, &key, &opts).unwrap();

    let report = verify(&marked.bytes, &trust_for(&key)).unwrap();
    assert_eq!(report.format, "jpeg");
    assert!(report.watermark.present, "watermark lost to JPEG encoding");
    // Hard binding holds because the manifest is signed over the *decoded* output.
    assert!(
        report.manifest.hard_binding_ok,
        "hard binding must be computed after encoding"
    );
    assert_eq!(report.verdict, Verdict::Durable);
}

#[test]
fn watermark_survives_a_jpeg_recompression_round() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let marked = eng
        .mark(&test_png(640, 640), &key, &MarkOptions::default())
        .unwrap();

    // Someone downstream re-saves the file at a lower quality.
    let d = provenate_core::decode(&marked.bytes).unwrap();
    let buf = image::RgbImage::from_raw(d.w, d.h, d.rgb.clone()).unwrap();
    let mut out = std::io::Cursor::new(Vec::new());
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80)
        .encode(&buf, d.w, d.h, image::ExtendedColorType::Rgb8)
        .unwrap();
    let recompressed = out.into_inner();

    let report = verify(&recompressed, &TrustList::default()).unwrap();
    assert!(
        report.watermark.present,
        "watermark lost to re-encoding at quality 80"
    );
    // Metadata is gone and the pixels moved, so only the watermark can carry the claim.
    assert_eq!(report.verdict, Verdict::Durable);
}

#[test]
fn an_expired_licence_refuses_to_mark() {
    let vk = dev_vendor_key();
    let token = provenate_license::issue(&vk, &Claims::trial("cust_test", NOW, 14)).unwrap();
    let err = Engine::new(&token, &vk.verifying_key(), NOW + 15 * 86_400).unwrap_err();
    assert!(
        matches!(err, provenate_license::LicenseError::Expired { .. }),
        "got {err:?}"
    );
}

#[test]
fn tampering_with_marked_pixels_breaks_the_hard_binding() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let marked = eng
        .mark(&test_png(320, 320), &key, &MarkOptions::default())
        .unwrap();

    // Repaint a corner, keeping the manifest in place.
    let mut d = provenate_core::decode(&marked.bytes).unwrap();
    for y in 0..32 {
        for x in 0..32 {
            let o = (y * d.w as usize + x) * 3;
            d.rgb[o] = 0;
            d.rgb[o + 1] = 0;
            d.rgb[o + 2] = 0;
        }
    }
    let repainted = provenate_core::encode_png(&d).unwrap();
    let manifest = provenate_core::container::extract(&marked.bytes).unwrap();
    let forged = provenate_core::container::embed(&repainted, &manifest).unwrap();

    let report = verify(&forged, &trust_for(&key)).unwrap();
    assert_eq!(report.verdict, Verdict::Invalid);
    assert!(report.findings.iter().any(|f| f.code == "M005"));
}

#[test]
fn an_untrusted_signer_is_rejected() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let marked = eng
        .mark(&test_png(320, 320), &key, &MarkOptions::default())
        .unwrap();

    let other = TrustList {
        keys: vec![public_key_b64(&generate_signing_key())],
    };
    let report = verify(&marked.bytes, &other).unwrap();
    assert_eq!(report.verdict, Verdict::Invalid);
    assert!(report.findings.iter().any(|f| f.code == "M004"));
}

#[test]
fn evidence_log_records_each_marking() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let mut log = std::env::temp_dir();
    log.push(format!("provenate-e2e-{}.jsonl", std::process::id()));
    let _ = std::fs::remove_file(&log);

    let opts = MarkOptions {
        evidence_log: Some(log.clone()),
        ..Default::default()
    };
    for _ in 0..3 {
        eng.mark(&test_png(320, 320), &key, &opts).unwrap();
    }

    let entries = provenate_engine::evidence::read_all(&log).unwrap();
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[2].licensee, "cust_test");
    assert_eq!(
        provenate_engine::evidence::verify_chain(&entries),
        provenate_engine::evidence::ChainStatus::Valid { entries: 3 }
    );
    let _ = std::fs::remove_file(&log);
}

#[test]
fn images_below_the_minimum_are_refused_with_a_clear_error() {
    let eng = licensed_engine();
    let key = generate_signing_key();
    let err = eng
        .mark(&test_png(64, 64), &key, &MarkOptions::default())
        .unwrap_err();
    assert!(
        matches!(err, provenate_core::Error::TooSmall { .. }),
        "got {err:?}"
    );
}
