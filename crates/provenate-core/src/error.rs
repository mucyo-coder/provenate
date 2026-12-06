use thiserror::Error;

/// Every failure mode Provenate can produce.
///
/// Each variant maps to exactly one documented error page. The docs site has one
/// indexable page per variant, which is both a support strategy and a discovery
/// strategy: people search the error text.
#[derive(Debug, Error)]
pub enum Error {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("image could not be decoded: {0}")]
    Decode(String),

    #[error("image could not be encoded: {0}")]
    Encode(String),

    #[error("unsupported format: {0}. provenate 0.1 supports PNG and JPEG")]
    UnsupportedFormat(String),

    #[error("image too small: {w}x{h}. watermarking needs at least {min}x{min} pixels")]
    TooSmall { w: u32, h: u32, min: u32 },

    #[error("malformed PNG: {0}")]
    MalformedPng(String),

    #[error("malformed JPEG: {0}")]
    MalformedJpeg(String),

    #[error("no provenate manifest found in this file")]
    NoManifest,

    #[error("manifest is present but could not be parsed: {0}")]
    ManifestParse(String),

    #[error("manifest signature is invalid")]
    BadSignature,

    #[error("manifest signer is not in the trust list")]
    UntrustedSigner,

    #[error("hard binding failed: the pixels have changed since this manifest was signed")]
    HardBindingFailed,

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, Error>;
