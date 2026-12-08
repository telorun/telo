//! `analyzer/reexport-selection-conformance/`: each vector is a library marking imports
//! `reexport: true`, and what those imports bring into its exports, answered as Node's reader
//! answers it.

use std::path::{Path, PathBuf};

use serde_json::Value;
use telo_analyzer::reexport_selection::library_reexports;
use telo_analyzer::{load_graph, LoadError, ManifestLoader, ManifestSource, ReadManifest, DEFAULT_MANIFEST_FILENAME};

fn vectors() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../reexport-selection-conformance/vectors")
        .canonicalize()
        .expect("vectors directory")
}

/// A vector's files, a directory reading its `telo.yaml`.
struct FileSource;

impl ManifestSource for FileSource {
    fn supports(&self, path: &str) -> bool {
        !path.contains("://")
    }

    fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
        let path = Path::new(path);
        let file = if path.is_dir() { path.join(DEFAULT_MANIFEST_FILENAME) } else { path.to_path_buf() };
        let text = std::fs::read_to_string(&file)
            .map_err(|err| LoadError::Io { path: file.display().to_string(), message: err.to_string() })?;
        Ok(ReadManifest { text, source: file.display().to_string() })
    }
}

#[test]
fn answers_every_vector() {
    let mut dirs: Vec<PathBuf> =
        std::fs::read_dir(vectors()).expect("read vectors").map(|entry| entry.expect("entry").path()).collect();
    dirs.sort();
    assert!(!dirs.is_empty(), "no vectors");
    let mut failures = Vec::new();
    for dir in dirs {
        let id = dir.file_name().unwrap().to_string_lossy().into_owned();
        let loader = ManifestLoader::new(vec![Box::new(FileSource)]);
        let graph = load_graph(&loader, &dir.join(DEFAULT_MANIFEST_FILENAME).display().to_string()).expect("graph loads");
        assert!(graph.errors.is_empty(), "{id}: {:?}", graph.errors);
        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("expected.json")).expect("expected.json"))
                .expect("expected.json parses");
        let got = serde_json::to_value(library_reexports(&graph, graph.entry())).expect("reexports serialize");
        if got != expected {
            failures.push(format!("{id}:\n  expected {expected}\n  got      {got}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
