//! `SCHEMA_VIOLATION` at the `kind:` of each document whose kind is written but is not a kind name.
//! Mirrors `../../nodejs/src/document-kind-refusal.ts`: such a document names no kind any reader can
//! resolve, so the loader drops its manifest, as an unparseable document's is. A `!if` / `!switch` /
//! `!for-each` choosing the kind is the expansion's to decide.

use serde_json::Value;
use telo_templating::expansion_tag_of;

use crate::loaded_types::{ParseError, ParseErrorOrigin};
use crate::position_metadata::DocumentPosition;
use crate::schema_error_report::json_stringify;
use crate::types::ResourceManifest;

/// What a declaration's `kind:` must be, wherever one is written.
pub const KIND_AS_TEXT: &str =
    "'kind' must be the name of a kind, such as 'Telo.Definition' or '<Alias>.<Kind>', written as text";

pub fn document_kind_refusals(manifests: &mut [Option<ResourceManifest>], positions: &[DocumentPosition]) -> Vec<ParseError> {
    let mut errors = Vec::new();
    for (document_index, manifest) in manifests.iter_mut().enumerate() {
        let Some(kind) = manifest.as_ref().and_then(non_text_kind) else { continue };
        let message = format!("{KIND_AS_TEXT}; this document's kind is {}, so the document is not loaded.", describe_value(kind));
        errors.push(document_refusal(document_index, "SCHEMA_VIOLATION", message, "kind", positions));
        *manifest = None;
    }
    errors
}

/// The refusal of the value at `path`, a document's own top-level key or a key of its metadata.
pub fn document_refusal(document_index: usize, code: &'static str, message: String, path: &str, positions: &[DocumentPosition]) -> ParseError {
    ParseError {
        document_index,
        range: positions.get(document_index).and_then(|position| position.position_index.get(path)).copied(),
        origin: ParseErrorOrigin::Loader { code, message, path: Some(path.to_string()) },
    }
}

/// The `kind:` `value` writes when that is not text — an expansion construct choosing it is the
/// expansion's.
pub fn non_text_kind(value: &Value) -> Option<&Value> {
    value.as_object()?.get("kind").filter(|kind| !kind.is_null() && !kind.is_string() && expansion_tag_of(kind).is_none())
}

/// Why a scope entry whose `kind:` is `kind` declares nothing.
pub fn scope_entry_kind_problem(kind: &Value) -> String {
    format!("{KIND_AS_TEXT}; it is {}, so the scope entry declares nothing.", describe_value(kind))
}

pub fn describe_value(value: &Value) -> String {
    match value {
        Value::Array(_) => "a list".to_string(),
        Value::Object(_) | Value::Null => "a mapping or a tagged value".to_string(),
        Value::Bool(_) => format!("the boolean {}", json_stringify(Some(value))),
        Value::Number(_) => format!("the number {}", json_stringify(Some(value))),
        Value::String(_) => format!("the string {}", json_stringify(Some(value))),
    }
}
