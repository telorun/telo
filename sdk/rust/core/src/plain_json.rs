//! The plain JSON form of a schema — the schema half of `sdk/nodejs/src/plain-json.ts`
//! (`plainSchemaNode`, `plainSchemaOf`, `plainSchemaOfValue`). The writer half has no
//! twin here: in Rust the instance types' serde impls write the plain form.
//!
//! One definition, read from the value-type entries: a non-live instance is its entry's
//! `plainSchema`, keeping the node's other keywords; a `json` type is its `base` (the
//! written `type` kept where there is one), with `format: uint64` where its values are CEL
//! uints; a live type is left as written. `x-telo-type` and its arguments are dropped.
//! Held to the Node twin by `sdk/value-types/plain-schemas/vectors.json`.

use telorun_cel_value::{CelList, CelRecord, CelValue};

use crate::cel_host_value::host_value_of;
use crate::value_type::{value_types, Representation, ValueType, X_TELO_TYPE};

const SCHEMA_MAPS: &[&str] = &[
    "properties",
    "patternProperties",
    "$defs",
    "definitions",
    "dependentSchemas",
];
const SCHEMA_LISTS: &[&str] = &["anyOf", "oneOf", "allOf", "prefixItems"];
const SCHEMA_NODES: &[&str] = &[
    "items",
    "additionalProperties",
    "additionalItems",
    "contains",
    "not",
    "if",
    "then",
    "else",
    "propertyNames",
    "unevaluatedProperties",
    "unevaluatedItems",
];

/// The plain JSON form of a schema held as a CEL value, at every depth — what the
/// catalog's `plainSchema(map)` answers. The argument crosses the host seam first, so a
/// string-keyed map is read as the record it is; anything that is not a record is left
/// as it is.
pub fn plain_schema_of(schema: &CelValue) -> CelValue {
    lower(&host_value_of(schema))
}

fn lower(value: &CelValue) -> CelValue {
    let CelValue::Record(node) = value else {
        return value.clone();
    };
    let mut out = match declared_entry(node) {
        Some(entry) => lowered_node(node, entry),
        None => node.clone(),
    };
    for key in SCHEMA_NODES {
        let next = match out.get(key) {
            Some(CelValue::List(items)) if *key == "items" => {
                Some(CelValue::List(lower_list(items)))
            }
            Some(CelValue::List(_)) | None => None,
            Some(held) => Some(lower(held)),
        };
        if let Some(next) = next {
            out.insert(*key, next);
        }
    }
    for key in SCHEMA_LISTS {
        if let Some(CelValue::List(items)) = out.get(key) {
            let next = CelValue::List(lower_list(items));
            out.insert(*key, next);
        }
    }
    for key in SCHEMA_MAPS {
        if let Some(CelValue::Record(map)) = out.get(key) {
            let next: CelRecord = map
                .iter()
                .map(|(name, held)| (name.to_owned(), lower(held)))
                .collect();
            out.insert(*key, CelValue::Record(next));
        }
    }
    CelValue::Record(out)
}

fn lower_list(items: &CelList) -> CelList {
    items.iter().map(lower).collect::<Vec<_>>().into()
}

/// The non-live entry a node declares, or `None`.
fn declared_entry(node: &CelRecord) -> Option<&'static ValueType> {
    let name = match node.get(X_TELO_TYPE)? {
        CelValue::String(name) => name.clone(),
        CelValue::Record(slot) => match slot.get("name")? {
            CelValue::String(name) => name.clone(),
            _ => return None,
        },
        _ => return None,
    };
    value_types().get(&*name).filter(|entry| !entry.live)
}

/// The node standing for a value of `entry`, its own keywords kept and `x-telo-type` dropped.
fn lowered_node(node: &CelRecord, entry: &ValueType) -> CelRecord {
    let mut out: CelRecord = node
        .iter()
        .filter(|(key, _)| *key != X_TELO_TYPE)
        .map(|(key, held)| (key.to_owned(), held.clone()))
        .collect();
    match entry.representation {
        Representation::Instance => {
            for (key, held) in entry.plain_schema.iter().flatten() {
                out.insert(key.clone(), cel_of_json(held));
            }
        }
        Representation::Json => {
            if !out.contains_key("type") {
                out.insert(
                    "type",
                    CelValue::String(entry.base.as_deref().unwrap_or_default().into()),
                );
            }
            if entry.cel_type.as_deref() == Some("uint") {
                out.insert("format", CelValue::String("uint64".into()));
            }
        }
    }
    out
}

/// A JSON value from an entry as the CEL value a host hands over: an integral number an
/// int, any other a double, an object a record.
fn cel_of_json(value: &serde_json::Value) -> CelValue {
    match value {
        serde_json::Value::Null => CelValue::Null,
        serde_json::Value::Bool(held) => CelValue::Bool(*held),
        serde_json::Value::Number(number) => match number.as_i64() {
            Some(int) => CelValue::Int(int),
            None => CelValue::Double(number.as_f64().unwrap_or(f64::NAN)),
        },
        serde_json::Value::String(text) => CelValue::String(text.as_str().into()),
        serde_json::Value::Array(items) => {
            CelValue::List(items.iter().map(cel_of_json).collect::<Vec<_>>().into())
        }
        serde_json::Value::Object(map) => CelValue::Record(
            map.iter()
                .map(|(key, held)| (key.clone(), cel_of_json(held)))
                .collect(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plain_encoding::reads_text;

    const VECTORS: &str = include_str!("../../../value-types/plain-schemas/vectors.json");
    // Pinned, so a deleted row fails the run rather than leaving it self-consistent.
    const LOWERING_ROWS: usize = 13;
    const TEXT_ROWS: usize = 29;

    fn vectors() -> serde_json::Value {
        serde_json::from_str(VECTORS).unwrap()
    }

    #[test]
    fn lowers_every_row_of_the_shared_vectors_idempotently() {
        let vectors = vectors();
        let rows = vectors["lowering"].as_array().unwrap();
        assert_eq!(rows.len(), LOWERING_ROWS);
        for row in rows {
            let id = row["id"].as_str().unwrap();
            let expect = cel_of_json(&row["expect"]);
            assert_eq!(
                plain_schema_of(&cel_of_json(&row["schema"])),
                expect,
                "{id}"
            );
            assert_eq!(plain_schema_of(&expect), expect, "{id} re-lowered");
        }
    }

    /// Each text against its entry's codec and its `plainSchema`, judged by the keywords a
    /// text row's entry may hold: `type: string`, `pattern` and the `contentEncoding`
    /// annotation.
    #[test]
    fn holds_every_text_row_to_its_entrys_codec_and_plain_schema() {
        let vectors = vectors();
        let texts = vectors["texts"].as_object().unwrap();
        assert_eq!(
            texts
                .values()
                .map(|rows| rows.as_array().unwrap().len())
                .sum::<usize>(),
            TEXT_ROWS
        );
        for (name, rows) in texts {
            let entry = value_types()
                .get(name)
                .unwrap_or_else(|| panic!("{name} is no value type"));
            let schema = entry.plain_schema.as_ref().unwrap();
            for key in schema.keys() {
                assert!(
                    matches!(key.as_str(), "type" | "pattern" | "contentEncoding"),
                    "{name}: '{key}' is not judged here"
                );
            }
            assert_eq!(schema["type"], "string", "{name}");
            let pattern = regex::Regex::new(schema["pattern"].as_str().unwrap()).unwrap();
            for row in rows.as_array().unwrap() {
                let text = row["text"].as_str().unwrap();
                let decodes = row["decodes"].as_bool().unwrap();
                let accepts = row["schemaAccepts"].as_bool().unwrap();
                assert_eq!(
                    reads_text(entry.encoding.as_deref().unwrap(), text),
                    decodes,
                    "{name} {text:?} decodes"
                );
                assert_eq!(
                    pattern.is_match(text),
                    accepts,
                    "{name} {text:?} schemaAccepts"
                );
                assert!(
                    !(decodes && !accepts),
                    "{name} {text:?}: the encoding reads it and the schema refuses it"
                );
            }
        }
    }
}
