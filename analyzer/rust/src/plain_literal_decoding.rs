//! The walk over a value's text leaves, each paired with the schema node it sits
//! at, and a value readied for validation. Mirrors `mapTextLeaves` and
//! `substituteDecodedCelFields` in `../../nodejs/src/plain-literal-decoding.ts`.
//! The walk is read-only — its one use is a question about each leaf (is this host
//! path absolute? does it name what its slot says?) — and stops where Node's does,
//! at a reference slot and at a tagged sentinel, choosing the same union branch.
//!
//! [`substitute_decoded_cel_fields`] stands every tag in for `null`, classed
//! computed whatever its engine produces: Node's typed placeholders, which keep a
//! produced stand-in's type finding and resolve a `!ref`, are not ported, so a
//! finding only such a placeholder keeps goes unreported here rather than reported
//! wrongly.

use serde_json::Value;
use telo_templating::{is_tagged_sentinel, tagged_sentinel_parts};
use telorun_cel_value::CelValue;

use crate::schema_compat::{collect_properties, resolve_ref_in, select_union_branch, ExternalSchemaResolver};
use crate::stand_in_findings::{read_stand_in, StandIn, StandInClass, StandInReading, StandIns};
use crate::value_type_defaults::decode_plain_literal_with;

/// `substituteDecodedCelFields`: `value` with each tag stood in for and every literal at an
/// instance slot decoded, read against `schema` (`external` resolving a reference out of
/// it), and the stand-ins by JSON Pointer.
pub fn substitute_decoded_cel_fields(value: &Value, schema: &Value, external: &ExternalSchemaResolver<'_>) -> (CelValue, StandIns) {
    let mut stand_ins = StandIns::new();
    let substituted = substituted(value, "", &mut stand_ins);
    (decode_plain_literal_with(&substituted, schema, external), stand_ins)
}

fn substituted(value: &Value, pointer: &str, stand_ins: &mut StandIns) -> Value {
    if tagged_sentinel_parts(value).is_some() {
        let identity = match read_stand_in(value) {
            Ok(Some(StandInReading::Value(resolved))) => return resolved,
            Ok(Some(StandInReading::StandIn { stand_in, .. })) => stand_in.identity,
            // A `!ref`, or a tag whose engine refuses its text, which is reported where it
            // is compiled.
            Ok(None) | Err(_) => None,
        };
        stand_ins.insert(pointer.to_string(), StandIn { class: StandInClass::Computed, identity });
        return Value::Null;
    }
    match value {
        Value::Array(items) => Value::Array(items.iter().enumerate().map(|(i, item)| substituted(item, &format!("{pointer}/{i}"), stand_ins)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), substituted(item, &format!("{pointer}/{}", key.replace('~', "~0").replace('/', "~1")), stand_ins)))
                .collect(),
        ),
        other => other.clone(),
    }
}

const NOTHING: Value = Value::Null;

/// Call `leaf` with every string under `value`, the schema node it sits at and
/// its JSON Pointer from `value`'s root, stopping at the first error.
pub fn walk_text_leaves<'s, E>(
    value: &Value,
    schema: &'s Value,
    leaf: &mut dyn FnMut(&Value, &str, &str) -> Result<(), E>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> Result<(), E> {
    walk(value, schema, schema, "", leaf, external)
}

fn walk<'s: 'a, 'a, E>(
    node: &Value,
    raw: &'a Value,
    root: &'a Value,
    pointer: &str,
    leaf: &mut dyn FnMut(&Value, &str, &str) -> Result<(), E>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> Result<(), E> {
    let (entered, entered_root) = resolve_ref_in(raw, root, external);
    let selected = select_union_branch(entered, node, entered_root, external);
    let (here, root) = resolve_ref_in(&selected, entered_root, external);

    if let Value::String(text) = node {
        return leaf(here, text, pointer);
    }
    if !node.is_array() && !node.is_object() {
        return Ok(());
    }
    if here.get("x-telo-ref").is_some() || is_tagged_sentinel(node) {
        return Ok(());
    }
    if let Value::Array(items) = node {
        let (item, item_root) = resolve_ref_in(here.get("items").unwrap_or(&NOTHING), root, external);
        for (i, child) in items.iter().enumerate() {
            walk(child, item, item_root, &format!("{pointer}/{i}"), leaf, external)?;
        }
        return Ok(());
    }
    let Value::Object(entries) = node else {
        return Ok(());
    };
    let properties = collect_properties(here);
    let additional = here.get("additionalProperties").filter(|a| a.is_object());
    for (key, child) in entries {
        let Some(child_schema) = properties.get(key).or(additional) else {
            continue;
        };
        let escaped = key.replace('~', "~0").replace('/', "~1");
        walk(child, child_schema, root, &format!("{pointer}/{escaped}"), leaf, external)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn leaves(value: &Value, schema: &Value) -> Vec<(String, String, Value)> {
        let mut out = Vec::new();
        walk_text_leaves::<()>(
            value,
            schema,
            &mut |slot, text, pointer| {
                out.push((pointer.to_string(), text.to_string(), slot.clone()));
                Ok(())
            },
            None,
        )
        .unwrap();
        out
    }

    #[test]
    fn pairs_each_leaf_with_its_slot_through_references_and_arrays() {
        let schema = json!({
            "type": "object",
            "$defs": { "P": { "type": "string", "x-telo-type": "Telo.HostPath" } },
            "properties": {
                "roots": { "type": "array", "items": { "$ref": "#/$defs/P" } },
                "a/b": { "type": "string" }
            }
        });
        let found = leaves(&json!({ "roots": ["/x"], "a/b": "t" }), &schema);
        assert_eq!(
            found,
            // In written order, as the Node half walks it.
            vec![
                ("/roots/0".into(), "/x".into(), json!({ "type": "string", "x-telo-type": "Telo.HostPath" })),
                ("/a~1b".into(), "t".into(), json!({ "type": "string" })),
            ]
        );
    }

    #[test]
    fn stops_at_a_reference_slot_and_a_tagged_sentinel() {
        let schema = json!({
            "type": "object",
            "properties": {
                "target": { "type": "object", "x-telo-ref": "Self.X" },
                "file": { "type": "string" }
            }
        });
        let value = json!({
            "target": { "name": "x" },
            "file": { "__tagged": true, "engine": "module-path", "source": "./a" }
        });
        assert!(leaves(&value, &schema).is_empty());
    }

    #[test]
    fn reads_an_undeclared_key_by_additional_properties_only() {
        let schema = json!({ "type": "object", "additionalProperties": { "type": "string", "title": "any" } });
        let found = leaves(&json!({ "k": "v" }), &schema);
        assert_eq!(found[0].2, json!({ "type": "string", "title": "any" }));
        assert!(leaves(&json!({ "k": "v" }), &json!({ "type": "object" })).is_empty());
    }
}
