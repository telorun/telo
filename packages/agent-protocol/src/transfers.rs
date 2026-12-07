//! Archives and closures. No Node twin.

use crate::common::digest;
use crate::shape::{objects, Boolean, MAX_SAFE_INTEGER};

pub const CLOSURE_MEDIA_TYPE: &str = "application/vnd.telo.closure.v1.tar+gzip";

/// Headers of `PUT /agent/v1/closures/{key}`, in the lowercase HTTP/2 has them in.
pub const FENCING_TOKEN_HEADER: &str = "telo-fencing-token";
pub const CLOSURE_DIGEST_HEADER: &str = "telo-closure-digest";
/// Of `PUT /agent/v1/builds/{key}`: the listing digest of the application archive a source was built into.
pub const ARCHIVE_DIGEST_HEADER: &str = "telo-archive-digest";
/// The word of `features` an agent that builds sources (`PreparedVersion::Source`) announces.
pub const SOURCES_FEATURE: &str = "sources";
/// A volume copy's chunk, as RFC 9530 says its SHA-256: `sha-256=:<base64>:`.
pub const CONTENT_DIGEST_HEADER: &str = "content-digest";

objects! {
    /// The answer to a stored closure: what is stored under the key, which another agent may have made.
    /// The answer to a stored build: the application archive kept for the key, which another agent may have
    /// built.
    pub struct BuildStored {
        key: String = "key", digest();
        digest: String = "digest", digest();
        /// Whether it is this one; otherwise it was discarded, and the one stored is used.
        stored: bool = "stored", Boolean;
    }

    pub struct ClosureStored {
        key: String = "key", digest();
        digest: String = "digest", digest();
        /// Whether it is this one; otherwise it was discarded, and the one stored is used.
        stored: bool = "stored", Boolean;
    }
}

/// A fencing token as its header spells it; `None` for text that is none.
pub fn parse_fencing_token(header: Option<&str>) -> Option<u64> {
    const MAX_DIGITS: usize = 16;
    let text = header?;
    let digits = (1..=MAX_DIGITS).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit());
    let token: u64 = text.parse().ok()?;
    (digits && !text.starts_with('0') && token <= MAX_SAFE_INTEGER.unsigned_abs()).then_some(token)
}

/// `Content-Digest` of bytes whose SHA-256 is `digest`.
pub fn content_digest(digest: &[u8; 32]) -> String {
    use base64::Engine;
    format!("sha-256=:{}:", base64::engine::general_purpose::STANDARD.encode(digest))
}

/// The SHA-256 a `Content-Digest` names; `None` where it names none, or another algorithm alone.
pub fn parse_content_digest(header: Option<&str>) -> Option<[u8; 32]> {
    use base64::Engine;
    header?.split(',').find_map(|member| {
        let value = member.trim().strip_prefix("sha-256=:")?.strip_suffix(':')?;
        let bytes = base64::engine::general_purpose::STANDARD.decode(value).ok()?;
        bytes.try_into().ok()
    })
}
