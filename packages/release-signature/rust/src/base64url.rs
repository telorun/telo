use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::{DecodeError, Engine};

use crate::errors::{invalid, ReleaseSignatureError};

/// Unpadded base64url, the one encoding of keys, signatures and payloads.
pub fn encode_base64_url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Strict decode: only the unpadded base64url alphabet, canonical trailing bits.
pub fn decode_base64_url(text: &str, what: &str) -> Result<Vec<u8>, ReleaseSignatureError> {
    URL_SAFE_NO_PAD.decode(text).map_err(|error| match error {
        DecodeError::InvalidLastSymbol(..) if text.bytes().all(in_alphabet) => {
            invalid(format!("{what} is not canonical base64url."))
        }
        _ => invalid(format!("{what} is not unpadded base64url.")),
    })
}

fn in_alphabet(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}
