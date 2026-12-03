//! Twins `../../nodejs/src/content-digest.ts`.

use sha2::{Digest, Sha256};

/// A blob's OCI digest, `sha256:` + lowercase hex.
pub fn blob_digest(bytes: &[u8]) -> String {
    digest_text(&Sha256::digest(bytes))
}

pub(crate) fn digest_text(digest: &[u8]) -> String {
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256:{hex}")
}
