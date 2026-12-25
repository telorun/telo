//! Where a loaded module came from, which decides how its own findings are reported to an
//! application loading it. Mirrors `../../nodejs/src/module-origin.ts`:
//!
//! - `Editable` — reached from the entry through filesystem-path imports alone, so its files
//!   are the author's to fix: reported at its own lines;
//! - `Artifact` — reached through an `oci://` or `http(s)://` import anywhere on its authored
//!   import chain, or shipped inside an artifact: reported at the entry's import reaching it.
//!
//! Origin follows the import as WRITTEN (`ImportEdge::target_ref`), never the location that
//! served it, so an artifact served as a cached file copy stays one.

use std::collections::VecDeque;

use indexmap::{IndexMap, IndexSet};

use crate::flatten_for_analyzer::{edges_from, ModuleEdge};
use crate::loaded_types::{ImportEdge, LoadedGraph, LoadedModule, ScopedImportEdge};
use crate::manifest_loader::is_local_path_source;
use crate::sources::oci_ref::is_oci_ref;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModuleOrigin {
    Editable,
    Artifact,
}

/// The origin of every loaded module, keyed by the module's owner source — the entry included, as
/// `Editable`.
pub fn module_origins(graph: &LoadedGraph) -> IndexMap<String, ModuleOrigin> {
    let mut origins = IndexMap::from([(graph.root_source.clone(), ModuleOrigin::Editable)]);
    let mut editable = VecDeque::from([graph.root_source.clone()]);
    while let Some(source) = editable.pop_front() {
        for ModuleEdge { edge, .. } in edges_from(graph, &source) {
            let Some(target) = graph.modules.get(&edge.target_source) else { continue };
            if origins.contains_key(&edge.target_source) {
                continue;
            }
            // A path import inside an artifact names a module shipped in it.
            if !is_local_path_source(&edge.target_ref) || is_oci_ref(&target.owner.requested_url) {
                continue;
            }
            origins.insert(edge.target_source.clone(), ModuleOrigin::Editable);
            editable.push_back(edge.target_source.clone());
        }
    }
    for source in graph.modules.keys() {
        origins.entry(source.clone()).or_insert(ModuleOrigin::Artifact);
    }
    origins
}

/// The modules of a graph and the edges between them.
#[derive(Clone, Copy)]
pub struct ModuleEdges<'g> {
    pub modules: &'g IndexMap<String, LoadedModule>,
    pub import_edges: &'g IndexMap<String, IndexMap<String, ImportEdge>>,
    pub scoped_import_edges: &'g IndexMap<String, Vec<ScopedImportEdge>>,
}

impl<'g> From<&'g LoadedGraph> for ModuleEdges<'g> {
    fn from(graph: &'g LoadedGraph) -> Self {
        ModuleEdges { modules: &graph.modules, import_edges: &graph.import_edges, scoped_import_edges: &graph.scoped_import_edges }
    }
}

/// Which of a module's edges a step of [`module_walk`] follows next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WalkedEdges {
    Imports,
    Scoped,
}

/// The one walk over a graph's import edges, in the order a load follows them: every module's
/// `imports:` first, then the scoped imports of every module reached, whose targets are walked in
/// turn. Each step names a module and which of its edges are followed next; every module reached,
/// `from` included, has one step of each.
pub fn module_walk<'g>(graph: impl Into<ModuleEdges<'g>>, from: &str) -> Vec<(String, WalkedEdges)> {
    let graph = graph.into();
    let mut reached = IndexSet::from([from.to_string()]);
    let mut steps = Vec::new();
    // Where the modules whose scoped imports are not followed yet begin in `reached`.
    let mut scoped_from = 0;
    while scoped_from < reached.len() {
        let mut next = scoped_from;
        while let Some(source) = reached.get_index(next).cloned() {
            for file in graph.modules.get(&source).into_iter().flat_map(LoadedModule::files) {
                let edges = graph.import_edges.get(&file.source).into_iter().flat_map(IndexMap::values);
                reached.extend(edges.map(|edge| &edge.target_source).filter(|target| graph.modules.contains_key(*target)).cloned());
            }
            steps.push((source, WalkedEdges::Imports));
            next += 1;
        }
        for index in std::mem::replace(&mut scoped_from, next)..next {
            let source = reached[index].clone();
            for file in graph.modules.get(&source).into_iter().flat_map(LoadedModule::files) {
                let edges = graph.scoped_import_edges.get(&file.source).into_iter().flatten();
                reached.extend(edges.map(|scoped| &scoped.edge.target_source).filter(|target| graph.modules.contains_key(*target)).cloned());
            }
            steps.push((source, WalkedEdges::Scoped));
        }
    }
    steps
}

/// The owner source of every module reached from `from`, itself included, in the order a load
/// reaches them.
pub fn reached_module_sources<'g>(graph: impl Into<ModuleEdges<'g>>, from: &str) -> IndexSet<String> {
    module_walk(graph, from).into_iter().map(|(source, _)| source).collect()
}
