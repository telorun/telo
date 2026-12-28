//! A declaration's calls: each argument map it writes, with the target it is for. A PARTIAL
//! twin of `../../nodejs/src/derived-slots.ts`: `slotCallSites` — a reference slot's `inputs:`
//! pointer, read relative to the object enclosing the slot, at every place the kind's reach
//! (`reference_reach`) records the slot — and `stepCallSites` — a step body's `invoke` beside
//! the argument map its grammar marks `inputs`, through every nesting of the step array. A map
//! the author does not write (its property's `default:`, a holder's own arguments) is not a
//! call here, and the target's contract is `invocation_contract`'s. `slotInputsPath` and
//! `stepItemsOf` are also what own-value positions read (`own_value_positions`).

use std::collections::HashMap;

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;

use crate::argument_map_default::step_argument_map_of;
use crate::reach_sites::{places_of_patterns, ValuePlaces};
use crate::reference_reach::{reach_of_schema, PatternSegment};
use crate::schema_reference::PathId;
use crate::schema_walk::{resolve_local_ref, walk_step_array};
use crate::step_slot::{is_step_slot, STEP_FRAGMENT};
use crate::manifest_schemas::MANIFEST_SCHEMA_URI;
use crate::value_schema_walk::PathSegment;

/// One argument map a declaration writes and the target it is passed to.
#[derive(Debug, Clone)]
pub struct CallSite<'v> {
    /// Where the argument map is written in the declaration.
    pub inputs_path: Vec<PathSegment>,
    /// The argument map as written: an object.
    pub values: &'v Value,
    /// The target as written: a `!ref`, or an inline declaration.
    pub invoke: &'v Value,
    /// Where the target is written: the reference slot, or the step's `invoke`.
    pub reference: Vec<PathSegment>,
}

/// Every argument map `manifest` writes through a reference slot's `inputs:` pointer, its kind's
/// schema being `schema`.
pub fn slot_call_sites<'v>(manifest: &'v Value, schema: &Value) -> Vec<CallSite<'v>> {
    let mut out = Vec::new();
    let reach = reach_of_schema(schema);
    let pointers: HashMap<PathId, (usize, &str)> =
        reach.paths.iter().enumerate().filter_map(|(index, at)| Some((at.pattern, (index, at.inputs.as_deref()?)))).collect();
    if pointers.is_empty() {
        return out;
    }
    let mut places = ValuePlaces::of(manifest);
    let found = places_of_patterns(&reach.patterns, &reach.patterns.beneath(), PathId::ROOT, PathId::ROOT, &mut |at, _, segment| {
        written_places(&mut places, at, segment)
    });
    let mut slots: Vec<(usize, &str, Vec<PathId>)> =
        found.into_iter().filter_map(|(pattern, at)| pointers.get(&pattern).map(|(index, pointer)| (*index, *pointer, at))).collect();
    slots.sort_by_key(|(index, ..)| *index);
    for (_, pointer, at) in slots {
        for at in at {
            let invoke = places.value(at);
            if !invoke.is_object() {
                continue;
            }
            let path = places.path(at);
            let Some(inputs_path) = slot_inputs_path(&path, pointer) else { continue };
            if let Some(values) = argument_map(navigate(manifest, &inputs_path)) {
                out.push(CallSite { inputs_path, values, invoke, reference: path });
            }
        }
    }
    out
}

/// One step item of a step body whose item schema declares an argument map, at `path`.
pub struct StepItem<'v> {
    pub path: Vec<PathSegment>,
    pub value: &'v Map<String, Value>,
    /// The field holding its target, and the one holding its arguments.
    pub invoke_field: String,
    pub inputs_field: String,
}

/// `stepItemsOf`: every step item, at any nesting, of each step body `manifest` holds at a
/// top-level property, its kind's schema being `schema`.
pub fn step_items_of<'v>(manifest: &'v Value, schema: &Value) -> Vec<StepItem<'v>> {
    let mut out = Vec::new();
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else { return out };
    for (field, field_schema) in properties {
        let Some(invoke_field) = step_invoke_field(field_schema) else { continue };
        let Some(Value::Array(steps)) = manifest.get(field) else { continue };
        let Some(items) = field_schema.get("items") else { continue };
        let item_schema = resolve_local_ref(items, schema);
        let Some(inputs_field) = step_argument_map_of(item_schema, schema, None).map(|map| map.field) else { continue };
        walk_step_array(steps, item_schema, schema, &[PathSegment::Key(field.clone())], &mut |step, path| {
            out.push(StepItem { path: path.to_vec(), value: step, invoke_field: invoke_field.clone(), inputs_field: inputs_field.to_string() });
        });
    }
    out
}

/// Every argument map a step of `manifest`'s step bodies writes beside its `invoke`, its kind's
/// schema being `schema`.
pub fn step_call_sites<'v>(manifest: &'v Value, schema: &Value) -> Vec<CallSite<'v>> {
    let beneath = |path: &[PathSegment], key: &str| path.iter().cloned().chain([PathSegment::Key(key.to_string())]).collect();
    step_items_of(manifest, schema)
        .into_iter()
        .filter_map(|item| {
            let invoke = item.value.get(&item.invoke_field).filter(|invoke| invoke.is_object())?;
            let values = argument_map(item.value.get(&item.inputs_field))?;
            Some(CallSite {
                inputs_path: beneath(&item.path, &item.inputs_field),
                values,
                invoke,
                reference: beneath(&item.path, &item.invoke_field),
            })
        })
        .collect()
}

/// `slotInputsPath`: where the argument map a reference slot at `slot` names through its
/// `inputs:` pointer stands, relative to the object enclosing the slot; `None` for a pointer
/// naming no sibling field.
pub fn slot_inputs_path(slot: &[PathSegment], pointer: &str) -> Option<Vec<PathSegment>> {
    let pointer = pointer_segments(pointer)?;
    let mut path = enclosing(slot);
    path.extend(pointer.into_iter().map(PathSegment::Key));
    Some(path)
}

/// The field a step body's steps invoke through: the one its `x-telo-step-context` names, or
/// the shared step grammar's `invoke`; `None` for a property holding no step body.
fn step_invoke_field(field_schema: &Value) -> Option<String> {
    if let Some(invoke) = field_schema.get("x-telo-step-context").and_then(|declared| declared.get("invoke")).and_then(Value::as_str) {
        return is_step_slot(field_schema).then(|| invoke.to_string());
    }
    // The written schema names the shared step fragment by reference, where Node's reads it
    // expanded and stamped.
    let step_fragment = format!("{MANIFEST_SCHEMA_URI}#/$defs/{STEP_FRAGMENT}");
    let names_step = field_schema.get("items").and_then(|items| items.get("$ref")).and_then(Value::as_str) == Some(step_fragment.as_str());
    (names_step || is_step_slot(field_schema)).then(|| "invoke".to_string())
}

/// An argument map as written: an object, not an expression.
fn argument_map(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| value.is_object() && !is_tagged_sentinel(value))
}

/// `pointerSegments`: a pointer naming sibling fields — every segment a non-empty name that is
/// no list index.
fn pointer_segments(pointer: &str) -> Option<Vec<String>> {
    let rest = pointer.strip_prefix('/')?;
    let segments: Vec<String> = rest.split('/').map(|segment| segment.replace("~1", "/").replace("~0", "~")).collect();
    segments.iter().all(|segment| !segment.is_empty() && !segment.bytes().all(|b| b.is_ascii_digit())).then_some(segments)
}

/// The object enclosing the slot at `path`, as Node cuts the rendered path at its last `.`.
fn enclosing(path: &[PathSegment]) -> Vec<PathSegment> {
    match path.iter().rposition(|segment| matches!(segment, PathSegment::Key(_))) {
        Some(last) if last > 0 => path[..last].to_vec(),
        _ => Vec::new(),
    }
}

fn navigate<'v>(value: &'v Value, path: &[PathSegment]) -> Option<&'v Value> {
    path.iter().try_fold(value, |node, segment| match (segment, node) {
        (PathSegment::Key(key), Value::Object(map)) => map.get(key),
        (PathSegment::Index(index), Value::Array(items)) => items.get(*index),
        _ => None,
    })
}

/// The places a pattern's segment leads to from `at`, none from a value written as a tag.
fn written_places(places: &mut ValuePlaces, at: PathId, segment: &PatternSegment) -> Vec<PathId> {
    let value = places.value(at);
    if is_tagged_sentinel(value) {
        return Vec::new();
    }
    match (segment, value) {
        (PatternSegment::Key(key), Value::Object(map)) => {
            map.get(key).map(|child| places.beneath(at, PathSegment::Key(key.clone()), child)).into_iter().collect()
        }
        (PatternSegment::Items, Value::Array(items)) => {
            items.iter().enumerate().map(|(index, item)| places.beneath(at, PathSegment::Index(index), item)).collect()
        }
        (PatternSegment::MapValues, Value::Object(map)) => {
            map.iter().map(|(key, member)| places.beneath(at, PathSegment::Key(key.clone()), member)).collect()
        }
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value_schema_walk::render_value_path;
    use serde_json::json;

    fn sites(manifest: &Value, schema: &Value) -> Vec<(String, Value)> {
        slot_call_sites(manifest, schema)
            .into_iter()
            .chain(step_call_sites(manifest, schema))
            .map(|site| (render_value_path(&site.inputs_path), site.values.clone()))
            .collect()
    }

    /// A slot's map is its `inputs:` pointer read beside the slot; a step's is the field its
    /// grammar marks `inputs`, nested steps included; an unwritten or computed map is no call.
    #[test]
    fn pairs_each_written_argument_map_with_its_target() {
        let schema = json!({
            "type": "object",
            "properties": {
                "routes": { "type": "array", "items": { "type": "object", "properties": {
                    "policy": { "x-telo-ref": { "kind": "A.Policy", "inputs": "/args" } },
                    "args": { "type": "object" }
                } } },
                "steps": { "type": "array", "items": { "$ref": "telo://manifest#/$defs/Step" } }
            }
        });
        let manifest = json!({
            "routes": [
                { "policy": { "kind": "A.Policy" }, "args": { "action": "read" } },
                { "policy": { "kind": "A.Policy" } },
                { "policy": { "kind": "A.Policy" }, "args": { "__tagged": true, "engine": "cel", "source": "x" } }
            ],
            "steps": [
                { "invoke": { "kind": "A.Run" }, "inputs": { "a": 1 } },
                { "try": [{ "invoke": { "kind": "A.Run" }, "inputs": { "b": 2 } }] },
                { "invoke": { "kind": "A.Run" } }
            ]
        });
        assert_eq!(
            sites(&manifest, &schema),
            [
                ("routes[0].args".to_string(), json!({ "action": "read" })),
                ("steps[0].inputs".to_string(), json!({ "a": 1 })),
                ("steps[1].try[0].inputs".to_string(), json!({ "b": 2 })),
            ]
        );
    }
}
