//! `x-telo-context-withheld`: a node of an `x-telo-context` that is named at the site but holds no
//! value there. A PARTIAL twin of `../../nodejs/src/context-withheld.ts`: why a node is withheld,
//! and a context with each `$ref` to a withheld node read as that node, which comparing two regions
//! needs. The nodes an expression reads and their refusals are owed to slice 47, with CEL typing.

use std::borrow::Cow;

use serde_json::{Map, Value};

use crate::schema_reference::schema_reference_parts;

/// Why `node` is withheld, itself or through a branch of its `anyOf`.
pub(crate) fn withheld_reason(node: &Value) -> Option<&str> {
    let own = node.get("x-telo-context-withheld").and_then(Value::as_str).filter(|reason| !reason.trim().is_empty());
    own.or_else(|| node.get("anyOf")?.as_array()?.iter().find_map(withheld_reason))
}

/// `context` — an `x-telo-context` as written — with each binding or member, and its
/// `additionalProperties`, whose `$ref` names a withheld node read as that node, the binding's own
/// keys kept over it. `resolve` follows a `$ref` from the document the context is written in.
pub(crate) fn with_withheld_references_read<'a>(context: &'a Value, resolve: &dyn Fn(&str) -> Option<&'a Value>) -> Cow<'a, Value> {
    let Some(map) = context.as_object() else { return Cow::Borrowed(context) };
    let undeclared = map.get("additionalProperties").map(|node| read(node, resolve));
    let properties = map.get("properties").and_then(|properties| read_properties(properties, resolve));
    let mut out: Option<Map<String, Value>> = None;
    if let Some(Cow::Owned(undeclared)) = undeclared {
        out.get_or_insert_with(|| map.clone()).insert("additionalProperties".into(), undeclared);
    }
    if let Some(properties) = properties {
        out.get_or_insert_with(|| map.clone()).insert("properties".into(), properties);
    }
    out.map_or(Cow::Borrowed(context), |out| Cow::Owned(Value::Object(out)))
}

fn read<'a>(node: &'a Value, resolve: &dyn Fn(&str) -> Option<&'a Value>) -> Cow<'a, Value> {
    let Some(map) = node.as_object() else { return Cow::Borrowed(node) };
    let named = map.get("$ref").and_then(Value::as_str).filter(|reference| names_definitions_entry(reference));
    if let Some(Value::Object(target)) = named.and_then(resolve).filter(|target| withheld_reason(target).is_some()) {
        let mut out = target.clone();
        out.extend(map.iter().filter(|(key, _)| *key != "$ref").map(|(key, value)| (key.clone(), value.clone())));
        return Cow::Owned(Value::Object(out));
    }
    match map.get("properties").and_then(|properties| read_properties(properties, resolve)) {
        Some(properties) => {
            let mut out = map.clone();
            out.insert("properties".into(), properties);
            Cow::Owned(Value::Object(out))
        }
        None => Cow::Borrowed(node),
    }
}

/// `properties` with each read, or none where reading changes none of them.
fn read_properties<'a>(properties: &'a Value, resolve: &dyn Fn(&str) -> Option<&'a Value>) -> Option<Value> {
    let declared = properties.as_object()?;
    let mut out: Option<Map<String, Value>> = None;
    for (key, child) in declared {
        if let Cow::Owned(child) = read(child, resolve) {
            out.get_or_insert_with(|| declared.clone()).insert(key.clone(), child);
        }
    }
    out.map(Value::Object)
}

/// Whether `reference` points at an entry of a document's `$defs` / `definitions` — the one place
/// outside a binding the mark may be written — so one naming a whole shape is never read for one.
pub(crate) fn names_definitions_entry(reference: &str) -> bool {
    let mut steps = schema_reference_parts(reference).pointer.split('/');
    steps.next() == Some("#") && matches!(steps.next(), Some("$defs" | "definitions")) && steps.next().is_some_and(|entry| !entry.is_empty()) && steps.next().is_none()
}
