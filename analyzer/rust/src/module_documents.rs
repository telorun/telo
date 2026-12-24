//! One module's documents, stamped with where each is declared. A PARTIAL twin of
//! `../../nodejs/src/module-documents.ts`: `collectModuleManifests` and the stamps it writes
//! (`metadata.source`, `metadata.module` — the module's identity, `module_identity`), read two
//! ways: a [`StampedDocument`] holds them beside the written document, which registration reads,
//! and [`module_manifest_values`] writes them onto a copy of each, the kind-only stand-ins of the
//! module document's `resources:` and `needs:` entries after them, which flatten reads. Node's
//! copies carry `metadata.sourceLine` too; here a document's position stays in the loaded file.
//! Of `ModuleDocuments` / `collectModuleDocuments`, [`loaded_libraries`] is each library with
//! `reached` read already; the exported names are read by nothing here yet.

use serde_json::{Map, Value};

use crate::import_stamps::ImportStamps;
use crate::need_type::injected_need_declarations;
use crate::resource_input::injected_declarations;
use crate::loaded_types::{LoadedFile, LoadedGraph, LoadedModule};
use crate::loader_expansion_refusals::is_refused_import;
use crate::module_identity::module_identity_of;
use crate::module_origin::reached_module_sources;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};

/// A library the entry loads, with its module identity.
pub struct LoadedLibrary<'g> {
    pub identity: &'g str,
    pub module: &'g LoadedModule,
}

impl<'g> LoadedLibrary<'g> {
    /// Each document of the library, with the file it is written in.
    pub fn documents(&self) -> impl Iterator<Item = (&'g Value, &'g str)> + use<'g> {
        self.module.files().flat_map(|file| file.documents().map(move |document| (document, file.source.as_str())))
    }
}

/// Every library the entry's import edges reach, in the order loaded. Never one version
/// reconciliation replaced: its identity is the winner's, whose documents the application runs.
pub fn loaded_libraries(graph: &LoadedGraph) -> Vec<LoadedLibrary<'_>> {
    libraries(graph, true)
}

fn libraries(graph: &LoadedGraph, loaded: bool) -> Vec<LoadedLibrary<'_>> {
    let reached = reached_module_sources(graph, &graph.root_source);
    graph
        .modules
        .iter()
        .filter(|(source, _)| **source != graph.root_source && reached.contains(source.as_str()) == loaded)
        .filter_map(|(source, module)| Some(LoadedLibrary { identity: module_identity_of(graph, source)?, module }))
        .collect()
}

/// Every library of the graph the application does not load, under the identity it shares with the
/// one it does: a version reconciliation replaced, and what only such a version reaches.
pub fn replaced_libraries(graph: &LoadedGraph) -> Vec<LoadedLibrary<'_>> {
    libraries(graph, false)
}

/// A document of a module, with the stamps flatten gives it.
#[derive(Debug, Clone)]
pub struct StampedDocument<'g> {
    pub manifest: &'g Value,
    /// `metadata.source`: the file the document is written in.
    pub source: &'g str,
    /// `metadata.module`: the identity of the module declaring it — an authored one kept — and,
    /// on a module document that writes none, its identity only where that is not its name.
    pub module: Option<&'g str>,
    /// What flatten stamps onto an import about its target; empty on any other document.
    pub import: ImportStamps,
}

impl<'g> StampedDocument<'g> {
    pub fn kind(&self) -> Option<&'g str> {
        kind_of(self.manifest)
    }

    pub fn name(&self) -> Option<&'g str> {
        name_of(self.manifest)
    }

    /// The identity reader of the document: its `metadata.module`, else a module document's own
    /// name.
    pub fn module_identity(&self) -> Option<&'g str> {
        self.module.or_else(|| if self.kind().is_some_and(is_module_document) { self.name() } else { None })
    }
}

/// Every document of `module` — the owner's, then each partial's — stamped with `identity`, the
/// module's identity in the graph holding it, else its name; an import the loader refuses at its
/// own fields left out.
pub fn collect_module_manifests<'g>(module: &'g LoadedModule, identity: Option<&'g str>) -> Vec<StampedDocument<'g>> {
    let owner = identity.or_else(|| owner_module_name(&module.owner));
    module.files().flat_map(|file| stamp_file(file, owner)).collect()
}

/// Every document of `module`, as [`collect_module_manifests`] stamps it, written onto a copy:
/// `metadata.source` its file, `metadata.module` the identity of the module declaring it; then a
/// kind-only stand-in for each entry of the module document's `resources:` and `needs:`.
pub fn module_manifest_values(module: &LoadedModule, identity: Option<&str>) -> Vec<Value> {
    let mut all: Vec<Value> = collect_module_manifests(module, identity).iter().map(stamped_value).collect();
    let Some(module_doc) = all.iter().find(|m| kind_of(m).is_some_and(is_module_document)).cloned() else { return all };
    let metadata = module_doc.get("metadata");
    let own_module = metadata
        .and_then(|metadata| metadata.get("module"))
        .and_then(Value::as_str)
        .filter(|module| !module.is_empty())
        .or_else(|| name_of(&module_doc));
    let source = metadata.and_then(|metadata| metadata.get("source")).and_then(Value::as_str).unwrap_or_default();
    all.extend(injected_declarations(&module_doc, own_module, source));
    all.extend(injected_need_declarations(&module_doc, own_module, source));
    all
}

/// The document with its stamps written into its `metadata`.
fn stamped_value(document: &StampedDocument) -> Value {
    let mut copy = document.manifest.clone();
    let Value::Object(map) = &mut copy else { return copy };
    let mut metadata = match map.remove("metadata") {
        Some(Value::Object(metadata)) => metadata,
        _ => Map::new(),
    };
    metadata.insert("source".into(), Value::String(document.source.to_string()));
    let authored = metadata.get("module").and_then(Value::as_str).is_some_and(|module| !module.is_empty());
    if let (false, Some(module)) = (authored, document.module) {
        metadata.insert("module".into(), Value::String(module.to_string()));
    }
    map.insert("metadata".into(), Value::Object(metadata));
    copy
}

/// The owner file's module name: its first module document's.
fn owner_module_name(file: &LoadedFile) -> Option<&str> {
    file.documents()
        .filter(|document| kind_of(document).is_some_and(is_module_document))
        .find_map(name_of)
        .filter(|name| !name.is_empty())
}

fn stamp_file<'g>(file: &'g LoadedFile, owner_module: Option<&'g str>) -> Vec<StampedDocument<'g>> {
    file.documents()
        .filter(|document| !is_refused_import(document))
        .map(|document| {
            let authored = document
                .get("metadata")
                .and_then(|metadata| metadata.get("module"))
                .and_then(Value::as_str)
                .filter(|module| !module.is_empty());
            // A module document carries its identity only where that is not its name.
            let module = match authored {
                Some(module) => Some(module),
                None if !kind_of(document).is_some_and(is_module_document) => owner_module,
                None => owner_module.filter(|owner| name_of(document) != Some(*owner)),
            };
            StampedDocument { manifest: document, source: &file.source, module, import: ImportStamps::default() }
        })
        .collect()
}
