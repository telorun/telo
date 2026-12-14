//! `x-telo-ref` `outputTo: { slot, member, from? }` — a reference slot whose target's output the
//! declaring resource hands to the target of a sibling slot. A PARTIAL twin of
//! `../../nodejs/src/output-to-slot.ts`: the annotation's own form (`outputToProblems`,
//! `X_TELO_REF_INVALID_OUTPUT_TO`), the sibling path read through what the caller gives it — a
//! reading that cannot say leaves the pointer unjudged. The resource half (`outputToComparison`),
//! which holds a source's output to the member it fills, has no twin here.

use std::collections::HashSet;

use serde_json::Value;

use crate::completed_when_slot::FollowSibling;
use crate::ref_slot::{is_json_pointer, is_ref_slot, read_output_to};
use crate::schema_error_report::json_stringify;
use crate::schema_reference::follow_schema_references;

pub const OUTPUT_TO_CODE: &str = "X_TELO_REF_INVALID_OUTPUT_TO";

/// A misdirected `outputTo`, and the slot its message quotes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputToProblem {
    /// Schema path of the annotation, from `at`.
    pub path: String,
    pub message: String,
    pub slot_path: String,
}

fn pointer_segments(pointer: &str) -> Vec<String> {
    pointer[1..].split('/').map(|token| token.replace("~1", "/").replace("~0", "~")).collect()
}

/// The node and its `anyOf` / `oneOf` branches carrying an `x-telo-ref` object, each with the
/// schema path of its annotation.
fn carriers<'v>(node: &'v Value, path: &str) -> Vec<(&'v serde_json::Map<String, Value>, String)> {
    let mut out = Vec::new();
    if let Some(annotation) = node.get("x-telo-ref").and_then(Value::as_object) {
        out.push((annotation, path.to_string()));
    }
    for key in ["anyOf", "oneOf"] {
        for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
            if let Some(annotation) = branch.as_object().and_then(|branch| branch.get("x-telo-ref")).and_then(Value::as_object) {
                out.push((annotation, format!("{path}.{key}[{i}]")));
            }
        }
    }
    out
}

/// How a message writes an `outputTo` value.
fn written(value: &Value) -> String {
    match read_output_to(value) {
        Some(output_to) => match &output_to.from {
            Some(from) => format!("{{ slot: {}, member: {}, from: {from} }}", output_to.slot, output_to.member),
            None => format!("{{ slot: {}, member: {} }}", output_to.slot, output_to.member),
        },
        None => json_stringify(Some(value)),
    }
}

/// An `outputTo` whose `slot` and `member` read but whose `from` is no JSON Pointer.
fn malformed_from(value: &Value) -> bool {
    let Some(object) = value.as_object() else { return false };
    let Some(from) = object.get("from") else { return false };
    if from.as_str().is_some_and(is_json_pointer) {
        return false;
    }
    let mut rest = object.clone();
    rest.shift_remove("from");
    read_output_to(&Value::Object(rest)).is_some()
}

/// Every misdirected `outputTo` of one schema document: a value that is not `{ slot, member }`
/// with a JSON Pointer and a member name (or carries another key), a pointer naming nothing in
/// the object enclosing the slot, naming the slot itself, or naming a field that is no reference
/// slot. `name` names the document in each message, `at` the schema's path in it.
pub fn output_to_problems<'a>(schema: &'a Value, name: &str, at: &str, follow: &FollowSibling<'_, 'a>) -> Vec<OutputToProblem> {
    if !schema.is_object() {
        return Vec::new();
    }
    struct Walk<'w, 'f, 'a> {
        document: &'a Value,
        name: &'w str,
        follow: &'w FollowSibling<'f, 'a>,
        problems: Vec<OutputToProblem>,
        seen: HashSet<*const Value>,
    }
    impl<'a> Walk<'_, '_, 'a> {
        fn refuse(&mut self, slot_path: &str, annotation_path: &str, value: &Value, reason: &str) {
            self.problems.push(OutputToProblem {
                path: format!("{annotation_path}.x-telo-ref.outputTo"),
                message: format!("{}: x-telo-ref at '{slot_path}' declares 'outputTo: {}', but {reason}.", self.name, written(value)),
                slot_path: slot_path.to_string(),
            });
        }

        fn judge(&mut self, enclosing: &'a Value, slot: &'a Value, slot_path: &str) {
            for (annotation, path) in carriers(slot, slot_path) {
                let Some(value) = annotation.get("outputTo") else { continue };
                let Some(output_to) = read_output_to(value) else {
                    let reason = if malformed_from(value) {
                        format!(
                            "its 'from' {} is no JSON Pointer into the source's output: write one as '/items', or leave 'from' out to hand over the whole output",
                            json_stringify(value.get("from"))
                        )
                    } else {
                        "it must be '{ slot: <JSON Pointer to a sibling reference slot>, member: <input member>, from?: <JSON Pointer into the output> }', as '{ slot: /verifier, member: presentation }'; anything else reads as absent, so the output would feed nothing".to_string()
                    };
                    self.refuse(slot_path, &path, value, &reason);
                    continue;
                };
                let extra: Vec<String> = value
                    .as_object()
                    .into_iter()
                    .flat_map(|object| object.keys())
                    .filter(|key| !matches!(key.as_str(), "slot" | "member" | "from"))
                    .map(|key| format!("'{key}'"))
                    .collect();
                if !extra.is_empty() {
                    self.refuse(slot_path, &path, value, &format!("it carries {}, and takes only 'slot', 'member' and 'from'", extra.join(", ")));
                    continue;
                }
                let Some(ends) = (self.follow)(enclosing, Some(self.document), &pointer_segments(&output_to.slot)) else { continue };
                for target in ends {
                    match target {
                        None => self.refuse(slot_path, &path, value, &format!("the object enclosing the slot declares nothing at '{}'", output_to.slot)),
                        Some(target) if std::ptr::eq(target, slot) => {
                            self.refuse(slot_path, &path, value, &format!("'{}' names the slot itself", output_to.slot))
                        }
                        Some(target) if !is_ref_slot(target) => self.refuse(
                            slot_path,
                            &path,
                            value,
                            &format!("'{}' is not a reference slot, so nothing takes the output", output_to.slot),
                        ),
                        Some(_) => {}
                    }
                }
            }
        }

        fn visit(&mut self, node: &'a Value, path: &str) {
            if !node.is_object() || !self.seen.insert(node as *const Value) {
                return;
            }
            if let Some(properties) = node.get("properties").and_then(Value::as_object) {
                for (key, child) in properties {
                    // The slot is judged where its annotation is written.
                    if child.is_object() {
                        let (slot, _) = follow_schema_references(child, Some(self.document), None);
                        self.judge(node, slot, &format!("{path}.properties.{key}"));
                    }
                }
            }
            for map in ["properties", "patternProperties", "$defs", "definitions"] {
                if let Some(children) = node.get(map).and_then(Value::as_object) {
                    for (key, child) in children {
                        self.visit(child, &format!("{path}.{map}.{key}"));
                    }
                }
            }
            if let Some(additional) = node.get("additionalProperties") {
                self.visit(additional, &format!("{path}.additionalProperties"));
            }
            match node.get("items") {
                Some(Value::Array(items)) => {
                    for (i, item) in items.iter().enumerate() {
                        self.visit(item, &format!("{path}.items[{i}]"));
                    }
                }
                Some(items) => self.visit(items, &format!("{path}.items")),
                None => {}
            }
            for key in ["anyOf", "oneOf", "allOf"] {
                for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
                    self.visit(branch, &format!("{path}.{key}[{i}]"));
                }
            }
        }
    }
    let mut walk = Walk { document: schema, name, follow, problems: Vec::new(), seen: HashSet::new() };
    walk.visit(schema, at);
    walk.problems
}
