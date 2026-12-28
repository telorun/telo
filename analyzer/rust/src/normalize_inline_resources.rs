//! Phase 2 — inline resource normalization. A PARTIAL twin of
//! `../../nodejs/src/normalize-inline-resources.ts`: every inline declaration at a reference slot
//! of a concrete site, and every inline step dispatch target at any nesting depth of a step body,
//! extracted under the name its author wrote, else its deterministic one, and replaced in place with a resolved reference to it;
//! a legacy `{ kind, name }` marked as the reference it means; every member of an `x-telo-scope`
//! array queued as a declaration of its own, its written stamps dropped. An extraction is placed
//! where Node places it — in the scope array of a region its slot lies in, else where its owner
//! is — and carries `metadata.xTeloOrigin` (and `xTeloInvocationContext`) as Node writes them.
//!
//! Over one configuration of the entry's own declarations: the template-body-entry queue, and with
//! it what a `base:` mapping writes inline, is owed to 3d-18, the normalization over the classes of varying shapes and the cut points to 3e-19,
//! and the reporting of a stamp written on a nested declaration with them. An extraction out of a
//! dependency's forwarded declaration is that dependency's code: stamped `forwardedInternal`, with
//! the declaring library's `moduleGlobals` and the module instance's `importPath` its holder
//! carries. Whether an inline declaration at a site is one of its slots' value branches is judged
//! here, as Node's `valueOutcomeAt` judges it (`value_at_slot`). A declaration is left whole as
//! written, and recorded (`UnreadHolder`), where its reach is not read (`ReachUnread`), and where
//! a slot's value branch or a legacy reference's kind reaches a synthesized schema — a need type (3e-20), a keyed translations
//! declaration (3d-16): what Node extracts from it and queues beneath it is not in the set, so a
//! reader answering "none" for its module answers unread (`assemble_analyzed_set`).

use serde_json::{Map, Value};

use crate::alias_resolver::AliasResolver;
use crate::assemble_analyzed_set::{HolderUnread, UnreadHolder};
use crate::definition_reference_reach::{DefinitionReferenceReach, Site};
use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::{bears_controller, controller_bearing_ancestor};
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_declaration::Definition;
use crate::metadata_stamps::written_metadata_stamps;
use crate::module_alias_scope::definition_in_scope;
use crate::module_identity::module_identity_of_document;
use crate::reference_field_map::{value_at_slot, SlotValueBranches, ValueBranchOutcome};
use crate::resolved_reference::{as_resolved_reference, declares_name_field, is_inline_declaration, is_legacy_reference_form, resolved_reference};
use crate::schema_walk::gather_property_schemas;
use crate::step_bodies::{for_each_step, step_bodies_of};
use crate::scope_declarations::{declared_scopes, is_scope_member, keys_under, member_names, outside_scope, outside_scopes_of, scope_encloses, DeclaredScope};
use crate::step_slot::read_step_slot;
use crate::value_schema_walk::{render_value_path, PathSegment};
use telo_templating::tagged_sentinel_parts;

/// The system kinds, excluded from inline extraction unless a slot opts in (`x-telo-inline`).
const SYSTEM_KINDS: [&str; 4] = ["Telo.Definition", "Telo.Application", "Telo.Library", "Telo.Import"];

/// The name the author wrote on the inline declaration `inline`, which it keeps.
pub fn written_inline_name(inline: &Value) -> Option<&str> {
    inline.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str).filter(|name| !name.is_empty())
}

/// The marks the choice expansion writes on a nested declaration it chooses.
const CHOICE_MARKS: [&str; 2] = ["xTeloChoice", "xTeloStandIn"];

/// Whether a slot accepts an inline declaration of a document of `kind`.
pub fn accepts_inline(kind: &str, inline: bool) -> bool {
    !SYSTEM_KINDS.contains(&kind) || inline
}

/// The stamp keys a nested declaration's `metadata` holds as it reaches the step making it a
/// declaration — every stamp but a choice's marks.
pub fn written_nested_stamps(declaration: &Value) -> Vec<String> {
    written_metadata_stamps(declaration).into_iter().filter(|key| !CHOICE_MARKS.contains(key)).map(str::to_string).collect()
}

/// Where a declaration of the set is: its top-level document, and the keys below it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Location {
    pub root: usize,
    pub keys: Vec<PathSegment>,
}

impl Location {
    fn below(&self, keys: &[PathSegment]) -> Location {
        Location { root: self.root, keys: self.keys.iter().chain(keys).cloned().collect() }
    }
}

/// The value at `location` in `roots`.
pub fn value_at<'a>(roots: &'a [Value], location: &Location) -> Option<&'a Value> {
    location.keys.iter().try_fold(roots.get(location.root)?, |value, key| match key {
        PathSegment::Key(key) => value.get(key),
        PathSegment::Index(index) => value.get(*index),
    })
}

/// The value at `location` in `roots`, to rewrite.
pub fn value_at_mut<'a>(roots: &'a mut [Value], location: &Location) -> Option<&'a mut Value> {
    location.keys.iter().try_fold(roots.get_mut(location.root)?, |value, key| match key {
        PathSegment::Key(key) => value.get_mut(key),
        PathSegment::Index(index) => value.get_mut(*index),
    })
}

/// A declaration waiting to have its inline slots extracted.
struct Queued {
    at: Location,
    /// The scope array it is declared in; none for the module's top level.
    home: Option<Location>,
    /// The module its kinds are written in.
    module: Option<String>,
    /// The scopes it is lexically inside and not created in.
    outside: Vec<Value>,
    provenance: Provenance,
    /// Where its author wrote it.
    written: Location,
}

/// A declaration written inside another: where the set holds it, and where its author wrote it.
#[derive(Debug, Clone)]
pub struct DeclaredPlace {
    pub at: Location,
    pub written: Location,
}

/// What an extraction inherits of the declaration holding it: whether it is a dependency's code,
/// that dependency's globals and its module instance.
#[derive(Debug, Clone, Default)]
struct Provenance {
    forwarded: bool,
    module_globals: Option<Value>,
    import_path: Option<Value>,
}

/// The provenance a declaration's own stamps say.
fn provenance_of(manifest: &Value) -> Provenance {
    let metadata = manifest.get("metadata");
    Provenance {
        forwarded: is_forwarded_declaration(manifest),
        module_globals: metadata.and_then(|metadata| metadata.get("moduleGlobals")).cloned(),
        import_path: metadata.and_then(|metadata| metadata.get("importPath")).cloned(),
    }
}

/// What Phase 2 reads of the analysis.
pub struct NormalizeScope<'a, 'w, 'd> {
    pub defs: &'w DefinitionRegistry<'d>,
    pub aliases: &'w AliasResolver,
    pub aliases_by_module: &'w indexmap::IndexMap<String, AliasResolver>,
    pub reach: &'a DefinitionReferenceReach<'w, 'd>,
}

/// One extraction a site or a step target makes.
enum Action {
    Mark(Vec<PathSegment>),
    ExtractSite(usize),
    ExtractStep(StepTarget),
}

struct StepTarget {
    /// The step's place (`steps[1].then[0]`).
    step_path: Vec<PathSegment>,
    invoke: String,
    name: String,
    named: bool,
    body_field: String,
    inline: Value,
}

/// What Phase 2 makes of a module's top-level declarations.
pub struct NormalizedResources {
    /// The declarations, each extraction rewritten in place, then those extracted to the top level.
    pub roots: Vec<Value>,
    /// Each declaration written inside another.
    pub places: Vec<DeclaredPlace>,
    /// Where its author wrote each legacy `{ kind, name }` marked as the reference it means.
    pub legacy_references: Vec<Location>,
    /// Each declaration left whole for an unread reach.
    pub unread: Vec<UnreadHolder>,
}

impl NormalizedResources {
    /// Where the author wrote the declaration held at `at`.
    pub fn written_place_of(&self, at: &Location) -> Location {
        self.places.iter().find(|place| place.at == *at).map_or_else(|| at.clone(), |place| place.written.clone())
    }
}

/// Phase 2 over `roots`, the module's top-level declarations, each stamped with its module.
pub fn normalize_inline_resources(mut roots: Vec<Value>, scope: &NormalizeScope) -> NormalizedResources {
    let written_roots = roots.len();
    let mut queue: Vec<Queued> = roots
        .iter()
        .enumerate()
        .filter(|(_, manifest)| named_declaration(manifest))
        .map(|(root, manifest)| Queued {
            at: Location { root, keys: Vec::new() },
            home: None,
            module: module_of(manifest),
            outside: outside_scopes_of(manifest).to_vec(),
            provenance: provenance_of(manifest),
            written: Location { root, keys: Vec::new() },
        })
        .collect();
    let (mut legacy_references, mut unread) = (Vec::new(), Vec::new());
    let mut i = 0;
    while i < queue.len() {
        let current = Queued {
            at: queue[i].at.clone(),
            home: queue[i].home.clone(),
            module: queue[i].module.clone(),
            outside: queue[i].outside.clone(),
            provenance: queue[i].provenance.clone(),
            written: queue[i].written.clone(),
        };
        i += 1;
        let Some(resource) = value_at(&roots, &current.at).cloned() else { continue };
        let plan = match plan(&resource, &current, scope) {
            Ok(plan) => plan,
            Err(why) => {
                unread.push(UnreadHolder { at: current.at, module: current.module, why });
                continue;
            }
        };
        legacy_references.extend(apply(&mut roots, &mut queue, &current, &resource, plan));
    }
    let places = queue
        .into_iter()
        .filter(|each| each.at.root >= written_roots || !each.at.keys.is_empty())
        .map(|each| DeclaredPlace { at: each.at, written: each.written })
        .collect();
    NormalizedResources { roots, places, legacy_references, unread }
}

fn named_declaration(manifest: &Value) -> bool {
    manifest.get("kind").is_some_and(Value::is_string)
        && manifest.get("metadata").and_then(|metadata| metadata.get("name")).is_some_and(Value::is_string)
}

fn module_of(manifest: &Value) -> Option<String> {
    manifest.get("metadata").and_then(|metadata| metadata.get("module")).and_then(Value::as_str).map(str::to_string)
}

/// Everything Phase 2 decides of one declaration, read before anything is rewritten: its sites,
/// its scopes and each extraction in Node's order — or why the declaration is left whole.
struct Plan {
    sites: Vec<Site>,
    scopes: Vec<DeclaredScope>,
    actions: Vec<Action>,
}

fn plan(resource: &Value, current: &Queued, scope: &NormalizeScope) -> Result<Plan, HolderUnread> {
    let kind = resource["kind"].as_str().unwrap_or_default();
    let module = current.module.as_deref();
    let sites = scope.reach.reference_sites(resource, module)?;
    let scopes = declared_scopes(&sites);
    let in_scope = |kind: &str| definition_in_scope(scope.defs, kind, module, scope.aliases, scope.aliases_by_module);
    let mut undecided: Option<HolderUnread> = None;
    let declares_name = |kind: &str| -> Option<bool> {
        let definition = in_scope(kind)?;
        scope.reach.effective_schema(definition).ok().map(|schema| schema.as_ref().is_some_and(declares_name_field))
    };
    let mut legacy = |value: &Value| -> bool {
        let candidate = value.as_object().is_some_and(|object| {
            !object.contains_key("__ref") && object.get("name").is_some_and(Value::is_string) && object.get("kind").is_some_and(Value::is_string)
        });
        if candidate {
            let kind = value["kind"].as_str().unwrap_or_default();
            if let Some(Err(why)) = in_scope(kind).map(|definition| scope.reach.effective_schema(definition)) {
                undecided = undecided.take().or(Some(HolderUnread::Reach(why)));
            }
        }
        is_legacy_reference_form(value, &declares_name)
    };
    let mut actions = Vec::new();
    let mut extracted: Vec<Vec<PathSegment>> = Vec::new();
    for (index, site) in sites.iter().enumerate() {
        if site.slots.is_empty() {
            continue;
        }
        let value = value_outcome_at(site, scope)?;
        if let Some(ValueBranchOutcome::Unfinished(_)) = value {
            continue;
        }
        let refuses = value != Some(ValueBranchOutcome::Accepts);
        if site.held && legacy(&site.data) && refuses {
            actions.push(Action::Mark(site.keys.clone()));
            continue;
        }
        if !accepts_inline(kind, site.inline) {
            continue;
        }
        if extracted.iter().any(|at| at.len() < site.keys.len() && keys_under(&site.keys, at)) {
            continue;
        }
        if !site.held || !is_inline_declaration(&site.data) {
            continue;
        }
        extracted.push(site.keys.clone());
        actions.push(Action::ExtractSite(index));
    }
    // The root Application's `targets:` inline invoke steps are step targets too.
    let application = kind == "Telo.Application";
    if !SYSTEM_KINDS.contains(&kind) || application {
        if let Some(definition) = in_scope(kind) {
            step_targets(resource, definition, scope, module, application, &mut legacy, &mut actions)?;
        }
    }
    if let Some(why) = undecided {
        return Err(why);
    }
    Ok(Plan { sites, scopes, actions })
}

/// `valueOutcomeAt`: whether the inline declaration at `site` is a value its slots accept, refuse,
/// or could not finish judging; nothing for any other value.
fn value_outcome_at(site: &Site, scope: &NormalizeScope) -> Result<Option<ValueBranchOutcome>, HolderUnread> {
    if !is_inline_declaration(&site.data) {
        return Ok(None);
    }
    let slots: Vec<SlotValueBranches> = site.slots.iter().map(|slot| slot.branches()).collect();
    value_at_slot(&site.data, &slots, scope.defs).map(Some).map_err(HolderUnread::ValueBranch)
}

/// Every inline dispatch target of every step in `resource`'s step bodies, named as the step
/// engine names it: the owner the controller running the body is, the field it reads the body
/// from, the step's path and name — or the name the declaration states.
fn step_targets(
    resource: &Value,
    definition: &Definition,
    scope: &NormalizeScope,
    module: Option<&str>,
    boot_entries: bool,
    legacy: &mut dyn FnMut(&Value) -> bool,
    actions: &mut Vec<Action>,
) -> Result<(), HolderUnread> {
    let Some(schema) = scope.reach.effective_schema(definition)? else { return Ok(()) };
    let resolve = |kind: &str| definition_in_scope(scope.defs, kind, definition.module().or(module), scope.aliases, scope.aliases_by_module);
    let runner = if bears_controller(definition) {
        definition
    } else {
        controller_bearing_ancestor(definition.extends(), &resolve).unwrap_or(definition)
    };
    let owner_kind = runner.name().unwrap_or_default();
    let owner_name = resource["metadata"]["name"].as_str().unwrap_or_default();
    let base = (runner.key() != definition.key()).then(|| definition.document().get("base")).flatten();
    for body in step_bodies_of(resource, &schema) {
        let field = body.field;
        let root = match base {
            None => Some(field.to_string()),
            Some(base) => mapped_step_field(base, field, runner, scope)?,
        };
        let Some(root) = root else { continue };
        let mut visited: Vec<(Vec<PathSegment>, Map<String, Value>)> = Vec::new();
        for_each_step(&body, &schema, &mut |step, path| visited.push((path.to_vec(), step.clone())));
        for (step_path, step) in visited {
            let Some(target) = step.get(&body.invoke_field).filter(|target| target.is_object()) else { continue };
            if legacy(target) {
                let mut keys = step_path.clone();
                keys.push(PathSegment::Key(body.invoke_field.clone()));
                actions.push(Action::Mark(keys));
                continue;
            }
            if !is_inline_declaration(target) {
                continue;
            }
            let unnamed = match step_path.as_slice() {
                [PathSegment::Key(field), PathSegment::Index(index)] if boot_entries && field == "targets" => Some(boot_entry_step_name(*index)),
                _ => None,
            };
            let Some(step_name) = step.get("name").and_then(Value::as_str).map(str::to_string).or(unnamed) else { continue };
            let declared = written_inline_name(target);
            let name = match declared {
                Some(declared) => declared.to_string(),
                None => {
                    let rendered = render_value_path(&step_path);
                    let segments: Vec<&str> = rendered.split(['.', '[', ']']).filter(|segment| !segment.is_empty()).collect();
                    let path: Vec<&str> = std::iter::once(root.as_str()).chain(segments.into_iter().skip(1)).collect();
                    inline_step_target_name(owner_kind, owner_name, &path, &step_name)
                }
            };
            actions.push(Action::ExtractStep(StepTarget {
                step_path,
                invoke: body.invoke_field.clone(),
                name,
                named: declared.is_some(),
                body_field: field.to_string(),
                inline: target.clone(),
            }));
        }
    }
    Ok(())
}

/// `bootEntryStepName`: the step name a boot entry's inline invoke step goes by when it names none.
pub fn boot_entry_step_name(index: usize) -> String {
    format!("Target{index}")
}

/// The runner's step field a `base:` mapping forwards `field` into, when it does so verbatim
/// (`steps: !cel "self.<field>"`).
fn mapped_step_field(base: &Value, field: &str, runner: &Definition, scope: &NormalizeScope) -> Result<Option<String>, HolderUnread> {
    let Value::Object(base) = base else { return Ok(None) };
    let Some(runner_schema) = scope.reach.effective_schema(runner)? else { return Ok(None) };
    let runner_steps: Vec<&str> = gather_property_schemas(&runner_schema, &runner_schema)
        .into_iter()
        .filter(|(_, schema)| read_step_slot(schema).is_some())
        .map(|(key, _)| key)
        .collect();
    Ok(base.iter().find(|(target, value)| runner_steps.contains(&target.as_str()) && pure_self_field(value).as_deref() == Some(field)).map(|(target, _)| target.clone()))
}

/// `f` for a CEL value that is exactly `self.f`.
fn pure_self_field(value: &Value) -> Option<String> {
    let (engine, source) = tagged_sentinel_parts(value)?;
    if engine != "cel" {
        return None;
    }
    let rest = source.trim().strip_prefix("self.")?;
    let mut chars = rest.chars();
    let first = chars.next()?;
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
    ((first.is_ascii_alphabetic() || first == '_' || first == '$') && chars.all(word)).then(|| rest.to_string())
}

/// `inlineStepTargetName` (`@telorun/sdk`'s step engine): the owner's kind and name, the step's
/// path through the body, then the step's own name, each PascalCased and concatenated.
fn inline_step_target_name(owner_kind: &str, owner_name: &str, path: &[&str], step_name: &str) -> String {
    let mut out = pascal_case(owner_kind) + &pascal_case(owner_name);
    for segment in path {
        out.push_str(&pascal_case(segment));
    }
    out + &pascal_case(step_name)
}

pub(crate) fn pascal_case(text: &str) -> String {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            let first = chars.next().map(|c| c.to_ascii_uppercase()).unwrap_or_default();
            std::iter::once(first).chain(chars).collect::<String>()
        })
        .collect()
}

/// Replaces characters outside `[a-zA-Z0-9_]` with underscores, one per UTF-16 unit.
pub(crate) fn sanitize_name(raw: &str) -> String {
    raw.chars()
        .flat_map(|c| {
            let kept = c.is_ascii_alphanumeric() || c == '_';
            std::iter::repeat_n(if kept { c } else { '_' }, if kept { 1 } else { c.len_utf16() })
        })
        .collect()
}

/// Every rewrite of `plan`, in Node's order: the scope members queued, then each site's mark or
/// extraction, then each step target's. Answers where each reference marked was written.
fn apply(roots: &mut Vec<Value>, queue: &mut Vec<Queued>, current: &Queued, resource: &Value, plan: Plan) -> Vec<Location> {
    let mut marked = Vec::new();
    let kind = resource["kind"].as_str().unwrap_or_default().to_string();
    let parent_name = resource["metadata"]["name"].as_str().unwrap_or_default().to_string();
    // A root Application is read in the module it is, which carries no stamp.
    let parent_module = current.module.clone().or_else(|| if kind == "Telo.Application" { module_identity_of_document(resource).map(str::to_string) } else { None });
    // Queued before anything is extracted into the arrays: an extraction queues itself.
    for declared in &plan.scopes {
        let array = current.at.below(&declared.keys);
        for (index, member) in declared.declarations.iter().enumerate() {
            if !is_scope_member(member) {
                continue;
            }
            let at = array.below(&[PathSegment::Index(index)]);
            if member["kind"].as_str() != Some("Telo.Import") {
                let fields = written_nested_stamps(member);
                if let Some(Value::Object(metadata)) = value_at_mut(roots, &at).and_then(|member| member.get_mut("metadata")) {
                    metadata.retain(|key, _| !fields.contains(key));
                }
            }
            queue.push(Queued {
                at,
                home: Some(array.clone()),
                module: parent_module.clone(),
                outside: current.outside.clone(),
                provenance: current.provenance.clone(),
                written: current.written.below(&declared.keys).below(&[PathSegment::Index(index)]),
            });
        }
    }
    // The scopes enclosing a slot, other than the one its declaration is created in.
    let outside_at = |roots: &[Value], keys: &[PathSegment], created_in: Option<&DeclaredScope>| -> Vec<Value> {
        let mut out = current.outside.clone();
        for declared in &plan.scopes {
            if created_in.is_some_and(|created| created.path == declared.path) || !scope_encloses(declared, keys) {
                continue;
            }
            let array = current.at.below(&declared.keys);
            let names = value_at(roots, &array).and_then(Value::as_array).map(|items| member_names(items)).unwrap_or_default();
            if !names.is_empty() {
                out.push(outside_scope(&kind, &parent_name, &declared.path, names));
            }
        }
        out
    };
    for action in plan.actions {
        match action {
            Action::Mark(keys) => {
                if let Some(value) = value_at_mut(roots, &current.at.below(&keys)) {
                    *value = as_resolved_reference(value);
                    marked.push(current.written.below(&keys));
                }
            }
            Action::ExtractSite(index) => {
                let site = &plan.sites[index];
                let created_in = plan.scopes.iter().find(|declared| scope_encloses(declared, &site.keys));
                let written = written_inline_name(&site.data);
                let name = match written {
                    Some(written) => written.to_string(),
                    None => sanitize_name(&site_name(&parent_name, value_at(roots, &current.at), &site.keys)),
                };
                let mut origin = Map::new();
                origin.insert("parentKind".into(), Value::String(kind.clone()));
                origin.insert("parentName".into(), Value::String(parent_name.clone()));
                origin.insert("pathFromParent".into(), Value::String(site.path.clone()));
                origin.insert("keysFromParent".into(), Value::Array(site.keys.iter().map(key_value).collect()));
                if written.is_some() {
                    origin.insert("named".into(), Value::Bool(true));
                }
                let outside = outside_at(roots, &site.keys, created_in);
                if !outside.is_empty() {
                    origin.insert("outsideScopes".into(), Value::Array(outside));
                }
                let manifest = build_manifest(&site.data, &name, origin, parent_module.as_deref(), &current.provenance, site.context.as_ref());
                if let Some(value) = value_at_mut(roots, &current.at.below(&site.keys)) {
                    *value = resolved_reference(site.data["kind"].as_str().unwrap_or_default(), &name);
                }
                let into = created_in.map(|declared| current.at.below(&declared.keys)).or_else(|| current.home.clone());
                place(roots, queue, manifest, into, parent_module.clone(), current.written.below(&site.keys));
            }
            Action::ExtractStep(target) => {
                let mut keys = target.step_path.clone();
                keys.push(PathSegment::Key(target.invoke.clone()));
                let at_path = format!("{}.{}", render_value_path(&target.step_path), target.invoke);
                let mut origin = Map::new();
                origin.insert("parentKind".into(), Value::String(kind.clone()));
                origin.insert("parentName".into(), Value::String(parent_name.clone()));
                origin.insert("pathFromParent".into(), Value::String(at_path));
                origin.insert("stepTarget".into(), Value::Bool(true));
                if target.named {
                    origin.insert("named".into(), Value::Bool(true));
                }
                let outside = outside_at(roots, &[PathSegment::Key(target.body_field.clone())], None);
                if !outside.is_empty() {
                    origin.insert("outsideScopes".into(), Value::Array(outside));
                }
                let manifest = build_manifest(&target.inline, &target.name, origin, parent_module.as_deref(), &current.provenance, None);
                if let Some(value) = value_at_mut(roots, &current.at.below(&keys)) {
                    *value = resolved_reference(target.inline["kind"].as_str().unwrap_or_default(), &target.name);
                }
                place(roots, queue, manifest, current.home.clone(), parent_module.clone(), current.written.below(&keys));
            }
        }
    }
    marked
}

/// The name a site's extraction is drawn out under: its holder's name, then each key, an array
/// item by its own `name` or else its index.
pub(crate) fn site_name(parent_name: &str, resource: Option<&Value>, keys: &[PathSegment]) -> String {
    let mut parts = vec![parent_name.to_string()];
    let mut value = resource;
    for key in keys {
        match key {
            PathSegment::Key(key) => {
                value = value.and_then(|value| value.get(key));
                parts.push(key.clone());
            }
            PathSegment::Index(index) => {
                value = value.and_then(|value| value.get(*index));
                match value.and_then(|item| item.get("name")).and_then(Value::as_str) {
                    Some(name) => parts.push(name.to_string()),
                    None => parts.push(index.to_string()),
                }
            }
        }
    }
    parts.join("_")
}

fn key_value(key: &PathSegment) -> Value {
    match key {
        PathSegment::Key(key) => Value::String(key.clone()),
        PathSegment::Index(index) => Value::from(*index),
    }
}

/// The extracted declaration: the inline one with its holder's stamps in place of any it wrote,
/// its name, and where it was written.
fn build_manifest(inline: &Value, name: &str, origin: Map<String, Value>, module: Option<&str>, inherit: &Provenance, context: Option<&Value>) -> Value {
    let nested = written_nested_stamps(inline);
    let mut metadata: Map<String, Value> = match inline.get("metadata") {
        Some(Value::Object(written)) => written.iter().filter(|(key, _)| !nested.contains(key)).map(|(key, value)| (key.clone(), value.clone())).collect(),
        _ => Map::new(),
    };
    metadata.insert("name".into(), Value::String(name.to_string()));
    if let Some(module) = module {
        metadata.insert("module".into(), Value::String(module.to_string()));
    }
    if inherit.forwarded {
        metadata.insert("forwardedInternal".into(), Value::Bool(true));
    }
    if let Some(globals) = &inherit.module_globals {
        metadata.insert("moduleGlobals".into(), globals.clone());
    }
    if let Some(path) = &inherit.import_path {
        metadata.insert("importPath".into(), path.clone());
    }
    if let Some(context) = context {
        metadata.insert("xTeloInvocationContext".into(), context.clone());
    }
    metadata.insert("xTeloOrigin".into(), Value::Object(origin));
    let mut out = inline.as_object().cloned().unwrap_or_default();
    out.insert("metadata".into(), Value::Object(metadata));
    Value::Object(out)
}

/// An extraction written at `written`, placed in `into`, a scope array, else at the top level, and queued.
fn place(roots: &mut Vec<Value>, queue: &mut Vec<Queued>, manifest: Value, into: Option<Location>, module: Option<String>, written: Location) {
    let outside = outside_scopes_of(&manifest).to_vec();
    let module = module_of(&manifest).or(module);
    let provenance = provenance_of(&manifest);
    let at = match (into.as_ref(), into.as_ref().and_then(|array| value_at_mut(roots, array)).and_then(Value::as_array_mut)) {
        (Some(array), Some(items)) => {
            items.push(manifest);
            array.below(&[PathSegment::Index(items.len() - 1)])
        }
        _ => {
            roots.push(manifest);
            Location { root: roots.len() - 1, keys: Vec::new() }
        }
    };
    queue.push(Queued { at, home: into, module, outside, provenance, written });
}
