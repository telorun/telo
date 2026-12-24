//! Where a kind's schema declares its reference slots, each at the pattern of places a value
//! of the resource sits. A PARTIAL twin of `../../nodejs/src/reference-reach.ts`: `reachOfSchema`
//! and `reachOfNode` — its reference slots (each slot's declared kinds, the `inputs:` pointer
//! `siteRefEntry` reads, the slot's `x-telo-context` and `x-telo-inline`, its own value branches
//! and its value alternatives with the union members each diverged through), its step slots, its
//! recursion back-edges, the keys a `{}` pattern skips, whether it drives anything, its stops (the
//! `x-telo-scope` and `x-telo-schema-from` values and the named shapes a non-local `$ref`, or a
//! `!ref <Shape>` where a schema belongs, hands off to) and its scope nodes with where each is
//! written — walked as Node walks them: `properties`, `items` of an array, `additionalProperties`,
//! union and `allOf` branches and local `$ref`s (a reference expansion localized to a recursive
//! manifest fragment among them), stopping at an `x-telo-scope`, an `x-telo-schema-from`, a step
//! body and a non-local `$ref`; the pattern helpers; and `expansionsAt`, the reaches a stop hands
//! off to. The enclosing declarations of a slot and the classed expansions over varying shapes
//! are read by nothing here (the enclosing declarations 3b-7b3, the classed expansions 3e-19).

use std::collections::HashSet;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telo_templating::ref_sentinel_source;

use crate::manifest_schemas::{localized_fragment_body, localized_fragment_name};
use crate::ref_sentinel_target::ref_sentinel_target;

use crate::ref_slot::{ref_slot_inputs, ref_slot_kinds};
use crate::schema_reference::{resolve_schema_reference, schema_reference_parts};
use crate::manifest_navigation::resolve_schema_pointer;
use crate::step_slot::{read_step_slot, StepSlot};

/// One segment of a pattern: a property name, every item of a list, or every value of a map.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PatternSegment {
    Key(String),
    Items,
    MapValues,
}

/// True when the pattern holds a list's items somewhere along it.
pub fn holds_items(pattern: &[PatternSegment]) -> bool {
    pattern.iter().any(|segment| *segment == PatternSegment::Items)
}

/// A pattern's dotted spelling (`routes[].handler`, `content.{}.encoder`), for display only.
pub fn pattern_text(pattern: &[PatternSegment]) -> String {
    let mut out = String::new();
    for segment in pattern {
        let text = match segment {
            PatternSegment::Items => {
                out.push_str("[]");
                continue;
            }
            PatternSegment::Key(key) => key.as_str(),
            PatternSegment::MapValues => "{}",
        };
        if out.is_empty() {
            out.push_str(text);
        } else {
            out.push('.');
            out.push_str(text);
        }
    }
    out
}

/// A dotted location one key further — display spelling.
pub fn join_key(path: &str, key: &str) -> String {
    if path.is_empty() { key.to_string() } else { format!("{path}.{key}") }
}

/// One `anyOf` / `oneOf` branch a declaration was entered through.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BranchChoice<'s> {
    /// The union's branch list, by identity.
    pub union: *const Value,
    pub index: usize,
    /// The branch itself.
    pub member: &'s Value,
    /// The pattern the union is written at, relative to the reach's node.
    pub path: Vec<PatternSegment>,
}

/// A schema node entered at a pattern, with the union branches that led to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Declaration<'s> {
    pub node: &'s Value,
    pub branches: Vec<BranchChoice<'s>>,
}

/// True when two declarations were entered through different branches of one `anyOf` / `oneOf`.
fn are_alternatives(a: &Declaration, b: &Declaration) -> bool {
    a.branches.iter().any(|x| b.branches.iter().any(|y| x.union == y.union && x.index != y.index))
}

/// A value alternative of a slot: its declaration at the slot's pattern, and each union branch it
/// was entered through where the slot was not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValueAlternative<'s> {
    pub node: &'s Value,
    pub diverging: Vec<BranchChoice<'s>>,
}

/// A reference slot recorded at a pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefEntry<'s> {
    /// The kinds the slot declares.
    pub kinds: Vec<String>,
    /// The schema node declaring the slot.
    pub node: &'s Value,
    /// The slot's `x-telo-context`, where it declares one.
    pub context: Option<&'s Value>,
    /// The slot opts a system kind's inline declaration in (`x-telo-inline: true`).
    pub inline: bool,
    /// The `inputs:` pointer the slot writes: the argument map its call pairs with its target.
    pub inputs: Option<&'s str>,
    /// The value branches the slot's own node unions beside its reference branches.
    pub own_value_branches: Vec<&'s Value>,
    /// The slot's value alternatives at its pattern.
    pub alternatives: Vec<ValueAlternative<'s>>,
    declaration: Declaration<'s>,
}

/// The reference slots, step slots and back-edges recorded at one pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachPath<'s> {
    pub pattern: Vec<PatternSegment>,
    /// Each reference slot recorded here.
    pub refs: Vec<RefEntry<'s>>,
    /// The first `inputs:` pointer a slot recorded here writes — the argument map its call
    /// pairs with its target.
    pub inputs: Option<String>,
    /// Each step body recorded here.
    pub steps: Vec<StepSlot>,
    /// Back-edges of a recursive schema: the node here is also the one entered at each of these
    /// patterns, so everything below them applies again below this one.
    pub recurse: Vec<Vec<PatternSegment>>,
}

impl ReachPath<'_> {
    /// True when the pattern names one value: reached through properties only.
    pub fn single_valued(&self) -> bool {
        is_single_valued(&self.pattern)
    }
}

/// The stops recorded at one pattern: where the traversal hands off.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachStop {
    pub pattern: Vec<PatternSegment>,
    /// Each `x-telo-scope` value written here.
    pub scopes: Vec<Value>,
    /// Each `x-telo-schema-from` value written here.
    pub schema_from: Vec<Value>,
    /// The non-local `$ref`s written here, as written.
    pub shapes: Vec<String>,
}

impl ReachStop {
    /// True when the pattern names one value: reached through properties only.
    pub fn single_valued(&self) -> bool {
        is_single_valued(&self.pattern)
    }
}

fn is_single_valued(pattern: &[PatternSegment]) -> bool {
    pattern.iter().all(|segment| matches!(segment, PatternSegment::Key(_)))
}

/// An `x-telo-scope` node reached: the pattern it applies at and where it is written in the
/// reach's document (`properties.with`, `$defs.With`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeNode<'s> {
    pub path: Vec<PatternSegment>,
    pub node: &'s Value,
    pub location: String,
}

/// One schema's reach: its slots and back-edges and its stops, each by pattern in the order the
/// pattern is first recorded, every scope node it reaches, and per `{}` pattern the keys its
/// `additionalProperties` does not apply to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaReach<'s> {
    pub document: &'s Value,
    pub node: &'s Value,
    pub paths: Vec<ReachPath<'s>>,
    pub stops: Vec<ReachStop>,
    pub scope_nodes: Vec<ScopeNode<'s>>,
    /// Per `{}` pattern, the keys the same schema declares under `properties` (and the resource
    /// envelope at a resource root); where several schemas meet at one, only those every one
    /// declares.
    pub declared_keys: IndexMap<Vec<PatternSegment>, IndexSet<String>>,
    /// True when some pattern holds a step or reference slot.
    pub drives: bool,
}

/// The resource envelope: never configuration a kind's root `additionalProperties` describes.
const RESOURCE_ENVELOPE_KEYS: [&str; 2] = ["kind", "metadata"];

/// The reach of a kind's schema, entered at its root as a resource's.
pub fn reach_of_schema(schema: &Value) -> SchemaReach<'_> {
    traverse(schema, schema, true)
}

/// The reach of `node`, a schema inside `document` its local `$ref`s resolve against, entered as
/// a value rather than a resource.
pub fn reach_of_node<'s>(document: &'s Value, node: &'s Value) -> SchemaReach<'s> {
    traverse(document, node, false)
}

fn traverse<'s>(document: &'s Value, node: &'s Value, envelope: bool) -> SchemaReach<'s> {
    let mut walk = Walk {
        document,
        envelope,
        paths: IndexMap::new(),
        stops: IndexMap::new(),
        scope_nodes: Vec::new(),
        declared_keys: IndexMap::new(),
        drives: false,
        recorded: HashSet::new(),
        on_stack: vec![(node, Vec::new())],
        branches: Vec::new(),
        declarations: IndexMap::new(),
    };
    walk.visit_node(node, &[], location_in(document, node));
    let mut paths: Vec<ReachPath<'s>> = walk.paths.into_values().collect();
    add_value_alternatives(&mut paths, &walk.declarations, document);
    SchemaReach {
        document,
        node,
        paths,
        stops: walk.stops.into_values().collect(),
        scope_nodes: walk.scope_nodes,
        declared_keys: walk.declared_keys,
        drives: walk.drives,
    }
}

/// Where `node` sits in `document`, found by identity; "" for the root. A node not inside the
/// document reads as its root.
pub fn location_in(document: &Value, node: &Value) -> String {
    fn search(value: &Value, node: &Value, at: &str) -> Option<String> {
        if std::ptr::eq(value, node) {
            return Some(at.to_string());
        }
        match value {
            Value::Array(items) => items.iter().enumerate().find_map(|(i, item)| search(item, node, &format!("{at}[{i}]"))),
            Value::Object(map) => map.iter().find_map(|(key, child)| search(child, node, &join_key(at, key))),
            _ => None,
        }
    }
    search(document, node, "").unwrap_or_default()
}

/// The location a local `$ref` names in its document.
fn pointer_location(reference: &str) -> String {
    reference
        .get(1..)
        .unwrap_or_default()
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(|segment| segment.replace("~1", "/").replace("~0", "~"))
        .collect::<Vec<_>>()
        .join(".")
}

struct Walk<'s> {
    document: &'s Value,
    envelope: bool,
    paths: IndexMap<Vec<PatternSegment>, ReachPath<'s>>,
    stops: IndexMap<Vec<PatternSegment>, ReachStop>,
    scope_nodes: Vec<ScopeNode<'s>>,
    declared_keys: IndexMap<Vec<PatternSegment>, IndexSet<String>>,
    drives: bool,
    /// Each (pattern, node) already recorded: one node reached twice at one pattern is one slot.
    recorded: HashSet<(Vec<PatternSegment>, *const Value)>,
    /// Each node on the current descent, with the pattern it was entered at.
    on_stack: Vec<(&'s Value, Vec<PatternSegment>)>,
    /// The `anyOf` / `oneOf` branches the current descent went through.
    branches: Vec<BranchChoice<'s>>,
    /// Per pattern, every schema node entered there, in the order entered.
    declarations: IndexMap<Vec<PatternSegment>, Vec<Declaration<'s>>>,
}

fn with(path: &[PatternSegment], segment: PatternSegment) -> Vec<PatternSegment> {
    let mut out = path.to_vec();
    out.push(segment);
    out
}

/// The node a local `$ref` names in `document`, and its location there: a document-local
/// pointer, or a recursive manifest fragment expansion localized. A non-local reference is not
/// followed.
fn local_reference_target<'s>(node: &Value, document: &'s Value) -> Option<(&'s Value, String)> {
    if let Some(name) = localized_fragment_name(node) {
        return localized_fragment_body(name).map(|body| (body, format!("$defs.telo:{name}")));
    }
    let reference = node.get("$ref").and_then(Value::as_str).filter(|reference| reference.starts_with('#'))?;
    let target = resolve_schema_pointer(document, schema_reference_parts(reference).pointer).filter(|target| target.is_object())?;
    Some((target, pointer_location(reference)))
}

/// True when `node`, through its local `$ref` chain, is a reference slot.
fn is_reference_node(node: &Value, document: &Value) -> bool {
    let mut seen: HashSet<*const Value> = HashSet::new();
    let mut current = Some(node);
    while let Some(at) = current.filter(|at| seen.insert(*at as *const Value)) {
        if ref_slot_kinds(at).is_some_and(|kinds| !kinds.is_empty()) {
            return true;
        }
        current = if at.get("$ref").is_some_and(Value::is_string) { local_reference_target(at, document).map(|(target, _)| target) } else { None };
    }
    false
}

/// The branches of a value-or-reference union: empty unless the node delegates its reference
/// constraint to a branch.
fn own_value_branches(node: &Value) -> Vec<&Value> {
    if node.get("x-telo-ref").is_some() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for key in ["anyOf", "oneOf"] {
        let Some(branches) = node.get(key).and_then(Value::as_array) else { continue };
        if !branches.iter().any(|branch| branch.is_object() && branch.get("x-telo-ref").is_some()) {
            continue;
        }
        out.extend(branches.iter().filter(|branch| branch.is_object() && branch.get("x-telo-ref").is_none()));
    }
    out
}

/// Whether a slot opts a system kind's inline declaration in: the node or a branch carrying its
/// `x-telo-ref` writes `x-telo-inline: true`.
fn slot_inline(node: &Value) -> bool {
    let carries = |carrier: &Value| carrier.get("x-telo-inline") == Some(&Value::Bool(true));
    if carries(node) {
        return true;
    }
    ["anyOf", "oneOf"].iter().any(|key| {
        node.get(*key)
            .and_then(Value::as_array)
            .is_some_and(|branches| branches.iter().any(|branch| branch.get("x-telo-ref").is_some() && carries(branch)))
    })
}

/// Each slot takes the non-reference declarations that are its alternatives at its pattern.
fn add_value_alternatives<'s>(
    paths: &mut [ReachPath<'s>],
    declarations: &IndexMap<Vec<PatternSegment>, Vec<Declaration<'s>>>,
    document: &Value,
) {
    for at in paths {
        let declared = declarations.get(&at.pattern).map(Vec::as_slice).unwrap_or_default();
        for entry in &mut at.refs {
            let own = &entry.declaration;
            entry.alternatives = declared
                .iter()
                .filter(|d| are_alternatives(d, own) && !is_reference_node(d.node, document))
                .map(|d| ValueAlternative {
                    node: d.node,
                    diverging: d
                        .branches
                        .iter()
                        .filter(|x| own.branches.iter().any(|y| x.union == y.union && x.index != y.index))
                        .cloned()
                        .collect(),
                })
                .collect();
        }
    }
}

impl<'s> Walk<'s> {
    fn first_time(&mut self, path: &[PatternSegment], node: &Value) -> bool {
        self.recorded.insert((path.to_vec(), node as *const Value))
    }

    fn declare(&mut self, path: &[PatternSegment], node: &'s Value) -> Declaration<'s> {
        let list = self.declarations.entry(path.to_vec()).or_default();
        if let Some(known) = list.iter().find(|d| std::ptr::eq(d.node, node)) {
            return known.clone();
        }
        let declaration = Declaration { node, branches: self.branches.clone() };
        list.push(declaration.clone());
        declaration
    }

    fn path_at(&mut self, path: &[PatternSegment]) -> &mut ReachPath<'s> {
        self.paths.entry(path.to_vec()).or_insert_with(|| ReachPath {
            pattern: path.to_vec(),
            refs: Vec::new(),
            inputs: None,
            steps: Vec::new(),
            recurse: Vec::new(),
        })
    }

    fn stop_at(&mut self, path: &[PatternSegment]) -> &mut ReachStop {
        self.stops.entry(path.to_vec()).or_insert_with(|| ReachStop {
            pattern: path.to_vec(),
            scopes: Vec::new(),
            schema_from: Vec::new(),
            shapes: Vec::new(),
        })
    }

    fn visit_node(&mut self, node: &'s Value, path: &[PatternSegment], loc: String) {
        let Some(schema) = node.as_object() else { return };
        let declaration = self.declare(path, node);
        if let Some(scope) = schema.get("x-telo-scope") {
            if self.first_time(path, node) {
                self.stop_at(path).scopes.push(scope.clone());
                self.scope_nodes.push(ScopeNode { path: path.to_vec(), node, location: loc });
            }
            return;
        }
        if let Some(schema_from) = schema.get("x-telo-schema-from") {
            if self.first_time(path, node) {
                self.stop_at(path).schema_from.push(schema_from.clone());
            }
            return;
        }
        if let Some(step) = read_step_slot(node) {
            if self.first_time(path, node) {
                self.path_at(path).steps.push(step);
                self.drives = true;
            }
            // A step list whose items are themselves a reference slot is walked as any slot is.
            if let Some(items) = schema.get("items").filter(|items| self.items_are_reference_slot(items)) {
                self.visit_node(items, &with(path, PatternSegment::Items), join_key(&loc, "items"));
            }
            return;
        }
        if let Some(kinds) = ref_slot_kinds(node).filter(|kinds| !kinds.is_empty()) {
            if self.first_time(path, node) {
                let context = node.get("x-telo-context").filter(|context| crate::definition_registration::truthy(Some(context)));
                let entry = RefEntry {
                    kinds,
                    node,
                    context,
                    inline: slot_inline(node),
                    inputs: ref_slot_inputs(node),
                    own_value_branches: own_value_branches(node),
                    alternatives: Vec::new(),
                    declaration,
                };
                let at = self.path_at(path);
                if at.inputs.is_none() {
                    at.inputs = ref_slot_inputs(node).map(str::to_string);
                }
                at.refs.push(entry);
                self.drives = true;
            }
            // A slot's branches may be object shapes carrying their own nested slots.
            self.visit_variants(node, path, &loc);
            return;
        }
        if schema.get("$ref").is_some_and(Value::is_string) || ref_sentinel_source(node).is_some() {
            self.follow_ref(node, path);
            return;
        }
        if schema.get("type").and_then(Value::as_str) == Some("array") {
            if let Some(items) = schema.get("items").filter(|items| truthy(items)) {
                self.visit_node(items, &with(path, PatternSegment::Items), join_key(&loc, "items"));
            }
        }
        self.visit_properties(node, path, &loc);
        self.visit_variants(node, path, &loc);
        self.visit_map_value(node, path, &loc);
    }

    fn items_are_reference_slot(&self, items: &Value) -> bool {
        if !items.is_object() {
            return false;
        }
        let node = if items.get("$ref").is_some_and(Value::is_string) {
            match local_reference_target(items, self.document) {
                Some((target, _)) => target,
                None => return false,
            }
        } else {
            items
        };
        ref_slot_kinds(node).is_some_and(|kinds| !kinds.is_empty())
    }

    fn visit_properties(&mut self, schema: &'s Value, path: &[PatternSegment], loc: &str) {
        let at = join_key(loc, "properties");
        match schema.get("properties") {
            Some(Value::Object(properties)) => {
                for (key, property) in properties {
                    self.visit_node(property, &with(path, PatternSegment::Key(key.clone())), join_key(&at, key));
                }
            }
            Some(Value::Array(properties)) => {
                for (index, property) in properties.iter().enumerate() {
                    let key = index.to_string();
                    self.visit_node(property, &with(path, PatternSegment::Key(key.clone())), join_key(&at, &key));
                }
            }
            _ => {}
        }
    }

    fn visit_variants(&mut self, schema: &'s Value, path: &[PatternSegment], loc: &str) {
        for key in ["oneOf", "anyOf", "allOf"] {
            let Some(union) = schema.get(key).filter(|variants| variants.is_array()) else { continue };
            let disjunct = key != "allOf";
            for (index, variant) in union.as_array().into_iter().flatten().enumerate() {
                if !(variant.is_object() || variant.is_array()) {
                    continue;
                }
                if disjunct {
                    self.branches.push(BranchChoice { union: union as *const Value, index, member: variant, path: path.to_vec() });
                }
                self.visit_variant(variant, path, format!("{}[{index}]", join_key(loc, key)));
                if disjunct {
                    self.branches.pop();
                }
            }
        }
    }

    /// One branch of a union: its own root is no slot (the parent's slot read it), so only what
    /// lies below it is walked, and a `$ref` branch is followed as a node of its own.
    fn visit_variant(&mut self, variant: &'s Value, path: &[PatternSegment], loc: String) {
        self.declare(path, variant);
        if variant.get("$ref").is_some_and(Value::is_string) || ref_sentinel_source(variant).is_some() {
            self.follow_ref(variant, path);
            return;
        }
        self.visit_properties(variant, path, &loc);
        if variant.get("type").and_then(Value::as_str) == Some("array") {
            if let Some(items) = variant.get("items").filter(|items| truthy(items)) {
                self.visit_node(items, &with(path, PatternSegment::Items), join_key(&loc, "items"));
            }
        }
        self.visit_map_value(variant, path, &loc);
    }

    /// A local `$ref` is followed; a non-local one is recorded as a stop, and so is a `!ref
    /// <Shape>` where a schema belongs — in the `telo://<Alias>/<Shape>` spelling naming the same
    /// shape.
    fn follow_ref(&mut self, node: &'s Value, path: &[PatternSegment]) {
        let written = if ref_sentinel_source(node).is_some() {
            let Some(target) = ref_sentinel_target(node) else { return };
            format!("telo://{}/{}", target.alias.as_deref().unwrap_or("Self"), target.name)
        } else {
            match node.get("$ref").and_then(Value::as_str) {
                Some(reference) if !reference.starts_with('#') && localized_fragment_name(node).is_none() => reference.to_string(),
                _ => String::new(),
            }
        };
        if !written.is_empty() {
            let stop = self.stop_at(path);
            if !stop.shapes.contains(&written) {
                stop.shapes.push(written);
            }
            return;
        }
        let Some((target, loc)) = local_reference_target(node, self.document) else { return };
        if std::ptr::eq(target, node) {
            return;
        }
        // A reference back to a node on the descent records a back-edge to the pattern it was
        // entered at; one that made no structural progress records nothing.
        if let Some((_, entered)) = self.on_stack.iter().find(|(on, _)| std::ptr::eq(*on, target)) {
            let entered = entered.clone();
            if entered.as_slice() != path {
                let at = self.path_at(path);
                if !at.recurse.contains(&entered) {
                    at.recurse.push(entered);
                }
            }
            return;
        }
        self.on_stack.push((target, path.to_vec()));
        self.visit_node(target, path, loc);
        self.on_stack.pop();
    }

    fn visit_map_value(&mut self, owner: &'s Value, path: &[PatternSegment], loc: &str) {
        let Some(value_schema) = owner.get("additionalProperties").filter(|value| value.is_object()) else { return };
        let map_path = with(path, PatternSegment::MapValues);
        let mut declared: Vec<String> = match owner.get("properties") {
            Some(Value::Object(properties)) => properties.keys().cloned().collect(),
            Some(Value::Array(properties)) => (0..properties.len()).map(|index| index.to_string()).collect(),
            _ => Vec::new(),
        };
        if path.is_empty() && self.envelope {
            declared.extend(RESOURCE_ENVELOPE_KEYS.iter().map(|key| key.to_string()));
        }
        let kept: IndexSet<String> = match self.declared_keys.get(&map_path) {
            Some(previous) => declared.into_iter().filter(|key| previous.contains(key)).collect(),
            None => declared.into_iter().collect(),
        };
        self.declared_keys.insert(map_path.clone(), kept);
        self.visit_node(value_schema, &map_path, join_key(loc, "additionalProperties"));
    }
}

/// JavaScript's truthiness of a schema value.
fn truthy(value: &Value) -> bool {
    crate::definition_registration::truthy(Some(value))
}

/// Resolves a static `x-telo-schema-from` value written in a document to the anchor's document
/// and node, or `None` when it is not statically resolvable.
pub type SchemaFromResolver<'a> = dyn Fn(&Value, &'a Value) -> Option<(&'a Value, &'a Value)> + 'a;

/// Resolves a named shape's id written in a document to the shape's schema.
pub type ShapeResolver<'a> = dyn Fn(&str, &'a Value) -> Option<&'a Value> + 'a;

/// One reach a stop hands off to.
pub struct Expansion<'a> {
    pub reach: SchemaReach<'a>,
    /// True for a schema-from anchor's reach.
    pub anchor: bool,
    /// The reference a named shape's reach was entered through.
    pub reference: Option<String>,
}

/// The reaches a stop hands off to: each static schema-from anchor, and each named shape a
/// non-local `$ref` there resolves to.
pub fn expansions_at<'a>(
    stop: &ReachStop,
    reach: &SchemaReach<'a>,
    schema_from: Option<&SchemaFromResolver<'a>>,
    shapes: Option<&ShapeResolver<'a>>,
) -> Vec<Expansion<'a>> {
    let mut out = Vec::new();
    if let Some(schema_from) = schema_from {
        for expression in &stop.schema_from {
            if let Some((document, node)) = schema_from(expression, reach.document) {
                out.push(Expansion { reach: reach_of_node(document, node), anchor: true, reference: None });
            }
        }
    }
    if let Some(shapes) = shapes {
        let document = reach.document;
        let lookup = |id: &str| shapes(id, document);
        for reference in &stop.shapes {
            if let Some((node, target_document)) = resolve_schema_reference(reference, Some(document), Some(&lookup)) {
                out.push(Expansion { reach: reach_of_node(target_document, node), anchor: false, reference: Some(reference.clone()) });
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn records_each_slot_at_its_pattern_through_local_references_and_unions() {
        let schema = json!({
            "type": "object",
            "properties": {
                "one": { "$ref": "#/$defs/Slot" },
                "call": { "x-telo-ref": { "kind": "A.Call", "inputs": "/args" } },
                "many": { "type": "array", "items": { "x-telo-ref": "A.Many" } },
                "byKey": { "additionalProperties": { "x-telo-ref": { "kind": ["A.Map"] } } },
                "either": { "anyOf": [{ "type": "object", "properties": { "inner": { "x-telo-ref": "A.Inner" } } }, { "type": "string" }] },
                "scoped": { "x-telo-scope": "/x", "properties": { "hidden": { "x-telo-ref": "A.Hidden" } } },
                "shape": { "$ref": "telo://Self/Shape" }
            },
            "$defs": { "Slot": { "x-telo-ref": "A.One" } }
        });
        let reach = reach_of_schema(&schema);
        let found: Vec<(Vec<PatternSegment>, Vec<Vec<String>>, bool)> = reach
            .paths
            .iter()
            .map(|path| (path.pattern.clone(), path.refs.iter().map(|entry| entry.kinds.clone()).collect(), path.single_valued()))
            .collect();
        let inputs: Vec<Option<&str>> = reach.paths.iter().map(|path| path.inputs.as_deref()).collect();
        assert_eq!(inputs, [None, Some("/args"), None, None, None]);
        let key = |k: &str| PatternSegment::Key(k.to_string());
        assert_eq!(
            found,
            [
                (vec![key("one")], vec![vec!["A.One".to_string()]], true),
                (vec![key("call")], vec![vec!["A.Call".to_string()]], true),
                (vec![key("many"), PatternSegment::Items], vec![vec!["A.Many".to_string()]], false),
                (vec![key("byKey"), PatternSegment::MapValues], vec![vec!["A.Map".to_string()]], false),
                (vec![key("either"), key("inner")], vec![vec!["A.Inner".to_string()]], true),
            ]
        );
        let stops: Vec<(Vec<PatternSegment>, Vec<Value>, Vec<String>)> =
            reach.stops.iter().map(|stop| (stop.pattern.clone(), stop.scopes.clone(), stop.shapes.clone())).collect();
        assert_eq!(
            stops,
            [(vec![key("scoped")], vec![json!("/x")], vec![]), (vec![key("shape")], vec![], vec!["telo://Self/Shape".to_string()])]
        );
        let scopes: Vec<(&[PatternSegment], &str)> =
            reach.scope_nodes.iter().map(|scope| (scope.path.as_slice(), scope.location.as_str())).collect();
        assert_eq!(scopes, [(&[key("scoped")][..], "properties.scoped")]);
    }
}
