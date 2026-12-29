//! `analyzer/manifest-text-conformance/`: bytes, and the text they decode to or the refusal
//! every source raises for them.

use std::path::Path;

use serde_json::{json, Value};
use telo_analyzer::sources::manifest_text::manifest_text_of;
use telo_analyzer::sources::source_failure::ManifestTextProblem;

fn read(bytes: Vec<u8>, location: &str) -> Value {
    match manifest_text_of(bytes, location) {
        Ok(text) => json!({ "text": text }),
        Err(failure) => {
            let problem = failure.text_problem.map(|problem| match problem {
                ManifestTextProblem::Utf16 => "utf-16",
                ManifestTextProblem::InvalidUtf8 { .. } => "invalid-utf-8",
                ManifestTextProblem::ControlCharacter { .. } => "control-character",
            });
            json!({ "problem": problem, "sentence": failure.sentence() })
        }
    }
}

#[test]
fn bytes_are_read_or_refused_as_node_does() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../manifest-text-conformance/vectors.json");
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).expect("vectors")).expect("JSON");
    let location = file["location"].as_str().expect("location");
    for vector in file["vectors"].as_array().expect("vectors") {
        let mut expected = vector.as_object().expect("a vector").clone();
        let id = expected.remove("id").expect("id");
        let hex = expected.remove("bytes").expect("bytes");
        let bytes: Vec<u8> = hex
            .as_str()
            .expect("hex")
            .as_bytes()
            .chunks(2)
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).expect("a hex byte"))
            .collect();
        assert_eq!(read(bytes, location), Value::Object(expected), "{id}");
    }
}
