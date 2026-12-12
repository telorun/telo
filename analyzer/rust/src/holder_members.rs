//! Whether an input contract declares a member. A PARTIAL twin of
//! `../../nodejs/src/holder-members.ts`: `contractDeclaresMember`, which a `passes` member key is
//! held to (`passes_slot`). The holder-member call-site checks have no twin here.

use std::collections::HashSet;

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::named_shape_reading::NamedShapes;
use crate::schema_pattern::schema_pattern;
use crate::validate_resource_rules::{referenced_place, Place};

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
pub fn read_input_contract<'s>(value: &'s Value, module: Option<&'s str>, shapes: &NamedShapes<'s>) -> Option<Place<'s>> {
    let written = unwrap_input_contract(value)?;
    if is_tagged_sentinel(written) {
        // A `!ref` to a named shape stands for the shape's schema.
        return shapes.named(written, module).map(|schema| Place::root_of(schema, module));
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

/// `place` with every `$ref` it is followed; a cycle, or a reference this analysis does not
/// read, stops where it is met.
fn followed<'s>(place: Place<'s>, shapes: &NamedShapes<'s>) -> Place<'s> {
    let mut seen = HashSet::new();
    let mut at = place;
    while let Some(reference) = at.node.get("$ref").and_then(Value::as_str) {
        if !seen.insert(at.node as *const Value) {
            break;
        }
        match referenced_place(reference, &at, shapes) {
            Some(next) => at = next,
            None => break,
        }
    }
    at
}

/// Whether the contract at `place` declares the member `name`: under `properties`, by a
/// `patternProperties` pattern, or in any `allOf` / `anyOf` / `oneOf` part, references followed.
/// `None` where a reference on the way cannot be followed, so nothing is decided.
pub fn contract_declares_member<'s>(place: Place<'s>, name: &str, shapes: &NamedShapes<'s>) -> Option<bool> {
    declares(place, name, shapes, &mut HashSet::new())
}

fn declares<'s>(place: Place<'s>, name: &str, shapes: &NamedShapes<'s>, seen: &mut HashSet<*const Value>) -> Option<bool> {
    let at = followed(place, shapes);
    let node = at.node;
    if node.get("$ref").and_then(Value::as_str).is_some() {
        return None;
    }
    if !seen.insert(node as *const Value) {
        return Some(false);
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
    let mut unread = false;
    for key in ["allOf", "anyOf", "oneOf"] {
        let Some(parts) = node.get(key).and_then(Value::as_array) else { continue };
        for part in parts.iter().filter(|part| part.is_object()) {
            match declares(at.with(part), name, shapes, seen) {
                Some(true) => return Some(true),
                None => unread = true,
                Some(false) => {}
            }
        }
    }
    if unread {
        None
    } else {
        Some(false)
    }
}
