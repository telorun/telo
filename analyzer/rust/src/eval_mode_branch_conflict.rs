//! One property, one eval meaning per union: where `EVAL_MODE_BRANCH_CONFLICT` (static) and
//! `ERR_EVAL_MODE_BRANCH_CONFLICT` (a kernel, when it registers a kind) are located and worded. A
//! PARTIAL twin of `../../nodejs/src/eval-mode-branch-conflict.ts`: the refusal of a pair a named
//! shape lies above (`evalModeBranchDeferredMessage`) is owed to slice 61, with the walk finding one.

use serde_json::Value;
use telorun_sdk_core::parse_canonical_type_schema_id;

use crate::eval_paths::{EvalAnnotation, EvalModeBranchConflict};
use crate::value_schema_walk::{render_value_path, PathSegment};

pub const EVAL_MODE_BRANCH_CONFLICT: &str = "EVAL_MODE_BRANCH_CONFLICT";

/// Where `target` sits in `root`, by identity.
fn pointer_to(root: &Value, target: &Value) -> Option<Vec<PathSegment>> {
    if std::ptr::eq(root, target) {
        return Some(Vec::new());
    }
    let beneath = |key: PathSegment, value: &Value| {
        let mut path = pointer_to(value, target)?;
        path.insert(0, key);
        Some(path)
    };
    match root {
        Value::Object(map) => map.iter().find_map(|(key, value)| beneath(PathSegment::Key(key.clone()), value)),
        Value::Array(items) => items.iter().enumerate().find_map(|(index, value)| beneath(PathSegment::Index(index), value)),
        _ => None,
    }
}

/// Where the union sits in the document holding it.
pub fn union_location(conflict: &EvalModeBranchConflict) -> Vec<PathSegment> {
    pointer_to(conflict.document, conflict.union).unwrap_or_default()
}

/// The differing branch's property in the document holding the union: the property itself where the
/// branch declares it directly, the branch otherwise.
pub fn conflict_location(conflict: &EvalModeBranchConflict) -> Vec<PathSegment> {
    let key = |name: &str| PathSegment::Key(name.to_string());
    let mut at = union_location(conflict);
    at.extend([key(conflict.keyword), PathSegment::Index(conflict.branch)]);
    let Some(branch) = conflict.union.get(conflict.keyword).and_then(|branches| branches.get(conflict.branch)) else { return at };
    let declared = |path: &[&str]| path.iter().try_fold(branch, |node, step| node.get(*step)).is_some_and(Value::is_object);
    match conflict.segment.as_str() {
        ".*" if declared(&["additionalProperties"]) => at.push(key("additionalProperties")),
        "[*]" if declared(&["items"]) => at.push(key("items")),
        ".*" | "[*]" => {}
        segment => {
            if let Some(name) = segment.strip_prefix('.').filter(|name| declared(&["properties", name])) {
                at.extend([key("properties"), key(name)]);
            }
        }
    }
    at
}

fn mode_text(mode: Option<&EvalAnnotation>) -> String {
    match mode {
        Some(EvalAnnotation::Delegated(environment)) => format!("delegated to '{environment}' (`x-telo-eval: {{ mode: delegated, environment }}`)"),
        Some(EvalAnnotation::Accessor) => "an accessor (`x-telo-eval: accessor`)".into(),
        Some(EvalAnnotation::Compile) => "evaluated at load (`x-telo-eval: compile`)".into(),
        Some(EvalAnnotation::Runtime) => "evaluated per call (`x-telo-eval: runtime`)".into(),
        None => "a literal (no `x-telo-eval`)".into(),
    }
}

/// The refusal, after `subject` — the document declaring the union, worded by the caller (`'Card'`, or
/// a kind reaching a named shape).
pub fn eval_mode_branch_conflict_message(conflict: &EvalModeBranchConflict, subject: &str) -> String {
    let mut at = union_location(conflict);
    at.insert(0, PathSegment::Key("schema".into()));
    let union = render_value_path(&at);
    let branch = format!("{}[{}]", conflict.keyword, conflict.branch);
    let other = format!("{}[{}]", conflict.keyword, conflict.other);
    let place = conflict.place.strip_prefix('.').unwrap_or(&conflict.place);
    let what = if place.is_empty() { "the union's own value".to_string() } else { format!("'{place}'") };
    let (meanings, differ, annotation) = match conflict.regions {
        Some((_, other_declares)) => {
            let declares = if other_declares {
                format!("{branch} and {other} declare different `x-telo-context` regions there")
            } else {
                format!("{branch} declares an `x-telo-context` region there and {other} declares none")
            };
            ("CEL contexts", declares, "x-telo-context")
        }
        None => {
            let (mode, other_mode) = (mode_text(conflict.mode.as_ref()), mode_text(conflict.other_mode.as_ref()));
            ("eval modes", format!("{branch} makes it {mode}, and {other} makes it {other_mode}"), "x-telo-eval")
        }
    };
    format!(
        "{subject} declares a union at '{union}' whose branches give {what} two {meanings}: {differ}. Every branch is read at one path before a value picks one, so a property means the same in each: give it the same `{annotation}` in every branch declaring it, or another name where it means something else."
    )
}

/// The named shape a conflict is in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictShape<'c> {
    /// Its canonical id, without a fragment.
    pub id: &'c str,
    pub module: &'c str,
    pub name: &'c str,
}

pub fn conflict_shape<'c>(conflict: &EvalModeBranchConflict<'c>) -> Option<ConflictShape<'c>> {
    let id = conflict.shape?;
    let (module, name) = parse_canonical_type_schema_id(id).unwrap_or(("", id));
    Some(ConflictShape { id, module, name })
}
