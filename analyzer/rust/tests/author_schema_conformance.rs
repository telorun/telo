//! `analyzer/author-schema-conformance/`: the effective author schema of every kind a row names —
//! the twin of `analyzer/nodejs/tests/author-schema-conformance.test.ts`.

use std::path::Path;

use serde_json::Value;
use telo_analyzer::definition_ancestry::EffectiveSchema;
use telo_analyzer::definition_registry::DefinitionRegistry;
use telo_analyzer::kind_declaration::kind_declaration_of;

#[test]
fn answers_every_row() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../author-schema-conformance/vectors.json");
    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(path).expect("the vectors")).expect("valid JSON");
    let rows = vectors["rows"].as_array().expect("rows");
    assert!(!rows.is_empty());
    for row in rows {
        let mut defs = DefinitionRegistry::new();
        for document in row["definitions"].as_array().expect("definitions") {
            defs.register(kind_declaration_of(document).expect("a kind").declared_in(Some("Acme"), None));
        }
        for (id, shape) in row.get("shapes").and_then(Value::as_object).into_iter().flatten() {
            assert!(defs.register_named_type_schema(id, shape));
        }
        for (kind, expected) in row["effective"].as_object().expect("effective") {
            let schema = defs.effective_kind(kind).expect("a registered kind").schema;
            assert_eq!(schema, EffectiveSchema::Declared(expected.clone()), "{}: {kind}", row["id"]);
        }
    }
}
