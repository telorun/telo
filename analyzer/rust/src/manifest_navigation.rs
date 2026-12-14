//! Navigating a schema by JSON Pointer, and the property schemas of a variant-bearing object
//! schema. A PARTIAL twin of `../../nodejs/src/manifest-navigation.ts`: `resolveSchemaPointer` and
//! `propertySchemas`; the manifest-side navigation has no reader here.

use serde_json::Value;

/// The node a local `#/…` reference names inside `root`, or `None` when the
/// reference is not local or names nothing.
pub fn resolve_schema_pointer<'a>(root: &'a Value, reference: &str) -> Option<&'a Value> {
    let pointer = reference.strip_prefix('#')?;
    let mut node = root;
    for segment in pointer.split('/') {
        if segment.is_empty() {
            continue;
        }
        let key = segment.replace("~1", "/").replace("~0", "~");
        node = match node {
            Value::Object(map) => map.get(&key)?,
            Value::Array(items) => items.get(key.parse::<usize>().ok().filter(|index| index.to_string() == key)?)?,
            _ => return None,
        };
    }
    Some(node)
}

/// Property schemas of a possibly variant-bearing object schema — `properties` plus every
/// `oneOf` / `anyOf` / `allOf` branch's, in that order.
pub fn property_schemas<'v>(schema: &'v Value) -> Vec<(String, &'v Value)> {
    let mut out = Vec::new();
    let mut add = |properties: Option<&'v Value>| match properties {
        Some(Value::Object(properties)) => out.extend(properties.iter().map(|(key, value)| (key.clone(), value))),
        Some(Value::Array(items)) => out.extend(items.iter().enumerate().map(|(i, item)| (i.to_string(), item))),
        _ => {}
    };
    add(schema.get("properties"));
    for key in ["oneOf", "anyOf", "allOf"] {
        for variant in schema.get(key).and_then(Value::as_array).into_iter().flatten() {
            add(variant.get("properties"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn follows_a_local_pointer_unescaping_each_segment() {
        let root = json!({ "$defs": { "a/b": { "type": "string" } } });
        assert_eq!(resolve_schema_pointer(&root, "#/$defs/a~1b"), Some(&json!({ "type": "string" })));
        assert_eq!(resolve_schema_pointer(&root, "#"), Some(&root));
        assert_eq!(resolve_schema_pointer(&root, "#/$defs/none"), None);
        assert_eq!(resolve_schema_pointer(&root, "telo://x"), None);
    }

    #[test]
    fn follows_a_canonical_index_into_a_list() {
        let root = json!({ "anyOf": [{ "type": "string" }, { "type": "number" }] });
        assert_eq!(resolve_schema_pointer(&root, "#/anyOf/1"), Some(&json!({ "type": "number" })));
        assert_eq!(resolve_schema_pointer(&root, "#/anyOf/01"), None);
        assert_eq!(resolve_schema_pointer(&root, "#/anyOf/2"), None);
    }
}
