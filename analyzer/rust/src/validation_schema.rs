//! What a declaration's configuration is validated against. Mirrors
//! `../../nodejs/src/validation-schema.ts`.

use serde_json::Value;

/// A kind's author schema with `kind` and `metadata` admitted where it is closed.
pub fn validation_schema_of(author: &Value) -> Value {
    if author.get("additionalProperties") != Some(&Value::Bool(false)) {
        return author.clone();
    }
    let mut schema = author.clone();
    let mut properties = serde_json::Map::new();
    properties.insert("kind".into(), serde_json::json!({ "type": "string" }));
    properties.insert("metadata".into(), serde_json::json!({ "type": "object" }));
    if let Some(own) = author.get("properties").and_then(Value::as_object) {
        for (key, value) in own {
            properties.insert(key.clone(), value.clone());
        }
    }
    schema["properties"] = Value::Object(properties);
    schema
}
