//! The complete diagnostic set of a loaded graph, as every host presents it. Mirrors
//! `../../nodejs/src/graph-diagnostics.ts`: parse, migration, version-reconciliation,
//! module-file, metadata-stamp and import-resolution diagnostics first, then the analysis
//! diagnostics of every file whose analysis is not a cascade of a module that did not load as
//! written or of an import failure, each path remapped onto what the author wrote.

use std::collections::{HashMap, HashSet};

use indexmap::IndexSet;

use crate::diagnostic_location::find_positions;
use crate::flatten_for_analyzer::{edges_from, ModuleEdge};
use crate::import_resolution_diagnostics::import_resolution_diagnostics;
use crate::loaded_types::LoadedGraph;
use crate::migrations::remap_migrated_paths;
use crate::types::AnalysisDiagnostic;

/// Files whose analysis diagnostics are a cascade: every file of a module that did not load as
/// written — one of its files carries a parse or loader finding — and of every module reaching it
/// through `imports:` or a scoped `Telo.Import`, at any distance; and a file one of whose imports
/// failed.
pub fn compromised_files(graph: &LoadedGraph) -> HashSet<String> {
    // An import target the loader refused is no module of the graph: its file alone.
    let mut files: HashSet<String> = graph
        .parse_diagnostics
        .iter()
        .chain(&graph.deep_shape_diagnostics)
        .filter_map(|d| d.data.as_ref().and_then(|data| data.file_path.clone()))
        .collect();
    for source in modules_reaching_any(graph, &files) {
        files.extend(graph.modules[&source].files().map(|file| file.source.clone()));
    }
    files.extend(graph.errors.iter().map(|error| error.from_source.clone()));
    files
}

/// Every module holding one of `files`, and every module importing one of those.
fn modules_reaching_any(graph: &LoadedGraph, files: &HashSet<String>) -> IndexSet<String> {
    let mut reaching = IndexSet::new();
    if files.is_empty() {
        return reaching;
    }
    let mut importers: HashMap<String, Vec<&String>> = HashMap::new();
    for (source, module) in &graph.modules {
        if module.files().any(|file| files.contains(&file.source)) {
            reaching.insert(source.clone());
        }
        for ModuleEdge { edge, .. } in edges_from(graph, source) {
            importers.entry(edge.target_source.clone()).or_default().push(source);
        }
    }
    let mut at = 0;
    while let Some(source) = reaching.get_index(at).cloned() {
        reaching.extend(importers.get(&source).into_iter().flatten().map(|importer| (*importer).clone()));
        at += 1;
    }
    reaching
}

/// What to surface, and the analysis cascade held back from compromised files.
pub struct AssembledDiagnostics {
    pub diagnostics: Vec<AnalysisDiagnostic>,
    pub suppressed: Vec<AnalysisDiagnostic>,
}

pub fn assemble_graph_diagnostics(graph: &LoadedGraph, analysis: Vec<AnalysisDiagnostic>) -> AssembledDiagnostics {
    let compromised = compromised_files(graph);
    let mut live = Vec::new();
    let mut suppressed = Vec::new();
    // Analysis ran over the migrated tree, positions come from the raw file.
    for d in remap_migrated_paths(graph, analysis) {
        let file = find_positions(graph, d.data.as_ref())
            .map(|positions| positions.file)
            .or_else(|| d.data.as_ref().and_then(|data| data.file_path.clone()))
            .unwrap_or_else(|| graph.root_source.clone());
        if compromised.contains(&file) {
            suppressed.push(d);
        } else {
            live.push(d);
        }
    }
    let mut diagnostics = graph.parse_diagnostics.clone();
    diagnostics.extend(graph.deep_shape_diagnostics.iter().cloned());
    diagnostics.extend(graph.migration_diagnostics.iter().cloned());
    diagnostics.extend(graph.version_diagnostics.iter().cloned());
    diagnostics.extend(graph.module_file_diagnostics.iter().cloned());
    diagnostics.extend(graph.metadata_diagnostics.iter().cloned());
    diagnostics.extend(import_resolution_diagnostics(graph));
    diagnostics.extend(live);
    AssembledDiagnostics { diagnostics, suppressed }
}
