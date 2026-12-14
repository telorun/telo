//! Module-scoped schema references for JSON Schema `$ref`: the whole twin of
//! `../../../nodejs/src/type-schema-ref.ts`.

use serde_json::{Map, Value};

/// The scheme authors write a named-type reference under.
pub const TELO_TYPE_SCHEME: &str = "telo://";

/// The canonical, alias-resolved id a named type schema is registered under —
/// authority-free (`telo:<module>/<type>`) so a validator resolves it natively.
pub fn canonical_type_schema_id(module: &str, type_name: &str) -> String {
    format!("telo:{module}/{type_name}")
}

/// The module and type a canonical `telo:<module>/<type>` id names; `None` for any other
/// text, the authoring authority form and fragment-bearing built-ins included.
pub fn parse_canonical_type_schema_id(reference: &str) -> Option<(&str, &str)> {
    let (module, type_name) = reference.strip_prefix("telo:")?.split_once('/')?;
    let module_ok = !module.is_empty() && !module.contains(['#', ':']);
    let type_ok = !type_name.is_empty() && !type_name.contains(['#', '/']);
    (module_ok && type_ok).then_some((module, type_name))
}

/// The authority and type an authored `telo://<authority>/<type>` reference names; `None` for
/// any other text, a fragment-bearing built-in included.
pub fn parse_telo_type_ref(reference: &str) -> Option<(&str, &str)> {
    let (authority, type_name) = reference.strip_prefix(TELO_TYPE_SCHEME)?.split_once('/')?;
    let authority_ok = !authority.is_empty() && !authority.contains('#');
    let type_ok = !type_name.is_empty() && !type_name.contains(['#', '/']);
    (authority_ok && type_ok).then_some((authority, type_name))
}


/// Top-level keywords merged structurally rather than copied wholesale.
const STRUCTURAL_KEYS: [&str; 8] = ["properties", "required", "additionalProperties", "$defs", "definitions", "allOf", "oneOf", "anyOf"];

/// An ordered list of already-resolved schemas (parents first, the own schema last) deep-merged:
/// `properties` a union, the more-derived winning on a key; `required` a union;
/// `additionalProperties` the most-derived that sets it; `$defs` / `definitions` a union of
/// namespaces; every `allOf` / `oneOf` / `anyOf` kept as a branch of the result's `allOf`; every
/// other keyword carried over, the more-derived winning; `type` `object` when unset.
pub fn merge_type_schemas(schemas: &[&Value]) -> Map<String, Value> {
    let mut out = Map::new();
    let mut properties = Map::new();
    let mut defs = Map::new();
    let mut definitions = Map::new();
    let mut required: Vec<Value> = Vec::new();
    let mut additional_properties: Option<Value> = None;
    let mut composition: Vec<Value> = Vec::new();
    for schema in schemas {
        let Value::Object(schema) = schema else { continue };
        for (key, value) in schema {
            if !STRUCTURAL_KEYS.contains(&key.as_str()) {
                out.insert(key.clone(), value.clone());
            }
        }
        if let Some(Value::Object(props)) = schema.get("properties") {
            for (key, value) in props {
                properties.insert(key.clone(), value.clone());
            }
        }
        for (key, into) in [("$defs", &mut defs), ("definitions", &mut definitions)] {
            if let Some(Value::Object(declared)) = schema.get(key) {
                for (name, value) in declared {
                    into.insert(name.clone(), value.clone());
                }
            }
        }
        if let Some(Value::Array(names)) = schema.get("required") {
            for name in names {
                if !required.contains(name) {
                    required.push(name.clone());
                }
            }
        }
        if let Some(value) = schema.get("additionalProperties") {
            additional_properties = Some(value.clone());
        }
        if let Some(Value::Array(all_of)) = schema.get("allOf") {
            composition.extend(all_of.iter().cloned());
        }
        for key in ["oneOf", "anyOf"] {
            if let Some(branches @ Value::Array(_)) = schema.get(key) {
                let mut wrapped = Map::new();
                wrapped.insert(key.to_string(), branches.clone());
                composition.push(Value::Object(wrapped));
            }
        }
    }
    if !properties.is_empty() {
        out.insert("properties".to_string(), Value::Object(properties));
    }
    for (key, declared) in [("$defs", defs), ("definitions", definitions)] {
        if !declared.is_empty() {
            out.insert(key.to_string(), Value::Object(declared));
        }
    }
    if !required.is_empty() {
        out.insert("required".to_string(), Value::Array(required));
    }
    if let Some(value) = additional_properties {
        out.insert("additionalProperties".to_string(), value);
    }
    if !composition.is_empty() {
        out.insert("allOf".to_string(), Value::Array(composition));
    }
    if !out.contains_key("type") {
        out.insert("type".to_string(), Value::String("object".to_string()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_id_round_trips_and_rejects_other_forms() {
        let id = canonical_type_schema_id("Acme", "Thing");
        assert_eq!(id, "telo:Acme/Thing");
        assert_eq!(parse_canonical_type_schema_id(&id), Some(("Acme", "Thing")));
        assert_eq!(parse_canonical_type_schema_id("telo://Acme/Thing"), None);
        assert_eq!(parse_canonical_type_schema_id("telo:Acme/Thing#/x"), None);
    }

    #[test]
    fn authored_reference_parses_only_the_authority_form() {
        assert_eq!(parse_telo_type_ref("telo://Self/Thing"), Some(("Self", "Thing")));
        assert_eq!(parse_telo_type_ref("telo://manifest#/$defs/Step"), None);
        assert_eq!(parse_telo_type_ref("telo:Acme/Thing"), None);
    }

    #[test]
    fn merge_unions_shape_and_keeps_composition() {
        let parent = json!({"properties": {"a": {"type": "string"}}, "required": ["a"], "oneOf": [{"required": ["a"]}]});
        let own = json!({"properties": {"b": {"type": "string"}}, "required": ["b", "a"], "additionalProperties": false});
        let merged = merge_type_schemas(&[&parent, &own]);
        assert_eq!(
            Value::Object(merged),
            json!({
                "type": "object",
                "properties": {"a": {"type": "string"}, "b": {"type": "string"}},
                "required": ["a", "b"],
                "additionalProperties": false,
                "allOf": [{"oneOf": [{"required": ["a"]}]}]
            })
        );
    }
}
