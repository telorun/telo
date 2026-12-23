//! What a value at a reference slot IS: a resolved reference or an inline
//! declaration. Mirrors `../../nodejs/src/resolved-reference.ts`.
//!
//! A resolved reference carries the marker `__ref: true`, written by `!ref`
//! resolution and by reading a dependency's legacy `{ kind, name }`. Every
//! other object with a string `kind` is an inline declaration, whatever else it
//! holds: a `name` decides nothing, so a kind may declare a configuration field
//! called `name`. The marker is read and written as Node's is; the legacy
//! `{ kind, name }` form is told from an inline declaration by its kind's schema.
//!
//! `declares_name_field` takes the kind's author schema rather than a
//! definition and a resolver: this kernel refuses `extends`, so a kind's own
//! schema is its author schema.
//!
//! A resolved reference may carry a binding (`bound`) to the declaration it
//! names, written by resolution only.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use telo_templating::RefIndex;

use crate::manifest_navigation::resolve_schema_pointer;
use crate::scope_address::ScopeSite;

/// The key a resolved reference is marked with. An author never writes it.
pub const RESOLVED_REFERENCE_MARKER: &str = "__ref";

/// True when `value` is a resolved reference — read off the marker alone.
pub fn is_resolved_reference(value: &Value) -> bool {
    value.get(RESOLVED_REFERENCE_MARKER).and_then(Value::as_bool) == Some(true)
        && value.get("kind").is_some_and(Value::is_string)
        && value.get("name").is_some_and(Value::is_string)
}

/// The member a resolved reference carries its binding under.
pub const REFERENCE_BINDING_MEMBER: &str = "bound";

/// The declaration a resolved reference is bound to: its module, the module
/// instance, and for a scope member its scope.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceBinding {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import_path: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<ScopeSite>,
}

/// The binding a resolved reference carries, if any.
pub fn reference_binding_of(value: &Value) -> Option<ReferenceBinding> {
    if !is_resolved_reference(value) {
        return None;
    }
    serde_json::from_value(value.get(REFERENCE_BINDING_MEMBER)?.clone()).ok()
}

/// True when `value` is an inline declaration: an object with a string `kind` that is not a
/// resolved reference.
pub fn is_inline_declaration(value: &Value) -> bool {
    value.as_object().is_some_and(|object| {
        object.get("kind").is_some_and(Value::is_string) && object.get(RESOLVED_REFERENCE_MARKER) != Some(&Value::Bool(true))
    })
}

/// True when `value` is the legacy `{ kind, name }` reference form: an object holding a string
/// `kind` and a string `name` and no marker key, whose kind declares no top-level `name` field
/// (`kind_declares_name` answers `Some(false)`; a kind that does not resolve answers `None`).
pub fn is_legacy_reference_form(value: &Value, kind_declares_name: &dyn Fn(&str) -> Option<bool>) -> bool {
    let Some(object) = value.as_object() else { return false };
    if object.contains_key(RESOLVED_REFERENCE_MARKER) || !object.get("name").is_some_and(Value::is_string) {
        return false;
    }
    object.get("kind").and_then(Value::as_str).is_some_and(|kind| kind_declares_name(kind) == Some(false))
}

/// A legacy `{ kind, name }` object marked as the resolved reference it means: every key it holds
/// kept but a binding, which only resolution writes.
pub fn as_resolved_reference(value: &Value) -> Value {
    let mut marked = serde_json::Map::new();
    marked.insert(RESOLVED_REFERENCE_MARKER.to_string(), Value::Bool(true));
    for (key, item) in value.as_object().into_iter().flatten() {
        if key != REFERENCE_BINDING_MEMBER {
            marked.insert(key.clone(), item.clone());
        }
    }
    marked.insert("indexes".to_string(), Value::Array(Vec::new()));
    Value::Object(marked)
}

/// The resolved reference to `name`, of `kind`.
pub fn resolved_reference(kind: &str, name: &str) -> Value {
    resolved_reference_with(kind, name, None, &[])
}

/// The resolved reference to `name` (of `kind`), reached through `alias` when it crosses an
/// import, with a family member's `indexes`.
pub fn resolved_reference_with(kind: &str, name: &str, alias: Option<&str>, indexes: &[RefIndex]) -> Value {
    let mut reference = serde_json::Map::new();
    reference.insert(RESOLVED_REFERENCE_MARKER.to_string(), Value::Bool(true));
    reference.insert("kind".to_string(), Value::String(kind.to_string()));
    reference.insert("name".to_string(), Value::String(name.to_string()));
    if let Some(alias) = alias {
        reference.insert("alias".to_string(), Value::String(alias.to_string()));
    }
    reference.insert("indexes".to_string(), indexes_value(indexes));
    Value::Object(reference)
}

fn indexes_value(indexes: &[RefIndex]) -> Value {
    Value::Array(indexes.iter().map(|index| serde_json::json!({ "binding": index.binding, "member": index.member })).collect())
}

/// True when an author wrote the marker key themselves.
pub fn carries_reference_marker(value: &Value) -> bool {
    value.as_object().is_some_and(|object| object.contains_key(RESOLVED_REFERENCE_MARKER))
}

/// True when a kind's author schema declares a top-level `name` property: in
/// its own `properties`, or in those of a node it is through a local `$ref`,
/// an `allOf` conjunct or an `anyOf` / `oneOf` branch. What it decides is which
/// spelling an object holding a `name` is — for a kind declaring none, the
/// legacy `{ kind, name }` reference form.
pub fn declares_name_field(author_schema: &Value) -> bool {
    declares_top_level(author_schema, "name")
}

fn declares_top_level(root: &Value, key: &str) -> bool {
    let mut seen: HashSet<*const Value> = HashSet::new();
    let mut pending: Vec<&Value> = vec![root];
    while let Some(node) = pending.pop() {
        if !node.is_object() || !seen.insert(node as *const Value) {
            continue;
        }
        if node.get("properties").and_then(Value::as_object).is_some_and(|p| p.contains_key(key)) {
            return true;
        }
        if let Some(target) = node
            .get("$ref")
            .and_then(Value::as_str)
            .and_then(|reference| resolve_schema_pointer(root, reference))
        {
            pending.push(target);
        }
        for keyword in ["allOf", "anyOf", "oneOf"] {
            pending.extend(node.get(keyword).and_then(Value::as_array).into_iter().flatten());
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_marker_alone_tells_a_reference() {
        let marked = json!({ "__ref": true, "kind": "fx.Named", "name": "house" });
        let written = json!({ "kind": "fx.Named", "name": "house" });
        assert!(is_resolved_reference(&marked));
        assert!(!is_resolved_reference(&written));
    }

    #[test]
    fn reads_a_binding_in_the_node_spelling() {
        let bound = json!({
            "__ref": true, "kind": "", "name": "check",
            "bound": {
                "module": "Acme", "importPath": ["Acme"],
                "scope": { "holder": { "module": "Acme", "member": "run" }, "field": "with" }
            }
        });
        let binding = reference_binding_of(&bound).expect("a binding");
        assert_eq!(binding.module.as_deref(), Some("Acme"));
        assert_eq!(binding.import_path, Some(vec!["Acme".to_string()]));
        assert_eq!(serde_json::to_value(&binding).unwrap(), bound["bound"]);
        assert_eq!(reference_binding_of(&json!({ "__ref": true, "kind": "k", "name": "n" })), None);
    }

    #[test]
    fn reads_a_name_field_through_references_conjuncts_and_branches() {
        let own = json!({ "properties": { "name": { "type": "string" } } });
        let through_ref = json!({
            "$ref": "#/$defs/Shape",
            "$defs": { "Shape": { "properties": { "name": { "type": "string" } } } }
        });
        let through_conjunct = json!({
            "allOf": [{ "$ref": "#/$defs/Named" }],
            "$defs": { "Named": { "properties": { "name": { "type": "string" } } } }
        });
        let through_branch = json!({
            "anyOf": [{ "properties": { "path": {} } }, { "properties": { "name": {} } }]
        });
        let nested = json!({ "properties": { "inner": { "properties": { "name": {} } } } });
        let looping = json!({ "$ref": "#", "allOf": [{ "$ref": "#" }] });
        assert!(declares_name_field(&own));
        assert!(declares_name_field(&through_ref));
        assert!(declares_name_field(&through_conjunct));
        assert!(declares_name_field(&through_branch));
        assert!(!declares_name_field(&nested));
        assert!(!declares_name_field(&looping));
    }
}
