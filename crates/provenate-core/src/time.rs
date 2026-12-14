//! Minimal UTC timestamp handling.
//!
//! A date library would be a dependency carried into every downstream build for
//! the sake of one format string, so the civil-date conversion is inlined here.

#[cfg(not(target_arch = "wasm32"))]
use std::time::{SystemTime, UNIX_EPOCH};

/// The wall clock, where there is one.
///
/// Absent on `wasm32-unknown-unknown`, which has no clock at all:
/// `SystemTime::now()` compiles there and then panics at runtime. Gating the
/// function rather than returning a fallback makes that a build error in any
/// browser target, which is the outcome worth having — a manifest is a
/// compliance record, and silently dating one 1970-01-01 is worse than failing
/// to produce it. Callers that need to run in a browser take the time as an
/// argument: see [`crate::manifest::ManifestBuilder::sign_at`].
#[cfg(not(target_arch = "wasm32"))]
pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Days since 1970-01-01 to `(year, month, day)`, after Howard Hinnant's
/// `civil_from_days`.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Format unix seconds as an RFC 3339 instant in UTC.
pub fn format_rfc3339(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, mo, d) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        y,
        mo,
        d,
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch_formats() {
        assert_eq!(format_rfc3339(0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn known_instants() {
        assert_eq!(format_rfc3339(1_765_000_000), "2025-12-06T05:46:40Z");
        // Leap day, to pin the civil-date conversion.
        assert_eq!(format_rfc3339(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(format_rfc3339(1_764_720_000), "2025-12-03T00:00:00Z");
    }
}
