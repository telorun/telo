//! `kernel/cache-layout-conformance/vectors.json`, run against the functions every
//! cache reader and writer of this kernel goes through — the rows
//! `kernel/nodejs/tests/cache-layout-conformance.test.ts` runs, so both kernels place
//! each row identically.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use serde_json::Value;
use telo_analyzer::{parse_loaded_file, LoadedGraph, LoadedModule, ManifestSource};
use telo_kernel::bundle::module_artifact::layer_tree_name;
use telo_kernel::cache_path_segment::encode_cache_path_segment;
use telo_kernel::manifest_sources::local_manifest_cache_source::{
    cache_path_for_canonical, module_home_for_canonical, write_manifest_cache, LocalManifestCacheSource,
};
use telo_kernel::manifest_sources::origin_digests::{
    content_digest, module_file_index_name, tagged_ref, url_index_name, write_origin_digests,
};

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../cache-layout-conformance/vectors.json")).expect("vectors are JSON")
}

fn rows<'a>(vectors: &'a Value, section: &str) -> &'a Vec<Value> {
    vectors[section].as_array().unwrap_or_else(|| panic!("a `{section}` section"))
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_else(|| panic!("{}: `{key}` is a string", row["id"]))
}

/// `file` relative to `dir`, `/`-separated.
fn relative(dir: &Path, file: &Path) -> String {
    let parts: Vec<String> =
        file.strip_prefix(dir).unwrap().components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    parts.join("/")
}

fn index_of(row: &Value) -> BTreeMap<String, String> {
    row["index"]
        .as_object()
        .map(|index| index.iter().map(|(name, digest)| (name.clone(), digest.as_str().unwrap().to_string())).collect())
        .unwrap_or_default()
}

#[test]
fn index_entries() {
    let vectors = vectors();
    for row in rows(&vectors, "index") {
        let dir = tempfile::tempdir().unwrap();
        let name = match text(row, "kind") {
            "oci-tag" => tagged_ref(text(row, "ref")).map(|tagged| tagged.key),
            "url" => url_index_name(text(row, "ref")),
            "module-file" => Some(module_file_index_name(
                &content_digest(text(row, "manifestText").as_bytes()),
                text(row, "fileUrl"),
            )),
            _ => Some(text(row, "name").to_string()),
        };
        assert_eq!(name.as_deref(), Some(text(row, "name")), "{}", row["id"]);
        let index = BTreeMap::from([(text(row, "name").to_string(), text(row, "digest").to_string())]);
        write_origin_digests(dir.path(), &index).unwrap();
        let written = fs::read_to_string(dir.path().join(text(row, "file"))).unwrap();
        assert_eq!(written, text(row, "text"), "{}", row["id"]);
    }
}

#[test]
fn manifest_copies() {
    let vectors = vectors();
    for row in rows(&vectors, "manifestCopies") {
        let (dir, entry) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        write_origin_digests(dir.path(), &index_of(row)).unwrap();
        let reference = text(row, "ref");
        let copy = cache_path_for_canonical(reference, dir.path(), row["text"].as_str(), &|_| None);
        assert_eq!(copy.map(|file| relative(dir.path(), &file)).as_deref(), row["path"].as_str(), "{}", row["id"]);
        let Some(path) = row["path"].as_str().filter(|_| row["text"].is_null()) else { continue };
        // The reader reaches the same file; a directory means its `telo.yaml`.
        let file = dir.path().join(path);
        let file: PathBuf = if file.extension().is_none() { file.join("telo.yaml") } else { file };
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "kind: Telo.Library\n").unwrap();
        let source = LocalManifestCacheSource::new(entry.path(), dir.path().to_path_buf());
        assert!(source.supports(reference), "{}", row["id"]);
    }
}

#[test]
fn partials() {
    let vectors = vectors();
    for row in rows(&vectors, "partials") {
        let dir = tempfile::tempdir().unwrap();
        let (owner, partial) = (text(row, "owner"), text(row, "partial"));
        let mut modules = IndexMap::new();
        modules.insert(
            owner.to_string(),
            LoadedModule {
                owner: parse_loaded_file(owner, owner, text(row, "ownerText")),
                partials: vec![parse_loaded_file(partial, partial, "kind: Telo.Definition\n")],
            },
        );
        let graph = LoadedGraph {
            root_source: "/app/telo.yaml".to_string(),
            modules,
            requested: HashMap::new(),
            import_edges: Default::default(),
            scoped_import_edges: Default::default(),
            unloaded: Default::default(),
            overrides: Default::default(),
            module_identities: Default::default(),
            parse_diagnostics: Vec::new(),
            deep_shape_diagnostics: Vec::new(),
            version_diagnostics: Vec::new(),
            migration_diagnostics: Vec::new(),
            module_file_diagnostics: Vec::new(),
            metadata_diagnostics: Vec::new(),
            errors: Vec::new(),
        };
        let written = write_manifest_cache(&graph, dir.path(), &|_| None).unwrap();
        let written: Vec<String> = written.iter().map(|file| relative(dir.path(), file)).collect();
        assert!(written.iter().any(|file| file == text(row, "path")), "{}: {written:?}", row["id"]);
    }
}

#[test]
fn module_homes() {
    let vectors = vectors();
    for row in rows(&vectors, "moduleHomes") {
        let dir = tempfile::tempdir().unwrap();
        let reference = text(row, "ref").split('#').next().unwrap();
        let home = module_home_for_canonical(reference, dir.path()).map(|home| relative(dir.path(), &home));
        assert_eq!(home.as_deref(), Some(text(row, "home")), "{}", row["id"]);
    }
}

#[test]
fn path_segments() {
    let vectors = vectors();
    for row in rows(&vectors, "segments") {
        assert_eq!(encode_cache_path_segment(text(row, "segment")), text(row, "encoded"), "{}", row["id"]);
    }
}

#[test]
fn layer_trees() {
    let vectors = vectors();
    for row in rows(&vectors, "layerTrees") {
        let blobs: Vec<&str> = row["blobs"].as_array().unwrap().iter().map(|blob| blob.as_str().unwrap()).collect();
        assert_eq!(layer_tree_name(text(row, "pinnedRef"), &blobs), text(row, "name"), "{}", row["id"]);
        // The vector's `input` is the text the name hashes.
        assert_eq!(&content_digest(text(row, "input").as_bytes())["sha256:".len()..][..32], text(row, "name"));
    }
}

/// The index name of a module file. Its content entry under the module's home has no
/// reader here: this kernel reads no module over HTTP, so it fetches no module file.
#[test]
fn module_files() {
    let vectors = vectors();
    for row in rows(&vectors, "moduleFiles") {
        let manifest_digest = content_digest(text(row, "manifestText").as_bytes());
        let file_url = url::Url::parse(text(row, "manifestUrl")).unwrap().join(text(row, "relative")).unwrap();
        assert_eq!(module_file_index_name(&manifest_digest, file_url.as_str()), text(row, "name"), "{}", row["id"]);
    }
}

/// A crate's index entry in a libraries family: its name and its exact bytes.
#[test]
fn napi_libraries() {
    use sha2::{Digest, Sha256};
    use telo_kernel::controller_loaders::superseded_builds::{library_index_name, library_index_text};
    let vectors = vectors();
    for row in rows(&vectors, "napiLibraries") {
        let digest: String = Sha256::digest(text(row, "libraryText").as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(format!("sha256-{digest}"), text(row, "key"), "{}", row["id"]);
        assert_eq!(library_index_name(text(row, "cratePath")), text(row, "file"), "{}", row["id"]);
        assert_eq!(library_index_text(text(row, "key")), text(row, "text"), "{}", row["id"]);
    }
}
