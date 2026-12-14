//! Where an `x-telo-scope` annotation may sit, and what its object form may say. Mirrors
//! `../../nodejs/src/validate-scope-slots.ts`: a scope belongs on a NAMED TOP-LEVEL PROPERTY of
//! the resource (`SCOPE_SLOT_MISPLACED` at the annotation), and `openedBy: dispatch` on a kind
//! whose instances are dispatched (`SCOPE_OPENED_BY_INVALID`).

use serde_json::Value;

use crate::declared_reach::misplaced_scope_slots;
use crate::reference_reach::join_key;
use crate::scope_annotation::{opened_by_capability_problem, scope_annotation_problem};
use crate::schema_error_report::js_string;

/// A scope annotation a definition cannot honour.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeSlotProblem {
    /// Where the annotation is written, from the definition document
    /// (`schema.properties.a.properties.with.x-telo-scope`).
    pub path: String,
    pub message: String,
}

/// The name a message quotes a definition by, as `String(...)` prints it.
fn quoted_name(definition: &Value) -> String {
    match definition.get("metadata").and_then(|metadata| metadata.get("name")) {
        None => "undefined".to_string(),
        Some(name) => js_string(name),
    }
}

/// Every `x-telo-scope` a definition's own `schema:` writes off a named top-level property.
pub fn scope_slot_problems(definition: &Value) -> Vec<ScopeSlotProblem> {
    let Some(schema) = definition.get("schema").filter(|schema| schema.is_object()) else { return Vec::new() };
    let name = quoted_name(definition);
    misplaced_scope_slots(schema)
        .into_iter()
        .map(|misplaced| {
            let at = if misplaced.location.is_empty() { "schema".to_string() } else { format!("schema.{}", misplaced.location) };
            let path = format!("{at}.x-telo-scope");
            let message = format!(
                "'{name}' declares `x-telo-scope` at '{path}', where no scope can be stood up: {}. A scope belongs on a named top-level property — one in the schema root's `properties` or in a root `anyOf` / `oneOf` / `allOf` branch's, written directly or through a local `$ref`. Move the annotation there.",
                misplaced.reason
            );
            ScopeSlotProblem { path, message }
        })
        .collect()
}

/// Every `x-telo-scope` a definition's own `schema:` writes in the object form that the kind
/// cannot honour: a malformed object, or `openedBy: dispatch` on a kind whose `capability` (its
/// own or inherited) has no `invoke()` or `run()`.
pub fn scope_opened_by_problems(definition: &Value, capability: Option<&str>) -> Vec<ScopeSlotProblem> {
    let Some(schema) = definition.get("schema").filter(|schema| schema.is_object()) else { return Vec::new() };
    let name = quoted_name(definition);
    let mut out = Vec::new();
    fn scan(value: &Value, at: &str, name: &str, capability: Option<&str>, out: &mut Vec<ScopeSlotProblem>) {
        match value {
            Value::Array(items) => {
                for (i, item) in items.iter().enumerate() {
                    scan(item, &format!("{at}[{i}]"), name, capability, out);
                }
            }
            Value::Object(node) => {
                if let Some(annotation) = node.get("x-telo-scope") {
                    let reason = scope_annotation_problem(annotation).or_else(|| opened_by_capability_problem(annotation, capability));
                    if let Some(reason) = reason {
                        let path = format!("{at}.x-telo-scope");
                        out.push(ScopeSlotProblem {
                            message: format!("'{name}' declares `x-telo-scope` at '{path}' that it cannot honour: {reason}."),
                            path,
                        });
                    }
                }
                for (key, child) in node {
                    if key != "x-telo-scope" {
                        scan(child, &join_key(at, key), name, capability, out);
                    }
                }
            }
            _ => {}
        }
    }
    scan(schema, "schema", &name, capability, &mut out);
    out
}
