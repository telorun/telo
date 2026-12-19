//! A declaration's calls: each argument map it writes, with the target it is for. A PARTIAL
//! twin of `../../nodejs/src/derived-slots.ts`: `slotCallSites` — a reference slot's `inputs:`
//! pointer, read relative to the object enclosing the slot, at every place the kind's reach
//! (`reference_reach`) records the slot — and `stepCallSites` — a step body's `invoke` beside
//! the argument map its grammar marks `inputs`, through every nesting of the step array. A map
//! the author does not write (its property's `default:`, a holder's own arguments) is not a
//! call here, and the target's contract is `invocation_contract`'s.

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::reference_reach::{reach_of_schema, PatternSegment};
use crate::schema_walk::{gather_property_schemas, resolve_local_ref, topology_role_of, walk_step_array};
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
    for reach in reach_of_schema(schema).paths {
        let Some(pointer) = reach.inputs.as_deref().and_then(pointer_segments) else { continue };
        for (path, invoke) in concrete_sites(manifest, &reach.pattern) {
            if !invoke.is_object() {
                continue;
            }
            let mut inputs_path = enclosing(&path);
            inputs_path.extend(pointer.iter().cloned().map(PathSegment::Key));
            if let Some(values) = argument_map(navigate(manifest, &inputs_path)) {
                out.push(CallSite { inputs_path, values, invoke, reference: path });
            }
        }
    }
    out
}

/// Every argument map a step of `manifest`'s step bodies writes beside its `invoke`, its kind's
/// schema being `schema`: each top-level property holding a step body.
pub fn step_call_sites<'v>(manifest: &'v Value, schema: &Value) -> Vec<CallSite<'v>> {
    let mut out = Vec::new();
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else { return out };
    for (field, field_schema) in properties {
        let Some(invoke_field) = step_invoke_field(field_schema) else { continue };
        let Some(Value::Array(steps)) = manifest.get(field) else { continue };
        let Some(items) = field_schema.get("items") else { continue };
        let item_schema = resolve_local_ref(items, schema);
        let Some(inputs_field) = gather_property_schemas(item_schema, schema)
            .into_iter()
            .find(|(_, property)| topology_role_of(property) == Some("inputs"))
            .map(|(key, _)| key.to_string())
        else {
            continue;
        };
        let at = [PathSegment::Key(field.clone())];
        walk_step_array(steps, item_schema, schema, &at, &mut |step, path| {
            let Some(invoke) = step.get(invoke_field.as_str()).filter(|invoke| invoke.is_object()) else { return };
            if let Some(values) = argument_map(step.get(&inputs_field)) {
                let mut inputs_path = path.to_vec();
                inputs_path.push(PathSegment::Key(inputs_field.clone()));
                let mut reference = path.to_vec();
                reference.push(PathSegment::Key(invoke_field.clone()));
                out.push(CallSite { inputs_path, values, invoke, reference });
            }
        });
    }
    out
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

/// Each place of `manifest` a reach pattern names, with the value there.
fn concrete_sites<'v>(manifest: &'v Value, pattern: &[PatternSegment]) -> Vec<(Vec<PathSegment>, &'v Value)> {
    let mut sites = vec![(Vec::new(), manifest)];
    for segment in pattern {
        let mut next = Vec::new();
        for (path, value) in sites {
            if is_tagged_sentinel(value) {
                continue;
            }
            match (segment, value) {
                (PatternSegment::Key(key), Value::Object(map)) => {
                    if let Some(child) = map.get(key) {
                        next.push((extended(&path, PathSegment::Key(key.clone())), child));
                    }
                }
                (PatternSegment::Items, Value::Array(items)) => {
                    next.extend(items.iter().enumerate().map(|(index, item)| (extended(&path, PathSegment::Index(index)), item)));
                }
                (PatternSegment::MapValues, Value::Object(map)) => {
                    next.extend(map.iter().map(|(key, member)| (extended(&path, PathSegment::Key(key.clone())), member)));
                }
                _ => {}
            }
        }
        sites = next;
    }
    sites
}

fn extended(path: &[PathSegment], segment: PathSegment) -> Vec<PathSegment> {
    let mut out = path.to_vec();
    out.push(segment);
    out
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
