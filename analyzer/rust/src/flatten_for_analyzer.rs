//! The flattening of a loaded graph into the analyzer's one set of documents. A PARTIAL twin of
//! `../../nodejs/src/flatten-for-analyzer.ts`: its declaration plane (`declarationPlaneOf`) and
//! the walk over a module's import edges (`edgesFrom`). Every module is keyed by its identity
//! (`module_identity`), and a module's own written name names it as an import alias names its
//! target. The plane is what registration reads —
//! the entry's module documents, every `Telo.Import` stamped with its target's identity and
//! export gates, and every kind document — the entry's and those each library forwards, each
//! library as the entry's import edges first reach it. The flatten of the instances
//! (`flattenForAnalyzer`, `selectModuleManifestsForAnalysis`: exported instances, the internal
//! resources they call, the shapes a contract names, per-import-path copies) is owed to
//! 3b-7b Part B, with the `!ref` resolution that reads it, and a scope member's `Telo.Import` has no twin, since this loader walks none. What a
//! library's `reexport: true` imports bring joins its kind entries and its gate; the resource
//! entries they bring join nothing here, since no resource-owner table or re-export forwarding is
//! ported.

use std::collections::{HashMap, HashSet, VecDeque};

use serde_json::Value;

use crate::export_entries::{
    KindModule, ResourceModule, parse_export_entry, resolve_exported_kinds, resolve_exported_resource_owners, stamp_exported_kinds, stamp_re_exported_kinds, stamp_re_exported_resources,
};
use crate::import_stamps::ImportStamps;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;
use crate::loaded_types::{ImportEdge, LoadedGraph};
use crate::module_documents::{collect_module_manifests, StampedDocument};
use crate::reexport_selection::{graph_reexports, reexport_entry_texts};
use crate::system_kinds::{is_module_document, LIBRARY};
use crate::types::kind_of;

/// The documents registration reads, in the order flatten places them.
pub struct DeclarationPlane<'g> {
    pub manifests: Vec<StampedDocument<'g>>,
}

/// The documents a library's consumer needs whatever it uses: the kinds it declares and its
/// imports.
fn declares_kind_or_import(manifest: &Value) -> bool {
    kind_of(manifest) == Some(IMPORT) || is_kind_document(manifest)
}

/// Whether registration reads `manifest`: a module document, an import or a kind document.
fn is_declaration_plane_document(manifest: &Value) -> bool {
    kind_of(manifest).is_some_and(is_module_document) || declares_kind_or_import(manifest)
}

/// Every import edge of the module at `source`, with its alias.
pub fn edges_from<'g>(graph: &'g LoadedGraph, source: &str) -> Vec<(&'g str, &'g ImportEdge)> {
    graph.import_edges.get(source).into_iter().flatten().map(|(alias, edge)| (alias.as_str(), edge)).collect()
}

/// The declaration plane of `graph`: the entry module's own documents, then each library's kind
/// documents and imports as the entry's import edges first reach it, every import stamped.
pub fn declaration_plane_of(graph: &LoadedGraph) -> DeclarationPlane<'_> {
    let identities = &graph.module_identities;
    let mut manifests: Vec<StampedDocument<'_>> = collect_module_manifests(graph.entry(), identities.identity_of(&graph.root_source))
        .into_iter()
        .filter(|document| is_declaration_plane_document(document.manifest))
        .collect();
    let mut seen: HashSet<&str> = HashSet::from([graph.root_source.as_str()]);
    let mut queue: VecDeque<&str> = VecDeque::from([graph.root_source.as_str()]);
    while let Some(from) = queue.pop_front() {
        for (_, edge) in edges_from(graph, from) {
            if !seen.insert(edge.target_source.as_str()) {
                continue;
            }
            queue.push_back(&edge.target_source);
            let Some(target) = graph.modules.get(&edge.target_source) else { continue };
            manifests.extend(
                collect_module_manifests(target, identities.identity_of(&edge.target_source))
                    .into_iter()
                    .filter(|document| declares_kind_or_import(document.manifest)),
            );
        }
    }
    stamp_imports(graph, &mut manifests);
    DeclarationPlane { manifests }
}

/// The library document of the module at `source`.
fn library_document<'g>(graph: &'g LoadedGraph, source: &str) -> Option<&'g Value> {
    graph.modules.get(source)?.owner.documents().find(|document| kind_of(document) == Some(LIBRARY))
}

/// Each plane import's resolved identity and its target's export gates, read off the graph's
/// edges and every library's `exports.kinds`, joined by the kinds its `reexport: true` imports
/// bring.
fn stamp_imports<'g>(graph: &'g LoadedGraph, manifests: &mut [StampedDocument<'g>]) {
    let mut owner_source_of: HashMap<&str, &str> = HashMap::new();
    let mut kind_modules: Vec<KindModule> = Vec::new();
    let mut declared_kinds: HashMap<String, Vec<String>> = HashMap::new();
    let mut resource_modules: Vec<(&str, &Value, Vec<String>)> = Vec::new();
    let reexports = graph_reexports(graph);
    let identities = &graph.module_identities;
    for (source, module) in &graph.modules {
        if *source == graph.root_source {
            continue;
        }
        let Some(library) = module.owner.documents().find(|document| kind_of(document).is_some_and(is_module_document))
        else {
            continue;
        };
        let Some(identity) = identities.identity_of(source) else { continue };
        owner_source_of.insert(identity, &module.owner.source);
        let kinds = library.get("exports").and_then(|exports| exports.get("kinds"));
        let entries = kinds.map(|kinds| kinds.as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>());
        let computed = reexports.get(source).map(|computed| reexport_entry_texts(computed, "kinds")).unwrap_or_default();
        if let Some(entries) = &entries {
            declared_kinds.insert(
                identity.to_string(),
                entries.iter().copied().chain(computed.iter().map(String::as_str)).map(|entry| parse_export_entry(entry).name.to_string()).collect(),
            );
        }
        let computed_resources = reexports.get(source).map(|computed| reexport_entry_texts(computed, "resources")).unwrap_or_default();
        resource_modules.push((identity, library, computed_resources));
        kind_modules.push(KindModule { module: identity, exports_kinds: entries, reexported_kinds: computed });
    }
    // A module's own written name names the module itself, as an import alias names its target.
    let alias_to_module = |module: &str, alias: &str| {
        if owner_source_of.contains_key(module) && alias == identities.name_of(module) {
            return Some(module.to_string());
        }
        let owner = owner_source_of.get(module)?;
        graph.import_edges.get(*owner)?.get(alias).map(|edge| edge.target_module.clone())
    };
    let exported_kinds = resolve_exported_kinds(&kind_modules, &alias_to_module);
    let computed_resources: Vec<Vec<Value>> =
        resource_modules.iter().map(|(_, _, computed)| computed.iter().map(|entry| Value::String(entry.clone())).collect()).collect();
    let resource_modules: Vec<ResourceModule> = resource_modules
        .iter()
        .zip(&computed_resources)
        .map(|((module, library, _), computed)| ResourceModule {
            module,
            exported: library
                .get("exports")
                .and_then(|exports| exports.get("resources"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .chain(computed)
                .collect(),
        })
        .collect();
    let resource_owners = resolve_exported_resource_owners(&resource_modules, &alias_to_module);

    let mut imports: Vec<(&mut ImportStamps, &str)> = Vec::new();
    for document in manifests.iter_mut() {
        if document.kind() != Some(IMPORT) {
            continue;
        }
        let Some(alias) = document.name() else { continue };
        let Some(edge) = graph.import_edges.get(document.source).and_then(|edges| edges.get(alias)) else { continue };
        document.import.resolved_module = Some(edge.target_module.clone());
        document.import.resolved_namespace = library_document(graph, &edge.target_source)
            .and_then(|library| library.get("metadata"))
            .and_then(|metadata| metadata.get("namespace"))
            .and_then(Value::as_str)
            .map(str::to_string);
        imports.push((&mut document.import, edge.target_module.as_str()));
    }
    stamp_re_exported_kinds(&mut imports, &exported_kinds);
    stamp_re_exported_resources(&mut imports, &resource_owners);
    stamp_exported_kinds(&mut imports, &declared_kinds);
}
