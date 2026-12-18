//! One module's documents, stamped with where each is declared. A PARTIAL twin of
//! `../../nodejs/src/module-documents.ts`: `collectModuleManifests` and the stamps it writes
//! (`metadata.source`, `metadata.module` — the module's identity, `module_identity`). Node writes
//! them onto a copy of each document; here
//! a [`StampedDocument`] holds them beside the written one. Node's collection also appends the
//! kind-only stand-ins of a library's `resources:` and `needs:` entries, which are not ported
//! (owed to the resource-input and need-type slices), and its `ModuleDocuments` /
//! `collectModuleDocuments`, which nothing here reads yet.

use serde_json::Value;

use crate::import_stamps::ImportStamps;
use crate::loaded_types::{LoadedFile, LoadedModule};
use crate::loader_expansion_refusals::is_refused_import;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};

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
