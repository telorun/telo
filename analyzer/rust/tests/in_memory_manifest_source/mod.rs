//! Manifests held in memory, for the loader's own tests and the conformance runners. Mirrors
//! `../../../nodejs/tests/in-memory-manifest-source.ts`.

use std::collections::HashMap;

use telo_analyzer::sources::source_failure::{file_url, ManifestSourceFailure, SourceFailureKind};
use telo_analyzer::{join_relative, load_graph, LoadError, LoadedGraph, ManifestLoader, ManifestSource, ReadManifest};

/// Manifests keyed by the path or ref they are read at. A relative import resolves against its
/// importer, and a path naming no file reads that directory's `telo.yaml`.
pub struct InMemorySource(pub HashMap<String, String>);

impl ManifestSource for InMemorySource {
    fn supports(&self, _: &str) -> bool {
        true
    }

    fn read(&self, location: &str) -> Result<ReadManifest, LoadError> {
        match self.0.get(location) {
            Some(text) => Ok(ReadManifest { text: text.clone(), source: location.to_string() }),
            None => {
                let location = if location.starts_with('/') { file_url(location.as_ref()) } else { location.to_string() };
                Err(LoadError::Source(ManifestSourceFailure::new(SourceFailureKind::NotFound, location)))
            }
        }
    }

    fn resolve_relative(&self, base: &str, relative: &str) -> Result<String, LoadError> {
        let path = join_relative(base, relative);
        let names_file = path.rsplit('/').next().is_some_and(|name| name.contains('.'));
        Ok(if names_file { path } else { format!("{path}/telo.yaml") })
    }
}

/// A loader reading `files`, each a location and its text.
pub fn in_memory_loader<L: Into<String>, T: Into<String>>(files: impl IntoIterator<Item = (L, T)>) -> ManifestLoader {
    let files = files.into_iter().map(|(location, text)| (location.into(), text.into())).collect();
    ManifestLoader::new(vec![Box::new(InMemorySource(files))])
}

/// The graph of the module `entry` among `files`.
pub fn load_in_memory<L: Into<String>, T: Into<String>>(files: impl IntoIterator<Item = (L, T)>, entry: &str) -> LoadedGraph {
    load_graph(&in_memory_loader(files), entry).expect("the entry loads")
}
