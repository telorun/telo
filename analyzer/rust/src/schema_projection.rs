//! The schema-projection annotations' reader. A PARTIAL twin of
//! `../../nodejs/src/schema-projection.ts`: the annotation as written (`rawSchemaProjection`), the
//! definition declaring a kind's projection along `extends` (`kindProjectionDeclarer`), which the
//! effective kind folds, and whether a schema holds a node `resolveSchemaProjections` rewrites
//! ([`holds_projected_node`]). Reading a projection, its schema map, its derivation and projecting
//! entries are owed to 3d-17.

use serde_json::Value;
use telorun_sdk_core::value_type::{value_types, written_argument, X_TELO_TYPE};

use crate::extends_resolution::DefResolver;
use crate::kind_declaration::Definition;

const PROJECTION: &str = "x-telo-schema-projection";
const PROJECTION_FROM: &str = "x-telo-schema-projection-from";

/// The annotation as written, from the document — which wins — or, misplaced, its `schema:`.
pub fn raw_schema_projection(definition: &Value) -> Option<&Value> {
    let document = definition.as_object()?;
    if let Some(own) = document.get(PROJECTION) {
        return Some(own);
    }
    document.get("schema").and_then(Value::as_object).and_then(|schema| schema.get(PROJECTION))
}

/// The definition declaring a kind's projection — `x-telo-schema-projection` (on the document or
/// in its `schema:`) or `x-telo-schema-projection-from` on the document — nearest along merge-form
/// `extends`; a `base:` child's surface is its own, so the walk stops there. `document_of` reads
/// each definition as the registry holds it.
pub fn kind_projection_declarer<'r, 'd>(
    definition: &'r Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    document_of: &dyn Fn(&Definition<'d>) -> Value,
) -> Option<&'r Definition<'d>> {
    let mut seen = std::collections::HashSet::new();
    let mut at = Some(definition);
    while let Some(current) = at {
        if !seen.insert(current.key()) {
            return None;
        }
        // A synthesized kind's definition carries neither annotation.
        if current.synthesized().is_none() {
            let document = document_of(current);
            if document.get(PROJECTION_FROM).is_some() || raw_schema_projection(&document).is_some() {
                return Some(current);
            }
            if document.get("base").is_some_and(|base| !base.is_null()) {
                return None;
            }
        }
        at = resolve(current.extends()?);
    }
    None
}

/// Whether `raw` reads as a derivation: a pointer, or `{ from, pick?, omit? }`. Anything else — a
/// property of that name a schema declares, a malformed annotation — rewrites nothing.
fn is_projection_derivation(raw: &Value) -> bool {
    let Some(map) = raw.as_object() else { return raw.is_string() };
    map.keys().all(|key| ["from", "pick", "omit"].contains(&key.as_str()))
        && map.get("from").is_some_and(Value::is_string)
        && map.get("pick").is_none_or(Value::is_string)
        && map.get("omit").is_none_or(|omit| omit.as_array().is_some_and(|omit| omit.iter().all(Value::is_string)))
}

/// Whether `schema` holds an `x-telo-schema-projection-from` where `resolveSchemaProjections`
/// rewrites one: at any node as written, `$defs` included, and in the schema-valued arguments of an
/// `x-telo-type` — never beneath another `x-telo-*` annotation, nor in a document a `$ref` names.
pub fn holds_projected_node(schema: &Value) -> bool {
    match schema {
        Value::Array(items) => items.iter().any(holds_projected_node),
        Value::Object(map) => {
            map.get(PROJECTION_FROM).is_some_and(is_projection_derivation)
                || map.iter().any(|(key, value)| match key.as_str() {
                    X_TELO_TYPE => projected_type_argument(value),
                    key => !key.starts_with("x-telo-") && holds_projected_node(value),
                })
        }
        _ => false,
    }
}

fn projected_type_argument(annotation: &Value) -> bool {
    let Some(annotation) = annotation.as_object() else { return false };
    let Some(entry) = annotation.get("name").and_then(Value::as_str).and_then(|name| value_types().get(name)) else { return false };
    annotation.iter().any(|(key, value)| {
        entry.parameters.iter().any(|parameter| parameter.name == *key) && !written_argument(entry, key) && holds_projected_node(value)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_a_projected_node_where_the_resolver_rewrites_one() {
        let projected = json!({ "type": "object", "x-telo-schema-projection-from": "/source" });
        for schema in [
            json!({ "properties": { "row": projected } }),
            json!({ "$defs": { "Row": projected } }),
            json!({ "properties": { "rows": { "x-telo-type": { "name": "Telo.Stream", "of": projected } } } }),
        ] {
            assert!(holds_projected_node(&schema), "{schema}");
        }
        for schema in [
            json!({ "properties": { "row": { "$ref": "telo:Acme/Row" } } }),
            json!({ "properties": { "row": { "x-telo-context": projected } } }),
            json!({ "properties": { "row": { "x-telo-value-schema-from": "/type" } } }),
            json!({ "properties": { "x-telo-schema-projection-from": { "type": "string" } } }),
        ] {
            assert!(!holds_projected_node(&schema), "{schema}");
        }
    }
}
