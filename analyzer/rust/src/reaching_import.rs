//! Where a dependency's refusal is reported: at the entry's import — an `imports:` entry or a
//! `Telo.Import` declared as a scope member — through which the dependency is first reached.
//! Mirrors `../../nodejs/src/reaching-import.ts` over the graph's import edges; the instances an
//! entry import reaches (`reachedInstances`) have no reader here (3b-7c).

use std::collections::{HashMap, HashSet, VecDeque};

use serde_json::Value;
use telorun_sdk_core::manifest_path::ConcretePathKey;

use crate::kind_spelling::{printed_module_name, upgrade_clause_at};
use crate::loaded_types::{value_at_place, ImportEdge, LoadedFile, LoadedGraph, ScopedImportEdge};
use crate::module_identity::module_identity_of;
use crate::requires_block::object_keys;
use crate::scoped_imports::scoped_member_path;
use crate::types::{AnalysisDiagnostic, DiagnosticData, DiagnosticResource, WrittenAt};

/// An import of the entry module — an `imports:` entry, or a `Telo.Import` declared as a scope
/// member — as a diagnostic anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachingImport {
    pub alias: String,
    pub file_path: String,
    /// `imports.<alias>`; for a scope member, its place in its top-level holder (`with[0]`).
    pub path: String,
    /// The top-level holder of a scope member's import.
    pub resource: Option<DiagnosticResource>,
}

impl ReachingImport {
    /// The entry `alias` of the `imports:` map `file` writes.
    pub fn entry(file: &str, alias: &str) -> Self {
        ReachingImport { alias: alias.to_string(), file_path: file.to_string(), path: format!("imports.{alias}"), resource: None }
    }

    /// The scope member `scoped` of `file`.
    pub fn scoped(file: &str, scoped: &ScopedImportEdge) -> Self {
        ReachingImport {
            alias: scoped.alias.clone(),
            file_path: file.to_string(),
            path: scoped_member_path(&scoped.place),
            resource: Some(scoped.holder()),
        }
    }
}

/// Which of the entry's imports first reaches each dependency, by module identity.
pub struct ImportReach {
    first: HashMap<String, ReachingImport>,
}

impl ImportReach {
    /// The entry's import through which `module` is first reached — the entry's `imports:` in
    /// declaration order, then the imports its declarations hold as scope members, each followed
    /// through the `imports:` of every library it reaches, however deep.
    /// `None` for the entry's own module and for a module no import reaches.
    pub fn of(&self, module: &str) -> Option<&ReachingImport> {
        self.first.get(module)
    }
}

pub fn import_reach(graph: &LoadedGraph) -> ImportReach {
    let root = module_identity_of(graph, &graph.root_source);
    let mut by_owner: HashMap<&str, Vec<&str>> = HashMap::new();
    for (file, aliases) in &graph.import_edges {
        let Some(owner) = module_identity_of(graph, file) else { continue };
        for edge in aliases.values() {
            by_owner.entry(owner).or_default().push(&edge.target_module);
        }
    }
    let imports = graph.import_edges.get(&graph.root_source).into_iter().flatten();
    let mut entries: Vec<(ReachingImport, &ImportEdge)> =
        imports.map(|(alias, edge)| (ReachingImport::entry(&graph.root_source, alias), edge)).collect();
    for file in graph.entry().files() {
        let mut scoped: Vec<&ScopedImportEdge> = graph.scoped_import_edges.get(&file.source).into_iter().flatten().collect();
        scoped.sort_by_cached_key(|scoped| written_order(file, scoped));
        entries.extend(scoped.into_iter().map(|scoped| (ReachingImport::scoped(&file.source, scoped), &scoped.edge)));
    }
    let mut first: HashMap<String, ReachingImport> = HashMap::new();
    for (anchor, edge) in entries {
        let mut seen: HashSet<&str> = HashSet::new();
        let mut queue: VecDeque<&str> = VecDeque::from([edge.target_module.as_str()]);
        while let Some(module) = queue.pop_front() {
            if Some(module) == root || !seen.insert(module) {
                continue;
            }
            first.entry(module.to_string()).or_insert_with(|| anchor.clone());
            queue.extend(by_owner.get(module).into_iter().flatten().copied());
        }
    }
    ImportReach { first }
}

/// Where `scoped` stands in `file`: its document, then the rank of each key on the way to it. A
/// holder's scopes are recorded in its kind's order, and read here as written.
fn written_order(file: &LoadedFile, scoped: &ScopedImportEdge) -> Vec<usize> {
    let mut order = vec![scoped.document];
    let mut at = file.manifests.get(scoped.document).and_then(Option::as_ref);
    for key in &scoped.place {
        order.push(match key {
            ConcretePathKey::Index(index) => *index,
            ConcretePathKey::Key(key) => at
                .and_then(Value::as_object)
                .and_then(|node| object_keys(node).into_iter().position(|written| written == key))
                .unwrap_or_default(),
        });
        at = at.and_then(|node| value_at_place(node, std::slice::from_ref(key)));
    }
    order
}

/// A dependency's refusal, reported at the entry's import reaching it. `written` is where the
/// defect is written in the dependency — the place its own check reports it at — or `None` for
/// a refusal the import's context makes. `module` is the dependency's identity, printed by its
/// name. A defect written in an artifact whose files carried core migrations ends naming their
/// codes and the upgrade that may replace it (`upgrade_clause`).
pub fn import_anchored_diagnostic(
    code: &str,
    module: &str,
    via: &ReachingImport,
    message: &str,
    written: Option<WrittenAt>,
) -> AnalysisDiagnostic {
    AnalysisDiagnostic::error(
        code,
        format!(
            "Imported library '{}', reached through import '{}': {message}{}",
            printed_module_name(module),
            via.alias,
            written.as_ref().and_then(|at| at.file_path.as_deref()).map(upgrade_clause_at).unwrap_or_default()
        ),
        DiagnosticData {
            file_path: Some(via.file_path.clone()),
            path: Some(via.path.clone()),
            resource: via.resource.clone(),
            written_at: written,
            ..Default::default()
        },
    )
}
