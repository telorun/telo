//! Reads previously cached manifests from the workspace manifest cache.
//! Mirrors `../../../nodejs/src/manifest-sources/local-manifest-cache-source.ts`.
//!
//! Sits ahead of the OCI source, so a hit makes boot hermetic and a miss falls
//! through to the network. Every kernel and CLI of either language fills and
//! reads one cache, laid out as `kernel/cache-layout-conformance/vectors.json`
//! pins: every copy is a content entry under a digest, and a moving name — a tag,
//! a manifest's URL — is reached only through its index entry
//! (`origin_digests.rs`).
//!
//! The key renderer (`manifestCacheKey`) and the transports' cache coordinates
//! live in the Node analyzer and transports. This kernel has neither an HTTP
//! transport nor a transport registry, so the one rendering both kernels share
//! is here, beside its only consumer.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use telo_analyzer::sources::manifest_text::manifest_text_of;
use telo_analyzer::sources::integrity::{split_integrity, verify_integrity};
use telo_analyzer::sources::oci_ref::{is_digest_spelled_tag, parse_oci_ref};
use telo_analyzer::sources::source_failure::{file_source_failure, file_url};
use telo_analyzer::{modules_read, LoadError, LoadedGraph, ManifestSource, ReadManifest, DEFAULT_MANIFEST_FILENAME};

use crate::cache_entries::publish_cache_file;
use crate::cache_path_segment::encode_cache_path_segment;
use crate::lexical_path;
use crate::manifest_sources::origin_digests::{
    content_digest, pinned_digest, read_origin_digest, tagged_ref, url_index_name, write_origin_digests,
};
use crate::workspace_marker::find_workspace_root;

const CACHE_SUBDIR: &str = ".telo/cache/manifests";
/// Hex characters of the hash a URL's query and fragment add to its file name.
const QUERY_HASH_LENGTH: usize = 12;

/// The location identity of one cached file: `<transport>/<host>/<path…>/<version>/<file…>`,
/// every segment taken from the ref already encoded; a digest and a path inside a
/// module are not.
struct CacheCoords {
    transport: &'static str,
    host: String,
    path: String,
    /// Absent for a URL, which names one file and carries no version.
    version: Option<String>,
    /// Defaults to the module manifest.
    file: Option<String>,
}

/// An OCI ref's coordinates: a tag or a digest as its version, and a module nested in
/// an artifact (`@sha256:<hex>/<path>`) as the file at its path under the digest.
fn oci_cache_coords(reference: &str) -> Option<CacheCoords> {
    let parsed = parse_oci_ref(reference).ok()?;
    let (version, file) = match parsed.reference.split_once('/') {
        Some((digest, path)) if digest.starts_with("sha256:") => (digest.to_string(), Some(path.to_string())),
        Some(_) => return None,
        None if is_digest(&parsed.reference) => (parsed.reference, None),
        None => (encode_cache_path_segment(&parsed.reference), None),
    };
    let path = parsed.repo.split('/').map(encode_cache_path_segment).collect::<Vec<_>>().join("/");
    Some(CacheCoords {
        transport: "oci",
        host: encode_cache_path_segment(&parsed.host),
        path,
        version: Some(version),
        file,
    })
}

/// `sha256:` and 64 lowercase hex characters.
fn is_digest(version: &str) -> bool {
    version
        .strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// A URL's coordinates: the `url` subtree, `telo.yaml` appended to a URL naming no
/// YAML file, a short hash of its query and fragment in the file name, and every
/// segment encoded as written.
fn url_cache_coords(reference: &str) -> Option<CacheCoords> {
    let base = split_integrity(reference).base;
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return None;
    }
    let parsed = url::Url::parse(base).ok()?;
    let mut pathname = parsed.path().to_string();
    if !base.contains(".yaml") {
        if !pathname.ends_with('/') {
            pathname.push('/');
        }
        pathname.push_str(DEFAULT_MANIFEST_FILENAME);
    }
    let clean = pathname.strip_prefix('/').unwrap_or(&pathname);
    let search = parsed.query().filter(|q| !q.is_empty()).map(|q| format!("?{q}")).unwrap_or_default();
    let hash = parsed.fragment().filter(|f| !f.is_empty()).map(|f| format!("#{f}")).unwrap_or_default();
    let disambiguated = disambiguate_path(clean, &search, &hash);
    let mut segments: Vec<String> = disambiguated.split('/').map(encode_cache_path_segment).collect();
    let file = segments.pop()?;
    let host = match parsed.port() {
        Some(port) => format!("{}:{port}", parsed.host_str()?),
        None => parsed.host_str()?.to_string(),
    };
    Some(CacheCoords {
        transport: "url",
        host: encode_cache_path_segment(&host),
        path: segments.join("/"),
        version: None,
        file: Some(file),
    })
}

/// `pathname` with a short hash of `search` and `hash` before its extension, so two
/// URLs differing only in either do not share a file.
fn disambiguate_path(pathname: &str, search: &str, hash: &str) -> String {
    if search.is_empty() && hash.is_empty() {
        return pathname.to_string();
    }
    let digest: String = Sha256::digest(format!("{search}{hash}").as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let digest = &digest[..QUERY_HASH_LENGTH];
    let dot = pathname.rfind('.');
    let slash = pathname.rfind('/');
    let ext = match (dot, slash) {
        (Some(dot), Some(slash)) if dot > slash => &pathname[dot..],
        (Some(dot), None) => &pathname[dot..],
        _ => "",
    };
    format!("{}.{digest}{ext}", &pathname[..pathname.len() - ext.len()])
}

fn cache_coords(reference: &str) -> Option<CacheCoords> {
    oci_cache_coords(reference).or_else(|| url_cache_coords(reference))
}

/// The folder a version is cached under: `sha256:<64 hex>` becomes `sha256-<hex>`
/// (`:` cannot appear in a Windows path), a tag is itself, and a tag spelled like
/// a digest folder has none.
fn version_directory_name(version: &str) -> Option<String> {
    match version.strip_prefix("sha256:") {
        Some(hex) if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) => {
            Some(format!("sha256-{hex}"))
        }
        _ if is_digest_spelled_tag(version) => None,
        _ => Some(version.to_string()),
    }
}

/// `<transport>/<host>/<path…>/<version>/<file…>`, or `None` when any coordinate is
/// empty or would traverse out of the key space. Mirrors the Node analyzer's
/// `manifestCacheKey`.
fn manifest_cache_key(coords: &CacheCoords) -> Option<String> {
    let mut segments: Vec<String> = vec![coords.transport.to_string(), coords.host.clone()];
    if !coords.path.is_empty() {
        segments.extend(coords.path.split('/').map(str::to_string));
    }
    if let Some(version) = &coords.version {
        if version.contains('/') {
            return None;
        }
        segments.push(version_directory_name(version)?);
    }
    segments.extend(coords.file.as_deref().unwrap_or(DEFAULT_MANIFEST_FILENAME).split('/').map(str::to_string));
    let invalid = segments.iter().any(|s| s.is_empty() || s == "." || s == ".." || s.contains('\\'))
        || coords.host.contains('/');
    (!invalid).then(|| segments.join("/"))
}

/// The single mapping from a ref to its copy, which reader and writer share.
///
/// Every copy is a content entry. A ref naming an artifact by tag is filed under
/// the digest the tag reached, which `lookup` answers for the tag's index name; a
/// URL under the digest of the copy's bytes — `bytes_digest` when the writer holds
/// them, else the digest its pin states, else the one `lookup` answers for its
/// URL. `None` for a ref with no coordinates, a name whose digest is unknown, or a
/// key that would escape `root`.
fn cache_path_for_url(
    raw: &str,
    root: &Path,
    lookup: &dyn Fn(&str) -> Option<String>,
    bytes_digest: Option<String>,
) -> Option<PathBuf> {
    let mut reference = raw.to_string();
    if let Some(tagged) = tagged_ref(raw) {
        reference = tagged.at_digest(&lookup(&tagged.key)?);
    }
    let mut coords = cache_coords(&reference)?;
    if coords.version.is_none() {
        let name = url_index_name(raw).unwrap_or_else(|| raw.to_string());
        coords.version = Some(bytes_digest.or_else(|| pinned_digest(raw)).or_else(|| lookup(&name))?);
    }
    let key = manifest_cache_key(&coords)?;
    join_under(root, key.split('/'))
}

pub struct LocalManifestCacheSource {
    cache_root: PathBuf,
    legacy_root: Option<PathBuf>,
    /// Names this source reaches through a digest of its caller's, ahead of the
    /// index on disk ([`follow_index`](Self::follow_index)).
    followed: RefCell<HashMap<String, Option<String>>>,
}

impl LocalManifestCacheSource {
    /// `manifests_dir` is the resolved `<cache-root>/manifests`; the
    /// pre-workspace-anchor `<entry-dir>/.telo/cache/manifests` is consulted on a miss.
    pub fn new(entry_dir: &Path, manifests_dir: PathBuf) -> Self {
        let legacy_root = legacy_manifests_dir_fallback(entry_dir, &manifests_dir);
        Self {
            cache_root: manifests_dir,
            legacy_root,
            followed: RefCell::new(HashMap::new()),
        }
    }

    /// For the rest of this source's life, reach the index name `name` through
    /// `digest` — or reach no copy, for `None` — whatever the index on disk names:
    /// what a caller that has just asked the origin where a moved name points
    /// knows, and has not necessarily written.
    pub fn follow_index(&self, name: &str, digest: Option<String>) {
        self.followed.borrow_mut().insert(name.to_string(), digest);
    }

    fn index_digest(&self, root: &Path, name: &str) -> Option<String> {
        match self.followed.borrow().get(name) {
            Some(followed) => followed.clone(),
            None => read_origin_digest(root, name),
        }
    }

    fn try_map(&self, url: &str) -> Option<PathBuf> {
        self.try_map_in(url, &self.cache_root)
            .or_else(|| self.legacy_root.as_deref().and_then(|root| self.try_map_in(url, root)))
    }

    /// A regular file is the copy; a directory is resolved as a relative import
    /// resolves on disk, to its `telo.yaml` — how a nested module's manifest is found
    /// in the mirror of its artifact's manifest layer. Anything else, a dangling
    /// link or a stat failure is a miss, so the next source still gets the URL.
    fn try_map_in(&self, url: &str, root: &Path) -> Option<PathBuf> {
        let candidate = cache_path_for_url(url, root, &|name| self.index_digest(root, name), None)?;
        let meta = std::fs::metadata(&candidate).ok()?;
        if meta.is_file() {
            return Some(candidate);
        }
        if !meta.is_dir() {
            return None;
        }
        let in_directory = candidate.join(DEFAULT_MANIFEST_FILENAME);
        std::fs::metadata(&in_directory).is_ok_and(|meta| meta.is_file()).then_some(in_directory)
    }
}

impl ManifestSource for LocalManifestCacheSource {
    fn supports(&self, path_or_url: &str) -> bool {
        self.try_map(path_or_url).is_some()
    }

    fn read(&self, path_or_url: &str) -> Result<ReadManifest, LoadError> {
        let mapped = self
            .try_map(path_or_url)
            .ok_or_else(|| LoadError::Failed(format!("the manifest cache holds no file for {path_or_url}")))?;
        let bytes =
            std::fs::read(&mapped).map_err(|err| LoadError::Source(file_source_failure(&err, file_url(&mapped))))?;
        // A poisoned cache is terminal, never a self-healing miss.
        let split = split_integrity(path_or_url);
        if let Some(integrity) = split.integrity {
            verify_integrity(&bytes, integrity, split.base).map_err(|err| LoadError::Failed(err.message))?;
        }
        let text = manifest_text_of(bytes, file_url(&mapped)).map_err(LoadError::Source)?;
        Ok(ReadManifest {
            text,
            source: mapped.display().to_string(),
        })
    }
}

/// The pre-workspace-anchor manifest cache for an entry: always
/// `<entry-dir>/.telo/cache/manifests`.
pub fn legacy_manifests_dir(entry_dir: &Path) -> PathBuf {
    entry_dir.join(CACHE_SUBDIR)
}

/// [`legacy_manifests_dir`], or `None` when it coincides with `current` — so the
/// fallback is never a second lookup at the same place.
pub fn legacy_manifests_dir_fallback(entry_dir: &Path, current: &Path) -> Option<PathBuf> {
    let legacy = legacy_manifests_dir(entry_dir);
    (lexical_path::normalize(&legacy) != lexical_path::normalize(current)).then_some(legacy)
}

/// The copy a graph's canonical `source` is written to and read from: `None` for a
/// source with no cache coordinates (a local file is already on disk), a tag whose
/// digest is unknown, or a path escaping `root`. `text` is the manifest's text,
/// which names the copy of a URL; `served` answers the digest this process's read
/// of a tag reached, ahead of the index on disk.
pub fn cache_path_for_canonical(
    canonical: &str,
    root: &Path,
    text: Option<&str>,
    served: &dyn Fn(&str) -> Option<String>,
) -> Option<PathBuf> {
    let lookup = |name: &str| served(canonical).or_else(|| read_origin_digest(root, name));
    cache_path_for_url(canonical, root, &lookup, text.map(|text| content_digest(text.as_bytes())))
}

/// The directory under a manifest cache a module's layer trees live in: named by
/// the ref as written — a tag, never the digest the tag reached — so a run reading
/// the cached copy, one reading the registry and a process that never read the tag
/// itself place the module identically. `None` where the cache has no coordinates
/// for the ref.
pub fn module_home_for_canonical(canonical: &str, root: &Path) -> Option<PathBuf> {
    let key = manifest_cache_key(&cache_coords(canonical)?)?;
    join_under(root, key.split('/'))?.parent().map(Path::to_path_buf)
}

/// Persist every manifest file of `graph` — owners and partials — to the manifest
/// cache, except a local entry itself and any source with no cache coordinates.
/// Mirrors `writeManifestCache`.
///
/// Every copy is a content entry, published whole by rename and never changed once
/// there. A module read by tag is filed under the digest `served` says this
/// process's read of it reached — a tag whose read recorded none gets no copy; a
/// manifest read over HTTP under the digest of its bytes, with its partials beside
/// it. The index entry of each moving name is written after its copy, so a reader
/// following the index finds the copy complete, and a copy or entry already holding
/// its bytes is left alone, so a warmed read-only cache is never written. Never
/// deletes an entry. Returns the paths written.
pub fn write_manifest_cache(
    graph: &LoadedGraph,
    manifests_dir: &Path,
    served: &dyn Fn(&str) -> Option<String>,
) -> std::io::Result<Vec<PathBuf>> {
    let mut written = Vec::new();
    let mut seen = HashSet::new();
    let mut index = BTreeMap::new();
    for (_, module) in modules_read(graph) {
        let owner = &module.owner;
        let by_bytes = cache_coords(&owner.source).is_some_and(|coords| coords.version.is_none());
        let owner_skipped = owner.source == graph.root_source && !is_oci_entry(&owner.source);
        let owner_copy = cache_path_for_canonical(&owner.source, manifests_dir, Some(&owner.text), served);
        for (is_owner, file) in std::iter::once((true, owner)).chain(module.partials.iter().map(|p| (false, p))) {
            if file.source == graph.root_source && !is_oci_entry(&file.source) {
                continue;
            }
            if (by_bytes && owner_skipped) || !seen.insert(file.source.clone()) {
                continue;
            }
            if let Some(tagged) = tagged_ref(&file.source) {
                let Some(digest) = served(&file.source) else { continue };
                index.insert(tagged.key, digest);
            }
            let target = if is_owner || !by_bytes {
                cache_path_for_canonical(&file.source, manifests_dir, Some(&file.text), served)
            } else {
                match &owner_copy {
                    Some(copy) => Some(beside_owner_copy(copy, &owner.source, &file.source)?),
                    None => None,
                }
            };
            let Some(target) = target else { continue };
            if is_owner && by_bytes {
                let name = url_index_name(&owner.source).unwrap_or_else(|| owner.source.clone());
                index.insert(name, content_digest(owner.text.as_bytes()));
            }
            if std::fs::read(&target).is_ok_and(|held| held == file.text.as_bytes()) {
                continue;
            }
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            publish_cache_file(&target, file.text.as_bytes())?;
            written.push(target);
        }
    }
    write_origin_digests(manifests_dir, &index)?;
    Ok(written)
}

/// Where a partial of a manifest filed by its bytes is kept: in the copy's
/// directory, at the partial's path relative to the manifest, where an include
/// resolves from the copy. A partial outside the manifest's directory has no such
/// place, so the module cannot be cached.
fn beside_owner_copy(owner_copy: &Path, owner_source: &str, partial_source: &str) -> std::io::Result<PathBuf> {
    let refuse = || {
        std::io::Error::other(format!(
            "Cannot cache {partial_source}: it lies outside the directory of {owner_source}, so the copy of the module cannot hold it beside its manifest."
        ))
    };
    let (Ok(owner), Ok(partial)) = (url::Url::parse(owner_source), url::Url::parse(partial_source)) else {
        return Err(refuse());
    };
    let owner_dir = &owner.path()[..owner.path().rfind('/').map_or(0, |slash| slash + 1)];
    let relative = partial.path().strip_prefix(owner_dir);
    let (Some(relative), true, None) = (relative, partial.origin() == owner.origin(), partial.query().filter(|q| !q.is_empty())) else {
        return Err(refuse());
    };
    let mut target = owner_copy.parent().map(Path::to_path_buf).unwrap_or_default();
    for segment in relative.split('/') {
        let decoded = percent_decode(segment).ok_or_else(refuse)?;
        if decoded.is_empty() || decoded == "." || decoded == ".." || decoded.contains('/') || decoded.contains('\\') {
            return Err(refuse());
        }
        target.push(decoded);
    }
    Ok(target)
}

/// `decodeURIComponent`: `None` for a malformed escape or bytes that are not UTF-8.
fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let hex = std::str::from_utf8(bytes.get(at + 1..at + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn is_oci_entry(source: &str) -> bool {
    source.get(..6).is_some_and(|scheme| scheme.eq_ignore_ascii_case("oci://"))
}

/// The directory an entry anchors its manifest cache on: the directory itself, or the one
/// holding the file. Mirrors `resolveEntryDir`: any entry with a URL scheme — `oci://`,
/// `memory://` — has no local anchor, so `None`; a `file://` URL reads as its path.
pub fn resolve_entry_dir(entry_path: &str) -> std::io::Result<Option<PathBuf>> {
    let path = match url_scheme(entry_path) {
        Some("file:") => entry_path.strip_prefix("file://").unwrap_or(entry_path),
        Some(_) => return Ok(None),
        None => entry_path,
    };
    let absolute = lexical_path::absolute(Path::new(path))?;
    if absolute.is_dir() {
        return Ok(Some(absolute));
    }
    Ok(Some(absolute.parent().map(Path::to_path_buf).unwrap_or(absolute)))
}

/// The scheme of `text`, with its colon — two or more characters, so a Windows drive
/// letter (`D:\src`) is never one.
fn url_scheme(text: &str) -> Option<&str> {
    let end = text.find(':')?;
    let scheme = &text[..end];
    let mut chars = scheme.chars();
    let first_is_letter = chars.next().is_some_and(|c| c.is_ascii_alphabetic());
    (first_is_letter && scheme.len() >= 2 && chars.all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)))
        .then(|| &text[..=end])
}

/// The `.telo/cache` cache root for work anchored at `from`.
///
/// Precedence: `TELO_CACHE_DIR` (the relocated root a prebuilt image bakes its
/// deps into) wins; then the directory holding `telo-workspace.yaml`, so every
/// crate in one repo shares a cache instead of each carrying its own copy of the
/// same dependency build; then `from` itself, which is what this did before the
/// anchor existed. So the marker enables the shared cache rather than gating one,
/// and deleting it cannot break a build.
///
/// A relative `TELO_CACHE_DIR` is made absolute against the working directory,
/// as the Node half's `path.resolve` does. That is not cosmetic: the value becomes
/// `CARGO_TARGET_DIR` for a `cargo` invocation whose `current_dir` is the
/// CONTROLLER CRATE, so a relative override would resolve against a different
/// directory per crate, scattering builds instead of relocating them.
pub fn resolve_cache_root(from: &Path) -> std::io::Result<PathBuf> {
    if let Ok(override_dir) = std::env::var("TELO_CACHE_DIR") {
        if !override_dir.trim().is_empty() {
            return lexical_path::absolute(Path::new(override_dir.trim()));
        }
    }
    Ok(find_workspace_root(from)
        .unwrap_or_else(|| from.to_path_buf())
        .join(".telo")
        .join("cache"))
}

/// `root` joined with `segments`, or `None` when the result escapes `root`.
fn join_under<'a>(root: &Path, segments: impl Iterator<Item = &'a str>) -> Option<PathBuf> {
    let mut candidate = root.to_path_buf();
    for segment in segments {
        if segment.is_empty() {
            return None;
        }
        candidate.push(segment);
    }
    // Compared lexically: the candidate is the root joined with segments, so a
    // relative root and its candidate collapse identically.
    let resolved = lexical_path::normalize(&candidate);
    let resolved_root = lexical_path::normalize(root);
    (resolved != resolved_root && resolved.starts_with(&resolved_root)).then_some(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace_marker::WORKSPACE_FILENAME;
    use std::fs;

    #[test]
    fn refuses_a_cached_copy_that_is_not_utf8() {
        let base = tempdir();
        let digest = "ab".repeat(32);
        let dir = base.join("oci").join("ghcr.io").join("acme").join("lib").join(format!("sha256-{digest}"));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("telo.yaml"), b"# caf\xe9\n").unwrap();
        let refused = LocalManifestCacheSource::new(&base, base.clone())
            .read(&format!("oci://ghcr.io/acme/lib@sha256:{digest}"))
            .err()
            .expect("refused");
        assert_eq!(
            refused.to_string(),
            format!("{} exists but cannot be read: the byte 0xE9 at line 1, column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.", file_url(&dir.join("telo.yaml")))
        );
    }

    /// Mirrors `kernel/nodejs/tests/cache-root.test.ts`. The two kernels share one
    /// marker and one precedence, so a divergence here is a workspace that exists
    /// for one runtime and not the other.
    ///
    /// `TELO_CACHE_DIR` is process-global, so these run in ONE test with the env
    /// restored around each case rather than as separate `#[test]` fns — cargo
    /// runs those on threads of one process, where a parallel case would observe
    /// another's override.
    #[test]
    fn cache_root_precedence() {
        let base = tempdir();
        fs::write(base.join(WORKSPACE_FILENAME), "modules: []\n").unwrap();
        let deep = base.join("examples").join("app").join("tests");
        fs::create_dir_all(&deep).unwrap();
        let loose = tempdir();

        with_cache_dir(None, || {
            // Anchors at the marker, however deep the crate sits.
            assert_eq!(resolve_cache_root(&deep).unwrap(), base.join(".telo").join("cache"));
            assert_eq!(resolve_cache_root(&base).unwrap(), base.join(".telo").join("cache"));
            // No marker above → what it did before the anchor existed.
            assert_eq!(resolve_cache_root(&loose).unwrap(), loose.join(".telo").join("cache"));
        });

        let baked = base.join("baked");
        with_cache_dir(Some(baked.to_str().unwrap()), || {
            assert_eq!(resolve_cache_root(&deep).unwrap(), baked);
        });

        with_cache_dir(Some("relative-cache"), || {
            let resolved = resolve_cache_root(&deep).unwrap();
            assert!(resolved.is_absolute(), "{resolved:?} should be absolute");
            assert!(resolved.ends_with("relative-cache"));
        });
    }

    fn with_cache_dir(value: Option<&str>, body: impl FnOnce()) {
        let saved = std::env::var("TELO_CACHE_DIR").ok();
        match value {
            Some(v) => std::env::set_var("TELO_CACHE_DIR", v),
            None => std::env::remove_var("TELO_CACHE_DIR"),
        }
        body();
        match saved {
            Some(v) => std::env::set_var("TELO_CACHE_DIR", v),
            None => std::env::remove_var("TELO_CACHE_DIR"),
        }
    }

    /// A unique directory under the system temp dir. Canonicalized, because
    /// `find_workspace_root` canonicalizes its input and `/tmp` is a symlink on
    /// macOS — an uncanonicalized expectation would fail there and nowhere else.
    fn tempdir() -> PathBuf {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "telo-cacheroot-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    /// What the conformance vectors do not cover: a ref whose repository names `..`
    /// stays inside the cache, its segments encoded, and a local path and a tag
    /// spelled like a digest folder have no place in it.
    #[test]
    fn places_nothing_outside_the_cache_or_for_a_ref_it_has_no_coordinates_for() {
        let root = Path::new("/cache/manifests");
        assert_eq!(
            module_home_for_canonical("oci://ghcr.io/a/../../x@1", root),
            Some(root.join("oci/ghcr.io/a/%2E%2E/%2E%2E/x/1"))
        );
        assert_eq!(module_home_for_canonical("./local/telo.yaml", root), None);
        let folder = format!("sha256-{}", "a".repeat(64));
        assert_eq!(module_home_for_canonical(&format!("oci://ghcr.io/x/y@{folder}"), root), None);
    }
}
