//! A loaded graph's half before analysis: its declaration plane read off the graph and
//! registered. A PARTIAL twin of `../../nodejs/src/graph-registration.ts`: Node also runs the
//! library migration stage between registration and flatten — here a graph never reaches
//! analysis with one pending, since the hosts refuse an import reaching a library whose
//! migration may apply (`library_migrations`) — and flattens the graph over the plane, which
//! is owed to `3b-7` with the rest of the flatten. Like Node's, the registration carries the
//! entry library's re-export duplicates (`reexport_selection`), read off the graph.

use crate::definition_registration::{register_definitions, DefinitionRegistration};
use crate::definition_registry::DefinitionRegistry;
use crate::flatten_for_analyzer::{declaration_plane_of, DeclarationPlane};
use crate::loaded_types::LoadedGraph;
use crate::reexport_selection::reexport_duplicate_diagnostics;
use crate::upgrade_clause::upgrade_clauses_of;

/// A loaded graph's declaration plane, and its registration.
pub struct RegisteredGraph<'g> {
    pub registration: DefinitionRegistration<'g>,
    pub plane: DeclarationPlane<'g>,
}

pub fn register_loaded_graph(graph: &LoadedGraph) -> RegisteredGraph<'_> {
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
    RegisteredGraph { registration, plane }
}
