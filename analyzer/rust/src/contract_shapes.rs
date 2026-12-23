//! Where a named SHAPE can be referenced from a declaration's contract or signature — the fields a
//! `!ref <Shape>` there resolves through, and the walk that finds each one. Mirrors
//! `../../nodejs/src/contract-shapes.ts`.

use serde_json::Value;
use telo_templating::{is_tagged_sentinel, ref_sentinel_source};
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::cel_environment_document::CEL_ENVIRONMENT_KIND;
use crate::kind_declaration::{ABSTRACT_KIND, DEFINITION_KIND};

/// A kind document's contract and signature — each holds a shape at its root or at any depth.
pub const KIND_SHAPE_FIELDS: [&str; 4] = ["inputType", "outputType", "params", "returns"];

/// An instance's signature. Its `inputType` / `outputType` are declared reference slots, resolved
/// and reported with every other slot.
pub const INSTANCE_SHAPE_FIELDS: [&str; 2] = ["params", "returns"];

fn declares_a_kind(manifest: &Value) -> bool {
    matches!(manifest.get("kind").and_then(Value::as_str), Some(DEFINITION_KIND | ABSTRACT_KIND))
}

/// The fields of `manifest` whose shape references travel with it across an import boundary — an
/// instance's contract as well as its signature, and its `schema`, since an exported named shape
/// is one a consumer's schemas reference whole.
pub fn forwarded_shape_fields_of(manifest: &Value) -> Vec<&'static str> {
    if manifest.get("kind").and_then(Value::as_str) == Some(CEL_ENVIRONMENT_KIND) {
        return vec!["context"];
    }
    if declares_a_kind(manifest) {
        KIND_SHAPE_FIELDS.to_vec()
    } else {
        INSTANCE_SHAPE_FIELDS.iter().copied().chain(["inputType", "outputType", "schema"]).collect()
    }
}

/// The fields of `manifest` a shape reference may sit in.
pub fn shape_fields_of(manifest: &Value) -> &'static [&'static str] {
    if declares_a_kind(manifest) {
        &KIND_SHAPE_FIELDS
    } else {
        &INSTANCE_SHAPE_FIELDS
    }
}

/// One `!ref` sentinel and its dotted path.
#[derive(Debug, Clone, PartialEq)]
pub struct RefSentinelAt<'v> {
    pub sentinel: &'v Value,
    pub path: String,
}

/// Every `!ref` sentinel under `value`, with its dotted path relative to it. Other tagged values
/// are opaque and not descended into.
pub fn ref_sentinels_in<'v>(value: &'v Value, path: &str) -> Vec<RefSentinelAt<'v>> {
    let mut out = Vec::new();
    walk(value, path.to_string(), &mut out);
    out
}

fn walk<'v>(node: &'v Value, at: String, out: &mut Vec<RefSentinelAt<'v>>) {
    if ref_sentinel_source(node).is_some() {
        out.push(RefSentinelAt { sentinel: node, path: at });
        return;
    }
    if is_tagged_sentinel(node) {
        return;
    }
    match node {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                walk(item, format!("{at}[{index}]"), out);
            }
        }
        Value::Object(map) => {
            for (key, child) in map {
                walk(child, append_concrete_key(&at, key), out);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use telo_templating::make_tagged_sentinel;

    #[test]
    fn names_the_shape_fields_of_a_kind_an_instance_and_an_environment() {
        let definition = json!({ "kind": "Telo.Definition" });
        let instance = json!({ "kind": "Acme.Thing" });
        let environment = json!({ "kind": "Telo.CelEnvironment" });
        assert_eq!(forwarded_shape_fields_of(&definition), KIND_SHAPE_FIELDS);
        assert_eq!(forwarded_shape_fields_of(&instance), ["params", "returns", "inputType", "outputType", "schema"]);
        assert_eq!(forwarded_shape_fields_of(&environment), ["context"]);
        assert_eq!(shape_fields_of(&json!({ "kind": "Telo.Abstract" })), KIND_SHAPE_FIELDS);
        assert_eq!(shape_fields_of(&instance), INSTANCE_SHAPE_FIELDS);
    }

    #[test]
    fn finds_every_ref_sentinel_and_stops_at_other_tagged_values() {
        let shape = make_tagged_sentinel("ref", "Money");
        let value = json!({
            "items": [{ "schema": shape.clone() }],
            "a.b": shape.clone(),
            "opaque": make_tagged_sentinel("cel", "x"),
        });
        let found: Vec<String> = ref_sentinels_in(&value, "params").into_iter().map(|at| at.path).collect();
        assert_eq!(found, ["params.items[0].schema", "params[\"a.b\"]"]);
    }
}
