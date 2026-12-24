//! The walk over a value's text leaves, each paired with the schema node it sits
//! at, and a value readied for validation. Mirrors `mapTextLeaves` and
//! `substituteDecodedCelFields` in `../../nodejs/src/plain-literal-decoding.ts`.
//! The walk is read-only — its one use is a question about each leaf (is this host
//! path absolute? does it name what its slot says?) — and stops where Node's does,
//! at a reference slot and at a tagged sentinel, choosing the same union branch and reading
//! each node as the conjunction it is, its `allOf` members beside its own keywords.

use serde_json::Value;
use telo_templating::is_tagged_sentinel;
use telorun_cel_value::CelValue;

use crate::schema_compat::{substitute_cel_fields, ExternalSchemaResolver};
use crate::stand_in_findings::StandIns;
use crate::value_type_defaults::{decode_plain_literal_in, expand_for, item_parts, member_parts, slot_of, Part};

/// `substituteDecodedCelFields`: `value` as the kernel reads it at a site it decodes — its
/// plain-encoded literals decoded, then each tag stood in for by a value of the type it will be —
/// read against `schema`, whose own references resolve in `root` (itself when none is given),
/// with the stand-ins by JSON Pointer.
pub fn substitute_decoded_cel_fields<'s: 'a, 'a>(
    value: &Value,
    schema: &'a Value,
    root: Option<&'a Value>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> (CelValue, StandIns) {
    let mut stand_ins = StandIns::new();
    let decoded = decode_plain_literal_in(value, schema, root.unwrap_or(schema), external);
    let substituted = substitute_cel_fields(&decoded, schema, root, external, &mut stand_ins);
    (substituted, stand_ins)
}

/// Call `leaf` with every string under `value`, the schema node it sits at and
/// its JSON Pointer from `value`'s root, stopping at the first error.
pub fn walk_text_leaves<'s, E>(
    value: &Value,
    schema: &'s Value,
    leaf: &mut dyn FnMut(&Value, &str, &str) -> Result<(), E>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> Result<(), E> {
    walk(value, &[Part::of(schema, schema)], "", &mut |slot, text, pointer, _| leaf(slot, text, pointer), external)
}

/// [`walk_text_leaves`] over a value of a node of `root`, `leaf` told the document each slot's
/// references resolve against too.
pub(crate) fn walk_text_leaves_in<'s, E>(
    value: &Value,
    schema: &Value,
    root: &Value,
    leaf: &mut TextLeaf<'_, E>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> Result<(), E> {
    walk(value, &[Part::of(schema, root)], "", leaf, external)
}

/// Told a text, the schema node it sits at, its JSON Pointer and the node's document.
pub(crate) type TextLeaf<'f, E> = dyn FnMut(&Value, &str, &str, &Value) -> Result<(), E> + 'f;

fn walk<E>(node: &Value, raw: &[Part<'_>], pointer: &str, leaf: &mut TextLeaf<'_, E>, external: Option<&ExternalSchemaResolver<'_>>) -> Result<(), E> {
    if !matches!(node, Value::String(_) | Value::Array(_) | Value::Object(_)) {
        return Ok(());
    }
    let parts: Vec<Part<'_>> = raw.iter().flat_map(|part| expand_for(node, part, external)).collect();
    if let Value::String(text) = node {
        let slot = slot_of(&parts);
        return leaf(&slot.schema, text, pointer, slot.root);
    }
    if parts.iter().any(|part| part.schema.get("x-telo-ref").is_some()) || is_tagged_sentinel(node) {
        return Ok(());
    }
    match node {
        Value::Array(items) => {
            let each = item_parts(&parts);
            items.iter().enumerate().try_for_each(|(i, child)| walk(child, &each, &format!("{pointer}/{i}"), leaf, external))
        }
        Value::Object(entries) => entries.iter().try_for_each(|(key, child)| {
            let children = member_parts(&parts, key);
            if children.is_empty() {
                return Ok(());
            }
            walk(child, &children, &format!("{pointer}/{}", key.replace('~', "~0").replace('/', "~1")), leaf, external)
        }),
        _ => Ok(()),
    }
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

    /// What `substituteDecodedCelFields` answers: a literal at an instance slot decoded, one its
    /// encoding does not read left as written, an expression a value of the slot's type.
    #[test]
    fn decodes_a_literal_before_its_expressions_are_stood_in_for() {
        use telorun_cel_value::CelDuration;
        let slot = json!({ "x-telo-type": "Telo.Duration" });
        let schema = json!({ "properties": { "at": slot, "bad": slot, "after": slot } });
        let written = json!({ "at": "2s", "bad": "nope", "after": telo_templating::make_tagged_sentinel("cel", "x") });
        let (value, stand_ins) = substitute_decoded_cel_fields(&written, &schema, None, None);
        let CelValue::Record(value) = value else { panic!("a record") };
        let seconds = |seconds: i128| CelValue::Duration(CelDuration::from_total_nanos(seconds * 1_000_000_000).unwrap());
        assert!(value.get("at") == Some(&seconds(2)) && value.get("after") == Some(&seconds(0)));
        assert!(value.get("bad") == Some(&CelValue::String("nope".into())));
        assert_eq!(stand_ins.keys().collect::<Vec<_>>(), ["/after"]);
    }
}
