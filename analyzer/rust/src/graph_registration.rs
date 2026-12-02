//! A loaded graph's half before analysis: its declaration plane read off the graph and
//! registered. A PARTIAL twin of `../../nodejs/src/graph-registration.ts`: Node also runs the
//! library migration stage between registration and flatten — here a graph never reaches
//! analysis with one pending, since the hosts refuse an import reaching a library whose
//! migration may apply (`library_migrations`) — and flattens the graph over the plane, which
//! is owed to `3b-7` with the rest of the flatten.

use crate::definition_registration::{register_definitions, DefinitionRegistration};
use crate::flatten_for_analyzer::{declaration_plane_of, DeclarationPlane};
use crate::loaded_types::LoadedGraph;

/// A loaded graph's declaration plane, and its registration.
pub struct RegisteredGraph<'g> {
    pub registration: DefinitionRegistration<'g>,
    pub plane: DeclarationPlane<'g>,
}

pub fn register_loaded_graph(graph: &LoadedGraph) -> RegisteredGraph<'_> {
    let plane = declaration_plane_of(graph);
    let registration = register_definitions(&plane.manifests);
    RegisteredGraph { registration, plane }
}
