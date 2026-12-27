//! What a rule's pointers name in a kind's schema. A PARTIAL twin of
//! `../../nodejs/src/validate-resource-rules.ts`: whether a pointer reaches something the schema
//! declares, continuing past reference slots (`rulePointerReaches`), and which collection an
//! `in:` pointer names (`ruleCollectionSchemas`, `ruleCollectionProblem`). Resource rules
//! themselves have no reader here.
//!
//! A named shape is read through the caller's `RuleShapeLookup` (Node's `RuleShapeLookup`). A
//! reference that lookup does not read, or a local pointer through a list, decides nothing, so a
//! walk across one is `unknown` and a collection behind one is not judged: what Node would report
//! there is left to Node. Every walk is kept on the heap, so no chain of references is too long;
//! only a pointer crossing one definition of a mutually referring group more than once may read a
//! place again for each way there.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::Value;

use crate::manifest_navigation::resolve_schema_pointer;
use crate::ref_slot::ref_slot_kinds;
use crate::resource_rule::{parse_rule_pointer, pointer_segments, RulePointerStep};
use crate::schema_reference::{count_walk_steps, Mark, MetNodes, Visit};

/// A schema node, the document its local references resolve in, and the module that wrote it.
#[derive(Debug, Clone, Copy)]
pub struct Place<'s> {
    pub node: &'s Value,
    pub root: &'s Value,
    pub module: Option<&'s str>,
}

impl<'s> Place<'s> {
    /// A document's root, read in `module`.
    pub fn root_of(document: &'s Value, module: Option<&'s str>) -> Self {
        Place { node: document, root: document, module }
    }

    /// `node` in this place's document.
    pub fn with(&self, node: &'s Value) -> Self {
        Place { node, ..*self }
    }
}

/// What a pointer names in a schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    Ok,
    Absent,
    Unknown,
}

/// The schemas the kinds of a reference slot may hold — each kind's and every implementation's —
/// for a slot written in `module`; `None` where one of them is not read here.
pub type KindSchemas<'a, 's> = dyn Fn(&str, Option<&str>) -> Option<Vec<Place<'s>>> + 'a;

/// `RuleShapeLookup`: the named shapes a walk reads on its way.
pub trait RuleShapeLookup<'s> {
    /// What a non-local `reference`, written at `at`, names — a named shape, a pointer into one, a
    /// shared fragment — as the place it is read at: the node, the document its own `#…`
    /// references resolve in, and the module declaring it; `None` where nothing is read.
    fn referenced(&self, reference: &str, at: &Place<'s>) -> Option<Place<'s>>;

    /// The shape a contract written in `module` names by name (a bare name or a `!ref`), as the
    /// root of its document; `None` where nothing is read.
    fn named_place(&self, value: &Value, module: Option<&'s str>) -> Option<Place<'s>>;
}

/// The place `reference`, written at `at`, names: a local pointer in `at`'s document, or a named
/// shape (or a pointer into one) `shapes` reads; `None` where it reads nothing.
pub fn referenced_place<'s>(reference: &str, at: &Place<'s>, shapes: &dyn RuleShapeLookup<'s>) -> Option<Place<'s>> {
    if reference.starts_with('#') {
        let node = resolve_schema_pointer(at.root, reference).filter(|node| node.is_object())?;
        return Some(Place { node, root: at.root, module: at.module });
    }
    shapes.referenced(reference, at)
}

/// Whether `pointer` names something the schema at `place` declares: a field at each segment
/// (`*` for every item or value), following references and continuing past a reference slot
/// inside every kind the slot may hold. `Unknown` where a slot's kinds or a reference cannot be
/// read here, or `kind_schemas` is not given.
pub fn rule_pointer_reaches<'s>(
    place: Place<'s>,
    pointer: &str,
    kind_schemas: Option<&KindSchemas<'_, 's>>,
    shapes: &dyn RuleShapeLookup<'s>,
) -> Reach {
    let Some(segments) = pointer_segments(pointer) else { return Reach::Absent };
    let walk = PointerWalk {
        kind_schemas,
        shapes,
        found: Reach::Absent,
        seen: HashSet::new(),
        slots: 0,
        following: MetNodes::new(),
        visited: HashMap::new(),
        pending: vec![PointerStep::Visit(place, &segments)],
    };
    walk.run()
}

/// A schema node with how much of the pointer is left to read at it.
type PointerPlace = (*const Value, usize);

enum PointerStep<'w, 's> {
    /// A node to read the rest of the pointer at.
    Visit(Place<'s>, &'w [String]),
    /// What a reference names is read: the nodes met since are followed no more.
    Followed(Mark),
    /// Whatever a place leads to is read, `slots` reference slots met before it.
    Left { place: PointerPlace, slots: usize },
}

/// Reads a pointer along every way through a schema at once, its answer the best any of them ends
/// at. A reference node is followed once on a way, whatever is left of the pointer.
struct PointerWalk<'a, 'k, 'w, 's> {
    kind_schemas: Option<&'a KindSchemas<'k, 's>>,
    shapes: &'a dyn RuleShapeLookup<'s>,
    found: Reach,
    /// The reference slots continued past: one met again is unknown.
    seen: HashSet<*const Value>,
    slots: usize,
    /// The reference nodes on the way followed now.
    following: MetNodes<*const Value>,
    /// Each place read, and whether a reference slot stands beneath it.
    visited: HashMap<PointerPlace, (Visit, bool)>,
    pending: Vec<PointerStep<'w, 's>>,
}

impl<'w, 's> PointerWalk<'_, '_, 'w, 's> {
    fn run(mut self) -> Reach {
        while let Some(step) = self.pending.pop() {
            count_walk_steps(1);
            match step {
                PointerStep::Visit(_, []) => return Reach::Ok,
                PointerStep::Visit(at, rest) => self.visit(at, rest),
                PointerStep::Followed(mark) => self.following.forget(mark),
                PointerStep::Left { place, slots } => {
                    let visit = self.following.end();
                    self.visited.insert(place, (visit, self.slots > slots));
                }
            }
        }
        self.found
    }

    fn visit(&mut self, at: Place<'s>, rest: &'w [String]) {
        let node = at.node;
        if !node.is_object() {
            return;
        }
        if let Some(kinds) = ref_slot_kinds(node) {
            self.slots += 1;
            match self.beyond_slot(node, &kinds, at.module) {
                Some(schemas) => self.pending.extend(schemas.into_iter().rev().map(|schema| PointerStep::Visit(schema, rest))),
                None => self.found = Reach::Unknown,
            }
            return;
        }
        let place = (node as *const Value, rest.len());
        if let Some((visit, past_a_slot)) = self.visited.get(&place) {
            if self.following.repeats(visit) {
                if *past_a_slot {
                    self.slots += 1;
                    self.found = Reach::Unknown;
                }
                return;
            }
        }
        self.following.begin();
        self.pending.push(PointerStep::Left { place, slots: self.slots });
        for key in ["allOf", "oneOf", "anyOf"] {
            let branches = node.get(key).and_then(Value::as_array).into_iter().flatten().rev();
            self.pending.extend(branches.map(|branch| PointerStep::Visit(at.with(branch), rest)));
        }
        self.pending.extend(member_named(node, &rest[0]).map(|member| PointerStep::Visit(at.with(member), &rest[1..])));
        let Some(reference) = node.get("$ref").and_then(Value::as_str).filter(|_| !self.following.stops(node)) else { return };
        match referenced_place(reference, &at, self.shapes) {
            Some(target) => {
                self.pending.push(PointerStep::Followed(self.following.mark()));
                self.pending.push(PointerStep::Visit(target, rest));
                self.following.meet(node);
            }
            None => self.found = Reach::Unknown,
        }
    }

    /// The schemas of the kinds the slot `node` may hold, continued into once.
    fn beyond_slot(&mut self, node: &'s Value, kinds: &[String], module: Option<&'s str>) -> Option<Vec<Place<'s>>> {
        let kind_schemas = self.kind_schemas?;
        let schemas: Vec<Vec<Place<'s>>> = kinds.iter().map(|kind| kind_schemas(kind, module)).collect::<Option<_>>()?;
        let schemas = schemas.concat();
        (!schemas.is_empty() && self.seen.insert(node)).then_some(schemas)
    }
}

/// What the schema `node` declares for a pointer's `segment`.
fn member_named<'s>(node: &'s Value, segment: &str) -> Option<&'s Value> {
    // Node's `??`: a member holding `null` falls through as an absent one does.
    let present = |key: &str| node.get(key).filter(|value| !value.is_null());
    let additional = node.get("additionalProperties").filter(|additional| additional.is_object());
    if segment == "*" {
        return present("items").or(additional);
    }
    let properties = node.get("properties").filter(|properties| properties.is_object());
    let declared = properties.and_then(|properties| properties.get(segment)).filter(|member| !member.is_null());
    declared.or_else(|| (node.get("type").and_then(Value::as_str) == Some("array")).then(|| present("items")).flatten()).or(additional)
}

/// The deepest a repeated group is followed through a schema.
const MAX_SCHEMA_REPEAT: usize = 16;

/// The schema nodes an `in:` pointer names in a kind's schema — following references and looking
/// into union branches — or why it names none. `Ok(None)` where a reference on the way is not
/// read here.
fn rule_collection_schemas<'s>(
    schema: Place<'s>,
    pointer: &str,
    shapes: &dyn RuleShapeLookup<'s>,
) -> Result<Option<Vec<&'s Value>>, String> {
    let Some(steps) = parse_rule_pointer(pointer) else {
        return Err(format!(
            "'in' must be a JSON Pointer starting with '/', optionally with '*' and repeated groups '(…)*', got '{pointer}'."
        ));
    };
    if !schema.node.is_object() {
        return Ok(Some(Vec::new()));
    }
    let collection = CollectionWalk { pointer, shapes };
    let Some(reached) = collection.along(vec![schema], &steps)? else { return Ok(None) };
    Ok(collection.resolved(&reached).map(|resolved| resolved.into_iter().map(|place| place.node).collect()))
}

/// Follows an `in:` pointer; what it names is read as a set, so a place reached twice is one.
struct CollectionWalk<'a, 's> {
    pointer: &'a str,
    shapes: &'a dyn RuleShapeLookup<'s>,
}

impl<'s> CollectionWalk<'_, 's> {
    /// `places` with every reference they are followed and every union and `allOf` branch, each
    /// once; `None` where a reference is not read here.
    fn resolved(&self, places: &[Place<'s>]) -> Option<Vec<Place<'s>>> {
        let mut out = Vec::new();
        let mut seen: HashSet<*const Value> = HashSet::new();
        let mut pending: Vec<Place<'s>> = places.iter().rev().copied().collect();
        while let Some(current) = pending.pop() {
            count_walk_steps(1);
            if !seen.insert(current.node) {
                continue;
            }
            for key in ["allOf", "oneOf", "anyOf"] {
                let branches = current.node.get(key).and_then(Value::as_array).into_iter().flatten().rev();
                pending.extend(branches.filter(|branch| branch.is_object()).map(|branch| current.with(branch)));
            }
            if let Some(reference) = current.node.get("$ref").and_then(Value::as_str) {
                pending.push(referenced_place(reference, &current, self.shapes)?);
            }
            out.push(current);
        }
        Some(out)
    }

    /// The places `path` leads to from `from`, each once.
    fn along(&self, from: Vec<Place<'s>>, path: &[RulePointerStep]) -> Result<Option<Vec<Place<'s>>>, String> {
        let mut places = from;
        for step in path {
            let mut next: IndexMap<*const Value, Place<'s>> = IndexMap::new();
            if let RulePointerStep::Repeat(alternatives) = step {
                for place in places {
                    let Some(repeated) = self.repeated(place, alternatives)? else { return Ok(None) };
                    next.extend(repeated.into_iter().map(|place| (place.node as *const Value, place)));
                }
            } else {
                let Some(resolved) = self.resolved(&places) else { return Ok(None) };
                let children = resolved.iter().filter_map(|place| Some(place.with(child_at(place.node, step)?)));
                next.extend(children.map(|child| (child.node as *const Value, child)));
            }
            places = next.into_values().collect();
        }
        Ok(Some(places))
    }

    /// `place` and what the group `alternatives` leads to from it, repeated.
    fn repeated(&self, place: Place<'s>, alternatives: &[Vec<RulePointerStep>]) -> Result<Option<Vec<Place<'s>>>, String> {
        let mut out = vec![place];
        let mut frontier = vec![place];
        let mut reached: HashSet<*const Value> = HashSet::from([place.node as *const Value]);
        let mut depth = 0;
        while !frontier.is_empty() && depth < MAX_SCHEMA_REPEAT {
            let mut found = Vec::new();
            for alternative in alternatives {
                let Some(each) = self.along(frontier.clone(), alternative)? else { return Ok(None) };
                if depth == 0 && each.is_empty() {
                    return Err(format!(
                        "'in' repeats a group that names nothing this kind's schema declares at '{}'.",
                        self.pointer
                    ));
                }
                found.extend(each);
            }
            frontier = found.into_iter().filter(|candidate| reached.insert(candidate.node)).collect();
            out.extend(frontier.iter().copied());
            depth += 1;
        }
        Ok(Some(out))
    }
}

/// The object schema a pointer's `step` names at `node`.
fn child_at<'s>(node: &'s Value, step: &RulePointerStep) -> Option<&'s Value> {
    let mut children = match step {
        RulePointerStep::Key(key) => vec![
            node.get("properties").filter(|properties| properties.is_object()).and_then(|properties| properties.get(key)),
            (node.get("type").and_then(Value::as_str) == Some("array")).then(|| node.get("items")).flatten(),
        ],
        _ => vec![node.get("items")],
    };
    children.push(node.get("additionalProperties"));
    if matches!(step, RulePointerStep::Any) {
        children.extend(node.get("patternProperties").and_then(Value::as_object).into_iter().flat_map(|patterns| patterns.values().map(Some)));
    }
    children.into_iter().flatten().find(|child| child.is_object())
}

/// True when a schema node describes something a rule can iterate. An absent `type` passes: an
/// open schema is not evidence of a defect.
pub fn is_iterable_schema(node: &Value) -> bool {
    match node.get("type") {
        None => true,
        Some(Value::Array(types)) => types.iter().any(|t| matches!(t.as_str(), Some("array" | "object"))),
        Some(other) => matches!(other.as_str(), Some("array" | "object")),
    }
}

/// Why an `in:` pointer names no collection of a kind's schema — malformed, naming nothing, or
/// naming no array or map — or `None` when it names one or a reference on the way is not read
/// here. The one wording both rule families refuse an `in:` with.
pub fn rule_collection_problem<'s>(schema: Place<'s>, pointer: &str, shapes: &dyn RuleShapeLookup<'s>) -> Option<String> {
    let nodes = match rule_collection_schemas(schema, pointer, shapes) {
        Err(problem) => return Some(problem),
        Ok(None) => return None,
        Ok(Some(nodes)) => nodes,
    };
    if nodes.is_empty() {
        return Some(format!(
            "'in' points at '{pointer}', which this kind's schema does not declare. The pointer is the diagnostic's anchor, so it must name a field of this kind."
        ));
    }
    if !nodes.iter().any(|node| is_iterable_schema(node)) {
        return Some(format!(
            "'in' points at '{pointer}', which is not a collection. A rule iterates an array or a map; omit 'in' for a rule about the resource as a whole."
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::named_shape_reading::NamedShapes;
    use serde_json::json;

    /// A place read before is read again where a reference it stopped at is not followed now, or one
    /// it followed is; and a slot beneath one not read again is still met twice.
    #[test]
    fn a_place_is_skipped_only_where_it_answers_what_it_did() {
        let to = |definition: &str| json!({ "$ref": format!("#/$defs/{definition}") });
        let slot = json!({ "x-telo-ref": "Acme.B" });
        let cases = [
            (json!({ "A": { "$ref": "#/$defs/B", "properties": { "y": {} }, "anyOf": [{ "properties": { "x": to("B") } }] }, "B": to("A") }), "/x/y", Reach::Ok),
            (json!({ "A": to("B"), "B": { "allOf": [to("B")], "anyOf": [{ "allOf": [to("C")] }] }, "C": slot }), "/x/y", Reach::Unknown),
            (json!({ "A": { "anyOf": [{ "allOf": [slot] }, to("A")] }, "B": {} }), "/x/y", Reach::Unknown),
            (
                json!({ "A": slot, "B": {
                    "properties": { "y": { "anyOf": [slot] } },
                    "allOf": [{ "properties": { "x": { "anyOf": [to("C")] } } }, { "anyOf": [to("C")] }]
                }, "C": to("B") }),
                "/x/y/x/z",
                Reach::Absent,
            ),
        ];
        for (definitions, pointer, expected) in cases {
            let schema = json!({ "$ref": "#/$defs/A", "$defs": definitions });
            let root = Place::root_of(&schema, None);
            let kinds: &KindSchemas = &|_, _| Some(vec![root.with(&schema["$defs"]["B"])]);
            assert_eq!(rule_pointer_reaches(root, pointer, Some(kinds), &NamedShapes::of_modules(std::iter::empty())), expected, "{schema}");
        }
    }
}
