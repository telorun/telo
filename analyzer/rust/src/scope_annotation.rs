//! The one reader of an `x-telo-scope` annotation's value. Mirrors
//! `../../nodejs/src/scope-annotation.ts`.
//!
//! Three spellings: a region pointer (`"/steps"`), a list of them, and the object form
//! `{ regions: [...], openedBy: dispatch }`. Only the object form with `openedBy: dispatch` says
//! the scope is opened by an invocation of its holder.

use serde_json::Value;

use crate::role_roster::{entry_point_of, is_dispatched, role_roster};

use crate::schema_error_report::json_stringify;

/// What one `x-telo-scope` value declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeAnnotation {
    /// Every region pointer the annotation names, as written.
    pub regions: Vec<String>,
    /// The holder opens the scope from an invocation and hands it that invocation's inputs.
    pub opened_by_dispatch: bool,
}

const OBJECT_KEYS: [&str; 2] = ["regions", "openedBy"];

fn text_items(items: &[Value]) -> Vec<String> {
    items.iter().filter_map(Value::as_str).map(str::to_string).collect()
}

/// What `value` declares. A malformed value declares the regions it can be read for and is not
/// opened by dispatch; [`scope_annotation_problem`] says why.
pub fn read_scope_annotation(value: &Value) -> ScopeAnnotation {
    match value {
        Value::String(region) => ScopeAnnotation { regions: vec![region.clone()], opened_by_dispatch: false },
        Value::Array(items) => ScopeAnnotation { regions: text_items(items), opened_by_dispatch: false },
        Value::Object(object) => ScopeAnnotation {
            regions: object.get("regions").and_then(Value::as_array).map(|items| text_items(items)).unwrap_or_default(),
            opened_by_dispatch: object.get("openedBy").and_then(Value::as_str) == Some("dispatch")
                && scope_annotation_problem(value).is_none(),
        },
        _ => ScopeAnnotation { regions: Vec::new(), opened_by_dispatch: false },
    }
}

/// Why the object form of `value` is malformed, when it is. The string and list forms are judged
/// by the annotation's own schema.
pub fn scope_annotation_problem(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    let unknown: Vec<String> = object.keys().filter(|key| !OBJECT_KEYS.contains(&key.as_str())).map(|key| format!("`{key}`")).collect();
    if !unknown.is_empty() {
        return Some(format!("the object form takes only `regions` and `openedBy`, not {}", unknown.join(", ")));
    }
    let regions_ok = object
        .get("regions")
        .and_then(Value::as_array)
        .is_some_and(|regions| !regions.is_empty() && regions.iter().all(Value::is_string));
    if !regions_ok {
        return Some("`regions` must be a non-empty list of JSON Pointers".to_string());
    }
    match object.get("openedBy") {
        None => None,
        Some(Value::String(mode)) if mode == "dispatch" => None,
        Some(other) => Some(format!("`openedBy` takes only `dispatch`, not {}", json_stringify(Some(other)))),
    }
}

/// Why a kind of role `role` cannot declare a scope opened by dispatch, when it cannot: only a kind
/// whose role is entered by `invoke`, `run` or `start` is dispatched. A role not yet known (an
/// ancestor not resolved) is not judged.
pub fn opened_by_role_problem(value: &Value, role: Option<&str>) -> Option<String> {
    let object = value.as_object()?;
    if object.get("openedBy").and_then(Value::as_str) != Some("dispatch") {
        return None;
    }
    let role = role?;
    if is_dispatched(entry_point_of(Some(role))) {
        return None;
    }
    let mut dispatched: Vec<&str> =
        role_roster().iter().filter(|entry| entry.declarable && is_dispatched(entry.entry_point)).map(|entry| entry.name.as_str()).collect();
    dispatched.sort();
    Some(format!(
        "`openedBy: dispatch` needs a kind whose instances are dispatched — one extending {} — but its role is {role}, which the kernel never enters through a dispatch",
        dispatched.join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_three_spellings_opened_by_dispatch_only_when_well_formed() {
        assert_eq!(read_scope_annotation(&json!(["/a", 1, "/b"])).regions, ["/a", "/b"]);
        assert!(read_scope_annotation(&json!({ "regions": ["/steps"], "openedBy": "dispatch" })).opened_by_dispatch);
        assert!(!read_scope_annotation(&json!({ "regions": [], "openedBy": "dispatch" })).opened_by_dispatch);
    }
}
