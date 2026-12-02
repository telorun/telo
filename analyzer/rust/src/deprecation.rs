//! `metadata.deprecated` — the annotation's lenient reader. Mirrors
//! `../../nodejs/src/deprecation.ts`: a well-formed block is read and everything else is
//! absent, so a malformed declaration in a dependency never becomes a warning at a consumer's
//! use site.

use serde_json::Value;

use crate::version_range::js_trim;

/// A deprecation as declared: why, and optionally what to use instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deprecation {
    /// Always non-empty.
    pub reason: String,
    /// As written in the declaring file's own scope.
    pub replaced_by: Option<String>,
}

pub fn read_deprecation(metadata: Option<&Value>) -> Option<Deprecation> {
    let block = metadata?.as_object()?.get("deprecated")?.as_object()?;
    let reason = js_trim(block.get("reason")?.as_str()?);
    if reason.is_empty() {
        return None;
    }
    let replaced_by = block
        .get("replacedBy")
        .and_then(Value::as_str)
        .map(js_trim)
        .filter(|replaced_by| !replaced_by.is_empty())
        .map(str::to_string);
    Some(Deprecation { reason: reason.to_string(), replaced_by })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn read(metadata: Value) -> Option<Deprecation> {
        read_deprecation(Some(&metadata))
    }

    #[test]
    fn reads_a_reason_and_a_successor_trimmed() {
        assert_eq!(
            read(json!({ "deprecated": { "reason": " Superseded. ", "replacedBy": " Telo.JsonSchema " } })),
            Some(Deprecation { reason: "Superseded.".to_string(), replaced_by: Some("Telo.JsonSchema".to_string()) })
        );
        assert_eq!(read(json!({ "deprecated": { "reason": "Gone.", "replacedBy": "  " } })).unwrap().replaced_by, None);
    }

    #[test]
    fn ignores_a_block_with_no_usable_reason() {
        assert_eq!(read(json!({ "deprecated": true })), None);
        assert_eq!(read(json!({ "deprecated": { "reason": "   " } })), None);
        assert_eq!(read(json!({ "deprecated": { "replacedBy": "Telo.JsonSchema" } })), None);
        assert_eq!(read(json!({ "deprecated": [] })), None);
        assert_eq!(read_deprecation(None), None);
    }
}
