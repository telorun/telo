//! Canonical JSON: a rendering under which two structurally equal values produce the same string —
//! object keys sorted. Mirrors `../../nodejs/src/canonical-json.ts`.

use serde_json::Value;

use crate::schema_error_report::json_stringify;

pub fn canonical_json(value: &Value) -> String {
    json_stringify(Some(&sorted(value)))
}

fn sorted(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(sorted).collect()),
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            Value::Object(entries.into_iter().map(|(key, value)| (key.clone(), sorted(value))).collect())
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn renders_equal_values_alike_whatever_the_order_they_are_written_in() {
        let written = json!({ "b": [{ "d": 1.0, "c": null }], "a": "\"" });
        assert_eq!(canonical_json(&written), r#"{"a":"\"","b":[{"c":null,"d":1}]}"#);
        assert_ne!(canonical_json(&written), canonical_json(&json!({ "a": "\"", "b": [{ "c": null, "d": 2 }] })));
    }
}
