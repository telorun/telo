use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use url::Url;

use crate::address::InvalidAddressError;
use crate::normalize_address;

/// Where a host whose tokens carry a `ca` answers its certificates, below its address's origin.
pub const CERTIFICATES_PATH: &str = "/.well-known/telo-ca.pem";
/// What a client reads of that file.
pub const MAX_CERTIFICATES_BYTES: usize = 64 * 1024;

const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
const END: &str = "-----END CERTIFICATE-----";

/// Where the certificates of the host at `address` are fetched, with no credential and unverified.
pub fn certificates_url(address: &str) -> Result<String, InvalidAddressError> {
    let normalized = normalize_address(address)?;
    let origin = Url::parse(&normalized).map(|url| url.origin().ascii_serialization()).unwrap_or(normalized);
    Ok(format!("{origin}{CERTIFICATES_PATH}"))
}

/// The certificates (DER) of a PEM file, in order: a client takes the one whose SHA-256 is its token's
/// `ca`. `None` for a file that is too large, holds none, or holds one that does not read. Text outside
/// the certificates is passed over.
pub fn read_certificates(pem: &str) -> Option<Vec<Vec<u8>>> {
    if pem.len() > MAX_CERTIFICATES_BYTES {
        return None;
    }
    let mut certificates = Vec::new();
    let mut rest = pem;
    while let Some((_, after)) = rest.split_once(BEGIN) {
        let (body, after) = after.split_once(END)?;
        let encoded: String = body.chars().filter(|letter| !matches!(letter, ' ' | '\t' | '\r' | '\n')).collect();
        let certificate = STANDARD.decode(encoded).ok().filter(|bytes| !bytes.is_empty())?;
        certificates.push(certificate);
        rest = after;
    }
    (!certificates.is_empty()).then_some(certificates)
}
