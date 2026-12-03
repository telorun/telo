use hkdf::Hkdf;
use sha2::Sha256;

use crate::seed_encoding::{SecretSeed, SECRET_SEED_BYTES};

/// HKDF-SHA256 over the seed, empty salt, the label's UTF-8 bytes as info, 32 bytes.
pub fn derive_child_seed(seed: &SecretSeed, label: &str) -> SecretSeed {
    let mut child = [0; SECRET_SEED_BYTES];
    Hkdf::<Sha256>::new(None, seed)
        .expand(label.as_bytes(), &mut child)
        .expect("32 bytes are far below what HKDF-SHA256 can expand to");
    child
}
