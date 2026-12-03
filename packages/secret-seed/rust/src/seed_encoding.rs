use std::fmt;
use std::io;
use std::path::PathBuf;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

pub const SECRET_SEED_BYTES: usize = 32;

pub type SecretSeed = [u8; SECRET_SEED_BYTES];

/// Where a seed text came from: names the source in a refusal, never the value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretSeedSource {
    Variable(String),
    File(PathBuf),
}

/// The refusal of a seed text; its sentence names the source and never the value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretSeedError {
    pub source: SecretSeedSource,
}

impl fmt::Display for SecretSeedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.source {
            SecretSeedSource::Variable(name) => write!(f, "{name} must be 32 bytes of unpadded base64url"),
            SecretSeedSource::File(path) => {
                write!(f, "{} does not hold 32 bytes of unpadded base64url", path.display())
            }
        }
    }
}

impl std::error::Error for SecretSeedError {}

pub fn encode_secret_seed(seed: &SecretSeed) -> String {
    URL_SAFE_NO_PAD.encode(seed)
}

/// Refuses another length, padding, the standard alphabet, non-zero spare bits and whitespace.
pub fn decode_secret_seed(text: &str, source: SecretSeedSource) -> Result<SecretSeed, SecretSeedError> {
    let bytes = URL_SAFE_NO_PAD.decode(text).ok();
    bytes.and_then(|bytes| bytes.try_into().ok()).ok_or(SecretSeedError { source })
}

/// 32 bytes of the operating system's random source.
pub fn generate_secret_seed() -> io::Result<SecretSeed> {
    let mut seed = [0; SECRET_SEED_BYTES];
    getrandom::fill(&mut seed)?;
    Ok(seed)
}
