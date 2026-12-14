//! `x-telo-ref` `completedWhen: <pointer>` — a reference slot whose target obtains every input its
//! argument map leaves unbound, where a boolean sibling of the slot holds `true`. Mirrors
//! `../../nodejs/src/completed-when-slot.ts`, the annotation's strict half: the pointer names a
//! sibling of the object enclosing the slot that the schema declares `type: boolean`, and the slot
//! declares the `inputs:` map it completes — `X_TELO_REF_INVALID_COMPLETED_WHEN`. The sibling path
//! is read through what the caller gives it; a reading that cannot say leaves the pointer unjudged.

use std::collections::HashSet;

use serde_json::Value;

use crate::schema_error_report::json_stringify;
use crate::schema_reference::follow_schema_references;

pub const COMPLETED_WHEN_CODE: &str = "X_TELO_REF_INVALID_COMPLETED_WHEN";

/// The nodes following `segments` from `node`, written in `document`, ends at, references
/// followed — each `None` where the path names nothing; `None` where the reading cannot say.
pub type FollowSibling<'f, 'a> = dyn Fn(&'a Value, Option<&'a Value>, &[String]) -> Option<Vec<Option<&'a Value>>> + 'f;

/// A misdirected `completedWhen`, and the slot its message quotes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompletedWhenProblem {
    /// Schema path of the annotation, from `at`.
    pub path: String,
    pub message: String,
    pub slot_path: String,
}

/// `^(\/([^/~]|~[01])+)+$`: one or more non-empty segments, every `~` escaped.
fn is_pointer(value: &str) -> bool {
    value.starts_with('/') && value[1..].split('/').all(|segment| !segment.is_empty()) && crate::ref_slot::is_json_pointer(value)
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

/// Every misdirected `completedWhen` of one schema document: a value that is no JSON Pointer, a
/// slot declaring no `inputs:`, a pointer naming no sibling the schema declares `type: boolean`,
/// or a slot that is no property of an object schema. `name` names the document in each message,
/// `at` the schema's path in it.
pub fn completed_when_problems<'a>(schema: &'a Value, name: &str, at: &str, follow: &FollowSibling<'_, 'a>) -> Vec<CompletedWhenProblem> {
    let mut problems = Vec::new();
    if !schema.is_object() {
        return problems;
    }
    struct Walk<'w, 'f, 'a> {
        document: &'a Value,
        name: &'w str,
        follow: &'w FollowSibling<'f, 'a>,
        problems: Vec<CompletedWhenProblem>,
        as_property: HashSet<*const Value>,
        declaring: Vec<(&'a Value, String)>,
        seen: HashSet<*const Value>,
        claimed: HashSet<*const Value>,
    }
    impl<'a> Walk<'_, '_, 'a> {
        fn refuse(&mut self, slot_path: &str, annotation_path: &str, value: &Value, reason: &str) {
            let written = match value {
                Value::String(text) => text.clone(),
                other => json_stringify(Some(other)),
            };
            self.problems.push(CompletedWhenProblem {
                path: format!("{annotation_path}.x-telo-ref.completedWhen"),
                message: format!("{}: x-telo-ref at '{slot_path}' declares 'completedWhen: {written}', but {reason}.", self.name),
                slot_path: slot_path.to_string(),
            });
        }

        fn judge(&mut self, enclosing: &'a Value, slot: &'a Value, slot_path: &str) {
            self.as_property.insert(slot as *const Value);
            for (annotation, path) in carriers(slot, slot_path) {
                let Some(pointer) = annotation.get("completedWhen") else { continue };
                let Some(text) = pointer.as_str().filter(|text| is_pointer(text)) else {
                    self.refuse(slot_path, &path, pointer, "it must be a JSON Pointer naming a boolean sibling of the slot, as '/prompt'");
                    continue;
                };
                if !annotation.get("inputs").is_some_and(Value::is_string) {
                    self.refuse(slot_path, &path, pointer, "the slot declares no 'inputs:' argument map for its target to complete");
                    continue;
                }
                let Some(ends) = (self.follow)(enclosing, Some(self.document), &pointer_segments(text)) else { continue };
                for sibling in ends {
                    match sibling {
                        None => self.refuse(slot_path, &path, pointer, &format!("the object enclosing the slot declares nothing at '{text}'")),
                        Some(sibling) if sibling.get("type").and_then(Value::as_str) != Some("boolean") => {
                            self.refuse(slot_path, &path, pointer, &format!("'{text}' is not declared 'type: boolean'"))
                        }
                        Some(_) => {}
                    }
                }
            }
        }

        fn visit(&mut self, node: &'a Value, path: &str) {
            if !node.is_object() || !self.seen.insert(node as *const Value) {
                return;
            }
            // A branch carrying the annotation is its slot's, judged with it.
            for key in ["anyOf", "oneOf"] {
                for branch in node.get(key).and_then(Value::as_array).into_iter().flatten() {
                    if branch.is_object() && branch.get("x-telo-ref").is_some() {
                        self.claimed.insert(branch as *const Value);
                    }
                }
            }
            if !self.claimed.contains(&(node as *const Value))
                && carriers(node, path).iter().any(|(annotation, _)| annotation.contains_key("completedWhen"))
            {
                self.declaring.push((node, path.to_string()));
            }
            if let Some(properties) = node.get("properties").and_then(Value::as_object) {
                for (key, child) in properties {
                    // The slot is judged where its annotation is written: a local pointer is this
                    // document's own, a named shape's annotation its own check's.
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
    let mut walk = Walk {
        document: schema,
        name,
        follow,
        problems: Vec::new(),
        as_property: HashSet::new(),
        declaring: Vec::new(),
        seen: HashSet::new(),
        claimed: HashSet::new(),
    };
    walk.visit(schema, at);
    for (node, path) in std::mem::take(&mut walk.declaring) {
        if walk.as_property.contains(&(node as *const Value)) {
            continue;
        }
        for (annotation, annotation_path) in carriers(node, &path) {
            let Some(value) = annotation.get("completedWhen") else { continue };
            walk.refuse(&path, &annotation_path, value, "the slot is no property of an object schema, so it has no sibling to read");
        }
    }
    problems.append(&mut walk.problems);
    problems
}
