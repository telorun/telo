//! "Does this array hold steps, and where does a step keep what the analyzer reads?" Mirrors
//! `../../nodejs/src/step-slot.ts`: a kind declares a step body by pointing its items at the
//! shared grammar (stamped `x-telo-fragment: Step` once expanded), or by the legacy
//! `x-telo-step-context` naming the fields itself, which wins where both are written.

use serde_json::Value;

use crate::manifest_schemas::X_TELO_FRAGMENT;

/// The shared fragment a step list's items are.
pub const STEP_FRAGMENT: &str = "Step";

/// Where a step keeps what the analyzer reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepSlot {
    /// Field on a step naming the resource to dispatch.
    pub invoke: String,
    /// Field on the invoked resource's manifest narrowing its result type.
    pub output_type: Option<String>,
    /// Field producing a result without dispatching.
    pub value: Option<String>,
}

/// The step slot an array property declares, or `None` when it holds no steps. `field_schema` is
/// the array's schema — the stamp sits on its `items`.
pub fn read_step_slot(field_schema: &Value) -> Option<StepSlot> {
    match field_schema.get("x-telo-step-context") {
        Some(declared @ (Value::Object(_) | Value::Array(_))) => {
            let invoke = declared.get("invoke").and_then(Value::as_str).filter(|invoke| !invoke.is_empty())?;
            let text = |field: &str| declared.get(field).and_then(Value::as_str).map(str::to_string);
            Some(StepSlot { invoke: invoke.to_string(), output_type: text("outputType"), value: text("value") })
        }
        _ => (field_schema.get("items").and_then(|items| items.get(X_TELO_FRAGMENT)).and_then(Value::as_str) == Some(STEP_FRAGMENT))
            .then(|| StepSlot { invoke: "invoke".into(), output_type: Some("outputType".into()), value: Some("value".into()) }),
    }
}

/// True when the property holds a step body.
pub fn is_step_slot(field_schema: &Value) -> bool {
    read_step_slot(field_schema).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_a_declared_step_context_or_the_step_fragment() {
        assert!(is_step_slot(&json!({ "x-telo-step-context": { "invoke": "run" } })));
        assert!(!is_step_slot(&json!({ "x-telo-step-context": { "invoke": "" }, "items": { "x-telo-fragment": "Step" } })));
        assert!(is_step_slot(&json!({ "type": "array", "items": { "x-telo-fragment": "Step" } })));
        assert!(!is_step_slot(&json!({ "type": "array", "items": { "$ref": "telo://manifest#/$defs/Step" } })));
    }
}
