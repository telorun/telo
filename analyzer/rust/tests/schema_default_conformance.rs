//! `analyzer/schema-default-conformance/`: every row without `unknownAt` as this crate's
//! validator twin fills it under the `filling` configuration, an instance-typed default filled
//! decoded first, and every row as the reader of defaults alone fills it (`schema_defaults.rs`,
//! its `if` judged by `schema_if_judgement.rs`) — the twin of
//! `analyzer/nodejs/tests/schema-default-conformance.test.ts`. A node not known yet is a tagged
//! expression. A default decoded as its literal is (`decodedAt`) is checked to be a decoded value,
//! not text; everything else is compared with the row's `filled`, a hole (`holes`) as the null JSON
//! writes it.

use std::collections::HashMap;
use std::path::Path;

use serde_json::Value;
use telo_analyzer::schema_defaults::{schema_defaults, SchemaDefaultsOptions};
use telo_analyzer::schema_if_judgement::SchemaIfJudgement;
use telo_analyzer::schema_node_validator::{NodeValidatorOptions, SchemaNodeValidator};
use telo_analyzer::schema_opaque_value::{schema_view, value_of_view, JsValue};
use telo_analyzer::schema_validation::{json_value_of, SchemaValidation, SchemaValidationConfiguration};
use telo_templating::make_tagged_sentinel;
use telorun_cel::{read_json_text, JsonValue};
use telorun_cel_value::{CelList, CelRecord, CelValue};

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

fn pointer_strings(row: &Value, key: &str) -> Vec<String> {
    row.get(key).and_then(Value::as_array).map(|list| list.iter().filter_map(|p| p.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// The value a row writes, as the validator reads it.
fn value_of(row: &Value) -> CelValue {
    decode(&read_json_text(&row["value"].to_string()).expect("the value parses"))
}

/// The value the validator's `filling` configuration leaves.
fn validated(row: &Value) -> CelValue {
    let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Filling);
    for (id, schema) in documents(row) {
        validation.add_schema(schema, id).expect("a document registers");
    }
    let compiled = validation.compile_json(json_value_of(&row["schema"])).expect("the schema compiles");
    let validation = compiled.validate(&value_of(row)).expect("the row nests within the bound");
    assert!(validation.valid, "{}: {:?}", row["id"], validation.errors);
    validation.value
}

/// The value the reader of defaults leaves, each node a row does not know an expression.
fn read(row: &Value) -> CelValue {
    let documents: HashMap<&str, &Value> = documents(row).collect();
    let mut written = row["value"].clone();
    for pointer in pointer_strings(row, "unknownAt") {
        *written.pointer_mut(&pointer).expect("a node of the value") = make_tagged_sentinel("cel", "variables.unknown");
    }
    let nodes = SchemaNodeValidator::new(
        SchemaValidation::new(SchemaValidationConfiguration::AnalysisVerbose),
        NodeValidatorOptions { resolve_reference: Box::new(|id| documents.get(id).map(|schema| json_value_of(schema))), canonical: None, fill_defaults: None },
    );
    let judgement = SchemaIfJudgement::new(nodes);
    let external = |id: &str| documents.get(id).copied();
    let decide = |part, value: &JsValue| judgement.decide(part, value);
    let options = SchemaDefaultsOptions { external: Some(&external), decide: Some(&decide), ..Default::default() };
    let value = decode(&read_json_text(&written.to_string()).expect("the value parses"));
    let filled = schema_defaults(&row["schema"], options).fill(schema_view(&value)).expect("the walk ends");
    value_of_view(&filled, true)
}

fn documents(row: &Value) -> impl Iterator<Item = (&str, &Value)> {
    row.get("documents").and_then(Value::as_array).into_iter().flatten().map(|document| (document["id"].as_str().expect("a document's id"), &document["schema"]))
}

/// How `filled` differs from what the row says, if it does.
fn disagreements(row: &Value, reader: &str, filled: &CelValue) -> Vec<String> {
    let id = &row["id"];
    let mut failures = Vec::new();
    let mut actual = encode(filled);
    let mut expected = row["filled"].clone();
    for pointer in pointer_strings(row, "decodedAt") {
        match actual.pointer(&pointer) {
            Some(Value::String(found)) if found == "<decoded>" => {}
            found => failures.push(format!("{id} ({reader}): {pointer} holds {found:?}, not a decoded value")),
        }
        for side in [&mut actual, &mut expected] {
            if let Some(slot) = side.pointer_mut(&pointer) {
                *slot = Value::Null;
            }
        }
    }
    for pointer in pointer_strings(row, "unknownAt") {
        *actual.pointer_mut(&pointer).expect("a node of the value") = row["value"].pointer(&pointer).cloned().expect("a node of the value");
    }
    if !same(&actual, &expected) {
        failures.push(format!("{id} ({reader}): filled {actual} where the row says {expected}"));
    }
    failures
}

#[test]
fn every_row_fills_as_the_vectors_say() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../schema-default-conformance/vectors.json");
    let text = std::fs::read_to_string(&path).expect("the vectors read");
    let parsed = serde_of(&read_json_text(&text).expect("the vectors parse"));
    let rows = parsed["rows"].as_array().expect("a rows list");
    assert!(!rows.is_empty(), "no row ran");
    let mut failures = Vec::new();
    for row in rows {
        if row.get("unknownAt").is_none() {
            failures.extend(disagreements(row, "the validator", &validated(row)));
        }
        failures.extend(disagreements(row, "the reader", &read(row)));
    }
    assert!(failures.is_empty(), "{} row(s) disagree:\n{}", failures.len(), failures.join("\n"));
}
