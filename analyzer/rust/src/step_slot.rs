//! Whether a schema node holds a step body. A PARTIAL twin of `../../nodejs/src/step-slot.ts`:
//! `isStepSlot` alone; what a step slot says (`readStepSlot`'s fields) is read by nothing here.

use serde_json::Value;

use crate::manifest_schemas::X_TELO_FRAGMENT;

/// The shared fragment a step list's items are.
pub const STEP_FRAGMENT: &str = "Step";

/// True when the property holds a step body: it declares an `x-telo-step-context` naming the
/// field a step invokes through, or its items are the shared step fragment.
pub fn is_step_slot(field_schema: &Value) -> bool {
    match field_schema.get("x-telo-step-context") {
        Some(declared @ (Value::Object(_) | Value::Array(_))) => {
            declared.get("invoke").and_then(Value::as_str).is_some_and(|invoke| !invoke.is_empty())
        }
        _ => field_schema.get("items").and_then(|items| items.get(X_TELO_FRAGMENT)).and_then(Value::as_str) == Some(STEP_FRAGMENT),
    }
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
