//! `analyzer/repeat-safety-conformance/`: the zone attribute vocabulary, the completeness of a
//! slot's attributes, what a kind cannot honour along `extends`, the `x-telo-idempotent-input`
//! marks, the codes a kind marks `retryable` and the `x-telo-retry-for` annotation, answered as Node's readers answer them.

use std::path::Path;

use serde_json::{json, Value};
use telo_analyzer::definition_registry::DefinitionRegistry;
use telo_analyzer::idempotent_input::{idempotent_input_problems, idempotent_inputs_of};
use telo_analyzer::kind_declaration::kind_declaration_of;
use telo_analyzer::retry_for_slot::{retry_for_fields, retry_for_problems};
use telo_analyzer::retryable_codes::{conflicting_retryable_marks, misplaced_retryable_codes, retryable_codes, unretryable_codes};
use telo_analyzer::validate_zone_slots::incomplete_attributes;
use telo_analyzer::value_schema_walk::PathSegment;
use telo_analyzer::zone_slot::kind_violations;
use telorun_sdk_core::zone_attribute::zone_attributes;

fn vectors() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../repeat-safety-conformance/vectors.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("vectors.json")).expect("vectors.json parses")
}

fn rows<'v>(vectors: &'v Value, section: &str) -> &'v Vec<Value> {
    vectors[section].as_array().unwrap_or_else(|| panic!("no '{section}' section"))
}

#[test]
fn holds_the_attribute_vocabulary_with_what_each_requires() {
    let vectors = vectors();
    let held: Vec<Value> =
        zone_attributes().iter().map(|entry| json!({ "name": entry.name, "requires": entry.requires })).collect();
    assert_eq!(Value::Array(held), vectors["attributes"]);
}

#[test]
fn judges_every_provision() {
    let vectors = vectors();
    let mut failures = Vec::new();
    for row in rows(&vectors, "provisions") {
        let id = row["id"].as_str().unwrap();
        let found = incomplete_attributes(&row["provides"], "schema.properties.invoke");
        let expected = row["missing"].as_array().unwrap();
        let held: Vec<Value> =
            found.iter().map(|each| json!({ "attribute": each.attribute, "requires": each.requires })).collect();
        let sentences = found
            .iter()
            .all(|each| each.message.contains(&format!("declares '{}' without '{}'", each.attribute, each.requires)));
        if &held != expected || !sentences {
            failures.push(format!("{id}: expected {expected:?}, got {held:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn reads_every_violation_along_extends() {
    let vectors = vectors();
    let mut failures = Vec::new();
    for row in rows(&vectors, "violations") {
        let id = row["id"].as_str().unwrap();
        let mut registry = DefinitionRegistry::new();
        for kind in row["kinds"].as_array().unwrap() {
            let module = kind["metadata"]["module"].as_str();
            registry.register(kind_declaration_of(kind).expect("a kind document").declared_in(module, None));
        }
        let read = registry.resolve(row["read"].as_str().unwrap());
        let got: Value = kind_violations(read, &|kind| registry.resolve(kind))
            .into_iter()
            .map(|(attribute, reason)| (attribute, Value::String(reason)))
            .collect::<serde_json::Map<_, _>>()
            .into();
        if got != row["violates"] {
            failures.push(format!("{id}: expected {}, got {got}", row["violates"]));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn reads_every_mark() {
    let vectors = vectors();
    let mut failures = Vec::new();
    for row in rows(&vectors, "marks") {
        let id = row["id"].as_str().unwrap();
        let inputs = serde_json::to_value(idempotent_inputs_of(&row["contract"], None)).unwrap();
        let problems: Vec<Value> = idempotent_input_problems(&row["contract"], &[PathSegment::Key("inputType".into())])
            .into_iter()
            .map(|problem| json!({ "path": problem.path, "message": problem.message }))
            .collect();
        if inputs != row["inputs"] || Value::Array(problems.clone()) != row["problems"] {
            failures.push(format!(
                "{id}:\n  expected {} / {}\n  got      {inputs} / {problems:?}",
                row["inputs"], row["problems"]
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn reads_every_retryable_mark_along_extends() {
    let vectors = vectors();
    let mut failures = Vec::new();
    for row in rows(&vectors, "retryable") {
        let id = row["id"].as_str().unwrap();
        let mut registry = DefinitionRegistry::new();
        for kind in row["kinds"].as_array().unwrap() {
            let module = kind["metadata"]["module"].as_str();
            registry.register(kind_declaration_of(kind).expect("a kind document").declared_in(module, None));
        }
        let resolve = |kind: &str| registry.resolve(kind);
        let read = registry.resolve(row["read"].as_str().unwrap()).expect("the kind read");
        let got = json!({
            "codes": retryable_codes(read, &resolve),
            "unretryable": unretryable_codes(read, &resolve),
            "misplaced": misplaced_retryable_codes(read, &resolve),
            "conflicting": conflicting_retryable_marks(read, &resolve),
        });
        let expected = json!({
            "codes": row["codes"],
            "unretryable": row["unretryable"],
            "misplaced": row["misplaced"],
            "conflicting": row["conflicting"],
        });
        if got != expected {
            failures.push(format!("{id}: expected {expected}, got {got}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn reads_every_retry_for_annotation() {
    let vectors = vectors();
    let mut failures = Vec::new();
    for row in rows(&vectors, "retryFor") {
        let id = row["id"].as_str().unwrap();
        let schema = json!({ "type": "object", "properties": row["properties"] });
        let read = retry_for_fields(&schema).into_iter().next().map(|(_, retry_for)| {
            let mut out = serde_json::Map::new();
            if let Some(slot) = retry_for.slot {
                out.insert("slot".into(), json!(slot));
            }
            out.insert("codes".into(), json!(retry_for.codes.keys().collect::<Vec<_>>()));
            if let Some(honors) = retry_for.honors_retryable {
                out.insert("honorsRetryable".into(), honors.unless.map_or(json!({}), |unless| json!({ "unless": unless })));
            }
            Value::Object(out)
        });
        let problems: Vec<Value> = retry_for_problems("Worker", &schema)
            .into_iter()
            .map(|problem| json!({ "path": problem.path, "message": problem.message }))
            .collect();
        if read.clone().unwrap_or(Value::Null) != row["read"] || Value::Array(problems.clone()) != row["problems"] {
            failures.push(format!("{id}:\n  expected {} / {}\n  got      {read:?} / {problems:?}", row["read"], row["problems"]));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
