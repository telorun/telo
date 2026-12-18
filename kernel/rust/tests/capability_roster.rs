//! The closed roster, refused by the load's analysis as the Node kernel refuses it: every
//! row of `analyzer/capability-conformance/vectors.json`, declared by an application, is
//! one `ERR_MANIFEST_VALIDATION_FAILED` carrying the row's code and message — and an
//! accepted row raises none. This kernel refuses every `extends:` after the analysis, so an
//! accepted row declaring one is held only to carrying no capability diagnostic. A row whose
//! value the load's migration rewrites (`capability: <Alias>.<Kind>` into `extends:`) never
//! reaches the roster at load, so it is held to the same.
//!
//! An `extends` row is held to the analysis's refusal the same way: a lone `extends:` naming a
//! roster entry is rewritten into `capability:` by the load's migration, so it is held to that
//! capability's own outcome, and an accepted row to carrying neither diagnostic. The `slots`
//! rows are not read: this kernel accepts no kind at a reference slot or a zone requirement, so
//! it has no answer to hold them to (`analyzer/rust`'s reader answers them).

use serde_json::Value;
use telo_analyzer::capability_roster::capability_problem;
use telo_analyzer::migrate_manifests;
use telo_kernel::{Kernel, KernelError};

const VECTORS: &str = include_str!("../../../analyzer/capability-conformance/vectors.json");

/// Loads an application declaring `definition`, a `Telo.Definition` named `Thing` carrying
/// `fields`, and answers what the load said and whether its migrations rewrote the definition.
fn load(fields: &[(&str, &Value)]) -> (Result<(), KernelError>, Value, bool) {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut definition = "kind: Telo.Definition\nmetadata: { name: Thing }\n".to_string();
    let mut document = serde_json::json!({ "kind": "Telo.Definition" });
    for (key, value) in fields {
        definition.push_str(&format!("{key}: {value}\n"));
        document[*key] = (*value).clone();
    }
    let mut documents = vec![Some(document)];
    let migrated = !migrate_manifests("roster.yaml", &mut documents, None).rewrites.is_empty();
    let path = dir.path().join("telo.yaml");
    std::fs::write(&path, format!("kind: Telo.Application\nmetadata: {{ name: Roster }}\n---\n{definition}"))
        .expect("write manifest");
    let answer = Kernel::new().load(&path.display().to_string()).map(|_| ());
    (answer, documents.remove(0).expect("the definition"), migrated)
}

/// The load's `capability:` and `extends:` refusals, as `(code, message)`.
fn roster_findings(error: &KernelError) -> Vec<(String, String)> {
    error
        .diagnostics
        .iter()
        .filter(|d| {
            d.code.as_deref().is_some_and(|code| code.starts_with("CAPABILITY_") || code.starts_with("EXTENDS_ROLE"))
        })
        .map(|d| (d.code.clone().unwrap_or_default(), d.message.clone()))
        .collect()
}

/// Holds a load to refusing with exactly `refusal`, or — with none — to raising no roster
/// diagnostic.
fn assert_refusal(id: &str, answer: Result<(), KernelError>, refusal: Option<(&str, &str)>) {
    match refusal {
        None => {
            if let Err(error) = answer {
                assert_eq!(roster_findings(&error), vec![], "{id}");
            }
        }
        Some((code, message)) => {
            let Err(error) = answer else { panic!("{id}: loaded") };
            assert_eq!(error.code, "ERR_MANIFEST_VALIDATION_FAILED", "{id}: {error}");
            assert_eq!(error.message, "Manifest validation failed", "{id}");
            let message = format!("Telo.Definition 'Thing': {message}");
            assert_eq!(roster_findings(&error), vec![(code.to_string(), message)], "{id}");
        }
    }
}

#[test]
fn answers_every_capability_conformance_vector() {
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors parse");
    let parent = Value::from("Lib.Base");
    for row in vectors["rows"].as_array().expect("rows") {
        let id = row["id"].as_str().expect("id");
        let mut fields: Vec<(&str, &Value)> = row.get("capability").map(|value| ("capability", value)).into_iter().collect();
        if row["extends"].as_bool().expect("extends") {
            fields.push(("extends", &parent));
        }
        let (answer, _, migrated) = load(&fields);
        let refusal = row["code"].as_str().filter(|_| !migrated);
        assert_refusal(id, answer, refusal.map(|code| (code, row["message"].as_str().expect("message"))));
    }
}

#[test]
fn answers_every_extends_conformance_vector() {
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors parse");
    for row in vectors["extends"].as_array().expect("extends") {
        let id = row["id"].as_str().expect("id");
        let fields: Vec<(&str, &Value)> =
            ["extends", "capability"].into_iter().filter_map(|key| row.get(key).map(|value| (key, value))).collect();
        let (answer, migrated_document, migrated) = load(&fields);
        if migrated {
            let problem = capability_problem(migrated_document.get("capability"), false);
            assert_refusal(id, answer, problem.as_ref().map(|problem| (problem.code, problem.message.as_str())));
        } else {
            let refusal = row["code"].as_str().map(|code| (code, row["message"].as_str().expect("message")));
            assert_refusal(id, answer, refusal);
        }
    }
}
