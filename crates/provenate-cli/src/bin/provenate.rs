//! `provenate` — the free verifier. MIT licensed.
//!
//! Three subcommands, all free forever: `verify`, `fingerprint`, `strip`.
//!
//! `strip` is here on purpose. It reproduces what a CDN does to a file, so a
//! customer can prove to themselves, in one command, that their metadata-only
//! marking disappears in transit. The product's central claim should be
//! falsifiable by the person evaluating it.

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use provenate_core::manifest::TrustList;
use provenate_verify::{render_text, verify};
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    name = "provenate",
    version,
    about = "Check whether an image carries durable, machine-readable AI marking (EU AI Act Article 50).",
    long_about = None
)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Verify one or more images. Exit code: 0 durable, 1 fragile, 2 unmarked, 3 invalid.
    Verify {
        #[arg(required = true)]
        files: Vec<PathBuf>,
        /// Emit a JSON report instead of text.
        #[arg(long)]
        json: bool,
        /// JSON file containing {"keys": ["<base64 ed25519 pubkey>"]}.
        #[arg(long)]
        trust: Option<PathBuf>,
        /// Print nothing; rely on the exit code.
        #[arg(long, short)]
        quiet: bool,
    },
    /// Print the 64-bit perceptual fingerprint of an image.
    Fingerprint { file: PathBuf },
    /// Remove any Provenate manifest, leaving pixels untouched — what a CDN does.
    Strip {
        file: PathBuf,
        #[arg(long, short)]
        output: PathBuf,
    },
}

fn load_trust(path: &Option<PathBuf>) -> Result<TrustList> {
    match path {
        None => Ok(TrustList::default()),
        Some(p) => {
            let text = std::fs::read_to_string(p)
                .with_context(|| format!("could not read trust list {}", p.display()))?;
            serde_json::from_str(&text)
                .with_context(|| format!("trust list {} is not valid JSON", p.display()))
        }
    }
}

fn main() {
    if let Err(e) = run() {
        eprintln!("provenate: {e:#}");
        std::process::exit(64);
    }
}

fn run() -> Result<()> {
    let cli = Cli::parse();
    match cli.cmd {
        Cmd::Verify {
            files,
            json,
            trust,
            quiet,
        } => {
            let trust = load_trust(&trust)?;
            let mut worst = 0i32;
            let mut reports = Vec::new();

            for path in &files {
                let bytes = std::fs::read(path)
                    .with_context(|| format!("could not read {}", path.display()))?;
                let report = verify(&bytes, &trust)
                    .with_context(|| format!("could not verify {}", path.display()))?;
                worst = worst.max(report.verdict.exit_code());

                if json {
                    let mut v = serde_json::to_value(&report)?;
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert("file".into(), path.display().to_string().into());
                    }
                    reports.push(v);
                } else if !quiet {
                    println!("{}", render_text(&report, &path.display().to_string()));
                }
            }

            if json {
                let out = if reports.len() == 1 {
                    reports.remove(0)
                } else {
                    serde_json::Value::Array(reports)
                };
                println!("{}", serde_json::to_string_pretty(&out)?);
            }
            std::process::exit(worst);
        }

        Cmd::Fingerprint { file } => {
            let bytes = std::fs::read(&file)
                .with_context(|| format!("could not read {}", file.display()))?;
            let d = provenate_core::decode(&bytes)?;
            println!(
                "{}",
                provenate_core::fingerprint::to_hex(provenate_core::fingerprint::compute(
                    d.w, d.h, &d.rgb
                ))
            );
            Ok(())
        }

        Cmd::Strip { file, output } => {
            let bytes = std::fs::read(&file)
                .with_context(|| format!("could not read {}", file.display()))?;
            let had = provenate_core::container::has_manifest(&bytes);
            let out = provenate_core::container::strip(&bytes)?;
            std::fs::write(&output, &out)
                .with_context(|| format!("could not write {}", output.display()))?;
            eprintln!(
                "stripped {} -> {} ({})",
                file.display(),
                output.display(),
                if had {
                    "manifest removed"
                } else {
                    "no manifest was present"
                }
            );
            Ok(())
        }
    }
}

/// Keep the exported verdict codes honest; the docs and the GitHub Action both
/// depend on these exact numbers.
#[cfg(test)]
mod tests {
    use provenate_verify::Verdict;

    #[test]
    fn exit_codes_are_stable() {
        assert_eq!(Verdict::Durable.exit_code(), 0);
        assert_eq!(Verdict::Fragile.exit_code(), 1);
        assert_eq!(Verdict::Unmarked.exit_code(), 2);
        assert_eq!(Verdict::Invalid.exit_code(), 3);
    }
}
