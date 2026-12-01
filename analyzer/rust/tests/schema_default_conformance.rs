//! `analyzer/schema-default-conformance/`: every row without `unknownAt` (those run
//! against Node's reader of defaults alone) as this crate's validator twin fills it under
//! the `filling` configuration — the twin of the validator half of
//! `analyzer/nodejs/tests/schema-default-conformance.test.ts`. A default decoded as its
//! literal is (`decodedAt`) is checked to be a decoded value, not text; everything else is
//! compared with the row's `filled`, a hole (`holes`) as the null JSON writes it.
//!
//! Debt: this crate's value-type default pre-fill (`value_type_defaults.rs`) still
//! reaches `properties`, object `items`, `$ref` and `allOf` alone — Node's reader before
//! the one default rule took its eight positions — so a decoded default beneath
//! `additionalProperties` or `then` is written as text. Each such row is listed in
//! `DEBT`, and is held to disagree, so the list shrinks as the twin catches up.

use std::path::Path;

use serde_json::Value;
use telo_analyzer::schema_validation::{json_value_of, SchemaValidation, SchemaValidationConfiguration};
use telorun_cel::{read_json_text, JsonValue};
use telorun_cel_value::{CelList, CelRecord, CelValue};

/// Rows this crate does not yet answer as Node does (see the header).
const DEBT: [&str; 2] = ["decoded/additionalProperties", "decoded/then"];

fn serde_of(value: &JsonValue) -> Value {
    match value {
        JsonValue::Null => Value::Null,
        JsonValue::Bool(b) => Value::Bool(*b),
        JsonValue::Number(n) => serde_json::Number::from_f64(*n).map_or(Value::Null, Value::Number),
        JsonValue::String(s) => Value::String(s.clone()),
        JsonValue::Array(items) => Value::Array(items.iter().map(|item| serde_of(item)).collect()),
        JsonValue::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.to_string(), serde_of(v))).collect()),
    }
}

fn decode(value: &JsonValue) -> CelValue {
    match value {
        JsonValue::Null => CelValue::Null,
        JsonValue::Bool(b) => CelValue::Bool(*b),
        JsonValue::Number(n) => CelValue::Double(*n),
        JsonValue::String(s) => CelValue::String(s.as_str().into()),
        JsonValue::Array(items) => CelValue::List(items.iter().map(|item| decode(item)).collect::<CelList>()),
        JsonValue::Object(map) => {
            let mut record = CelRecord::new();
            for (key, item) in map.iter() {
                record.insert(key, decode(item));
            }
            CelValue::Record(record)
        }
    }
}

/// A filled value as a row writes it; a decoded value is checked where the row says.
fn encode(value: &CelValue) -> Value {
    match value {
        CelValue::Null => Value::Null,
        CelValue::Bool(b) => Value::Bool(*b),
        CelValue::Double(d) => serde_json::Number::from_f64(*d).map_or(Value::Null, Value::Number),
        CelValue::String(s) => Value::String(s.to_string()),
        CelValue::List(items) => Value::Array(items.iter().map(encode).collect()),
        CelValue::Record(record) => Value::Object(record.iter().map(|(k, v)| (k.to_string(), encode(v))).collect()),
        _ => Value::String("<decoded>".to_string()),
    }
}

/// Deep equality as `toEqual` reads two JSON values: numbers by value, members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(l, r)| same(l, r)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn pointer_strings(row: &serde_json::Map<String, Value>, key: &str) -> Vec<String> {
    row.get(key).and_then(Value::as_array).map(|list| list.iter().filter_map(|p| p.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

#[test]
fn every_row_fills_as_the_vectors_say() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../schema-default-conformance/vectors.json");
    let text = std::fs::read_to_string(&path).expect("the vectors read");
    let parsed = read_json_text(&text).expect("the vectors parse");
    let rows = serde_of(&parsed);
    let rows = rows.get("rows").and_then(Value::as_array).expect("a rows list");
    let mut failures = Vec::new();
    let mut ran = 0;
    let mut owed = Vec::new();
    for row in rows {
        let row = row.as_object().expect("a row is an object");
        let id = row.get("id").and_then(Value::as_str).expect("a row's id");
        if row.contains_key("unknownAt") {
            continue;
        }
        ran += 1;
        let before = failures.len();
        let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Filling);
        for document in row.get("documents").and_then(Value::as_array).into_iter().flatten() {
            let document_id = document.get("id").and_then(Value::as_str).expect("a document's id");
            validation.add_schema(document.get("schema").expect("a document's schema"), document_id).expect("a document registers");
        }
        let compiled = validation.compile_json(json_value_of(row.get("schema").expect("a row's schema"))).expect("the schema compiles");
        let value = decode(&read_json_text(&row.get("value").expect("a row's value").to_string()).expect("the value parses"));
        let result = compiled.validate(&value).expect("the row nests within the bound");
        let mut actual = encode(&result.value);
        let mut expected = row.get("filled").cloned().expect("a row's filled");
        for pointer in pointer_strings(row, "decodedAt") {
            match actual.pointer(&pointer) {
                Some(Value::String(found)) if found == "<decoded>" => {}
                found => failures.push(format!("{id}: {pointer} holds {found:?}, not a decoded value")),
            }
            for side in [&mut actual, &mut expected] {
                if let Some(slot) = side.pointer_mut(&pointer) {
                    *slot = Value::Null;
                }
            }
        }
        if !same(&actual, &expected) {
            failures.push(format!("{id}: filled {actual} where the row says {expected}"));
        }
        if DEBT.contains(&id) {
            if failures.len() == before {
                failures.push(format!("{id}: answers as the row says — take it off DEBT"));
            } else {
                failures.truncate(before);
                owed.push(id);
            }
        }
    }
    assert_eq!(owed, DEBT, "every row on DEBT runs");
    assert!(ran > 0, "no row ran");
    assert!(failures.is_empty(), "{} row(s) disagree:\n{}", failures.len(), failures.join("\n"));
}
