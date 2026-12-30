//! `x-telo-ref` `outputTo: { slot, member, from?, alsoReadBy? }` — a reference slot whose target's output the
//! declaring resource hands to the target of a sibling slot. A PARTIAL twin of
//! `../../nodejs/src/output-to-slot.ts`: the annotation's own form (`outputToProblems`,
//! `X_TELO_REF_INVALID_OUTPUT_TO`), the sibling path read through what the caller gives it — a
//! reading that cannot say leaves the pointer unjudged. The resource half (`outputToComparison`),
//! which holds a source's output to the member it fills, has no twin here.

use std::collections::HashSet;

use serde_json::Value;

use crate::completed_when_slot::FollowSibling;
use crate::manifest_navigation::property_schemas;
use crate::ref_slot::{is_json_pointer, is_ref_slot, is_sibling_pointer, read_output_to, RefOutputTo};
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
        Some(output_to) => {
            let optional: String = [("from", &output_to.from), ("alsoReadBy", &output_to.also_read_by)]
                .into_iter()
                .filter_map(|(key, value)| value.as_ref().map(|value| format!(", {key}: {value}")))
                .collect();
            format!("{{ slot: {}, member: {}{optional} }}", output_to.slot, output_to.member)
        }
        None => json_stringify(Some(value)),
    }
}

/// What refuses an `outputTo` whose `slot` and `member` read but whose `from` or `alsoReadBy` is
/// no JSON Pointer.
fn malformed_pointer(value: &Value) -> Option<String> {
    let mut rest = value.as_object()?.clone();
    let from = rest.shift_remove("from");
    let also_read_by = rest.shift_remove("alsoReadBy");
    read_output_to(&Value::Object(rest))?;
    if let Some(from) = from.filter(|from| !from.as_str().is_some_and(is_json_pointer)) {
        return Some(format!(
            "its 'from' {} is no JSON Pointer into the source's output: write one as '/items', or leave 'from' out to hand over the whole output",
            json_stringify(Some(&from))
        ));
    }
    also_read_by.filter(|pointer| !pointer.as_str().is_some_and(is_sibling_pointer)).map(|pointer| {
        format!(
            "its 'alsoReadBy' {} is no JSON Pointer to a sibling field: write one as '/links', or leave 'alsoReadBy' out where no other field reads the output",
            json_stringify(Some(&pointer))
        )
    })
}

const CONTEXT_REF_FROM: &str = "x-telo-context-ref-from";

/// Whether `field`'s context types a binding from the sibling slot `key`.
fn reads_slot(field: &Value, key: &str) -> bool {
    let bindings = field.get("x-telo-context").and_then(|context| context.get("properties")).and_then(Value::as_object);
    bindings.into_iter().flat_map(|bindings| bindings.values()).any(|binding| {
        let paths: Vec<&str> = match binding.get(CONTEXT_REF_FROM) {
            Some(Value::String(path)) => vec![path],
            Some(Value::Array(paths)) => match paths.iter().map(Value::as_str).collect() {
                Some(paths) => paths,
                None => return false,
            },
            _ => return false,
        };
        // A path holding an empty segment is malformed, and with it the whole value.
        !paths.iter().any(|path| path.split('/').any(str::is_empty)) && paths.iter().any(|path| path.split('/').next() == Some(key))
    })
}

/// Every misdirected `outputTo` of one schema document: a value that is not `{ slot, member }`
/// with a JSON Pointer and a member name (or carries another key), a pointer naming nothing in
/// the object enclosing the slot, naming the slot itself, or naming a field that is no reference
/// slot; an `alsoReadBy` naming nothing, the slot itself or the `slot` target, or a field whose
/// context types no binding from this slot. `name` names the document in each message, `at` the schema's path in it.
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

        fn judge(&mut self, enclosing: &'a Value, slot: &'a Value, key: &str, slot_path: &str) {
            for (annotation, path) in carriers(slot, slot_path) {
                let Some(value) = annotation.get("outputTo") else { continue };
                let Some(output_to) = read_output_to(value) else {
                    let reason = malformed_pointer(value).unwrap_or_else(|| {
                        "it must be '{ slot: <JSON Pointer to a sibling reference slot>, member: <input member>, from?: <JSON Pointer into the output>, alsoReadBy?: <JSON Pointer to the sibling field reading the same output> }', as '{ slot: /verifier, member: presentation }'; anything else reads as absent, so the output would feed nothing".to_string()
                    });
                    self.refuse(slot_path, &path, value, &reason);
                    continue;
                };
                let extra: Vec<String> = value
                    .as_object()
                    .into_iter()
                    .flat_map(|object| object.keys())
                    .filter(|key| !matches!(key.as_str(), "slot" | "member" | "from" | "alsoReadBy"))
                    .map(|key| format!("'{key}'"))
                    .collect();
                if !extra.is_empty() {
                    self.refuse(slot_path, &path, value, &format!("it carries {}, and takes only 'slot', 'member', 'from' and 'alsoReadBy'", extra.join(", ")));
                    continue;
                }
                let ends = (self.follow)(enclosing, Some(self.document), &pointer_segments(&output_to.slot));
                for target in ends.into_iter().flatten() {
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
                self.judge_also_read_by(enclosing, key, slot_path, &path, value, &output_to);
            }
        }

        fn judge_also_read_by(&mut self, enclosing: &'a Value, key: &str, slot_path: &str, path: &str, value: &Value, output_to: &RefOutputTo) {
            let Some(pointer) = &output_to.also_read_by else { return };
            let segments = pointer_segments(pointer);
            if segments.len() == 1 && segments[0] == key {
                return self.refuse(slot_path, path, value, &format!("its 'alsoReadBy' '{pointer}' names the slot itself"));
            }
            if *pointer == output_to.slot {
                let reason = format!("its 'alsoReadBy' '{pointer}' names the slot the output is handed to, which 'slot' already says");
                return self.refuse(slot_path, path, value, &reason);
            }
            // A context may stand beside the reference a field is, which following drops.
            if segments.len() == 1 && property_schemas(enclosing).iter().any(|(name, field)| *name == segments[0] && reads_slot(field, key)) {
                return;
            }
            let Some(ends) = (self.follow)(enclosing, Some(self.document), &segments) else { return };
            for field in ends {
                match field {
                    None => self.refuse(slot_path, path, value, &format!("the object enclosing the slot declares nothing at its 'alsoReadBy' '{pointer}'")),
                    Some(field) if segments.len() > 1 || !reads_slot(field, key) => self.refuse(
                        slot_path,
                        path,
                        value,
                        &format!("its 'alsoReadBy' '{pointer}' reads nothing of the output: no binding of its 'x-telo-context' has an '{CONTEXT_REF_FROM}' starting at '{key}'"),
                    ),
                    Some(_) => {}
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
                        self.judge(node, slot, key, &format!("{path}.properties.{key}"));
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
