//! A module's references, each rule the analyzer's own: how its resources spell them
//! (`validate_reference_forms.rs`, its legacy `{ kind, name }` marked by
//! `normalize_inline_resources.rs`), its `!ref` sentinels resolved (`resolve_ref_sentinels.rs`),
//! what is left unresolved refused where it is consumed, and where a resource holds values
//! validated on their own (`own_value_positions.rs`) — all read from the module's own
//! [`ModuleContext`] and the load's [`ReferenceWorld`].
//!
//! No Node twin as a file: the Node kernel resolves a module's references in the
//! analysis it loads the module through, and reads a resource's reach there. Here the analysis
//! is not handed over: the load registers its graph once (`register_graph_declarations`), and
//! every module context of the load reads that one result as the reach reader's world — the
//! definitions and named shapes it reaches, its own alias table picked by its identity. What a
//! name resolves to is read from the module's own documents — a scope a holder declares joining
//! as the walk reaches it — with every instance its imports export as a cross-module target. The
//! registration is read for reference sites — forms, resolution and own-value positions — never by
//! kind dispatch.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};
use telo_analyzer::alias_resolver::AliasResolver;
use telo_analyzer::assemble_analyzed_set::HolderUnread;
use telo_analyzer::definition_reference_reach::{DefinitionReferenceReach, ReachUnread, ReferenceSites};
use telo_analyzer::definition_registration::DefinitionRegistration;
use telo_analyzer::kind_spelling::{print_kind, with_kind_scopes, KindScopes};
use telo_analyzer::module_alias_scope::declaring_module_scope;
use telo_analyzer::named_shape_reader::NamedShapeReader;
use telo_analyzer::normalize_inline_resources::{
    normalize_inline_resources, value_at, value_at_mut, written_inline_name, Location, NormalizeScope, NormalizedResources,
};
use telo_analyzer::own_value_positions::{known_value_positions, own_value_positions};
use telo_analyzer::reference_resolution::list_resolution;
use telo_analyzer::reference_site_diagnostics;
use telo_analyzer::resolve_ref_sentinels::{find_unresolved_sentinels, resolve_ref_sentinels, ReferenceUnread, UnreadReference};
use telo_analyzer::resolved_reference::{as_resolved_reference, RESOLVED_REFERENCE_MARKER};
use telo_analyzer::scope_members::NO_SCOPE_MEMBERS;
use telo_analyzer::validate_reference_forms::{validate_instance_reference_forms, FormUnread, ObjectFormReader, ReferenceForm, ReferenceForms};
use telo_analyzer::value_schema_walk::{render_value_path, PathSegment};
use telo_analyzer::{kind_of, name_of, runtime_code_of, LoadedGraph};
use telo_templating::{is_tagged_sentinel, parse_ref_source, RefVerdict};
use telorun_sdk_core::manifest_path::parse_concrete_path;

use crate::error::KernelError;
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

    /// `resources`, the module's own, as inline normalization reads them.
    pub fn normalized(&self, resources: &[Value]) -> NormalizedResources {
        let registration = self.world.registration;
        let scope = NormalizeScope {
            defs: &registration.registry,
            aliases: self.aliases,
            aliases_by_module: &registration.aliases_by_module,
            reach: &self.reach,
        };
        normalize_inline_resources(resources.to_vec(), &scope)
    }

    /// Reads the reference forms of `resources`, the module's own, as the Node kernel's import of a
    /// dependency does: refused for the first code found — a slot whose value could not finish
    /// validating, else an author-written `__ref` key — each refusal of it a line, and every legacy
    /// `{ kind, name }` marked in place as the reference it means. One holding either where this
    /// kernel cannot read which it is, is refused: the load's analysis refused every form it reads
    /// in the entry, and says nothing there.
    pub fn read_reference_forms(&self, resources: &mut [Value], normalized: &NormalizedResources) -> Result<(), KernelError> {
        let registration = self.world.registration;
        let reader = ObjectFormReader {
            registry: &registration.registry,
            aliases: self.aliases,
            aliases_by_module: &registration.aliases_by_module,
            reach: &self.reach,
        };
        // The tables this module's kinds are spelled in, its documents carrying no module stamp.
        let scopes = KindScopes {
            aliases: self.aliases.clone(),
            aliases_by_module: Default::default(),
            root_modules: HashSet::new(),
            module_names: registration.registry.module_names().clone(),
            upgrade_clauses: HashMap::new(),
        };
        with_kind_scopes(scopes, || {
            let mut forms = ReferenceForms::default();
            let mut unread: Vec<(Location, &str)> = Vec::new();
            for (root, resource) in resources.iter().enumerate() {
                let found = validate_instance_reference_forms(std::slice::from_ref(resource), reader.registry, reader.aliases, reader.aliases_by_module, reader.reach);
                forms.findings.extend(found.findings);
                unread.extend(found.unread.iter().map(|each| {
                    let keys = each.path.as_deref().and_then(parse_concrete_path).unwrap_or_default();
                    (Location { root, keys }, form_unread_reason(&each.why))
                }));
            }
            let refusals = forms.dependency_refusals();
            if let Some(code) = refusals.first().and_then(|first| first.code.as_deref()) {
                let refused = refusals.iter().filter(|refusal| refusal.code.as_deref() == Some(code));
                let messages: Vec<&str> = refused.map(|refusal| refusal.message.as_str()).collect();
                return Err(KernelError::new(runtime_code_of(code), messages.join("\n")));
            }
            unread.extend(normalized.unread.iter().map(|holder| (normalized.written_place_of(&holder.at), holder_unread_reason(&holder.why))));
            for (at, reason) in unread {
                let Some(value) = value_at(resources, &at) else { continue };
                let mut keys = at.keys;
                if let Some(form) = written_form(&reader, value, &mut keys) {
                    return Err(KernelError::new(
                        "ERR_UNSUPPORTED_MANIFEST_FEATURE",
                        format!(
                            "`{}`: field `{}` holds `{form}`, which this kernel cannot tell from other data: {reason}",
                            reference_site_diagnostics::resource_label(&resources[at.root]),
                            render_value_path(&keys)
                        ),
                    ));
                }
            }
            Ok(())
        })?;
        for at in &normalized.legacy_references {
            if let Some(value) = value_at_mut(resources, at) {
                *value = as_resolved_reference(value);
            }
        }
        Ok(())
    }

    /// Every declaration `resources`, the module's own, hold inline at a reference slot under a
    /// name their author wrote, at any depth, each with the index of the resource it is written
    /// in: a resource of the module like any other, read as it is written there. Its holder keeps
    /// it whole, since no controller here is handed a reference to dereference. A holder whose
    /// reach is not read declares nothing here, as it resolves nothing.
    pub fn named_inline_declarations(resources: &[Value], normalized: &NormalizedResources) -> Vec<(usize, Value)> {
        normalized
            .places
            .iter()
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

/// The first author-written object beneath `value` that may be a reference, as its author spelled
/// it, `keys` then its place: a `__ref` key, or a `{ kind, name }` of a kind that declares no
/// `name` or whose schema is not read. A resource itself is none.
fn written_form(reader: &ObjectFormReader, value: &Value, keys: &mut Vec<PathSegment>) -> Option<String> {
    if is_tagged_sentinel(value) {
        return None;
    }
    if !keys.is_empty() {
        match reader.form_of(value, None) {
            Ok(Some((ReferenceForm::Marker, _))) => return Some(RESOLVED_REFERENCE_MARKER.to_string()),
            Ok(Some((ReferenceForm::Object, _))) | Err(_) => return Some("{ kind, name }".to_string()),
            Ok(None) => {}
        }
    }
    let mut beneath = |key, child| {
        keys.push(key);
        let found = written_form(reader, child, keys);
        if found.is_none() {
            keys.pop();
        }
        found
    };
    match value {
        Value::Array(items) => items.iter().enumerate().find_map(|(index, item)| beneath(PathSegment::Index(index), item)),
        Value::Object(map) => map.iter().find_map(|(key, item)| beneath(PathSegment::Key(key.clone()), item)),
        _ => None,
    }
}

const SYNTHESIZED_UNREAD: &str = "that is told by the schema of a kind this kernel does not derive";

fn form_unread_reason(why: &FormUnread) -> &'static str {
    match why {
        FormUnread::Reach(why) => reach_unread_reason(why),
        FormUnread::ValueBranch(_) => SYNTHESIZED_UNREAD,
        FormUnread::Expansion => "it holds a choice or a repeat, which this kernel does not expand",
    }
}

fn holder_unread_reason(why: &HolderUnread) -> &'static str {
    match why {
        HolderUnread::Reach(why) => reach_unread_reason(why),
        HolderUnread::ValueBranch(_) => SYNTHESIZED_UNREAD,
    }
}

fn reach_unread_reason(why: &ReachUnread) -> &'static str {
    match why {
        ReachUnread::SynthesizedKind(_) => SYNTHESIZED_UNREAD,
        ReachUnread::Shape(_) => "that is told by a named shape this kernel does not read",
    }
}

/// Refuses the first `!ref` left as written in `value`, which stands at `at` in the module's
/// `document` — its `index`th — where this kernel consumes it: one left unread (`unread`) naming
/// why, any other as a name this kernel, resolving none on demand as Node's scopes do, cannot
/// resolve.
pub fn refuse_unresolved_references(
    context: &ModuleContext,
    (index, document): (usize, &Value),
    value: &Value,
    at: &[PathSegment],
    unread: &[UnreadReference],
) -> Result<(), KernelError> {
    let Some(unresolved) = find_unresolved_sentinels(value).into_iter().next() else { return Ok(()) };
    let source = &unresolved.source;
    let keys: Vec<PathSegment> = at.iter().cloned().chain(unresolved.keys).collect();
    let why = match unread.iter().find(|each| each.resource == index && each.keys == keys) {
        Some(each) => format!("which this kernel cannot resolve: {}", unread_reason(&each.why)),
        None => format!("{}, and this kernel resolves no name on demand", missing_name(context, source)),
    };
    Err(KernelError::new(
        "ERR_UNSUPPORTED_MANIFEST_FEATURE",
        format!("`{}`: field `{}` holds `!ref {source}`, {why}", resource_label(context, document), render_value_path(&keys)),
    ))
}

/// What the text of a `!ref` that resolves to nothing names, and what is missing.
fn missing_name(context: &ModuleContext, source: &str) -> String {
    // A text outside the grammar was refused at load.
    let alias = match parse_ref_source(source) {
        RefVerdict::Parsed(parsed) => parsed.alias.filter(|alias| alias != "Self"),
        RefVerdict::Refusal { .. } => None,
    };
    let Some(alias) = alias else { return "which names no module-level declaration".to_string() };
    match context.imports.get(&alias) {
        Some(import) => format!("which import '{alias}' does not export (it exports: {})", import.exported_resource_list()),
        None => format!("whose alias '{alias}' names no import of this module"),
    }
}

/// Why the resolver did not read a `!ref`: a construct this kernel cannot read yet.
fn unread_reason(why: &ReferenceUnread) -> &'static str {
    match why {
        ReferenceUnread::HolderReach(ReachUnread::SynthesizedKind(_)) => {
            "a declaration enclosing it is of a kind whose schema this kernel does not derive, so the scopes it may declare are not read"
        }
        ReferenceUnread::HolderReach(ReachUnread::Shape(_)) => {
            "a declaration enclosing it reaches a named shape this kernel does not read, so the scopes it may declare are not read"
        }
        ReferenceUnread::ScopedImport => "it names a `Telo.Import` declared as a scope member, whose exports this kernel does not resolve",
    }
}

/// A document as a message names it: its kind as written, its canonical name where they differ.
fn resource_label(context: &ModuleContext, document: &Value) -> String {
    let kind = kind_of(document).unwrap_or("<no kind>");
    let shown = context.resolve_kind(kind).map(|definition| print_kind(&definition.kind, None, Some(kind))).unwrap_or_else(|_| kind.to_string());
    format!("{shown}/{}", name_of(document).unwrap_or("<unnamed>"))
}

#[cfg(test)]
mod tests {
    use telo_analyzer::analyzer::written_shape_reader;
    use telo_analyzer::graph_registration::register_graph_declarations;
    use telo_analyzer::load_graph;

    use super::*;
    use crate::evaluation_context::EvaluationContext;
    use crate::kernel::SourcesImportPort;
    use crate::manifest_sources::local_file_source::LocalFileSource;
    use crate::runtime_registry::ControllerPolicy;

    /// A kind with a slot under `allOf`, one beside it and a step body, and a resource writing the
    /// legacy form at each, the second of a kind that declares `name`.
    const LIBRARY: &str = r##"
kind: Telo.Library
metadata: { name: Goods }
---
kind: Telo.Definition
metadata: { name: Api }
extends: Telo.Operation
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Named }
extends: Telo.Operation
schema: { type: object, properties: { name: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Server }
extends: Telo.Operation
schema:
  type: object
  allOf: [{ properties: { front: { x-telo-ref: { kind: Telo.Operation, use: call } } } }]
  properties:
    back: { x-telo-ref: { kind: Telo.Operation, use: call } }
    steps: { type: array, items: { $ref: "telo://manifest#/$defs/Step" } }
---
kind: Self.Api
metadata: { name: api }
---
kind: Self.Server
metadata: { name: server }
front: { kind: Self.Api, name: api }
back: { kind: Self.Named, name: house }
steps: [{ name: post, invoke: { kind: Self.Api, name: api } }]
"##;

    /// Asked of the documents themselves: no controller answers what its configuration held, so no
    /// run tells a reference from the object it was written as.
    #[test]
    fn reads_the_legacy_references_of_a_dependency_at_every_slot_and_step() {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::create_dir(dir.path().join("lib")).expect("create dir");
        std::fs::write(dir.path().join("lib/telo.yaml"), LIBRARY).expect("write manifest");
        let entry = dir.path().join("telo.yaml");
        std::fs::write(&entry, "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ./lib }\n").expect("write manifest");
        let graph = load_graph(&SourcesImportPort::new(vec![Box::new(LocalFileSource)]), &entry.display().to_string()).expect("the graph loads");
        let declarations = register_graph_declarations(&graph);
        let shapes = written_shape_reader(&graph, &declarations.registration);
        let world = ReferenceWorld { graph: &graph, registration: &declarations.registration, shapes: &shapes };
        let library = graph.modules.values().find(|module| module.owner.source != graph.root_source).expect("the library");
        let context = ModuleContext {
            name: "Goods".to_string(),
            source: library.owner.source.clone(),
            document: Value::Null,
            imports: HashMap::new(),
            definitions: HashMap::new(),
            exported_kinds: None,
            re_exported_kinds: HashMap::new(),
            exported_resources: HashSet::new(),
            resources: EvaluationContext::default(),
            policy: ControllerPolicy::default(),
        };
        let mut documents: Vec<Value> = library.owner.written_documents().cloned().collect();
        let reach = ModuleReach::of(&context, &world);
        let normalized = reach.normalized(&documents);
        reach.read_reference_forms(&mut documents, &normalized).expect("nothing is refused");

        let server = documents.last().expect("the resource");
        let reference = json!({ "__ref": true, "kind": "Self.Api", "name": "api", "indexes": [] });
        assert_eq!(server["front"], reference);
        assert_eq!(server["steps"][0]["invoke"], reference);
        assert_eq!(server["back"], json!({ "kind": "Self.Named", "name": "house" }));
    }
}
