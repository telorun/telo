//! `document_schema_depth_refusals` for the named shapes the loader cannot tell from any other
//! document: every top-level declaration of a kind whose role is `Telo.Type`, in every module a graph
//! loads. Mirrors `../../nodejs/src/shape-schema-depth-refusal.ts`.
//!
//! Where it differs, this analyzer having no registry a host fills: the load itself reads it, over a
//! registration of its own, and only for a graph one of whose documents writes an over-deep `schema`.
//! The findings stay beside the parse diagnostics (`LoadedGraph::deep_shape_diagnostics`), so the load
//! refusal rule raises them where Node's registration step does. A shape declared inside another
//! declaration is the named-shape reader's (`configured_named_shapes`).

use std::sync::LazyLock;

use crate::configured_named_shapes::TYPE_ROLE;
use crate::document_schema_depth_refusal::{deep_schema_error, deep_schemas_of, empty_schemas, written_documents};
use crate::extends_resolution::role_of;
use crate::graph_registration::register_graph_declarations;
use crate::kind_spelling::{printed_kind_in, with_kind_scopes, KindScopes};
use crate::loaded_types::{LoadedFile, LoadedGraph, LoadedModule};
use crate::manifest_loader::parse_error_diagnostic;
use crate::module_alias_scope::declaring_module_scope;
use crate::module_identity::module_identity_of;
use telorun_sdk_core::manifest_path::ConcretePathKey;

/// Where a shape declaration writes its schema.
static SHAPE_SCHEMA: LazyLock<Vec<Vec<String>>> = LazyLock::new(|| vec![vec!["schema".to_string()]]);

/// One over-deep schema: the document by its module, file and index, and its keys in it.
struct DeepShape {
    module: String,
    file: usize,
    document: usize,
    keys: Vec<ConcretePathKey>,
}

/// Records each over-deep named shape of `graph` in its `deep_shape_diagnostics` and reads its schema
/// as the empty one.
pub fn refuse_deep_shape_schemas(graph: &mut LoadedGraph) {
    let candidate = |file: &LoadedFile| {
        file.documents()
            .any(|document| written_documents(document).is_ok_and(|documents| documents.iter().any(|document| !deep_schemas_of(document, &SHAPE_SCHEMA).is_empty())))
    };
    if !graph.files().any(candidate) {
        return;
    }
    let mut found = Vec::new();
    let mut diagnostics = Vec::new();
    let registration = register_graph_declarations(graph).registration;
    let scopes = KindScopes {
        aliases: registration.aliases.clone(),
        aliases_by_module: registration.aliases_by_module.clone(),
        root_modules: registration.root_modules.clone(),
        module_names: registration.registry.module_names().clone(),
        upgrade_clauses: registration.registry.upgrade_clauses().clone(),
    };
    with_kind_scopes(scopes, || {
        for (source, module) in &graph.modules {
            let identity = module_identity_of(graph, source);
            let scope = declaring_module_scope(identity, &registration.aliases, &registration.aliases_by_module, &registration.root_modules);
            for (file_index, file) in module.files().enumerate() {
                for (index, manifest) in file.manifests.iter().enumerate() {
                    let Some(Ok(documents)) = manifest.as_ref().map(written_documents) else { continue };
                    for document in documents {
                        let canonical = scope.resolve_kind(document.kind).unwrap_or_else(|| document.kind.to_string());
                        if role_of(registration.registry.resolve(&canonical), &registration.registry).as_deref() != Some(TYPE_ROLE) {
                            continue;
                        }
                        for keys in deep_schemas_of(&document, &SHAPE_SCHEMA) {
                            let label = document.label(&printed_kind_in(document.kind, identity));
                            diagnostics.extend(parse_error_diagnostic(file, &deep_schema_error(index, &label, &keys, file.positions.get(index))));
                            found.push(DeepShape { module: source.clone(), file: file_index, document: index, keys });
                        }
                    }
                }
            }
        }
    });
    drop(registration);
    for DeepShape { module, file, document, keys } in found {
        let written = graph.modules.get_mut(&module).and_then(|module: &mut LoadedModule| module.files_mut().nth(file));
        if let Some(manifest) = written.and_then(|file| file.manifests.get_mut(document)).and_then(Option::as_mut) {
            empty_schemas(manifest, &[keys]);
        }
    }
    graph.deep_shape_diagnostics.extend(diagnostics);
}
