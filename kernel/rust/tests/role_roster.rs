//! The closed roster, refused by the load's analysis as the Node kernel refuses it: every row of
//! `analyzer/role-conformance/vectors.json`, its `extends:` declared by a kind of an application,
//! is one `ERR_MANIFEST_VALIDATION_FAILED` carrying the row's code and message — and an accepted
//! row raises no `EXTENDS_NOT_DECLARABLE`.

use telo_kernel::Kernel;

const VECTORS: &str = include_str!("../../../analyzer/role-conformance/vectors.json");

#[test]
fn answers_every_role_conformance_row() {
    let vectors: serde_json::Value = serde_json::from_str(VECTORS).expect("vectors parse");
    for row in vectors["rows"].as_array().expect("rows") {
        let id = row["id"].as_str().expect("id");
        let dir = tempfile::tempdir().expect("temp dir");
        let mut definition = "kind: Telo.Definition\nmetadata: { name: Thing }\n".to_string();
        if let Some(parent) = row.get("extends").and_then(serde_json::Value::as_str) {
            definition.push_str(&format!("extends: {parent}\n"));
        }
        let manifest = format!("kind: Telo.Application\nmetadata: {{ name: Roster }}\n---\n{definition}");
        let path = dir.path().join("telo.yaml");
        std::fs::write(&path, manifest).expect("write manifest");

        let answer = Kernel::new().load(&path.display().to_string());
        let role_findings = |error: &telo_kernel::KernelError| -> Vec<(String, String)> {
            error
                .diagnostics
                .iter()
                .filter(|d| d.code.as_deref() == Some("EXTENDS_NOT_DECLARABLE"))
                .map(|d| (d.code.clone().unwrap_or_default(), d.message.clone()))
                .collect()
        };
        match row["code"].as_str() {
            None => {
                if let Err(error) = answer {
                    assert_eq!(role_findings(&error), vec![], "{id}");
                }
            }
            Some(code) => {
                let Err(error) = answer else { panic!("{id}: loaded") };
                assert_eq!(error.code, "ERR_MANIFEST_VALIDATION_FAILED", "{id}: {error}");
                assert_eq!(error.message, "Manifest validation failed", "{id}");
                let message = format!("Telo.Definition/Thing: {}", row["message"].as_str().expect("message"));
                assert_eq!(role_findings(&error), vec![(code.to_string(), message)], "{id}");
            }
        }
    }
}

#[test]
fn refuses_every_dispatch_vector() {
    let vectors: serde_json::Value = serde_json::from_str(VECTORS).expect("vectors parse");
    for row in vectors["dispatch"].as_array().expect("dispatch") {
        let id = row["id"].as_str().expect("id");
        let dir = tempfile::tempdir().expect("temp dir");
        let manifest = format!(
            "kind: Telo.Application\nmetadata: {{ name: Roster }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Thing }}\nextends: {}\nschema: {{ type: object }}\nresources:\n  - {{ kind: Telo.Value, metadata: {{ name: entry }}, value: 1 }}\n{}: !ref entry\n",
            row["extends"].as_str().expect("extends"),
            row["key"].as_str().expect("key")
        );
        let path = dir.path().join("telo.yaml");
        std::fs::write(&path, manifest).expect("write manifest");

        let Err(error) = Kernel::new().load(&path.display().to_string()) else { panic!("{id}: loaded") };
        assert_eq!(error.code, "ERR_MANIFEST_VALIDATION_FAILED", "{id}: {error}");
        let found: Vec<String> = error
            .diagnostics
            .iter()
            .filter(|d| d.code.as_deref() == Some("TEMPLATE_DISPATCH_ROLE_MISMATCH"))
            .map(|d| d.message.clone())
            .collect();
        assert_eq!(found, vec![format!("Telo.Definition/Thing: {}", row["message"].as_str().expect("message"))], "{id}");
    }
}
