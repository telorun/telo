//! Every module a graph's load read. Mirrors `../../nodejs/src/modules-read.ts`.

use crate::loaded_types::{LoadedFile, LoadedGraph, LoadedModule};

/// Every module `graph`'s load read by canonical source, the loaded ones first: what a reader
/// keeping account of files asks (a cache, a diagnostic's position), never one asking what runs.
pub fn modules_read(graph: &LoadedGraph) -> impl Iterator<Item = (&String, &LoadedModule)> {
    graph.modules.iter().chain(&graph.unloaded.modules)
}

/// Every file of every module read: each owner, then its partials.
pub fn files_read(graph: &LoadedGraph) -> impl Iterator<Item = &LoadedFile> {
    modules_read(graph).flat_map(|(_, module)| module.files())
}
