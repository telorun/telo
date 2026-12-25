//! What an import-anchored refusal of a defect written in each file adds. Mirrors
//! `../../nodejs/src/upgrade-clause.ts`: only a file of an artifact module whose files carried
//! core migrations — published with an earlier telo's spellings, so a version published for
//! this telo may load. The repair is `telo upgrade` on the entry's file when only the entry
//! writes an import leaving its editable modules for that module, `telo upgrade -r` when any
//! path-reached library beneath it does. Only `imports:` edges count: the command rewrites and
//! follows no scoped import.

use std::collections::{BTreeSet, HashMap};

use indexmap::{IndexMap, IndexSet};

use crate::loaded_types::LoadedGraph;
use crate::module_origin::{module_origins, ModuleOrigin};

/// Each such file's clause, keyed by file source.
pub fn upgrade_clauses_of(graph: &LoadedGraph) -> HashMap<String, String> {
    let origins = module_origins(graph);
    let imported = |source: &str| {
        let edges = graph.import_edges.get(source).into_iter().flat_map(IndexMap::values);
        edges.map(|edge| &edge.target_source).filter(|target| graph.modules.contains_key(*target))
    };
    let mut reached: IndexSet<&String> = IndexSet::from([&graph.root_source]);
    let mut next = 0;
    while let Some(source) = reached.get_index(next).copied() {
        reached.extend(imported(source));
        next += 1;
    }
    // Each artifact module's editable importers: every editable module writing an import that
    // reaches it through artifact modules alone, on any chain.
    let mut left_from: IndexMap<String, IndexSet<String>> = IndexMap::new();
    let mut changed = true;
    while changed {
        changed = false;
        for source in &reached {
            let from: Vec<String> = if origins.get(*source) == Some(&ModuleOrigin::Editable) {
                vec![source.to_string()]
            } else {
                left_from.get(*source).map(|importers| importers.iter().cloned().collect()).unwrap_or_default()
            };
            for target in imported(source) {
                if origins.get(target) != Some(&ModuleOrigin::Artifact) {
                    continue;
                }
                let into = left_from.entry(target.clone()).or_default();
                for importer in &from {
                    changed |= into.insert(importer.clone());
                }
            }
        }
    }
    let mut clauses = HashMap::new();
    for (source, importers) in left_from {
        let module = &graph.modules[&source];
        let codes: BTreeSet<&str> =
            module.files().flat_map(|file| file.migrations.rewrites.iter().map(|rewrite| rewrite.code.as_str())).collect();
        if codes.is_empty() {
            continue;
        }
        let command = if importers.iter().all(|importer| *importer == graph.root_source) { "telo upgrade" } else { "telo upgrade -r" };
        let clause = format!(
            "; it uses spellings of an earlier telo ({}); a version published for this telo may load: run `{command}` on this file",
            codes.into_iter().collect::<Vec<_>>().join(", ")
        );
        for file in module.files() {
            clauses.insert(file.source.clone(), clause.clone());
        }
    }
    clauses
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::analyzer::analyze;
    use crate::kind_spelling::{with_kind_scopes, KindScopes};
    use crate::reaching_import::{import_anchored_diagnostic, ReachingImport};
    use crate::types::{LoadError, ManifestSource, ReadManifest, WrittenAt};
    use crate::{load_graph, ManifestLoader};

    /// Files by location; a directory is read as its `telo.yaml`, an `oci://` ref as itself.
    struct Files(HashMap<String, String>);

    impl ManifestSource for Files {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let file = if path.ends_with(".yaml") || path.starts_with("oci://") { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(&file).ok_or_else(|| LoadError::Io { path: file.clone(), message: "missing".into() })?;
            Ok(ReadManifest { text: text.clone(), source: file })
        }
    }

    const LEGACY: &str = "oci://registry.test/jobs@1.0.0";
    const CURRENT: &str = "oci://registry.test/jobs@2.0.0";

    /// A library whose kinds reach no role; `Worker` carries a `capability:` an earlier telo
    /// wrote when `legacy`.
    fn library(legacy: bool) -> String {
        format!(
            "kind: Telo.Library\nmetadata: {{ name: Jobs, version: 1.0.0 }}\n---\nkind: Telo.Abstract\nmetadata: {{ name: Consumer }}\nschema: {{ type: object }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Worker }}\n{}extends: Self.Consumer\ncontrollers: [pkg:npm/@acme/worker@1.0.0#Worker]\nschema: {{ type: object }}\n",
            if legacy { "capability: Telo.Service\n" } else { "" }
        )
    }

    fn graph(source: &str) -> LoadedGraph {
        graph_of(&format!("kind: Telo.Application\nmetadata: {{ name: App, version: 1.0.0 }}\nimports: {{ Jobs: '{source}' }}\n"))
    }

    fn graph_of(application: &str) -> LoadedGraph {
        let files = HashMap::from([
            ("/app/telo.yaml".to_string(), application.to_string()),
            ("/wrap/telo.yaml".to_string(), format!("kind: Telo.Library\nmetadata: {{ name: Wrap, version: 1.0.0 }}\nimports: {{ Jobs: '{LEGACY}' }}\n")),
            (LEGACY.to_string(), library(true)),
            (CURRENT.to_string(), library(false)),
        ]);
        load_graph(&ManifestLoader::new(vec![Box::new(Files(files))]), "/app/telo.yaml").expect("graph loads")
    }

    /// The messages of the entry's `KIND_ROLE_MISSING` refusals.
    fn role_refusals(graph: &LoadedGraph) -> Vec<String> {
        analyze(graph).into_iter().filter(|d| d.code.as_deref() == Some("KIND_ROLE_MISSING")).map(|d| d.message).collect()
    }

    fn clause(command: &str) -> String {
        format!("; it uses spellings of an earlier telo (CAPABILITY_REMOVED); a version published for this telo may load: run `{command}` on this file")
    }

    #[test]
    fn names_telo_upgrade_when_the_entry_imports_the_migrated_artifact() {
        let found = role_refusals(&graph(LEGACY));
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|m| m.ends_with(&clause("telo upgrade"))), "{found:?}");
    }

    #[test]
    fn names_telo_upgrade_r_when_a_path_reached_library_imports_it() {
        let found = role_refusals(&graph("../wrap"));
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|m| m.ends_with(&clause("telo upgrade -r"))), "{found:?}");
    }

    #[test]
    fn names_telo_upgrade_r_when_the_entry_imports_it_both_directly_and_through_a_path_reached_library() {
        let found = role_refusals(&graph_of(&format!(
            "kind: Telo.Application\nmetadata: {{ name: App, version: 1.0.0 }}\nimports: {{ Jobs: '{LEGACY}', Wrap: ../wrap }}\n"
        )));
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|m| m.ends_with(&clause("telo upgrade -r"))), "{found:?}");
    }

    #[test]
    fn is_absent_for_an_artifact_no_migration_rewrote() {
        let found = role_refusals(&graph(CURRENT));
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|m| !m.contains("earlier telo")), "{found:?}");
    }

    #[test]
    fn is_absent_from_a_refusal_the_import_makes() {
        let graph = graph(LEGACY);
        let scopes = KindScopes {
            aliases: Default::default(),
            aliases_by_module: Default::default(),
            root_modules: Default::default(),
            module_names: HashMap::new(),
            upgrade_clauses: upgrade_clauses_of(&graph),
        };
        let via = ReachingImport::entry("/app/telo.yaml", "Jobs");
        let written = WrittenAt { file_path: Some(LEGACY.into()), ..Default::default() };
        let (contextual, written) = with_kind_scopes(scopes, || {
            (
                import_anchored_diagnostic("CODE", "Jobs", &via, "refused", None).message,
                import_anchored_diagnostic("CODE", "Jobs", &via, "refused", Some(written)).message,
            )
        });
        assert_eq!(contextual, "Imported library 'Jobs', reached through import 'Jobs': refused");
        assert_eq!(written, format!("Imported library 'Jobs', reached through import 'Jobs': refused{}", clause("telo upgrade")));
    }
}
