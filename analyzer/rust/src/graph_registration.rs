//! A loaded graph's half before analysis: its declaration plane read off the graph and
//! registered, then the graph flattened. A PARTIAL twin of `../../nodejs/src/graph-registration.ts`:
//! Node also runs the library migration stage between registration and flatten — here a graph
//! never reaches analysis with one pending, since the hosts refuse an import reaching a library
//! whose migration may apply (`library_migrations`) — and refuses the over-deep named shapes, which
//! here the load does (`shape_schema_depth_refusal`). Node's flattened set holds the plane's own
//! documents; here the plane borrows the graph's and the flattened set is a copy
//! (`flatten_for_analyzer`). Like Node's, the registration carries the entry library's re-export
//! duplicates (`reexport_selection`) and what its `!native-path` tags name, read off the graph. The graph-level half alone
//! ([`register_graph_declarations`]) registers without flattening; the Rust kernel reads
//! its reference sites off one per load.

use indexmap::IndexSet;
use serde_json::Value;

use crate::configured_named_shapes::LibraryNamedShapes;
use crate::definition_reference_reach::DefinitionReferenceReach;
use crate::definition_registration::{register_definitions, DefinitionRegistration};
use crate::definition_registry::DefinitionRegistry;
use crate::flatten_for_analyzer::{declaration_plane_of, flatten_for_analyzer, DeclarationPlane, FlattenedSet, UnreadInline};
use crate::loaded_types::LoadedGraph;
use crate::named_shape_reader::NamedShapeReader;
use crate::normalize_inline_resources::NormalizeScope;
use crate::reexport_selection::reexport_duplicate_diagnostics;
use crate::upgrade_clause::upgrade_clauses_of;
use crate::validate_native_paths::native_path_diagnostics;

/// A loaded graph's declaration plane, its registration and its flattened set.
pub struct RegisteredGraph<'g> {
    pub registration: DefinitionRegistration<'g>,
    pub plane: DeclarationPlane<'g>,
    pub flattened: Vec<Value>,
    /// The names of libraries' inline declarations the flattened set does not answer for.
    pub unread_inlines: Vec<UnreadInline>,
}

/// A loaded graph's declaration plane and its registration.
pub struct RegisteredDeclarations<'g> {
    pub registration: DefinitionRegistration<'g>,
    pub plane: DeclarationPlane<'g>,
}

pub fn register_loaded_graph(graph: &LoadedGraph) -> RegisteredGraph<'_> {
    let RegisteredDeclarations { registration, plane } = register_graph_declarations(graph);
    let DefinitionRegistration { registry, aliases, aliases_by_module, .. } = &registration;
    // Read as inline normalization reads a slot before any named shape is announced.
    let announced = LibraryNamedShapes { shapes: Vec::new(), expansion_ids: IndexSet::new(), choice_identity_modules: IndexSet::new() };
    let shapes = NamedShapeReader::new(registry, Vec::new(), announced);
    let reach = DefinitionReferenceReach::new(registry, aliases, aliases_by_module, &shapes);
    let named = NormalizeScope { defs: registry, aliases, aliases_by_module, reach: &reach };
    let FlattenedSet { manifests: flattened, unread_inlines } = flatten_for_analyzer(graph, Some(&named));
    RegisteredGraph { registration, plane, flattened, unread_inlines }
}

/// The graph-level half: the declaration plane read off `graph` and registered.
pub fn register_graph_declarations(graph: &LoadedGraph) -> RegisteredDeclarations<'_> {
    // The name every module identity carries, and what a written canonical id names from each
    // module, before anything is registered.
    let mut registry = DefinitionRegistry::new();
    for (identity, name) in graph.module_identities.entries() {
        registry.register_module_name(identity, name);
    }
    registry.register_upgrade_clauses(upgrade_clauses_of(graph));
    registry.register_written_modules(graph);
    let plane = declaration_plane_of(graph);
    let mut registration = register_definitions(&plane.manifests, registry);
    registration.reexport_duplicates = reexport_duplicate_diagnostics(graph, graph.entry());
    registration.native_path_findings = native_path_diagnostics(graph.entry());
    RegisteredDeclarations { registration, plane }
}
