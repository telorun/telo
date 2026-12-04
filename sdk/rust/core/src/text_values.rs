//! The values a text is formatted with, built from the sources its slot's
//! `x-telo-text-values-from` names. Twin of `sdk/nodejs/src/text-values.ts`.
//!
//! A source is a scope path (`sample/labels`), read from the bindings in scope
//! at the text, or a relative JSON pointer (`0/data`), read by the caller, which
//! holds the object the text sits in. An object contributes each of its members;
//! any other value one, named by the source's last segment. Sources merge in
//! written order, a later name replacing an earlier one. A source naming nothing
//! contributes nothing.

use serde_json::{Map, Value};

fn is_relative_pointer(source: &str) -> bool {
    let digits = source.split('/').next().unwrap_or("");
    !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'))
}

/// The values map `sources` build: each scope path read from `bindings`, each
/// relative pointer through `relative`.
pub fn text_values_from_sources(
    sources: &[&str],
    bindings: &Map<String, Value>,
    relative: impl Fn(&str) -> Option<Value>,
) -> Map<String, Value> {
    let mut values = Map::new();
    for source in sources {
        let segments: Vec<&str> = source.split('/').collect();
        let value = if is_relative_pointer(source) {
            relative(source)
        } else {
            let mut at: Option<&Map<String, Value>> = Some(bindings);
            let mut found: Option<&Value> = None;
            for segment in &segments {
                found = at.and_then(|map| map.get(*segment));
                at = found.and_then(Value::as_object);
            }
            found.cloned()
        };
        match value {
            None | Some(Value::Null) => {}
            Some(Value::Object(members)) => values.extend(members),
            Some(other) => {
                values.insert(segments[segments.len() - 1].to_owned(), other);
            }
        }
    }
    values
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bindings(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn merges_an_objects_members_and_a_scalar_named_by_its_last_segment() {
        let scope = bindings(
            json!({ "sample": { "labels": { "service": "api", "region": "eu" }, "value": 0.75 } }),
        );
        let values = text_values_from_sources(&["sample/labels", "sample/value"], &scope, |_| None);
        assert_eq!(
            Value::Object(values),
            json!({ "service": "api", "region": "eu", "value": 0.75 })
        );
    }

    #[test]
    fn a_later_source_replaces_an_earlier_name() {
        let scope = bindings(json!({ "a": { "value": 1, "kept": "x" }, "b": { "value": 2 } }));
        let values = text_values_from_sources(&["a", "b"], &scope, |_| None);
        assert_eq!(Value::Object(values), json!({ "value": 2, "kept": "x" }));
    }

    #[test]
    fn reads_a_relative_pointer_through_the_caller_and_skips_a_source_naming_nothing() {
        let scope = bindings(json!({ "sample": { "value": 0.75 } }));
        let values = text_values_from_sources(
            &["0/data", "nothing/here", "sample/value"],
            &scope,
            |pointer| (pointer == "0/data").then(|| json!({ "code": "E1" })),
        );
        assert_eq!(
            Value::Object(values),
            json!({ "code": "E1", "value": 0.75 })
        );
    }
}
