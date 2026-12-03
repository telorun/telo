use sha2::{Digest, Sha256};

use crate::base64url::decode_base64_url;
use crate::errors::{invalid, ReleaseSignatureError};

/// The lowercase hex SHA-256 of the raw 32-byte public key.
pub fn key_id_of(public_key: &str) -> Result<String, ReleaseSignatureError> {
    Ok(sha256_hex(&raw_public_key(public_key)?))
}

pub(crate) fn raw_public_key(public_key: &str) -> Result<[u8; 32], ReleaseSignatureError> {
    decode_base64_url(public_key, "A public key")?
        .try_into()
        .map_err(|_| invalid("A public key is not 32 bytes."))
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
