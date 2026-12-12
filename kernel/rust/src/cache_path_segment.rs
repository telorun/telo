//! One directory or file name taken from a ref, as the manifest cache writes it.
//! Mirrors `../../nodejs/src/cache-path-segment.ts`.

use sha2::{Digest, Sha256};

/// The longest segment written as itself; a longer one is shortened.
const MAX_SEGMENT_BYTES: usize = 128;
/// How much of a shortened segment is kept before its hash.
const KEPT_PREFIX_BYTES: usize = 64;
/// The longest final `.<ext>` a shortened segment keeps.
const MAX_KEPT_EXTENSION_BYTES: usize = 16;

const DEVICE_NAMES: [&str; 4] = ["con", "prn", "aux", "nul"];

fn escape_byte(out: &mut String, byte: u8) {
    out.push_str(&format!("%{byte:02X}"));
}

fn is_digest_folder(text: &str) -> bool {
    text.strip_prefix("sha256-")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn is_device_name(text: &str) -> bool {
    let bytes = text.as_bytes();
    DEVICE_NAMES.contains(&text)
        || (bytes.len() == 4 && (text.starts_with("com") || text.starts_with("lpt")) && bytes[3].is_ascii_digit())
}

/// A host, an OCI repository component, a tag, a URL path segment or its file name
/// as the manifest cache writes it, on every OS (`kernel/specs/runtime-seam.md` §9):
/// every byte outside `a-z 0-9 - . _` becomes `%XX`, trailing dots `%2E`, an empty
/// segment `%`; a result starting with `.`, spelled `sha256-<64 hex>` or naming a
/// Windows device has its first character escaped; one longer than 128 bytes keeps
/// its first 64, `~`, 32 hex of SHA-256 over the segment and its short extension.
pub fn encode_cache_path_segment(segment: &str) -> String {
    let mut result = String::with_capacity(segment.len());
    for &byte in segment.as_bytes() {
        if byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'.' | b'_') {
            result.push(byte as char);
        } else {
            escape_byte(&mut result, byte);
        }
    }
    let kept = result.trim_end_matches('.').len();
    let trailing = result.len() - kept;
    result.truncate(kept);
    result.push_str(&"%2E".repeat(trailing));
    if result.is_empty() {
        return "%".to_string();
    }
    let stem = result.split('.').next().unwrap_or_default();
    if result.starts_with('.') || is_digest_folder(&result) || is_device_name(stem) {
        let first = result.as_bytes()[0];
        let mut escaped = String::with_capacity(result.len() + 2);
        escape_byte(&mut escaped, first);
        escaped.push_str(&result[1..]);
        result = escaped;
    }
    if result.len() <= MAX_SEGMENT_BYTES {
        return result;
    }
    let bytes = result.as_bytes();
    let cut = if bytes[KEPT_PREFIX_BYTES - 2] == b'%' {
        KEPT_PREFIX_BYTES - 2
    } else if bytes[KEPT_PREFIX_BYTES - 1] == b'%' {
        KEPT_PREFIX_BYTES - 1
    } else {
        KEPT_PREFIX_BYTES
    };
    let hash: String = Sha256::digest(segment.as_bytes())[..16].iter().map(|byte| format!("{byte:02x}")).collect();
    let extension = match result.rfind('.') {
        Some(dot) if result.len() - dot <= MAX_KEPT_EXTENSION_BYTES => &result[dot..],
        _ => "",
    };
    format!("{}~{hash}{extension}", &result[..cut])
}
