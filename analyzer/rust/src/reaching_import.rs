//! Where a dependency's refusal is reported: at the entry's `imports:` entry through which
//! the dependency is first reached. Mirrors `../../nodejs/src/reaching-import.ts` over the
//! graph's import edges; a `Telo.Import` declared as a scope member has no twin, since this
//! loader walks none.

use std::collections::{HashMap, HashSet, VecDeque};

use crate::kind_spelling::{printed_module_name, upgrade_clause_at};
use crate::loaded_types::LoadedGraph;
use crate::module_identity::module_identity_of;
use crate::types::{AnalysisDiagnostic, DiagnosticData, WrittenAt};

/// An `imports:` entry of the entry module, as a diagnostic anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachingImport {
    pub alias: String,
    pub file_path: String,
    /// `imports.<alias>`.
    pub path: String,
}

/// Which of the entry's imports first reaches each dependency, by module identity.
pub struct ImportReach {
    first: HashMap<String, ReachingImport>,
}

impl ImportReach {
    /// The entry's import through which `module` is first reached — the entry's imports in
    /// declaration order, each followed through every library it reaches, however deep.
    /// `None` for the entry's own module and for a module no import reaches.
    pub fn of(&self, module: &str) -> Option<&ReachingImport> {
        self.first.get(module)
    }
}

pub fn import_reach(graph: &LoadedGraph) -> ImportReach {
    let root = module_identity_of(graph, &graph.root_source);
    let mut by_owner: HashMap<&str, Vec<&str>> = HashMap::new();
    for (file, aliases) in &graph.import_edges {
        // A version reconciliation replaced has its winner's identity, whose imports are its own.
        if graph.overrides.contains_key(file) {
            continue;
        }
        let Some(owner) = module_identity_of(graph, file) else { continue };
        for edge in aliases.values() {
            by_owner.entry(owner).or_default().push(&edge.target_module);
        }
    }
    let mut first: HashMap<String, ReachingImport> = HashMap::new();
    let Some(entry_imports) = graph.import_edges.get(&graph.root_source) else {
        return ImportReach { first };
    };
    for (alias, edge) in entry_imports {
        let anchor = ReachingImport {
            alias: alias.clone(),
            file_path: graph.root_source.clone(),
            path: format!("imports.{alias}"),
        };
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
            written_at: written,
            ..Default::default()
        },
    )
}
