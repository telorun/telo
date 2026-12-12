//! The manifest cache's one index, `<cacheRoot>/manifests/index/`
//! (`kernel/specs/runtime-seam.md` §9): one index entry per moving name, naming
//! the `sha256:<hex>` digest of the content entry the name reached when the entry
//! was written. Mirrors `../../../nodejs/src/manifest-sources/origin-digests.ts`;
//! both kernels read and write one index. Every name kind shares it:
//!
//! - an OCI tag, `oci://<host>/<repo>@<tag>` → the OCI manifest digest;
//! - a module manifest read over HTTP, its URL → the digest of the copy's bytes;
//! - a file of such a module, `sha256:<manifest hex> <file URL>` → the digest of
//!   the file's bytes.
//!
//! The entry for `name` is `<first 32 hex of SHA-256(UTF-8 name)>.json`, holding
//! exactly `{"name":…,"digest":…}` and a newline, replaced whole by rename.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use telo_analyzer::sources::http_source::http_manifest_url;
use telo_analyzer::sources::integrity::split_integrity;
use telo_analyzer::sources::oci_ref::{is_oci_ref, parse_oci_ref, OciRefError};

use crate::cache_entries::replace_index_file;

pub const MANIFEST_INDEX_DIRECTORY: &str = "index";

/// The index name of an OCI ref's tag: `oci://<host>/<repo>@<tag>`, independent
/// of the pin and of scheme spelling.
pub fn origin_key(reference: &str) -> Result<String, OciRefError> {
    let parsed = parse_oci_ref(reference)?;
    Ok(format!("oci://{}/{}@{}", parsed.host, parsed.repo, parsed.reference))
}

/// A ref naming an artifact by tag: its index name and its repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaggedRef {
    pub key: String,
    host: String,
    repo: String,
}

impl TaggedRef {
    /// The same artifact named by `digest`.
    pub fn at_digest(&self, digest: &str) -> String {
        format!("oci://{}/{}@{digest}", self.host, self.repo)
    }
}

/// For a ref naming an artifact by tag, its index name and the same ref by
/// digest; `None` for a ref that is not an OCI tag ref (a digest reference, a
/// module nested in an artifact, any other scheme).
pub fn tagged_ref(reference: &str) -> Option<TaggedRef> {
    if !is_oci_ref(reference) {
        return None;
    }
    let parsed = parse_oci_ref(reference).ok()?;
    if parsed.reference.starts_with("sha256:") || parsed.reference.contains('/') {
        return None;
    }
    Some(TaggedRef {
        key: format!("oci://{}/{}@{}", parsed.host, parsed.repo, parsed.reference),
        host: parsed.host,
        repo: parsed.repo,
    })
}

/// The index name of a manifest read over HTTP: the URL it is read from, the
/// integrity fragment removed. `None` for any other ref.
pub fn url_index_name(reference: &str) -> Option<String> {
    http_manifest_url(reference)
}

/// The index name of a file of the module whose manifest's bytes hash to
/// `manifest_digest` (`sha256:<hex>`), fetched from `file_url`.
pub fn module_file_index_name(manifest_digest: &str, file_url: &str) -> String {
    format!("{manifest_digest} {file_url}")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `sha256:<hex>` of `bytes`.
pub fn content_digest(bytes: &[u8]) -> String {
    format!("sha256:{}", hex(&Sha256::digest(bytes)))
}

/// The `sha256:<hex>` digest a ref's `#sha256-<base64url>` pin states, or `None`
/// for a ref with no pin or one that names no SHA-256 digest.
pub fn pinned_digest(reference: &str) -> Option<String> {
    let encoded = split_integrity(reference).integrity?.strip_prefix("sha256-")?;
    let bytes = decode_base64url(encoded)?;
    (bytes.len() == 32).then(|| format!("sha256:{}", hex(&bytes)))
}

/// Base64 in either alphabet, padding optional; `None` for any other character.
fn decode_base64url(text: &str) -> Option<Vec<u8>> {
    let mut bits: u32 = 0;
    let mut held = 0;
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    for byte in text.trim_end_matches('=').bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        };
        bits = (bits << 6) | u32::from(value);
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push((bits >> held) as u8);
        }
    }
    Some(out)
}

/// The file name of `name`'s index entry.
pub fn index_entry_file_name(name: &str) -> String {
    format!("{}.json", &hex(&Sha256::digest(name.as_bytes()))[..32])
}

/// The exact bytes of an index entry: JSON escapes `"`, `\` and U+0000–U+001F
/// only, in lowercase hex, as Node's `JSON.stringify` does.
pub fn index_entry_text(name: &str, digest: &str) -> String {
    format!("{}\n", json!({ "name": name, "digest": digest }))
}

fn index_entry_path(manifests_dir: &Path, name: &str) -> PathBuf {
    manifests_dir.join(MANIFEST_INDEX_DIRECTORY).join(index_entry_file_name(name))
}

fn is_digest(text: &str) -> bool {
    text.strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// An entry's name and digest, or `None` for one that is not an index entry.
fn parse_entry(text: &str) -> Option<(String, String)> {
    let parsed: Value = serde_json::from_str(text).ok()?;
    let name = parsed.get("name")?.as_str()?;
    let digest = parsed.get("digest")?.as_str()?;
    is_digest(digest).then(|| (name.to_string(), digest.to_string()))
}

/// The digest the index entry for `name` names, or `None` when there is none. A
/// missing or unreadable entry, or one recorded for another name, is a name
/// nothing has recorded, which every reader treats as unknown: the cache misses
/// and the origin is asked — a miss in the sense a failed `stat` is.
pub fn read_origin_digest(manifests_dir: &Path, name: &str) -> Option<String> {
    let text = std::fs::read_to_string(index_entry_path(manifests_dir, name)).ok()?;
    parse_entry(&text).filter(|(recorded, _)| recorded == name).map(|(_, digest)| digest)
}

/// Every index entry of one manifest cache directory, name → digest.
pub fn read_origin_digests(manifests_dir: &Path) -> BTreeMap<String, String> {
    let Ok(entries) = std::fs::read_dir(manifests_dir.join(MANIFEST_INDEX_DIRECTORY)) else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for entry in entries.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        if !file.ends_with(".json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
        if let Some((name, digest)) = parse_entry(&text) {
            if index_entry_file_name(&name) == file {
                out.insert(name, digest);
            }
        }
    }
    out
}

/// Record index entries, one per name; an entry already naming the same digest
/// is left alone, so a warmed read-only cache is never written.
pub fn write_origin_digests(manifests_dir: &Path, digests: &BTreeMap<String, String>) -> std::io::Result<()> {
    for (name, digest) in digests {
        if read_origin_digest(manifests_dir, name).as_ref() == Some(digest) {
            continue;
        }
        let target = index_entry_path(manifests_dir, name);
        std::fs::create_dir_all(manifests_dir.join(MANIFEST_INDEX_DIRECTORY))?;
        replace_index_file(&target, index_entry_text(name, digest).as_bytes())?;
    }
    Ok(())
}
