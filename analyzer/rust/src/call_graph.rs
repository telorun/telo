//! What each declaration of a set references, and what each reference reaches. A PARTIAL twin of
//! `../../nodejs/src/call-graph.ts`: the declarations as nodes, the members of their scopes among
//! them; the places a reference slot, a step or a value no slot names writes, and the calls an
//! expression makes to a module's own functions, as edges in Node's order; the linking rule
//! (`linkReference`); and the edges a boot order follows (`projectToPairs`). It holds what the boot
//! order and its loops read. Node walks a declaration's references apart from linking them, and keeps
//! them; here one graph is built per analysis, so a declaration is walked as it is linked.
//!
//! Not here, each owed to the slice of its first reader:
//! - a step as a node (its name, order, branch of the grammar, label, predicate, slots and arrays:
//!   `classifyStep`, `stepBranches`, `referencePlacesOf`, `declarationStepsIn`), an edge's `inputs`
//!   pointer and why a case map's selector does not resolve (`unresolved`, `useBy`): 52;
//! - the calls a `callsCoReferrers` slot adds and the domain a declaration lives in
//!   (`coReferrerEdges`, `lifetimeDomains`), which order no boot: 50;
//! - what references a declaration (`referrerSlotsOf`, `referrerEntries`, `edgesTo`): 55;
//! - a slot's use asked of one site by a reader of its own (`resolveSlotUseAt`) and whether control
//!   reaches a target (`reachesTarget`): 52.
//!
//! Where a declaration's references are not all read, what it leads to is unknown: it is recorded
//! ([`GraphGaps`]), and a reader of the whole graph says nothing that an unread edge could change.

use std::collections::{BTreeMap, HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel, ref_sentinel_source};
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::alias_resolver::AliasResolver;
use crate::assemble_analyzed_set::HolderUnread;
use crate::cel_access_chains::module_call_sites;
use crate::contract_shapes::shape_fields_of;
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread, Site};
use crate::definition_registration::truthy;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;
use crate::manifest_navigation::property_schemas;
use crate::manifest_visitor::{visit_manifest, ManifestVisitor, RefSiteEvent, ScopeBoundaryEvent, VisitOptions, VisitWorld};
use crate::module_alias_scope::module_alias_scope;
use crate::module_call_names::{ModuleCallNames, SELF_ALIAS};
use crate::module_identity::module_identity_of_document;
use crate::module_imports::{declaring_module_key, ROOT_MODULE_KEY};
use crate::named_shape_reading::holds_expansion;
use crate::node_identity::{node_id_for, NodeId};
use crate::reach_sites::EnclosingDefault;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::ref_slot::{ref_slot_kinds, ref_slot_uses, RefSlotUses};
use crate::reference_site_diagnostics::ReferenceSiteScope;
use crate::resolve_ref_sentinels::ReferenceUnread;
use crate::resolved_reference::{is_inline_declaration, is_resolved_reference, reference_binding_of, ReferenceBinding};
use crate::schema_walk::{resolve_local_ref, topology_role_of};
use crate::scope_address::{scope_address, ScopeAddress, ScopeSite};
use crate::scope_declarations::{declared_scopes, is_scope_member, DeclaredScope};
use crate::scoped_name_resolver::{
    answer_lookup, import_path_of, reference_lookup, scope_site_at, scope_site_at_path, DeclarationReading, ReferenceLookup, ReferenceName,
    ScopedNameResolver, ScopedResolution,
};
use crate::step_slot::is_step_slot;
use crate::system_kinds::{is_kind_document_or_import, is_module_document};
use crate::types::{kind_of, name_of};
use crate::validate_observed_state::tagged_observed_state_reads;
use crate::value_schema_walk::PathSegment;

/// What a graph is built over: a set with the scopes its names are read in, and its kinds' reach.
#[derive(Clone, Copy)]
pub struct CallGraphWorld<'s, 'a, 'w, 'd> {
    pub scope: &'s ReferenceSiteScope<'a, 'd>,
    pub reach: &'s DefinitionReferenceReach<'w, 'd>,
}

/// A declaration: a named instance at module level, or a member of a scope one declares.
#[derive(Debug, Clone)]
pub struct ResourceGraphNode<'a> {
    pub manifest: &'a Value,
    /// The declaration of the set it stands in.
    pub root: usize,
    /// Where it is declared, for a member of a scope, which is created when the scope opens.
    pub scope: Option<MemberScope>,
}

/// The scope declaring a member: the node holding it and the field there.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct MemberScope {
    pub owner: usize,
    pub field: String,
}

/// One reference, or one call of a module's function, from the node holding it.
#[derive(Debug, Clone)]
pub struct CallGraphEdge {
    pub from: usize,
    /// The place of the step writing it, for an edge a step writes.
    pub step: Option<String>,
    /// Where it is written in the node.
    pub path: String,
    /// The node it reaches; none for a name no node carries, an import's export among them.
    pub to: Option<usize>,
    /// The name it is written by, without its alias.
    pub name: String,
    /// The import alias it is written through, `Self` excluded; none where a step or a scope member
    /// writes it, neither of which waits for the import.
    pub alias: Option<String>,
    /// What the holder does with the target; every use the slot could take where its selector does
    /// not resolve, none where no slot declares one.
    pub uses: Vec<&'static str>,
    /// The reach finds it, so the live instance stands there before the holder is created.
    pub injected: bool,
    /// No slot names the place.
    pub nested: bool,
    /// The target is declared in a scope around the place.
    pub scoped: bool,
    /// An expression's call of a function of the holder's own module or of an import.
    pub module_call: bool,
}

impl CallGraphEdge {
    /// Whether the holder needs an instance of the target: every use but naming a shape.
    pub fn needs_instance(&self) -> bool {
        self.uses.is_empty() || self.uses.iter().any(|use_| *use_ != "schema")
    }
}

/// Why what a declaration leads to is not all read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GraphGap {
    /// Its references, or those of a declaration inside it, are not read.
    Holder(HolderUnread),
    /// One of its references is not.
    Reference(ReferenceUnread),
    /// It names what a declaration that is not read may declare.
    Name(HolderUnread),
    /// It writes a choice or a repeat.
    Expansion,
    /// What it does with a target is decided by a selector whose default is not read.
    Selector,
    /// When its fields are evaluated is not read, and it reads observed state.
    EvalSites(ReachUnread),
}

impl GraphGap {
    /// The reason in words, to follow a colon.
    pub fn reason(&self) -> &'static str {
        const SYNTHESIZED: &str = "its kind's schema is one this kernel does not derive";
        const SHAPE: &str = "its kind reaches a named shape this kernel does not read";
        match self {
            GraphGap::Holder(HolderUnread::ValueBranch(_) | HolderUnread::Reach(ReachUnread::SynthesizedKind(_))) => SYNTHESIZED,
            GraphGap::Holder(HolderUnread::Reach(ReachUnread::Shape(_))) => SHAPE,
            GraphGap::Reference(ReferenceUnread::HolderReach(_)) => "a declaration enclosing one of its references is not read",
            GraphGap::Reference(ReferenceUnread::ScopedImport) => "it references an export of a `Telo.Import` declared as a scope member",
            GraphGap::Name(_) => "it names what a declaration this kernel does not read may declare",
            GraphGap::Expansion => "it holds a choice or a repeat, which this kernel does not expand",
            GraphGap::Selector => "what it does with a reference is decided by a field whose default this kernel does not read",
            GraphGap::EvalSites(_) => "it reads observed state, and when its fields are evaluated is not read",
        }
    }
}

/// The declarations of a set whose edges are not all read.
#[derive(Debug, Clone, Default)]
pub struct GraphGaps {
    /// By the place of each in the set, with the first reason met.
    by_root: BTreeMap<usize, GraphGap>,
    /// Those the set does not hold.
    outside: Vec<(NodeId, GraphGap)>,
}

impl GraphGaps {
    pub fn note(&mut self, root: usize, why: GraphGap) {
        self.by_root.entry(root).or_insert(why);
    }

    pub fn is_empty(&self) -> bool {
        self.by_root.is_empty() && self.outside.is_empty()
    }

    /// Each declaration and why, those of the set in its order.
    pub fn holders(&self, roots: &[Value]) -> Vec<(NodeId, GraphGap)> {
        let held = self.by_root.iter().map(|(root, why)| (node_id_for(&roots[*root]), why.clone()));
        held.chain(self.outside.iter().cloned()).collect()
    }
}

/// The nodes and edges of one set, each in Node's order, and what of it is not read.
pub struct CallGraph<'a> {
    pub nodes: Vec<ResourceGraphNode<'a>>,
    pub edges: Vec<CallGraphEdge>,
    pub gaps: GraphGaps,
}

impl<'a> CallGraph<'a> {
    /// `projectToPairs` over what a boot order follows: per node, the module-level nodes it must be
    /// created after — what is injected into it and the functions its expressions call — each once, as
    /// first found.
    pub fn creation_pairs(&self) -> Vec<IndexSet<usize>> {
        let mut pairs = vec![IndexSet::new(); self.nodes.len()];
        for edge in self.edges.iter().filter(|edge| (edge.injected || edge.module_call) && edge.needs_instance()) {
            let Some(to) = edge.to else { continue };
            if self.nodes[to].scope.is_none() && self.nodes[edge.from].scope.is_none() {
                pairs[edge.from].insert(to);
            }
        }
        pairs
    }
}

/// Whether `manifest` is a node of a graph over a set holding it at module level: a named instance.
pub fn is_graph_declaration(manifest: &Value) -> bool {
    name_of(manifest).is_some_and(|name| !name.is_empty())
        && kind_of(manifest).is_some_and(|kind| !kind.is_empty())
        && !is_kind_document_or_import(manifest)
}

/// A node as a name resolver holds it.
#[derive(Debug, Clone, Copy)]
struct Declared<'a> {
    index: usize,
    manifest: &'a Value,
    scoped: bool,
}

/// How a node names itself and the module its names are read in.
struct NodeReading<'r> {
    /// For the functions a module calls: the entry's own modules, which share one scope.
    root_modules: Option<&'r HashSet<&'r str>>,
}

fn declared_module(manifest: &Value) -> Option<&str> {
    manifest.pointer("/metadata/module").and_then(Value::as_str)
}

/// The module `manifest`'s calls are read in, the entry's own sharing one.
fn calling_module<'m>(manifest: &'m Value, root_modules: &HashSet<&str>) -> &'m str {
    Some(declaring_module_key(manifest)).filter(|key| !root_modules.contains(key)).unwrap_or(ROOT_MODULE_KEY)
}

impl<'a> DeclarationReading<Declared<'a>> for NodeReading<'_> {
    fn name_of<'t>(&self, declaration: &'t Declared<'a>) -> Option<&'t str> {
        name_of(declaration.manifest)
    }

    fn module_of<'t>(&self, declaration: &'t Declared<'a>) -> Option<&'t str> {
        match self.root_modules {
            Some(root_modules) => Some(calling_module(declaration.manifest, root_modules)),
            None => declared_module(declaration.manifest),
        }
    }

    fn reads_import_paths(&self) -> bool {
        true
    }

    fn import_path_of(&self, declaration: &Declared<'a>) -> Option<Vec<String>> {
        import_path_of(Some(declaration.manifest))
    }

    fn same(&self, a: &Declared<'a>, b: &Declared<'a>) -> bool {
        a.index == b.index
    }
}

/// What a reference's value names: the target as an edge carries it, qualified by its alias; the name
/// and the alias apart, `Self` excluded; and the binding resolution gave it.
struct Written {
    target: String,
    name: String,
    alias: Option<String>,
    bound: Option<ReferenceBinding>,
}

/// The target a value at a reference site carries, unresolved as `!ref <name>` or resolved; none for
/// any other value.
fn written_target(value: &Value) -> Option<Written> {
    if let Some(parsed) = ref_sentinel_target(value) {
        // A family member's edge reaches the family.
        let target = if parsed.indexes.is_empty() { ref_sentinel_source(value)?.to_string() } else { parsed.name.clone() };
        return Some(Written { target, name: parsed.name, alias: parsed.alias.filter(|alias| alias != SELF_ALIAS), bound: None });
    }
    if !is_resolved_reference(value) {
        return None;
    }
    let name = value["name"].as_str()?.to_string();
    let alias = value.get("alias").and_then(Value::as_str).filter(|alias| *alias != SELF_ALIAS).map(str::to_string);
    let target = alias.as_ref().map_or_else(|| name.clone(), |alias| format!("{alias}.{name}"));
    Some(Written { target, name, alias, bound: reference_binding_of(value) })
}

/// Which place a reference is written at, which decides how its name reads: a declaration's own value
/// (scope first, an import's instance through its alias, a library copy's own instance for a bare
/// name), a scope member's slot (scope first), or a step's slot (an import's instance through its alias,
/// else scope first).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlaceForm {
    Declaration,
    Member,
    Step,
}

/// What a place reaches, and whether it was found in a scope.
#[derive(Default)]
struct Linked<'a> {
    to: Option<Declared<'a>>,
    in_scope: bool,
}

/// The names a graph's references are linked through, and the alias tables they are written in.
struct Linking<'s, 'a> {
    names: ScopedNameResolver<Declared<'a>, NodeReading<'s>>,
    aliases: &'s AliasResolver,
    aliases_by_module: &'s IndexMap<String, AliasResolver>,
}

impl<'a> Linking<'_, 'a> {
    /// `linkReference`: a bound reference where its binding locates it; otherwise scope first, innermost
    /// out; through an import alias, that import's instance; a bare name written in one copy of a
    /// library imported several times, that copy's own. `writer` is the declaration whose alias table
    /// the place is read through, `module` the module its bare names read in.
    fn link(&self, written: &Written, writer: &Value, module: Option<&str>, within: Option<&ScopeSite>, form: PlaceForm) -> Linked<'a> {
        let names = &self.names;
        let spelled = module_alias_scope(declared_module(writer), self.aliases, self.aliases_by_module);
        let module_for_alias = |alias: &str| spelled.module_for_alias(alias).map(str::to_string);
        let reference = ReferenceName { name: &written.name, alias: written.alias.as_deref(), bound: written.bound.as_ref() };
        let lookup = reference_lookup(&reference, declared_module(writer), &module_for_alias, None, Some(writer));
        let linked = |to: Option<Declared<'a>>, in_scope: bool| Linked { to: to.map(|to| self.owner_of(to).unwrap_or(to)), in_scope };
        if let Some(lookup @ ReferenceLookup::Bound { .. }) = &lookup {
            let linked = linked(answer_lookup(lookup, names, None), false);
            return Linked { in_scope: linked.to.is_some_and(|to| to.scoped), ..linked };
        }
        // The alias names the module, so a bare-name lookup — same module first — would land on a
        // same-named declaration of the referring module instead.
        let instance_through = || -> Option<Declared<'a>> {
            let Some(lookup @ ReferenceLookup::Imported { name, module, .. }) = &lookup else { return None };
            let declared: Vec<Declared> = names.declarations_of(name).into_iter().filter(|d| declared_module(d.manifest) == Some(module)).collect();
            match declared.as_slice() {
                [] => None,
                [only] => Some(*only),
                _ => answer_lookup(lookup, names, None),
            }
        };
        let found: Option<ScopedResolution<Declared<'a>>> = names.locate(&written.target, module, within, None);
        let in_scope = found.as_ref().is_some_and(|found| found.address.scope.is_some());
        let found = found.map(|found| found.declaration);
        // The declaration of the name in the writer's own instance, where the writer is one copy of a
        // library imported as several.
        let own_instance = || -> Option<Declared<'a>> {
            let path = import_path_of(Some(writer))?;
            let own = declared_module(writer);
            let found = found.filter(|found| !found.scoped && declared_module(found.manifest) == own)?;
            names.in_module(name_of(found.manifest)?, own, Some(&path))
        };
        match form {
            PlaceForm::Step => linked(instance_through().or(found), in_scope),
            PlaceForm::Member => linked(found, in_scope),
            PlaceForm::Declaration => linked(instance_through().or_else(own_instance).or(found), in_scope),
        }
    }

    /// `reExportedOwner`: the declaration a re-exported copy stands for, where the set holds the one
    /// instance of it beneath the copy's own import path.
    fn owner_of(&self, copy: Declared<'a>) -> Option<Declared<'a>> {
        let metadata = copy.manifest.get("metadata")?;
        let text = |metadata: &'a Value, key: &str| metadata.get(key).and_then(Value::as_str).filter(|text| !text.is_empty());
        let declaring = text(metadata, "declaringModule").filter(|declaring| text(metadata, "module") != Some(declaring))?;
        if !truthy(metadata.get("forwardedExport")) {
            return None;
        }
        let stamped = import_path_of(Some(copy.manifest));
        let own = stamped.as_deref().unwrap_or_default();
        let is_owner = |candidate: &Declared<'a>| {
            let Some(held) = candidate.manifest.get("metadata") else { return false };
            if candidate.index == copy.index || text(held, "module") != Some(declaring) || held.get("source") != metadata.get("source") {
                return false;
            }
            let path = import_path_of(Some(candidate.manifest)).unwrap_or_default();
            (path.len() > own.len() || stamped.is_none()) && path.starts_with(own)
        };
        let mut owners = self.names.declarations_of(name_of(copy.manifest)?).into_iter().filter(is_owner);
        owners.next().filter(|_| owners.next().is_none())
    }
}

/// A slot's uses at one concrete site, and whether a case map's selector that is not read decides them.
struct UseAtSite {
    uses: Vec<&'static str>,
    undecided: bool,
}

/// The value a JSON Pointer names from `enclosing`.
fn navigate_pointer<'v>(enclosing: Option<&'v Value>, pointer: &str) -> Option<&'v Value> {
    pointer.strip_prefix('/')?.split('/').try_fold(enclosing?, |at, segment| match at {
        Value::Array(items) => items.get(segment.parse::<usize>().ok()?),
        Value::Object(map) => map.get(&segment.replace("~1", "/").replace("~0", "~")),
        _ => None,
    })
}

/// A case map's key for a scalar selector, as JavaScript writes the value.
fn case_of(selector: &Value) -> Option<String> {
    match selector {
        Value::String(text) => Some(text.clone()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Number(number) => Some(match number.as_f64() {
            Some(value) if number.is_f64() && value.fract() == 0.0 && value.abs() < 1e21 => format!("{value:.0}"),
            _ => number.to_string(),
        }),
        _ => None,
    }
}

/// `resolveUseAtSite`: a slot's uses, its case map's case picked by the selector written beside the slot
/// in `enclosing`, or by the schema's default for it; where neither picks one, every use it could take.
fn use_at_site(slot: &RefSlotUses, enclosing: Option<&Value>, default: &EnclosingDefault) -> UseAtSite {
    let Some(cases) = &slot.cases else { return UseAtSite { uses: slot.uses.clone(), undecided: false } };
    let written = navigate_pointer(enclosing, &cases.by);
    let selector = match default {
        EnclosingDefault::Declared(default) => written.or(Some(default)),
        EnclosingDefault::Absent | EnclosingDefault::Unread => written,
    };
    if let Some(resolved) = selector.and_then(case_of).and_then(|case| cases.cases.get(&case)) {
        return UseAtSite { uses: resolved.clone(), undecided: false };
    }
    let uses = slot.possible();
    let differs = uses.contains(&"schema") && uses.iter().any(|use_| *use_ != "schema");
    UseAtSite { undecided: selector.is_none() && *default == EnclosingDefault::Unread && differs, uses }
}

/// A place a step's own slot writes.
struct StepPlace {
    step: String,
    path: String,
    written: Written,
    uses: Vec<&'static str>,
}

/// The steps a declaration's step bodies hold, by place, and the places they write, outermost first.
#[derive(Default)]
struct Steps {
    steps: Vec<String>,
    places: Vec<StepPlace>,
}

/// The grammar the steps of one body share.
struct StepGrammar<'s> {
    root: &'s Value,
    item: &'s Value,
    properties: Vec<(String, &'s Value)>,
}

impl StepGrammar<'_> {
    /// The places one step writes, read from the item schema: a step body is where the reach stops.
    fn places(&self, path: &str, step: &Value, out: &mut Steps) {
        for (key, property) in &self.properties {
            let Some(uses) = ref_slot_kinds(property).filter(|kinds| !kinds.is_empty()).and_then(|_| ref_slot_uses(property)) else { continue };
            let Some(written) = step.get(key).and_then(written_target) else { continue };
            let default = uses.cases.as_ref().map_or(EnclosingDefault::Absent, |cases| self.default_of(&cases.by));
            let UseAtSite { uses, .. } = use_at_site(&uses, Some(step), &default);
            out.places.push(StepPlace { step: path.to_string(), path: append_concrete_key(path, key), written, uses });
        }
    }

    /// `schemaDefaultOf`: the default the step's grammar declares for a selector pointer.
    fn default_of(&self, pointer: &str) -> EnclosingDefault {
        let Some(segments) = pointer.strip_prefix('/') else { return EnclosingDefault::Absent };
        let mut current = self.item;
        for segment in segments.split('/').map(|segment| segment.replace("~1", "/").replace("~0", "~")) {
            let Some((_, next)) = property_schemas(current).into_iter().find(|(key, _)| *key == segment) else { return EnclosingDefault::Absent };
            current = next;
        }
        current.get("default").map_or(EnclosingDefault::Absent, |default| EnclosingDefault::Declared(default.clone()))
    }

    /// `walkSteps`: every step of `steps`, written at `list`, each before those nested in it. Steps nest
    /// in manifest data, as deep as a value may.
    fn walk(&self, steps: &[Value], list: &str, out: &mut Steps) {
        for (index, step) in steps.iter().enumerate() {
            // A bare reference in a step position is a target, not a step: its place is the reach's.
            if !step.is_object() || ref_sentinel_source(step).is_some() || is_resolved_reference(step) {
                continue;
            }
            let path = format!("{list}[{index}]");
            self.places(&path, step, out);
            out.steps.push(path.clone());
            self.nested(&self.properties, step, &path, out);
        }
    }

    /// The steps the fields of `holder` nest, a step or an entry of a branch list.
    fn nested(&self, properties: &[(String, &Value)], holder: &Value, path: &str, out: &mut Steps) {
        for (key, property) in properties {
            let (Some(role), Some(data)) = (topology_role_of(property), holder.get(key)) else { continue };
            let at = append_concrete_key(path, key);
            match (role, data) {
                ("branch", Value::Array(steps)) => self.walk(steps, &at, out),
                ("case-map", Value::Object(cases)) => {
                    for (case, steps) in cases.iter().filter_map(|(case, steps)| Some((case, steps.as_array()?))) {
                        self.walk(steps, &append_concrete_key(&at, case), out);
                    }
                }
                ("branch-list", Value::Array(entries)) => {
                    let Some(entry_schema) = property.get("items").map(|items| resolve_local_ref(items, self.root)) else { continue };
                    let properties = property_schemas(entry_schema);
                    for (index, entry) in entries.iter().enumerate().filter(|(_, entry)| entry.is_object() || entry.is_array()) {
                        self.nested(&properties, entry, &format!("{at}[{index}]"), out);
                    }
                }
                _ => {}
            }
        }
    }
}

/// `manifest`'s steps and what they write, over its kind's effective `schema`.
fn steps_of(manifest: &Value, schema: Option<&Value>) -> Steps {
    let mut out = Steps::default();
    let Some(schema) = schema else { return out };
    for (key, property) in property_schemas(schema).into_iter().filter(|(_, property)| is_step_slot(property)) {
        let Some(Value::Array(steps)) = manifest.get(&key) else { continue };
        let nothing = Value::Null;
        let item = property.get("items").map_or(&nothing, |items| resolve_local_ref(items, schema));
        let grammar = StepGrammar { root: schema, item, properties: property_schemas(item) };
        grammar.walk(steps, &append_concrete_key("", &key), &mut out);
    }
    out
}

/// The value standing at `keys` of `value`.
fn value_at<'v>(value: &'v Value, keys: &[PathSegment]) -> Option<&'v Value> {
    keys.iter().try_fold(value, |at, key| match (key, at) {
        (PathSegment::Key(key), Value::Object(map)) => map.get(key),
        (PathSegment::Key(key), Value::Array(items)) => items.get(key.parse::<usize>().ok()?),
        (PathSegment::Index(index), Value::Array(items)) => items.get(*index),
        _ => None,
    })
}

/// The object enclosing the slot at `keys`; none for one that is a list's item, whose siblings are
/// other items.
fn enclosing_of<'v>(resource: &'v Value, keys: &[PathSegment]) -> Option<&'v Value> {
    match keys.split_last()? {
        (PathSegment::Index(_), _) => None,
        (PathSegment::Key(_), above) => value_at(resource, above),
    }
}

/// Whether what `declaration` writes could lead somewhere: a reference, a declaration written inline, a
/// choice or a repeat, or a read of observed state. Data alone leads nowhere.
fn writes_possible_edge(declaration: &Value) -> bool {
    writes(declaration, &|value| {
        ref_sentinel_source(value).is_some()
            || expansion_tag_of(value).is_some()
            || value.get("kind").is_some_and(Value::is_string)
            || !tagged_observed_state_reads(value).is_empty()
    })
}

/// Whether some value beneath `declaration`, what stamps it left out, is one `found` answers for.
fn writes(declaration: &Value, found: &dyn Fn(&Value) -> bool) -> bool {
    let fields = declaration.as_object().into_iter().flatten().filter(|(key, _)| *key != "metadata");
    let mut pending: Vec<&Value> = fields.map(|(_, value)| value).collect();
    while let Some(value) = pending.pop() {
        if found(value) {
            return true;
        }
        match value {
            _ if is_tagged_sentinel(value) => {}
            Value::Object(map) => pending.extend(map.values()),
            Value::Array(items) => pending.extend(items),
            _ => {}
        }
    }
    false
}

/// Whether `declaration` writes a choice or a repeat beside what stamps it.
fn writes_expansion(declaration: &Value) -> bool {
    expansion_tag_of(declaration).is_some()
        || declaration.as_object().into_iter().flatten().any(|(key, value)| key != "metadata" && holds_expansion(value))
}

/// Whether `import`'s supplies, all it leads to, hold a choice or a repeat.
fn supplies_expansion(import: &Value) -> bool {
    expansion_tag_of(import).is_some() || ["resources", "needs"].iter().any(|field| import.get(*field).is_some_and(holds_expansion))
}

/// `buildCallGraph`: every declaration's step places first, in declaration order, then what the visit of
/// each meets — its scope members' places, then its own — then the module calls.
pub fn build_call_graph<'a>(world: CallGraphWorld<'_, 'a, '_, '_>) -> CallGraph<'a> {
    let set = world.scope.set;
    let roots: &'a [Value] = &set.roots;
    let mut graph = CallGraph { nodes: Vec::new(), edges: Vec::new(), gaps: GraphGaps::default() };
    let mut node_of: HashMap<NodeId, usize> = HashMap::new();
    for (root, manifest) in roots.iter().enumerate().filter(|(_, manifest)| is_graph_declaration(manifest)) {
        node_of.entry(node_id_for(manifest)).or_insert_with(|| {
            graph.nodes.push(ResourceGraphNode { manifest, root, scope: None });
            graph.nodes.len() - 1
        });
    }
    note_unread(world, &mut graph.gaps);
    let declared = |nodes: &[ResourceGraphNode<'a>]| -> Vec<Declared<'a>> {
        nodes.iter().enumerate().map(|(index, node)| Declared { index, manifest: node.manifest, scoped: false }).collect()
    };
    let top_level = declared(&graph.nodes);
    let mut builder = Builder {
        world,
        linking: Linking {
            names: ScopedNameResolver::new(top_level.iter().copied(), NodeReading { root_modules: None }, None),
            aliases: world.scope.aliases,
            aliases_by_module: world.scope.aliases_by_module,
        },
        graph,
        members: HashMap::new(),
        steps: HashMap::new(),
        root: 0,
        source: 0,
    };
    for node in &top_level {
        builder.root = builder.graph.nodes[node.index].root;
        builder.add_steps(node.index, node.manifest, declared_module(node.manifest), None);
    }
    let visited = VisitWorld {
        defs: world.scope.registry,
        aliases: world.scope.aliases,
        aliases_by_module: world.scope.aliases_by_module,
        reach: world.reach,
        scopes: world.scope.members,
    };
    for (root, manifest) in roots.iter().enumerate().filter(|(_, manifest)| is_graph_declaration(manifest)) {
        builder.root = root;
        builder.source = node_of[&node_id_for(manifest)];
        let options = VisitOptions { discover_nested_refs: true, ..Default::default() };
        visit_manifest([manifest], &visited, &|_| false, options, &mut builder);
    }
    builder.add_module_calls(&top_level);
    builder.graph
}

/// What of the set is not read, whatever the reach answers: the holders and references its assembly left
/// unread, the choices it holds, and the declarations a library leaves out of it.
fn note_unread(world: CallGraphWorld, gaps: &mut GraphGaps) {
    let set = world.scope.set;
    // A kind document is no node.
    let leads = |root: usize| !is_kind_document(&set.roots[root]);
    for (root, manifest) in set.roots.iter().enumerate().filter(|(root, _)| leads(*root)) {
        if if kind_of(manifest) == Some(IMPORT) { supplies_expansion(manifest) } else { writes_expansion(manifest) } {
            gaps.note(root, GraphGap::Expansion);
        }
    }
    for holder in set.unread_holders.iter().filter(|holder| leads(holder.at.root)) {
        // One with a value branch that is not judged keeps what it writes inline; its references are read.
        let unread = |declaration: &Value| match holder.why {
            HolderUnread::Reach(_) => writes_possible_edge(declaration),
            HolderUnread::ValueBranch(_) => writes(declaration, &is_inline_declaration),
        };
        if value_at(&set.roots[holder.at.root], &holder.at.keys).is_some_and(unread) {
            gaps.note(holder.at.root, GraphGap::Holder(holder.why.clone()));
        }
    }
    for reference in set.unread_references.iter().filter(|reference| leads(reference.resource)) {
        gaps.note(reference.resource, GraphGap::Reference(reference.why.clone()));
    }
    for (module, name, why) in world.scope.undrawn_declarations() {
        let holder = NodeId { module: module.to_string(), import_path: Vec::new(), kind: String::new(), name: name.to_string() };
        gaps.outside.push((holder, GraphGap::Holder(why.clone())));
    }
}

struct Builder<'s, 'a, 'w, 'd> {
    world: CallGraphWorld<'s, 'a, 'w, 'd>,
    linking: Linking<'s, 'a>,
    graph: CallGraph<'a>,
    /// Each scope member declared: a name declared twice in one scope is its first.
    members: HashMap<(MemberScope, String, String), usize>,
    /// Per node, the places of its steps, and the edge of each place a step writes.
    steps: HashMap<usize, NodeSteps>,
    /// The declaration of the set being read, and its node.
    root: usize,
    source: usize,
}

#[derive(Default)]
struct NodeSteps {
    steps: Vec<String>,
    edges: IndexMap<String, StepEdge>,
}

struct StepEdge {
    index: usize,
    target: String,
    /// Its binding places it, so no scope re-resolves it.
    bound: bool,
}

impl<'a> Builder<'_, 'a, '_, '_> {
    /// Notes what `edge` leaves unread: a name no node answers that a declaration not read may declare.
    fn push(&mut self, edge: CallGraphEdge, undecided: bool) -> usize {
        if undecided {
            self.graph.gaps.note(self.root, GraphGap::Selector);
        }
        if let Some(why) = (edge.to.is_none() && !edge.nested).then(|| self.world.scope.undrawn_anywhere(&edge.name)).flatten() {
            self.graph.gaps.note(self.root, GraphGap::Name(why.clone()));
        }
        self.graph.edges.push(edge);
        self.graph.edges.len() - 1
    }

    /// The edges of `node`'s steps, its names read in `module`, scope first inside `within`.
    fn add_steps(&mut self, node: usize, manifest: &'a Value, module: Option<&str>, within: Option<&ScopeSite>) {
        let registry = self.world.scope.registry;
        let kind = kind_of(manifest).unwrap_or_default();
        let definition = registry.resolve(kind).or_else(|| {
            let scope = module_alias_scope(declared_module(manifest), self.linking.aliases, self.linking.aliases_by_module);
            registry.resolve(&scope.resolve_kind(kind)?)
        });
        // A kind whose schema is not read is a holder whose reach is not: noted where it is visited.
        let schema = definition.and_then(|definition| self.world.reach.effective_schema(definition).ok().flatten());
        let Steps { steps, places } = steps_of(manifest, schema.as_ref());
        let mut edges = IndexMap::new();
        for StepPlace { step, path, written, uses } in places {
            let Linked { to, .. } = self.linking.link(&written, manifest, module, within, PlaceForm::Step);
            let Written { target, name, bound, .. } = written;
            let edge = CallGraphEdge {
                from: node,
                step: Some(step),
                path: path.clone(),
                to: to.map(|to| to.index),
                name,
                alias: None,
                uses,
                injected: false,
                nested: false,
                scoped: false,
                module_call: false,
            };
            edges.insert(path, StepEdge { index: self.push(edge, false), target, bound: bound.is_some() });
        }
        if !steps.is_empty() {
            self.steps.insert(node, NodeSteps { steps, edges });
        }
    }

    /// Re-resolves `owner`'s step edges against the scopes it declares, which were not seen when they
    /// were added: a step's `invoke: !ref x` with `x` declared in `with:` reaches the member.
    fn rescope_step_edges(&mut self, owner: usize, holder: &ScopeAddress, scopes: &[DeclaredScope], module: Option<&str>) {
        for (path, StepEdge { index, target, .. }) in self.steps.get(&owner).iter().flat_map(|steps| &steps.edges).filter(|(_, edge)| !edge.bound) {
            let within = scope_site_at_path(holder, scopes, path);
            let Some(found) = self.linking.names.locate(target, module, within.as_ref(), None).filter(|found| found.address.scope.is_some()) else { continue };
            self.graph.edges[*index].to = Some(found.declaration.index);
            self.graph.edges[*index].scoped = true;
        }
    }

    /// Every member of `scopes`, which `holder` — at `owner` — declares, as a node with its own edges,
    /// names resolved scope first, and the members of the scopes it declares in turn.
    fn declare_members(&mut self, owner: usize, held: &'a Value, holder: &ScopeAddress, scopes: &[DeclaredScope], module: Option<&str>) -> bool {
        let mut declared: Vec<(usize, &'a Value, ScopeSite)> = Vec::new();
        for scope in scopes {
            let site = ScopeSite { holder: Box::new(holder.clone()), field: scope.path.clone() };
            let entries = value_at(held, &scope.keys).and_then(Value::as_array).into_iter().flatten();
            let mut members = Vec::new();
            for manifest in entries.filter(|entry| is_scope_member(entry)) {
                let of = MemberScope { owner, field: scope.path.clone() };
                let key = (of.clone(), kind_of(manifest).unwrap_or_default().to_string(), name_of(manifest).unwrap_or_default().to_string());
                if key.1.is_empty() || self.members.contains_key(&key) {
                    continue;
                }
                let index = self.graph.nodes.len();
                self.graph.nodes.push(ResourceGraphNode { manifest, root: self.root, scope: Some(of) });
                self.members.insert(key, index);
                members.push(Declared { index, manifest, scoped: true });
                declared.push((index, manifest, site.clone()));
            }
            self.linking.names.declare_scope(&site, members);
        }
        for (node, manifest, site) in &declared {
            self.add_member(*node, manifest, site, module);
        }
        !declared.is_empty()
    }

    fn add_member(&mut self, node: usize, manifest: &'a Value, site: &ScopeSite, module: Option<&str>) {
        let address = scope_address(site, name_of(manifest).unwrap_or_default());
        // One whose reach is not read is a holder the set's assembly recorded.
        let sites = self.world.reach.reference_sites(manifest, declared_module(manifest)).unwrap_or_default();
        let scopes = declared_scopes(&sites);
        for site in sites.iter().filter(|site| !site.slots.is_empty()) {
            let Some(written) = written_target(&site.data) else { continue };
            let within = scope_site_at(&address, &scopes, &site.keys);
            let UseAtSite { uses, undecided } = use_at_site(&site.uses, enclosing_of(manifest, &site.keys), &site.selector_default);
            let Linked { to, in_scope } = self.linking.link(&written, manifest, module, within.as_ref(), PlaceForm::Member);
            let edge = CallGraphEdge {
                from: node,
                step: None,
                path: site.path.clone(),
                to: to.map(|to| to.index),
                name: written.name,
                alias: None,
                uses,
                injected: false,
                nested: false,
                scoped: in_scope,
                module_call: false,
            };
            self.push(edge, undecided);
        }
        self.add_steps(node, manifest, module, Some(site));
        if self.declare_members(node, manifest, &address, &scopes, module) {
            self.rescope_step_edges(node, &address, &scopes, module);
        }
    }

    /// What the visit found at one place of the declaration being read.
    fn add_site(&mut self, source: &'a Value, path: &str, keys: &[PathSegment], value: &Value, site: Option<&Site>, within: Option<&ScopeSite>) {
        // A site inside a step is the step walk's. Where the reach reaches it too — an inline boot step's
        // `invoke`, unlike a step body's — the live instance is injected there, and the edge says so.
        if let Some(steps) = self.steps.get(&self.source).filter(|steps| {
            steps.steps.iter().any(|step| path.strip_prefix(step.as_str()).is_some_and(|rest| rest.starts_with('.')))
        }) {
            if let Some(edge) = site.and_then(|_| steps.edges.get(path)) {
                self.graph.edges[edge.index].injected = true;
            }
            return;
        }
        let Some(written) = written_target(value) else { return };
        let UseAtSite { uses, undecided } = match site {
            Some(site) => use_at_site(&site.uses, enclosing_of(source, keys), &site.selector_default),
            // A shape a contract or a signature names stands in no slot, but what it states is known.
            None if matches!(keys.first(), Some(PathSegment::Key(field)) if shape_fields_of(source).contains(&field.as_str())) => {
                UseAtSite { uses: vec!["schema"], undecided: false }
            }
            None => UseAtSite { uses: Vec::new(), undecided: false },
        };
        let Linked { to, in_scope } = self.linking.link(&written, source, declared_module(source), within, PlaceForm::Declaration);
        let edge = CallGraphEdge {
            from: self.source,
            step: None,
            path: path.to_string(),
            to: to.map(|to| to.index),
            name: written.name,
            alias: written.alias,
            uses,
            injected: site.is_some(),
            nested: site.is_none(),
            scoped: in_scope,
            module_call: false,
        };
        self.push(edge, undecided);
    }

    /// The calls each module-level node's expressions make, resolved as the kernel binds them: through
    /// `Self` or the module's own name among its module's own declarations, never a scope's; through an
    /// alias to the import, whose export no edge follows.
    fn add_module_calls(&mut self, top_level: &[Declared<'a>]) {
        let roots = &self.world.scope.set.roots;
        let call_names = ModuleCallNames::of(roots);
        let modules = roots.iter().filter(|manifest| kind_of(manifest).is_some_and(is_module_document));
        let root_modules: HashSet<&str> = modules.filter_map(module_identity_of_document).collect();
        let callees = ScopedNameResolver::new(top_level.iter().copied(), NodeReading { root_modules: Some(&root_modules) }, None);
        for node in top_level {
            let module = calling_module(node.manifest, &root_modules);
            self.root = self.graph.nodes[node.index].root;
            for call in module_call_sites(node.manifest, call_names.in_force(node.manifest)) {
                let Some((receiver, name)) = call.call.split_once('.') else { continue };
                let own = receiver == SELF_ALIAS || receiver == module || (module == ROOT_MODULE_KEY && root_modules.contains(receiver));
                let path = import_path_of(Some(node.manifest));
                let callee = own.then(|| callees.in_module(name, Some(module), path.as_deref()).or_else(|| callees.in_module(name, Some(module), None)));
                let to = callee.flatten().map(|callee| self.linking.owner_of(callee).unwrap_or(callee));
                let edge = CallGraphEdge {
                    from: node.index,
                    step: None,
                    path: call.path,
                    to: to.map(|to| to.index),
                    name: name.to_string(),
                    alias: (!own).then(|| receiver.to_string()),
                    uses: vec!["dependency"],
                    injected: false,
                    nested: false,
                    scoped: false,
                    module_call: true,
                };
                self.push(edge, false);
            }
        }
    }
}

impl<'a, 'd> ManifestVisitor<'d> for Builder<'_, 'a, '_, 'd> {
    fn on_scope(&mut self, event: &ScopeBoundaryEvent) {
        let Some(holder) = event.holder else { return };
        let source = &self.world.scope.set.roots[self.root];
        let module = declared_module(source);
        self.declare_members(self.source, source, holder, event.scopes, module);
        self.rescope_step_edges(self.source, holder, event.scopes, module);
    }

    fn on_ref(&mut self, event: &RefSiteEvent) {
        let source = &self.world.scope.set.roots[self.root];
        self.add_site(source, event.concrete_path, event.keys, event.value, event.site, event.within.as_ref());
    }

    fn on_unread(&mut self, source: &Value, why: ReachUnread) {
        if writes_possible_edge(source) {
            self.graph.gaps.note(self.root, GraphGap::Holder(HolderUnread::Reach(why)));
        }
    }
}
