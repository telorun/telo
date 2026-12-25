//! A module's reference sites: its `!ref` sentinels resolved through the analyzer's shared
//! resolver (`resolve_ref_sentinels.rs`), and where a resource of it holds values validated on
//! their own (`own_value_positions.rs`), both read from the module's own [`ModuleContext`] and
//! the load's [`ReferenceWorld`].
//!
//! No Node twin as a file: the Node kernel resolves a module's references in the
//! analysis it loads the module through, and reads a resource's reach there. Here the analysis
//! is not handed over: the load registers its graph once (`register_graph_declarations`), and
//! every module context of the load reads that one result as the reach reader's world — the
//! definitions and named shapes it reaches, its own alias table picked by its identity. What a
//! name resolves to is read from the module's own documents — a scope a holder declares joining
//! as the walk reaches it — with every instance its imports export as a cross-module target. The
//! registration is read for reference sites — resolution and own-value positions — never by kind
//! dispatch.

use serde_json::{json, Value};
use telo_analyzer::alias_resolver::AliasResolver;
use telo_analyzer::definition_reference_reach::{DefinitionReferenceReach, ReachUnread, ReferenceSites};
use telo_analyzer::definition_registration::DefinitionRegistration;
use telo_analyzer::module_alias_scope::declaring_module_scope;
use telo_analyzer::named_shape_reader::NamedShapeReader;
use telo_analyzer::normalize_inline_resources::{normalize_inline_resources, value_at, written_inline_name, NormalizeScope};
use telo_analyzer::own_value_positions::{known_value_positions, own_value_positions};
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

/// Where the declarations of one module reach, as that module's aliases name its kinds.
pub struct ModuleReach<'w, 'g> {
    world: &'w ReferenceWorld<'w, 'g>,
    aliases: &'w AliasResolver,
    reach: DefinitionReferenceReach<'w, 'g>,
}

/// The values of a resource validated on their own, each a leaf of the resource's depth.
#[derive(Default)]
pub struct OwnValues {
    pub positions: Vec<Vec<String>>,
    /// Why the resource's reach is not read, `positions` then holding only those that need none.
    pub unread: Option<ReachUnread>,
}

/// A module's identity: the graph's for its source, its name where the graph holds none.
fn identity_of(graph: &LoadedGraph, module: &ModuleContext) -> String {
    graph.module_identities.identity_of(&module.source).unwrap_or(module.name.as_str()).to_string()
}

impl<'w, 'g> ModuleReach<'w, 'g> {
    pub fn of(context: &ModuleContext, world: &'w ReferenceWorld<'w, 'g>) -> Self {
        let registration = world.registration;
        let identity = identity_of(world.graph, context);
        let aliases = declaring_module_scope(Some(&identity), &registration.aliases, &registration.aliases_by_module, &registration.root_modules);
        let reach = DefinitionReferenceReach::new(&registration.registry, aliases, &registration.aliases_by_module, world.shapes);
        Self { world, aliases, reach }
    }

    /// Every declaration `resources`, the module's own, hold inline at a reference slot under a
    /// name their author wrote, at any depth, each with the index of the resource it is written
    /// in: a resource of the module like any other, read as it is written there. Its holder keeps
    /// it whole, since no controller here is handed a reference to dereference.
    pub fn named_inline_declarations(&self, resources: &[Value]) -> Vec<(usize, Value)> {
        let registration = self.world.registration;
        let scope = NormalizeScope {
            defs: &registration.registry,
            aliases: self.aliases,
            aliases_by_module: &registration.aliases_by_module,
            reach: &self.reach,
        };
        // A holder whose reach is not read declares nothing here, as it resolves nothing.
        let (_, places) = normalize_inline_resources(resources.to_vec(), &scope, &mut Vec::new());
        places
            .into_iter()
            .filter(|place| place.at.keys.is_empty())
            .filter_map(|place| Some((place.written.root, value_at(resources, &place.written)?.clone())))
            .filter(|(_, declaration)| written_inline_name(declaration).is_some())
            .collect()
    }

    /// The values of `resource`, a declaration of the module, validated on their own.
    pub fn own_values(&self, resource: &Value) -> OwnValues {
        let registry = &self.world.registration.registry;
        let kind = resource.get("kind").and_then(Value::as_str).unwrap_or_default();
        let definition = registry.kind_key_of(kind, Some(self.aliases)).and_then(|key| registry.resolve(&key));
        let (schema, sites): (Option<Value>, ReferenceSites) = match definition.map_or(Ok(None), |definition| self.reach.effective_schema(definition)) {
            Ok(schema) => (schema, self.reach.reference_sites(resource, None)),
            Err(why) => (None, Err(why)),
        };
        let schema = schema.unwrap_or(Value::Null);
        match own_value_positions(resource, &schema, sites) {
            Ok(positions) => OwnValues { positions, unread: None },
            Err(why) => OwnValues { positions: known_value_positions(resource, &schema), unread: Some(why) },
        }
    }
}

/// Rewrites every `!ref` sentinel of `documents`, the documents of `context`'s module, in
/// place, and answers the sentinels left unread — each still a sentinel.
pub fn resolve_module_references(context: &ModuleContext, module: &ModuleReach, documents: &mut [Value]) -> Vec<UnreadReference> {
    let graph = module.world.graph;

    // Every instance an import exports, as the forwarded export of the instance its alias reaches.
    let mut cross_module_targets = Vec::new();
    let mut imports: Vec<_> = context.imports.iter().collect();
    imports.sort_by(|a, b| a.0.cmp(b.0));
    for (alias, import) in imports {
        let owner = identity_of(graph, import);
        let mut names: Vec<&String> = import.exported_resources.iter().collect();
        names.sort();
        for name in names {
            if let Some(instance) = import.resources.get_resource(name) {
                cross_module_targets.push(json!({
                    "kind": instance.kind,
                    "metadata": { "name": name, "module": owner, "importPath": [alias], "forwardedExport": true },
                }));
            }
        }
    }

    let mut resolution = list_resolution(documents, &cross_module_targets, &NO_SCOPE_MEMBERS);
    // The module's documents carry no module stamp, and a foreign instance's kind is already
    // the canonical kind this kernel resolves, so the resolver reads no other module's table.
    resolve_ref_sentinels(documents, Some(module.aliases), None, &mut resolution, Some(&module.reach), &NO_SCOPE_MEMBERS)
}
