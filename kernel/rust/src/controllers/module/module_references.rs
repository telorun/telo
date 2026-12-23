//! A module's `!ref` sentinels resolved through the analyzer's shared resolver
//! (`resolve_ref_sentinels.rs`), with both of its seams read from the module's own
//! [`ModuleContext`] and the load's [`ReferenceWorld`].
//!
//! No Node twin as a file: the Node kernel resolves a module's references in the
//! analysis it loads the module through. Here the analysis is not handed over: the load
//! registers its graph once (`register_graph_declarations`), and every module context of the
//! load reads that one result as the reach reader's world — the definitions and named shapes
//! it reaches, its own alias table picked by its identity. What a name resolves to is read
//! from the module's own documents — a scope a holder declares joining as the walk reaches
//! it — with every instance its imports export as a cross-module target. The registration is
//! private to reference resolution: kind dispatch never reaches it.

use serde_json::{json, Value};
use telo_analyzer::definition_reference_reach::DefinitionReferenceReach;
use telo_analyzer::definition_registration::DefinitionRegistration;
use telo_analyzer::module_alias_scope::declaring_module_scope;
use telo_analyzer::named_shape_reader::NamedShapeReader;
use telo_analyzer::reference_resolution::list_resolution;
use telo_analyzer::resolve_ref_sentinels::{resolve_ref_sentinels, UnreadReference};
use telo_analyzer::scope_members::NO_SCOPE_MEMBERS;
use telo_analyzer::LoadedGraph;

use crate::module_context::ModuleContext;

/// What every module of one load resolves its references against: the load's graph, its
/// declarations registered once, and the named shapes read off it.
pub struct ReferenceWorld<'w, 'g> {
    pub graph: &'g LoadedGraph,
    pub registration: &'w DefinitionRegistration<'g>,
    pub shapes: &'w NamedShapeReader<'w, 'w, 'g>,
}

/// Rewrites every `!ref` sentinel of `documents`, the documents of `context`'s module, in
/// place, and answers the sentinels left unread — each still a sentinel.
pub fn resolve_module_references(context: &ModuleContext, world: &ReferenceWorld, documents: &mut [Value]) -> Vec<UnreadReference> {
    let graph = world.graph;
    let registration = world.registration;
    // A module's identity is the graph's for its source; its name where the graph holds none.
    let identity_of = |module: &ModuleContext| -> String { graph.module_identities.identity_of(&module.source).unwrap_or(module.name.as_str()).to_string() };
    let identity = identity_of(context);
    let aliases = declaring_module_scope(Some(&identity), &registration.aliases, &registration.aliases_by_module, &registration.root_modules);

    // Every instance an import exports, as the forwarded export of the instance its alias reaches.
    let mut cross_module_targets = Vec::new();
    let mut imports: Vec<_> = context.imports.iter().collect();
    imports.sort_by(|a, b| a.0.cmp(b.0));
    for (alias, import) in imports {
        let module = identity_of(import);
        let mut names: Vec<&String> = import.exported_resources.iter().collect();
        names.sort();
        for name in names {
            if let Some(instance) = import.resources.get_resource(name) {
                cross_module_targets.push(json!({
                    "kind": instance.kind,
                    "metadata": { "name": name, "module": module, "importPath": [alias], "forwardedExport": true },
                }));
            }
        }
    }

    let reach = DefinitionReferenceReach::new(&registration.registry, aliases, &registration.aliases_by_module, world.shapes);
    let mut resolution = list_resolution(documents, &cross_module_targets, &NO_SCOPE_MEMBERS);
    // The module's documents carry no module stamp, and a foreign instance's kind is already
    // the canonical kind this kernel resolves, so the resolver reads no other module's table.
    resolve_ref_sentinels(documents, Some(aliases), None, &mut resolution, Some(&reach), &NO_SCOPE_MEMBERS)
}
