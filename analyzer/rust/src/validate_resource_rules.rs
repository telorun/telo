//! What a rule's pointers name in a kind's schema. A PARTIAL twin of
//! `../../nodejs/src/validate-resource-rules.ts`: whether a pointer reaches something the schema
//! declares, continuing past reference slots (`rulePointerReaches`), and which collection an
//! `in:` pointer names (`ruleCollectionSchemas`, `ruleCollectionProblem`). Resource rules
//! themselves have no reader here.
//!
//! A named shape is read through the caller's `RuleShapeLookup` (Node's `RuleShapeLookup`). A
//! reference that lookup does not read, or a local pointer through a list, decides nothing, so a
//! walk across one is `unknown` and a collection behind one is not judged: what Node would report
//! there is left to Node.

use std::collections::HashSet;

use serde_json::Value;

use crate::manifest_navigation::resolve_schema_pointer;
use crate::ref_slot::ref_slot_kinds;
use crate::resource_rule::{parse_rule_pointer, pointer_segments, RulePointerStep};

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

fn verdict(verdicts: &[Reach]) -> Reach {
    if verdicts.contains(&Reach::Ok) {
        Reach::Ok
    } else if verdicts.contains(&Reach::Unknown) {
        Reach::Unknown
    } else {
        Reach::Absent
    }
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
    let mut walk = PointerWalk { kind_schemas, shapes, seen: HashSet::new(), following: HashSet::new() };
    walk.walk(place, Some(place.node), &segments)
}

struct PointerWalk<'a, 'k, 's> {
    kind_schemas: Option<&'a KindSchemas<'k, 's>>,
    shapes: &'a dyn RuleShapeLookup<'s>,
    seen: HashSet<*const Value>,
    following: HashSet<*const Value>,
}

impl<'s> PointerWalk<'_, '_, 's> {
    fn walk(&mut self, place: Place<'s>, node: Option<&'s Value>, rest: &[String]) -> Reach {
        let Some(node) = node else { return Reach::Absent };
        if !node.is_object() {
            return if rest.is_empty() { Reach::Ok } else { Reach::Absent };
        }
        if rest.is_empty() {
            return Reach::Ok;
        }
        let at = place.with(node);
        if let Some(kinds) = ref_slot_kinds(node) {
            let Some(kind_schemas) = self.kind_schemas else { return Reach::Unknown };
            if kinds.is_empty() {
                return Reach::Unknown;
            }
            let mut schemas = Vec::new();
            for kind in &kinds {
                match kind_schemas(kind, at.module) {
                    Some(found) => schemas.extend(found),
                    None => return Reach::Unknown,
                }
            }
            if schemas.is_empty() || !self.seen.insert(node as *const Value) {
                return Reach::Unknown;
            }
            let verdicts: Vec<Reach> = schemas.into_iter().map(|schema| self.walk(schema, Some(schema.node), rest)).collect();
            return verdict(&verdicts);
        }
        let mut verdicts = Vec::new();
        if let Some(reference) = node.get("$ref").and_then(Value::as_str) {
            if self.following.insert(node as *const Value) {
                verdicts.push(match referenced_place(reference, &at, self.shapes) {
                    Some(target) => self.walk(target, Some(target.node), rest),
                    None => Reach::Unknown,
                });
                self.following.remove(&(node as *const Value));
            }
        }
        let (segment, tail) = (&rest[0], &rest[1..]);
        // Node's `??`: a member holding `null` falls through as an absent one does.
        let present = |key: &str| node.get(key).filter(|value| !value.is_null());
        let additional = node.get("additionalProperties").filter(|additional| additional.is_object());
        let next = if segment == "*" {
            present("items").or(additional)
        } else {
            node.get("properties")
                .filter(|properties| properties.is_object())
                .and_then(|properties| properties.get(segment))
                .filter(|member| !member.is_null())
                .or_else(|| (node.get("type").and_then(Value::as_str) == Some("array")).then(|| present("items")).flatten())
                .or(additional)
        };
        if next.is_some() {
            verdicts.push(self.walk(at, next, tail));
        }
        for key in ["anyOf", "oneOf", "allOf"] {
            if let Some(branches) = node.get(key).and_then(Value::as_array) {
                for branch in branches {
                    verdicts.push(self.walk(at, Some(branch), rest));
                }
            }
        }
        verdict(&verdicts)
    }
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
    let mut nodes = Vec::new();
    for place in reached {
        let Some(resolved) = collection.resolved(place) else { return Ok(None) };
        nodes.extend(resolved.into_iter().map(|place| place.node));
    }
    Ok(Some(nodes))
}

struct CollectionWalk<'a, 's> {
    pointer: &'a str,
    shapes: &'a dyn RuleShapeLookup<'s>,
}

impl<'s> CollectionWalk<'_, 's> {
    /// A place with every reference it is followed and every union and `allOf` branch, the
    /// reference's target first; `None` where a reference is not read here.
    fn resolved(&self, place: Place<'s>) -> Option<Vec<Place<'s>>> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        self.visit(place, &mut seen, &mut out)?;
        Some(out)
    }

    fn visit(&self, current: Place<'s>, seen: &mut HashSet<*const Value>, out: &mut Vec<Place<'s>>) -> Option<()> {
        if !seen.insert(current.node as *const Value) {
            return Some(());
        }
        if let Some(reference) = current.node.get("$ref").and_then(Value::as_str) {
            let target = referenced_place(reference, &current, self.shapes)?;
            self.visit(target, seen, out)?;
        }
        out.push(current);
        for key in ["anyOf", "oneOf", "allOf"] {
            if let Some(branches) = current.node.get(key).and_then(Value::as_array) {
                for branch in branches.iter().filter(|branch| branch.is_object()) {
                    self.visit(current.with(branch), seen, out)?;
                }
            }
        }
        Some(())
    }

    fn along(&self, from: Vec<Place<'s>>, path: &[RulePointerStep]) -> Result<Option<Vec<Place<'s>>>, String> {
        let mut places = from;
        for step in path {
            let mut next = Vec::new();
            for place in &places {
                if let RulePointerStep::Repeat(alternatives) = step {
                    next.push(*place);
                    let mut frontier = vec![*place];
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
                        frontier = found.into_iter().filter(|candidate| reached.insert(candidate.node as *const Value)).collect();
                        next.extend(frontier.iter().copied());
                        depth += 1;
                    }
                    continue;
                }
                let Some(resolved) = self.resolved(*place) else { return Ok(None) };
                for node in resolved {
                    let map = node.node;
                    let children: Vec<Option<&'s Value>> = match step {
                        RulePointerStep::Any => {
                            let mut children = vec![map.get("items"), map.get("additionalProperties")];
                            if let Some(patterns) = map.get("patternProperties").and_then(Value::as_object) {
                                children.extend(patterns.values().map(Some));
                            }
                            children
                        }
                        RulePointerStep::Key(key) => vec![
                            map.get("properties").filter(|properties| properties.is_object()).and_then(|properties| properties.get(key)),
                            (map.get("type").and_then(Value::as_str) == Some("array")).then(|| map.get("items")).flatten(),
                            map.get("additionalProperties"),
                        ],
                        RulePointerStep::Repeat(_) => unreachable!("a repeated group is followed above"),
                    };
                    if let Some(child) = children.into_iter().flatten().find(|child| child.is_object()) {
                        next.push(node.with(child));
                    }
                }
            }
            places = next;
        }
        Ok(Some(places))
    }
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
