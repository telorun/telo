//! Static validation of the `x-telo-ref` annotation itself — the strict half of the accessor
//! split: the raw annotation read for what the lenient reader would silently absorb. A PARTIAL
//! twin of `../../nodejs/src/validate-ref-slots.ts`: every refusal of one annotation
//! (`X_TELO_REF_MISSING_KIND`, `X_TELO_REF_MISSING_USE`, `X_TELO_REF_INVALID_USE`,
//! `X_TELO_REF_INVALID_THROWS_THROUGH`, `X_TELO_REF_INVALID_OUTPUT_TYPE`,
//! `X_TELO_REF_INVALID_INPUT_TYPE`, `X_TELO_REF_UNKNOWN_KEY`), branches disagreeing on their use
//! (`X_TELO_REF_USE_CONFLICT`) and a `restInputs` naming no source
//! (`X_TELO_REF_INVALID_REST_INPUTS`), over a definition's schema, a slot admitting a task while
//! declaring what the holder passes or what it does with the answer (`slotRoleProblems`), and the
//! walk every slot reader reports along (`forEachRefSlotNode`), and an argument map that may be omitted
//! with no literal to be judged as (`ARGUMENT_MAP_DEFAULT_INVALID`, `argument_map_default`).
//! `untypedCallableSlotIssues` and the dynamic selector, which read the callable signatures and
//! the call graph, have no twin here.

use std::collections::HashSet;

use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::argument_map_default::argument_map_default_problems;
use crate::manifest_schemas::expanded_for_reach;
use crate::output_to_slot::OUTPUT_TO_CODE;
use crate::passes_slot::PASSES_CODE;
use crate::ref_slot::{is_holder_input_type, is_ref_use, is_rest_inputs, ref_slot_call_keys, ref_slot_kinds, REF_USES, REST_INPUTS};
use crate::role_roster::{entry_point_of, EntryPoint};
use crate::schema_error_report::{js_string, json_stringify};

/// One refusal of an annotation: its code, the schema path of the slot, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefSlotIssue {
    pub code: &'static str,
    /// Schema path of the slot.
    pub path: String,
    pub message: String,
}

pub const ARGUMENT_MAP_DEFAULT_CODE: &str = "ARGUMENT_MAP_DEFAULT_INVALID";

pub const REST_INPUTS_CODE: &str = "X_TELO_REF_INVALID_REST_INPUTS";

/// Every key the structured `x-telo-ref` form accepts — the write side of `readRefSlot`'s read
/// side.
const REF_ANNOTATION_KEYS: [&str; 12] = [
    "kind",
    "use",
    "inputs",
    "inputType",
    "restInputs",
    "completedWhen",
    "throwsThrough",
    "outputType",
    "outputTo",
    "observes",
    "callsCoReferrers",
    "passes",
];

/// Raw `use` tokens carried by one annotation value: scalar, list, and every case of a case map,
/// unfiltered so a typo is visible.
fn raw_use_tokens(use_: Option<&Value>) -> Vec<&Value> {
    match use_ {
        None => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(object)) => match object.get("cases") {
            Some(Value::Object(cases)) => cases
                .values()
                .flat_map(|case| match case {
                    Value::Array(items) => items.iter().collect::<Vec<_>>(),
                    other => vec![other],
                })
                .collect(),
            Some(Value::Array(cases)) => cases
                .iter()
                .flat_map(|case| match case {
                    Value::Array(items) => items.iter().collect::<Vec<_>>(),
                    other => vec![other],
                })
                .collect(),
            _ => Vec::new(),
        },
        Some(other) => vec![other],
    }
}

/// The declared fixed uses of one annotation (scalar or list form only).
fn declared_uses(use_: Option<&Value>) -> Vec<String> {
    match use_ {
        Some(value) if is_ref_use(value) => vec![value.as_str().unwrap_or_default().to_string()],
        Some(Value::Array(items)) => items.iter().filter(|item| is_ref_use(item)).filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// Whether a `kind` names something: a non-empty text, or a list holding one.
fn has_kind(kind: Option<&Value>) -> bool {
    match kind {
        Some(Value::String(kind)) => !kind.is_empty(),
        Some(Value::Array(kinds)) => kinds.iter().any(|kind| kind.as_str().is_some_and(|kind| !kind.is_empty())),
        _ => false,
    }
}

fn check_annotation(annotation: Option<&Value>, path: &str, issues: &mut Vec<RefSlotIssue>) -> Option<Vec<String>> {
    let obj = annotation?.as_object()?;
    let mut push = |code: &'static str, message: String| issues.push(RefSlotIssue { code, path: path.to_string(), message });
    if !has_kind(obj.get("kind")) {
        push(
            "X_TELO_REF_MISSING_KIND",
            format!(
                "x-telo-ref at '{path}' declares no 'kind'. The structured form is '{{ kind: <Alias>.<Kind> | [<kinds>], use: <use> }}' — without a kind the slot constrains nothing and the editor has nothing to pick against."
            ),
        );
    }
    let valid_uses = REF_USES.join(", ");
    let use_ = obj.get("use");
    match use_ {
        None => push(
            "X_TELO_REF_MISSING_USE",
            format!(
                "x-telo-ref at '{path}' declares no 'use'. The structured form must say what the declaring resource does with the target — one of: {valid_uses} — or a '{{ by, cases }}' map when a sibling config field selects the mode. Only the legacy bare-string spelling ('x-telo-ref: <Kind>') may omit it."
            ),
        ),
        Some(value) => {
            for token in raw_use_tokens(Some(value)) {
                if is_ref_use(token) {
                    continue;
                }
                push(
                    "X_TELO_REF_INVALID_USE",
                    format!(
                        "x-telo-ref at '{path}' declares unrecognized use '{}'. Valid uses: {valid_uses}. An unrecognized token would silently degrade the slot to the legacy no-use reading.",
                        js_string(token)
                    ),
                );
            }
            if let Some(case_map) = value.as_object().filter(|map| map.contains_key("by")) {
                if !case_map.get("by").and_then(Value::as_str).is_some_and(|by| by.starts_with('/')) {
                    push(
                        "X_TELO_REF_INVALID_USE",
                        format!(
                            "x-telo-ref at '{path}' has a 'use' case map whose 'by' is not a JSON Pointer. 'by' names a sibling field of the object enclosing the slot, e.g. '/detach'."
                        ),
                    );
                }
            }
        }
    }
    if let Some(value) = obj.get("throwsThrough").filter(|value| !value.is_boolean()) {
        push(
            "X_TELO_REF_INVALID_THROWS_THROUGH",
            format!(
                "x-telo-ref at '{path}' declares 'throwsThrough: {}', which is not a boolean. Only 'true' declares that throws from this slot's target surface through the declaring resource; anything else reads as absent, which silently stops its catch list from enclosing what it holds.",
                json_stringify(Some(value))
            ),
        );
    }
    if let Some(value) = obj.get("outputType").filter(|value| !value.is_object()) {
        push(
            "X_TELO_REF_INVALID_OUTPUT_TYPE",
            format!(
                "x-telo-ref at '{path}' declares 'outputType: {}', which is not a JSON Schema object. It names the shape the target's output must have (e.g. '{{ type: object, required: [output] }}'); anything else reads as absent, so the slot would accept a target returning anything.",
                json_stringify(Some(value))
            ),
        );
    }
    if let Some(value) = obj.get("inputType").filter(|value| !is_holder_input_type(value)) {
        push(
            "X_TELO_REF_INVALID_INPUT_TYPE",
            format!(
                "x-telo-ref at '{path}' declares 'inputType: {}', which is not a JSON Schema object naming the members the holder passes under 'properties' (e.g. '{{ properties: {{ time: {{ x-telo-type: Telo.Timestamp }} }} }}'); anything else reads as absent, so the target would be judged as if the author's map were the whole call.",
                json_stringify(Some(value))
            ),
        );
    }
    let mut known: Vec<&str> = REF_ANNOTATION_KEYS.to_vec();
    known.sort_unstable();
    let known = known.join(", ");
    for key in obj.keys() {
        if REF_ANNOTATION_KEYS.contains(&key.as_str()) {
            continue;
        }
        push(
            "X_TELO_REF_UNKNOWN_KEY",
            format!(
                "x-telo-ref at '{path}' declares unrecognized key '{key}'. Known keys: {known}. An unrecognized key is read by nothing, so it has exactly the effect of leaving it out."
            ),
        );
    }
    Some(declared_uses(use_))
}

/// True when a node is a reference slot: it carries `x-telo-ref` directly or on an `anyOf` /
/// `oneOf` branch.
fn carries_ref_annotation(node: &serde_json::Map<String, Value>) -> bool {
    node.contains_key("x-telo-ref")
        || ["anyOf", "oneOf"].iter().any(|key| {
            node.get(*key)
                .and_then(Value::as_array)
                .is_some_and(|branches| branches.iter().any(|branch| branch.get("x-telo-ref").is_some()))
        })
}

/// Every reference-slot node of a definition schema, with its schema path: a node carrying an
/// `x-telo-ref` directly or on an `anyOf` / `oneOf` branch (the SLOT is the node holding the
/// branches, so a branch is never reported twice).
pub fn for_each_ref_slot_node<'v>(schema: &'v Value, path: &str, on_slot: &mut dyn FnMut(&'v Value, &str)) {
    fn walk<'v>(node: &'v Value, path: &str, claimed: &mut HashSet<*const Value>, on_slot: &mut dyn FnMut(&'v Value, &str)) {
        match node {
            Value::Array(items) => {
                for (i, item) in items.iter().enumerate() {
                    walk(item, &format!("{path}[{i}]"), claimed, on_slot);
                }
            }
            Value::Object(obj) => {
                if carries_ref_annotation(obj) && !claimed.contains(&(node as *const Value)) {
                    on_slot(node, path);
                    for key in ["anyOf", "oneOf"] {
                        for branch in obj.get(key).and_then(Value::as_array).into_iter().flatten() {
                            if branch.is_object() || branch.is_array() {
                                claimed.insert(branch as *const Value);
                            }
                        }
                    }
                }
                for (key, value) in obj {
                    if key == "x-telo-ref" || key == "examples" || key == "default" {
                        continue;
                    }
                    walk(value, &append_concrete_key(path, key), claimed, on_slot);
                }
            }
            _ => {}
        }
    }
    walk(schema, path, &mut HashSet::new(), on_slot);
}

/// Every `x-telo-ref` of a schema whose `restInputs` is not one of [`REST_INPUTS`]: read as
/// absent, it would leave a required input the holder does not pass refused as unsatisfiable.
pub fn rest_inputs_problems(schema: &Value, at: &str) -> Vec<RefSlotIssue> {
    let mut out = Vec::new();
    let mut judge = |annotation: Option<&Value>, path: &str| {
        let Some(value) = annotation.and_then(Value::as_object).and_then(|annotation| annotation.get("restInputs")) else { return };
        if is_rest_inputs(value) {
            return;
        }
        out.push(RefSlotIssue {
            code: REST_INPUTS_CODE,
            path: path.to_string(),
            message: format!(
                "x-telo-ref at '{path}' declares 'restInputs: {}', which names no source of the target's remaining inputs. Known: {} — the inputs the holder does not pass and the 'inputs:' map does not fill arrive per call as data. Anything else reads as absent, so a required one would be refused as unsatisfiable.",
                json_stringify(Some(value)),
                REST_INPUTS.join(", ")
            ),
        });
    };
    for_each_ref_slot_node(schema, at, &mut |node, path| {
        judge(node.get("x-telo-ref"), path);
        for key in ["anyOf", "oneOf"] {
            for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
                if branch.is_object() || branch.is_array() {
                    judge(branch.get("x-telo-ref"), &format!("{path}.{key}[{i}]"));
                }
            }
        }
    });
    out
}

/// What a slot declares about a call against the roles its kinds admit: a slot admitting a role
/// entered through `run` — with no arguments, answering nothing — declares nothing the holder passes
/// (`passes`, `restInputs`, `inputType`) and nothing about an answer (`outputType`, `outputTo`). Each
/// is refused under that key's own code. `roles_of` answers the roles a slot kind admits, or `None`
/// while it is unresolved; it is asked only of a slot declaring one of those keys.
pub fn slot_role_problems(schema: &Value, label: &str, roles_of: &dyn Fn(&str) -> Option<Vec<String>>) -> Vec<RefSlotIssue> {
    let mut out = Vec::new();
    for_each_ref_slot_node(schema, "schema", &mut |node, path| {
        let keys = ref_slot_call_keys(node);
        if !(keys.passes || keys.rest_inputs || keys.input_type || keys.output_type || keys.output_to) {
            return;
        }
        let mut roles: Vec<String> = Vec::new();
        for kind in ref_slot_kinds(node).unwrap_or_default() {
            for role in roles_of(&kind).unwrap_or_default() {
                if !roles.contains(&role) {
                    roles.push(role);
                }
            }
        }
        let Some(task) = roles.iter().find(|role| entry_point_of(Some(role)) == Some(EntryPoint::Run)) else { return };
        let mut refuse = |code: &'static str, key: &str, why: &str| {
            let does = if key.starts_with("output") { "uses the answer" } else { "passes arguments" };
            out.push(RefSlotIssue {
                code,
                path: path.to_string(),
                message: format!(
                    "{label}: x-telo-ref at '{path}' declares '{key}', but its kind admits '{task}', which {why} — name 'Telo.Operation', or a kind extending it, where the holder {does}."
                ),
            });
        };
        if keys.passes {
            refuse(PASSES_CODE, "passes", "is entered with no arguments");
        }
        if keys.rest_inputs {
            refuse(REST_INPUTS_CODE, "restInputs", "is entered with no arguments");
        }
        if keys.input_type {
            refuse("X_TELO_REF_INVALID_INPUT_TYPE", "inputType", "is entered with no arguments");
        }
        if keys.output_type {
            refuse("X_TELO_REF_INVALID_OUTPUT_TYPE", "outputType", "answers nothing");
        }
        if keys.output_to {
            refuse(OUTPUT_TO_CODE, "outputTo", "answers nothing");
        }
    });
    out
}

/// Schema-level checks over one definition or abstract document.
pub fn validate_ref_slot_declarations(definition: &Value) -> Vec<RefSlotIssue> {
    let mut issues = Vec::new();
    let Some(schema) = definition.get("schema").filter(|schema| schema.is_object() || schema.is_array()) else { return issues };
    for_each_ref_slot_node(schema, "schema", &mut |node, path| {
        let mut branch_uses: Vec<Vec<String>> = Vec::new();
        if let Some(own) = check_annotation(node.get("x-telo-ref"), path, &mut issues) {
            branch_uses.push(own);
        }
        for key in ["anyOf", "oneOf"] {
            for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
                if !(branch.is_object() || branch.is_array()) {
                    continue;
                }
                if let Some(declared) = check_annotation(branch.get("x-telo-ref"), &format!("{path}.{key}[{i}]"), &mut issues) {
                    branch_uses.push(declared);
                }
            }
        }
        let non_empty: Vec<&Vec<String>> = branch_uses.iter().filter(|uses| !uses.is_empty()).collect();
        if non_empty.len() > 1 {
            let sorted = |uses: &Vec<String>| {
                let mut uses = uses.clone();
                uses.sort();
                uses.join(",")
            };
            let first = sorted(non_empty[0]);
            if non_empty.iter().any(|uses| sorted(uses) != first) {
                let shown: Vec<String> = non_empty.iter().map(|uses| uses.join("|")).collect();
                issues.push(RefSlotIssue {
                    code: "X_TELO_REF_USE_CONFLICT",
                    path: path.to_string(),
                    message: format!(
                        "x-telo-ref branches at '{path}' declare disagreeing uses ({}). 'use' is a property of the slot, never of a branch — declare several acceptable kinds as one 'kind: [<kinds>]' list with one 'use'.",
                        shown.join(" vs ")
                    ),
                });
            }
        }
    });
    issues.extend(rest_inputs_problems(schema, "schema"));
    issues.extend(argument_map_default_problems(&expanded_for_reach(schema)).into_iter().map(|problem| RefSlotIssue {
        code: ARGUMENT_MAP_DEFAULT_CODE,
        path: if problem.location.is_empty() { "schema".to_string() } else { format!("schema.{}", problem.location) },
        message: problem.message,
    }));
    issues
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_slot_is_named_with_a_key_a_path_would_read_otherwise_in_quotes() {
        let slot = json!({ "x-telo-ref": { "kind": "Acme.Store" } });
        let schema = json!({ "properties": { "x.y": slot, "[z": { "items": slot }, "": { "additionalProperties": slot } } });
        let mut paths = Vec::new();
        for_each_ref_slot_node(&schema, "schema", &mut |_, path| paths.push(path.to_string()));
        assert_eq!(paths, [r#"schema.properties["x.y"]"#, r#"schema.properties["[z"].items"#, r#"schema.properties[""].additionalProperties"#]);
    }
}
