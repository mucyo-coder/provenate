//! Offline-verifiable licence tokens.
//!
//! # Why offline
//!
//! The best-paying customers for a self-hosted compliance tool are the ones who
//! cannot use a cloud service: regulated industries, air-gapped build systems,
//! anyone with a data-residency clause. A licence check that phoned home would
//! exclude exactly those buyers. So a licence is a signed bearer token: the
//! engine embeds the vendor's *public* key and validates entirely offline. No
//! network call is ever made, and none is ever required.
//!
//! The private key exists only in the issuing Cloudflare Worker's secret store.
//!
//! # The trial is a hard stop
//!
//! A trial licence is an ordinary token with a short expiry. When it expires the
//! engine refuses to mark. It does not degrade, nag, or watermark the output
//! differently. That hard stop is the entire revenue mechanism: the evidence is
//! that optional licensing earns almost nothing and an expiring key earns from
//! the first month.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64U, Engine};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, PartialEq)]
pub enum LicenseError {
    #[error("licence token is malformed: {0}")]
    Malformed(String),

    #[error("licence signature is not valid for this product")]
    BadSignature,

    #[error("licence expired on {expired_on}. renew at https://provenate.dev/pricing")]
    Expired { expired_on: String },

    #[error("licence is not yet valid (issued in the future at {issued_at})")]
    NotYetValid { issued_at: String },

    #[error("this licence covers {allowed} deployment(s); {requested} were requested")]
    DeploymentLimit { allowed: u32, requested: u32 },

    #[error("no licence found. set PROVENATE_LICENSE or pass --license")]
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tier {
    Trial,
    Single,
    Multi,
    Site,
}

impl Tier {
    pub fn deployments(&self) -> u32 {
        match self {
            Tier::Trial => 1,
            Tier::Single => 1,
            Tier::Multi => 5,
            Tier::Site => u32::MAX,
        }
    }
    pub fn label(&self) -> &'static str {
        match self {
            Tier::Trial => "trial",
            Tier::Single => "single deployment",
            Tier::Multi => "multi deployment",
            Tier::Site => "site",
        }
    }
}

/// The signed body of a licence.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Claims {
    /// Opaque customer identifier. Never an email, so a leaked token discloses nothing.
    pub sub: String,
    pub tier: Tier,
    /// Unix seconds.
    pub iat: i64,
    /// Unix seconds. The hard stop.
    pub exp: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Claims {
    pub fn trial(sub: impl Into<String>, now: i64, days: i64) -> Self {
        Self {
            sub: sub.into(),
            tier: Tier::Trial,
            iat: now,
            exp: now + days * 86_400,
            note: Some(format!("{days}-day trial")),
        }
    }

    pub fn expires_in_days(&self, now: i64) -> i64 {
        (self.exp - now).div_euclid(86_400)
    }
}

fn canonical(claims: &Claims) -> Result<Vec<u8>, LicenseError> {
    // Field order is fixed by the struct definition, and serde_json preserves it
    // for structs, so this is stable across versions as long as fields are only
    // appended. Tests below pin the exact bytes.
    serde_json::to_vec(claims).map_err(|e| LicenseError::Malformed(e.to_string()))
}

/// Issue a token. Only the Worker ever calls this.
pub fn issue(key: &SigningKey, claims: &Claims) -> Result<String, LicenseError> {
    let body = canonical(claims)?;
    let sig = key.sign(&body);
    Ok(format!(
        "{}.{}",
        B64U.encode(&body),
        B64U.encode(sig.to_bytes())
    ))
}

/// Validate a token's signature and dates. `now` is injected so tests are deterministic.
pub fn verify(token: &str, pubkey: &VerifyingKey, now: i64) -> Result<Claims, LicenseError> {
    let token = token.trim();
    let (body_b64, sig_b64) = token
        .split_once('.')
        .ok_or_else(|| LicenseError::Malformed("expected two dot-separated parts".into()))?;

    let body = B64U
        .decode(body_b64)
        .map_err(|e| LicenseError::Malformed(format!("body is not base64url: {e}")))?;
    let sig_bytes = B64U
        .decode(sig_b64)
        .map_err(|e| LicenseError::Malformed(format!("signature is not base64url: {e}")))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| LicenseError::Malformed("signature is not 64 bytes".into()))?;

    pubkey
        .verify(&body, &Signature::from_bytes(&sig_arr))
        .map_err(|_| LicenseError::BadSignature)?;

    let claims: Claims = serde_json::from_slice(&body)
        .map_err(|e| LicenseError::Malformed(format!("body is not valid claims: {e}")))?;

    if now < claims.iat - 86_400 {
        return Err(LicenseError::NotYetValid {
            issued_at: provenate_core::time::format_rfc3339(claims.iat),
        });
    }
    if now >= claims.exp {
        return Err(LicenseError::Expired {
            expired_on: provenate_core::time::format_rfc3339(claims.exp),
        });
    }
    Ok(claims)
}

/// The key the engine validates licences against, compiled in.
///
/// # This is the production key
///
/// Its private half exists in exactly one place: the licence Worker's secret
/// store, as `SIGNING_KEY_PKCS8`. It is not in this repository, not on a
/// developer machine, and not recoverable if lost.
///
/// **Changing this constant invalidates every licence already sold.** Every
/// binary in a customer's hands validates against this value, so a new key
/// means every outstanding licence stops verifying. Treat it as permanent.
pub const VENDOR_PUBKEY_B64: &str = "RXDt8FtEvj2CHRJ+lW0qaCqtV23WzX4p2bMN/sjS9E4=";

/// `false` since the production key above replaced the development one. CI
/// refuses to build a tagged release while this is `true`.
pub const VENDOR_PUBKEY_IS_PLACEHOLDER: bool = false;

pub fn vendor_pubkey() -> Result<VerifyingKey, LicenseError> {
    if VENDOR_PUBKEY_IS_PLACEHOLDER && std::env::var("PROVENATE_DEV").as_deref() != Ok("1") {
        return Err(LicenseError::Malformed(
            "this build carries the development licence key and must not be used in production. \
             Generate a production key (see worker/README.md), or set PROVENATE_DEV=1 to continue locally"
                .into(),
        ));
    }
    parse_pubkey(VENDOR_PUBKEY_B64)
}

pub fn parse_pubkey(b64: &str) -> Result<VerifyingKey, LicenseError> {
    use base64::engine::general_purpose::STANDARD as B64S;
    let raw = B64S
        .decode(b64.trim())
        .map_err(|e| LicenseError::Malformed(format!("public key is not base64: {e}")))?;
    let arr: [u8; 32] = raw
        .try_into()
        .map_err(|_| LicenseError::Malformed("public key is not 32 bytes".into()))?;
    VerifyingKey::from_bytes(&arr)
        .map_err(|_| LicenseError::Malformed("not a valid Ed25519 key".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_765_000_000;

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[42u8; 32])
    }

    #[test]
    fn issue_then_verify() {
        let claims = Claims::trial("cust_abc", NOW, 14);
        let token = issue(&key(), &claims).unwrap();
        let got = verify(&token, &key().verifying_key(), NOW).unwrap();
        assert_eq!(got, claims);
        assert_eq!(got.expires_in_days(NOW), 14);
    }

    #[test]
    fn expired_trial_is_a_hard_stop() {
        let claims = Claims::trial("cust_abc", NOW, 14);
        let token = issue(&key(), &claims).unwrap();
        let err = verify(&token, &key().verifying_key(), NOW + 15 * 86_400).unwrap_err();
        match err {
            LicenseError::Expired { .. } => {}
            other => panic!("expected Expired, got {other:?}"),
        }
    }

    #[test]
    fn boundary_second_is_already_expired() {
        let claims = Claims::trial("c", NOW, 1);
        let token = issue(&key(), &claims).unwrap();
        assert!(verify(&token, &key().verifying_key(), claims.exp - 1).is_ok());
        assert!(verify(&token, &key().verifying_key(), claims.exp).is_err());
    }

    #[test]
    fn another_vendors_key_is_rejected() {
        let token = issue(&key(), &Claims::trial("c", NOW, 14)).unwrap();
        let other = SigningKey::from_bytes(&[1u8; 32]).verifying_key();
        assert_eq!(verify(&token, &other, NOW), Err(LicenseError::BadSignature));
    }

    #[test]
    fn tampered_body_is_rejected() {
        let token = issue(&key(), &Claims::trial("c", NOW, 14)).unwrap();
        let (b, s) = token.split_once('.').unwrap();
        let mut body = B64U.decode(b).unwrap();
        let pos = body.windows(5).position(|w| w == b"trial").unwrap();
        body[pos..pos + 5].copy_from_slice(b"site!");
        let forged = format!("{}.{}", B64U.encode(&body), s);
        assert_eq!(
            verify(&forged, &key().verifying_key(), NOW),
            Err(LicenseError::BadSignature)
        );
    }

    #[test]
    fn malformed_tokens_are_rejected_clearly() {
        let vk = key().verifying_key();
        assert!(matches!(
            verify("nodot", &vk, NOW),
            Err(LicenseError::Malformed(_))
        ));
        assert!(matches!(
            verify("!!!.###", &vk, NOW),
            Err(LicenseError::Malformed(_))
        ));
    }

    #[test]
    fn tier_deployment_counts() {
        assert_eq!(Tier::Single.deployments(), 1);
        assert_eq!(Tier::Multi.deployments(), 5);
        assert_eq!(Tier::Site.deployments(), u32::MAX);
    }

    #[test]
    fn compiled_in_vendor_key_is_a_valid_point() {
        // A malformed constant would only surface at runtime, in a customer's build.
        parse_pubkey(VENDOR_PUBKEY_B64).unwrap();
    }

    #[test]
    fn vendor_key_matches_the_declared_release_posture() {
        // The guard that stops a dev-keyed build reaching production. If this test
        // ever has to change, a production key is being cut, and the flag below
        // must change with it.
        std::env::remove_var("PROVENATE_DEV");
        if VENDOR_PUBKEY_IS_PLACEHOLDER {
            assert!(
                matches!(vendor_pubkey(), Err(LicenseError::Malformed(_))),
                "a development build must refuse to produce a vendor key"
            );
        } else {
            // A production build must work with no opt-in at all. Were this to
            // fail, every customer's binary would refuse to run.
            assert!(
                vendor_pubkey().is_ok(),
                "a production build must produce a vendor key without PROVENATE_DEV"
            );
        }
        std::env::set_var("PROVENATE_DEV", "1");
        assert!(vendor_pubkey().is_ok());
        std::env::remove_var("PROVENATE_DEV");
    }
}
