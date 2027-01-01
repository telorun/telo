//! "Does this array hold steps, and where does a step keep what the analyzer reads?" Mirrors
//! `../../nodejs/src/step-slot.ts`: a kind declares a step body by pointing its items at the
//! shared grammar (stamped `x-telo-fragment: Step` once expanded) or offering the invoke step as
//! a branch of its items' union (stamped `InvokeStep`, a boot list), or by the legacy
//! `x-telo-step-context` naming the fields itself, which wins where both are written.

use serde_json::Value;

use crate::manifest_schemas::X_TELO_FRAGMENT;

/// The shared fragment a step list's items are.
pub const STEP_FRAGMENT: &str = "Step";

/// The shared fragment a boot list's items offer as a union branch.
pub const INVOKE_STEP_FRAGMENT: &str = "InvokeStep";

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
        _ => {
            let items = field_schema.get("items")?;
            fn fragment(node: &Value) -> Option<&str> {
                node.get(X_TELO_FRAGMENT).and_then(Value::as_str)
            }
            if fragment(items) == Some(STEP_FRAGMENT) {
                return Some(StepSlot { invoke: "invoke".into(), output_type: Some("outputType".into()), value: Some("value".into()) });
            }
            let offers_invoke_step = ["anyOf", "oneOf"].iter().any(|key| {
                items
                    .get(*key)
                    .and_then(Value::as_array)
                    .is_some_and(|branches| branches.iter().any(|branch| fragment(branch) == Some(INVOKE_STEP_FRAGMENT)))
            });
            // The invoke step's grammar has no pure steps.
            offers_invoke_step.then(|| StepSlot { invoke: "invoke".into(), output_type: Some("outputType".into()), value: None })
        }
    }
}

/// True when the property holds a step body of the shared grammar, whose own fragments decide what is
/// evaluated beneath it. The legacy annotation is a region over its whole subtree instead, so it is
/// none.
pub fn is_shared_step_body(field_schema: &Value) -> bool {
    field_schema.get("x-telo-step-context").is_none() && read_step_slot(field_schema).is_some()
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
        assert!(is_step_slot(&json!({ "type": "array", "items": { "anyOf": [{ "type": "string" }, { "x-telo-fragment": "InvokeStep" }] } })));
        assert!(!is_step_slot(&json!({ "type": "array", "items": { "anyOf": [{ "type": "string" }, { "x-telo-fragment": "RetryPolicy" }] } })));
    }

    #[test]
    fn a_boot_list_is_a_step_body() {
        for name in ["Telo.Application", "Telo.Target"] {
            let entry = crate::builtins::builtin_entries().iter().find(|entry| entry.name == name).expect(name);
            let targets = entry.data.pointer("/schema/properties/targets").expect("targets");
            assert!(is_step_slot(&crate::manifest_schemas::expand_manifest_fragments(targets)), "{name}");
        }
    }
}
