//! The refusal of every loader stamp an author wrote, over the loaded graph. Mirrors
//! `metadataStampDiagnostics` in `../../nodejs/src/metadata-stamp-refusals.ts`: the top-level
//! documents of each module's files and the imports they declare as scope members. Any other
//! nested declaration's stamp has no twin: Node judges it over every option, which is owed to
//! 3e-19 with the choices.

use std::collections::{HashSet, VecDeque};

use crate::loaded_types::{ImportEdge, LoadedFile, LoadedGraph, LoadedModule};
use crate::module_identity::declared_module_name;
use crate::metadata_stamps::{metadata_stamp_message, written_metadata_stamps, METADATA_RESERVED_FIELD};
use crate::reaching_import::{import_anchored_diagnostic, ReachingImport};
use crate::scoped_imports::scoped_member_path;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource, WrittenAt};

/// Every stamp written in a module the entry runs: the entry's own where it is written, a
/// dependency's at the entry's import that first reaches it — the entry's `imports:` in
/// declaration order, then the imports its declarations hold as scope members, each followed
/// breadth-first through every library it reaches.
pub fn metadata_stamp_diagnostics(graph: &LoadedGraph) -> Vec<AnalysisDiagnostic> {
    let entry = graph.entry();
    let mut out: Vec<AnalysisDiagnostic> = entry.files().flat_map(|file| written_stamps(graph, file)).collect();

    let mut reached: HashSet<&str> = HashSet::from([graph.root_source.as_str()]);
    for file in entry.files() {
        let imports = graph.import_edges.get(&file.source).into_iter().flatten();
        let imports = imports.map(|(alias, edge)| (ReachingImport::entry(&file.source, alias), edge));
        let scoped = graph.scoped_import_edges.get(&file.source).into_iter().flatten();
        for (via, edge) in imports.chain(scoped.map(|scoped| (ReachingImport::scoped(&file.source, scoped), &scoped.edge))) {
            let mut queue = VecDeque::from([edge]);
            while let Some(next) = queue.pop_front() {
                if !reached.insert(next.target_source.as_str()) {
                    continue;
                }
                let Some(module) = graph.modules.get(&next.target_source) else { continue };
                for stamp in module.files().flat_map(|file| written_stamps(graph, file)) {
                    let written = stamp.data.as_ref().map(WrittenAt::of);
                    out.push(import_anchored_diagnostic(
                        METADATA_RESERVED_FIELD,
                        declared_module_name(module).unwrap_or(&next.target_module),
                        &via,
                        &stamp.message,
                        written,
                    ));
                }
                queue.extend(edges_of(graph, module));
            }
        }
    }
    out
}

/// Every stamp `file` writes, refused where it is written: on each import it declares as a scope
/// member, then on each document.
fn written_stamps(graph: &LoadedGraph, file: &LoadedFile) -> Vec<AnalysisDiagnostic> {
    let refusal = |document: usize, resource: DiagnosticResource, path: String, message: String| {
        let range = file.positions.get(document).and_then(|position| position.position_index.get(&path)).copied();
        let data =
            DiagnosticData { resource: Some(resource), file_path: Some(file.source.clone()), path: Some(path), ..Default::default() };
        AnalysisDiagnostic { range, ..AnalysisDiagnostic::error(METADATA_RESERVED_FIELD, message, data) }
    };
    let mut out = Vec::new();
    for scoped in graph.scoped_import_edges.get(&file.source).into_iter().flatten() {
        let Some(member) = scoped.member_in(file) else { continue };
        for field in written_metadata_stamps(member) {
            let path = format!("{}.metadata.{field}", scoped_member_path(&scoped.place));
            out.push(refusal(scoped.document, scoped.holder(), path, metadata_stamp_message(member, field)));
        }
    }
    for (index, manifest) in file.manifests.iter().enumerate() {
        let Some(manifest) = manifest else { continue };
        for field in written_metadata_stamps(manifest) {
            let resource = DiagnosticResource {
                kind: kind_of(manifest).unwrap_or("undefined").to_string(),
                name: name_of(manifest).unwrap_or_default().to_string(),
            };
            out.push(refusal(index, resource, format!("metadata.{field}"), metadata_stamp_message(manifest, field)));
        }
    }
    out
}

fn edges_of<'g>(graph: &'g LoadedGraph, module: &'g LoadedModule) -> impl Iterator<Item = &'g ImportEdge> {
    module.files().flat_map(|file| {
        let imports = graph.import_edges.get(&file.source).into_iter().flat_map(|aliases| aliases.values());
        imports.chain(graph.scoped_import_edges.get(&file.source).into_iter().flatten().map(|scoped| &scoped.edge))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest_loader::load_graph;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::ManifestLoader;
    use std::collections::HashMap;

    const STAMP: &str = "Telo.Definition/Greeter: 'metadata.module' is written by the loader — the module the document belongs to — and cannot be written in a manifest. Remove it.";
    const STAMPED_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: StampLib }\n---\nkind: Telo.Definition\nmetadata: { name: Greeter, module: Elsewhere }\nextends: Telo.Operation\n";

    struct Files(HashMap<&'static str, &'static str>);

    impl ManifestSource for Files {
        fn supports(&self, path: &str) -> bool {
            path.starts_with('/')
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let file = if path.ends_with(".yaml") { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(file.as_str()).ok_or_else(|| LoadError::Io { path: file.clone(), message: "missing".into() })?;
            Ok(ReadManifest { text: text.to_string(), source: file })
        }
    }

    fn stamps(files: &[(&'static str, &'static str)]) -> Vec<AnalysisDiagnostic> {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        assert_eq!(graph.metadata_diagnostics, metadata_stamp_diagnostics(&graph));
        graph.metadata_diagnostics
    }

    fn at_import(diagnostic: &AnalysisDiagnostic) -> (String, Option<String>, Option<String>) {
        let data = diagnostic.data.as_ref().expect("data");
        (diagnostic.message.clone(), data.file_path.clone(), data.path.clone())
    }

    #[test]
    fn refuses_an_entry_stamp_where_it_is_written() {
        let found = stamps(&[(
            "/app/telo.yaml",
            "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Greeter, module: Elsewhere }\nextends: Telo.Operation\n",
        )]);
        assert_eq!(found.len(), 1);
        let data = found[0].data.as_ref().expect("data");
        assert_eq!(found[0].message, STAMP);
        assert_eq!(data.resource, Some(DiagnosticResource { kind: "Telo.Definition".into(), name: "Greeter".into() }));
        assert_eq!(data.file_path.as_deref(), Some("/app/telo.yaml"));
        assert_eq!(data.path.as_deref(), Some("metadata.module"));
        let range = found[0].range.expect("range");
        assert_eq!((range.start.line, range.start.character), (4, 35));
    }

    #[test]
    fn refuses_a_scoped_import_s_stamp_at_the_member_and_a_dependency_s_reached_through_it() {
        let found = stamps(&[
            (
                "/app/telo.yaml",
                "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Sequence\nmetadata: { name: job }\nsteps: []\nwith: [{ kind: Telo.Import, metadata: { name: Lib, resolvedModule: Elsewhere }, source: ../lib }]\n",
            ),
            ("/lib/telo.yaml", STAMPED_LIBRARY),
        ]);
        let holder = Some(DiagnosticResource { kind: "Telo.Sequence".into(), name: "job".into() });
        let places: Vec<_> = found.iter().filter_map(|d| d.data.as_ref()).map(|data| (data.resource.clone(), data.path.as_deref())).collect();
        assert_eq!(places, [(holder.clone(), Some("with[0].metadata.resolvedModule")), (holder, Some("with[0]"))]);
        assert_eq!(found[1].message, format!("Imported library 'StampLib', reached through import 'Lib': {STAMP}"));
    }

    #[test]
    fn refuses_a_dependency_stamp_at_its_import() {
        let found = stamps(&[
            ("/app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n"),
            ("/lib/telo.yaml", STAMPED_LIBRARY),
        ]);
        assert_eq!(
            found.iter().map(at_import).collect::<Vec<_>>(),
            [(
                format!("Imported library 'StampLib', reached through import 'Lib': {STAMP}"),
                Some("/app/telo.yaml".to_string()),
                Some("imports.Lib".to_string())
            )]
        );
    }

    #[test]
    fn refuses_a_transitive_stamp_at_the_root_import() {
        let found = stamps(&[
            ("/app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\nimports: { Mid: ../mid }\n"),
            ("/mid/telo.yaml", "kind: Telo.Library\nmetadata: { name: MidLib }\nimports: { Inner: ../lib }\n"),
            ("/lib/telo.yaml", STAMPED_LIBRARY),
        ]);
        assert_eq!(
            found.iter().map(at_import).collect::<Vec<_>>(),
            [(
                format!("Imported library 'StampLib', reached through import 'Mid': {STAMP}"),
                Some("/app/telo.yaml".to_string()),
                Some("imports.Mid".to_string())
            )]
        );
    }

    #[test]
    fn refuses_a_library_two_imports_reach_once_at_the_first() {
        let found = stamps(&[
            (
                "/app/telo.yaml",
                "kind: Telo.Application\nmetadata: { name: App }\nimports: { Zed: ../mid, Alpha: ../lib }\n",
            ),
            ("/mid/telo.yaml", "kind: Telo.Library\nmetadata: { name: MidLib }\nimports: { Inner: ../lib }\n"),
            ("/lib/telo.yaml", STAMPED_LIBRARY),
        ]);
        assert_eq!(
            found.iter().map(at_import).collect::<Vec<_>>(),
            [(
                format!("Imported library 'StampLib', reached through import 'Zed': {STAMP}"),
                Some("/app/telo.yaml".to_string()),
                Some("imports.Zed".to_string())
            )]
        );
    }
}
