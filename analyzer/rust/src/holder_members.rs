//! Whether an input contract declares a member. A PARTIAL twin of
//! `../../nodejs/src/holder-members.ts`: `contractDeclaresMember`, which a `passes` member key is
//! held to (`passes_slot`). The holder-member call-site checks have no twin here.

use std::collections::HashSet;

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::schema_pattern::schema_pattern;
use crate::schema_reference::count_walk_steps;
use crate::validate_resource_rules::{referenced_place, Place, RuleShapeLookup};

/// A kind's input contract with its `{ kind, schema }` wrapper removed; `None` for a wrapper
/// extending another shape, whose members are not all written here. Twin of
/// `unwrapInputContract`.
pub fn unwrap_input_contract(value: &Value) -> Option<&Value> {
    let Some(object) = value.as_object() else { return Some(value) };
    let wrapped = object.get("kind").is_some_and(Value::is_string)
        && object.get("schema").is_some_and(Value::is_object)
        && !object.contains_key("type")
        && !object.contains_key("properties");
    if !wrapped {
        return Some(value);
    }
    if object.contains_key("extends") {
        return None;
    }
    unwrap_input_contract(&object["schema"])
}

/// A kind's input contract as written, read as the schema it declares and the document its own
/// references resolve in: the wrapper removed, a reference (`$ref` or `!ref`) to a named shape
/// followed. `None`
/// where it is no schema read here, so nothing is decided from it. The one reader of a
/// contract's shape for `passes` and `resolveInputs` (twin of `readInputContract`).
pub fn read_input_contract<'s>(value: &'s Value, module: Option<&'s str>, shapes: &dyn RuleShapeLookup<'s>) -> Option<Place<'s>> {
    let written = unwrap_input_contract(value)?;
    if is_tagged_sentinel(written) {
        // A `!ref` to a named shape stands for the shape's schema.
        return shapes.named_place(written, module);
    }
    if !written.is_object() {
        return None;
    }
    let own = Place::root_of(written, module);
    match written.get("$ref").and_then(Value::as_str) {
        Some(reference) => referenced_place(reference, &own, shapes),
        None => Some(own),
    }
}

/// Whether the contract at `place` declares the member `name`: under `properties`, by a
/// `patternProperties` pattern, or in any `allOf` / `anyOf` / `oneOf` part, references followed.
/// `None` where a reference on the way cannot be followed, so nothing is decided.
pub fn contract_declares_member<'s>(place: Place<'s>, name: &str, shapes: &dyn RuleShapeLookup<'s>) -> Option<bool> {
    let mut seen: HashSet<*const Value> = HashSet::new();
    let mut unread = false;
    let mut pending = vec![place];
    while let Some(part) = pending.pop() {
        let Some(at) = end_of_references(part, shapes, &mut seen, &mut unread) else { continue };
        let node = at.node;
        if !seen.insert(node) {
            continue;
        }
        if node.get("properties").and_then(|properties| properties.get(name)).is_some_and(Value::is_object) {
            return Some(true);
        }
        if let Some(patterns) = node.get("patternProperties").and_then(Value::as_object) {
            // An unreadable pattern is the schema's own defect, reported by its validation; here it
            // matches nothing.
            if patterns.keys().any(|pattern| schema_pattern(pattern, "u").is_ok_and(|compiled| compiled.is_match(name))) {
                return Some(true);
            }
        }
        for key in ["allOf", "anyOf", "oneOf"] {
            let parts = node.get(key).and_then(Value::as_array).into_iter().flatten();
            pending.extend(parts.filter(|part| part.is_object()).map(|part| at.with(part)));
        }
    }
    (!unread).then_some(false)
}

/// The node the references from `place` end at; none where they lead to one of `seen` followed
/// before, close on themselves or name nothing this analysis reads, the last two `unread`.
fn end_of_references<'s>(place: Place<'s>, shapes: &dyn RuleShapeLookup<'s>, seen: &mut HashSet<*const Value>, unread: &mut bool) -> Option<Place<'s>> {
    let mut followed: HashSet<*const Value> = HashSet::new();
    let mut at = place;
    let end = loop {
        count_walk_steps(1);
        let Some(reference) = at.node.get("$ref").and_then(Value::as_str) else { break Some(at) };
        let closes = !followed.insert(at.node);
        if !closes && seen.contains(&(at.node as *const Value)) {
            break None;
        }
        match Some(reference).filter(|_| !closes).and_then(|reference| referenced_place(reference, &at, shapes)) {
            Some(next) => at = next,
            None => {
                *unread = true;
                break None;
            }
        }
    };
    seen.extend(followed);
    end
}
