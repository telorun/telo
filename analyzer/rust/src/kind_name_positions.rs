//! WHERE A DOCUMENT NAMES A KIND — the one reader of every position a manifest writes a kind name
//! in, other than a declaration's own `kind:`: a kind document's `extends:` (and the legacy
//! `capability:`, which named a role), a library's `resources:` and `needs:` entries, and every
//! annotation that names one (`x-telo-ref` and its `callsCoReferrers`, `x-telo-requires-zone`,
//! referrer and resource rules, `x-telo-text-keys`) inside a schema region (`is_in_schema_region`);
//! an annotation-shaped node outside every schema region is data, never a kind name. Mirrors
//! `../../nodejs/src/kind-name-positions.ts` and the `annotationKindPositions` walk of
//! `../../nodejs/src/resolve-schema-ref-kinds.ts`, positions in document order.
//!
//! Read by the migration engine's `kindName` selector, so a rename of a kind reaches every place
//! the kind is written.

use std::collections::HashSet;

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;

use crate::migrations::types::{MigrationPath, PathSegment};
use crate::schema_region::is_in_schema_region;

/// One place a document names a kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindNamePosition {
    /// Key path from the document root to the string naming the kind.
    pub path: MigrationPath,
    pub kind: String,
}

const KIND_DOCUMENTS: [&str; 2] = ["Telo.Definition", "Telo.Abstract"];
const REF: &str = "x-telo-ref";
const REQUIRES_ZONE: &str = "x-telo-requires-zone";
const REFERRER_RULES: &str = "x-telo-referrer-rules";
const RESOURCE_RULES: &str = "x-telo-resource-rules";
const TEXT_KEYS: &str = "x-telo-text-keys";

fn key(name: &str) -> PathSegment {
    PathSegment::Key(name.to_string())
}

/// The `kind` of each entry of the mapping at `name`, an entry being a mapping.
fn entry_kinds(document: &Map<String, Value>, name: &str, out: &mut Vec<KindNamePosition>) {
    let Some(entries) = document.get(name).and_then(Value::as_object) else { return };
    for (entry, value) in entries {
        if let Some(kind) = value.as_object().and_then(|value| value.get("kind")).and_then(Value::as_str) {
            out.push(KindNamePosition { path: vec![key(name), key(entry), key("kind")], kind: kind.to_string() });
        }
    }
}

/// Every position `document` names a kind at, in document order of the regions above.
pub fn kind_name_positions(document: &Value) -> Vec<KindNamePosition> {
    let Some(map) = document.as_object() else { return Vec::new() };
    let mut out = Vec::new();
    let kind = map.get("kind").and_then(Value::as_str);
    if kind.is_some_and(|kind| KIND_DOCUMENTS.contains(&kind)) {
        for name in ["extends", "capability"] {
            if let Some(kind) = map.get(name).and_then(Value::as_str) {
                out.push(KindNamePosition { path: vec![key(name)], kind: kind.to_string() });
            }
        }
    }
    if kind == Some("Telo.Library") {
        entry_kinds(map, "resources", &mut out);
        entry_kinds(map, "needs", &mut out);
    }
    out.extend(annotation_kind_positions(document).into_iter().filter(|position| is_in_schema_region(&position.path)));
    out
}

/// Each string an annotation of `node` names a kind with, as a path relative to `node`.
fn node_annotation_kinds(node: &Map<String, Value>, out: &mut Vec<MigrationPath>) {
    let string_at = |path: MigrationPath, value: Option<&Value>, out: &mut Vec<MigrationPath>| {
        if value.is_some_and(Value::is_string) {
            out.push(path);
        }
    };
    match node.get(REF) {
        Some(Value::String(_)) => out.push(vec![key(REF)]),
        Some(Value::Object(annotation)) => {
            match annotation.get("kind") {
                Some(Value::String(_)) => out.push(vec![key(REF), key("kind")]),
                Some(Value::Array(kinds)) => {
                    for (index, kind) in kinds.iter().enumerate() {
                        string_at(vec![key(REF), key("kind"), PathSegment::Index(index)], Some(kind), out);
                    }
                }
                _ => {}
            }
            if let Some(call) = annotation.get("callsCoReferrers").and_then(Value::as_object) {
                string_at(vec![key(REF), key("callsCoReferrers"), key("kind")], call.get("kind"), out);
            }
        }
        _ => {}
    }
    match node.get(REQUIRES_ZONE) {
        Some(Value::String(_)) => out.push(vec![key(REQUIRES_ZONE)]),
        Some(Value::Object(requirement)) => string_at(vec![key(REQUIRES_ZONE), key("zone")], requirement.get("zone"), out),
        _ => {}
    }
    if let Some(rules) = node.get(REFERRER_RULES).and_then(Value::as_array) {
        for (index, rule) in rules.iter().enumerate() {
            if let Some(rule) = rule.as_object() {
                string_at(vec![key(REFERRER_RULES), PathSegment::Index(index), key("referrer")], rule.get("referrer"), out);
            }
        }
    }
    if let Some(rules) = node.get(RESOURCE_RULES).and_then(Value::as_array) {
        for (index, rule) in rules.iter().enumerate() {
            if let Some(reachable) = rule.as_object().and_then(|rule| rule.get("reachable")).and_then(Value::as_object) {
                string_at(vec![key(RESOURCE_RULES), PathSegment::Index(index), key("reachable"), key("kind")], reachable.get("kind"), out);
            }
        }
    }
    for annotation in [RESOURCE_RULES, REFERRER_RULES] {
        let Some(rules) = node.get(annotation).and_then(Value::as_array) else { continue };
        for (index, rule) in rules.iter().enumerate() {
            let Some(kinds) = rule.as_object().and_then(|rule| rule.get("kinds")).and_then(Value::as_object) else { continue };
            for (name, value) in kinds {
                let at = vec![key(annotation), PathSegment::Index(index), key("kinds"), key(name)];
                match value {
                    Value::String(_) => out.push(at),
                    Value::Array(list) => {
                        for (position, kind) in list.iter().enumerate() {
                            let mut path = at.clone();
                            path.push(PathSegment::Index(position));
                            string_at(path, Some(kind), out);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    if let Some(kinds) = node.get(TEXT_KEYS).and_then(Value::as_array) {
        for (index, kind) in kinds.iter().enumerate() {
            string_at(vec![key(TEXT_KEYS), PathSegment::Index(index)], Some(kind), out);
        }
    }
}

/// Every place an annotation of `value` names a kind, at any depth, in document order.
pub fn annotation_kind_positions(value: &Value) -> Vec<KindNamePosition> {
    fn mark(value: &Value, at: &mut MigrationPath, marked: &mut HashSet<MigrationPath>) {
        if is_tagged_sentinel(value) {
            return;
        }
        match value {
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    at.push(PathSegment::Index(index));
                    mark(item, at, marked);
                    at.pop();
                }
            }
            Value::Object(node) => {
                let mut relative = Vec::new();
                node_annotation_kinds(node, &mut relative);
                marked.extend(relative.into_iter().map(|path| at.iter().cloned().chain(path).collect()));
                for (name, child) in node {
                    at.push(key(name));
                    mark(child, at, marked);
                    at.pop();
                }
            }
            _ => {}
        }
    }
    fn collect(value: &Value, at: &mut MigrationPath, marked: &HashSet<MigrationPath>, out: &mut Vec<KindNamePosition>) {
        match value {
            Value::String(kind) if marked.contains(at) => out.push(KindNamePosition { path: at.clone(), kind: kind.clone() }),
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    at.push(PathSegment::Index(index));
                    collect(item, at, marked, out);
                    at.pop();
                }
            }
            Value::Object(node) => {
                for (name, child) in node {
                    at.push(key(name));
                    collect(child, at, marked, out);
                    at.pop();
                }
            }
            _ => {}
        }
    }
    let mut marked = HashSet::new();
    mark(value, &mut Vec::new(), &mut marked);
    let mut out = Vec::new();
    if !marked.is_empty() {
        collect(value, &mut Vec::new(), &marked, &mut out);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn paths(document: Value) -> Vec<(String, String)> {
        kind_name_positions(&document)
            .into_iter()
            .map(|position| {
                let path: Vec<String> = position
                    .path
                    .iter()
                    .map(|segment| match segment {
                        PathSegment::Key(name) => name.clone(),
                        PathSegment::Index(index) => index.to_string(),
                    })
                    .collect();
                (path.join("/"), position.kind)
            })
            .collect()
    }

    #[test]
    fn names_every_position_a_kind_is_written_at() {
        let definition = json!({
            "kind": "Telo.Definition",
            "metadata": { "name": "Desk" },
            "capability": "Telo.Invocable",
            "extends": "Acme.Base",
            "schema": {
                "x-telo-requires-zone": { "zone": "Acme.Connection" },
                "x-telo-resource-rules": [{ "reachable": { "kind": "Acme.Row" }, "kinds": { "rows": ["Acme.A", "Acme.B"] } }],
                "properties": {
                    "handler": { "x-telo-ref": { "kind": ["Telo.Invocable", "Acme.Other"], "callsCoReferrers": { "kind": "Acme.Peer", "slot": "/x" } } },
                    "texts": { "x-telo-text-keys": ["Acme.Texts"] },
                    "by": { "x-telo-referrer-rules": [{ "referrer": "Acme.Holder" }] }
                }
            }
        });
        assert_eq!(
            paths(definition),
            [
                ("extends", "Acme.Base"),
                ("capability", "Telo.Invocable"),
                ("schema/x-telo-requires-zone/zone", "Acme.Connection"),
                ("schema/x-telo-resource-rules/0/reachable/kind", "Acme.Row"),
                ("schema/x-telo-resource-rules/0/kinds/rows/0", "Acme.A"),
                ("schema/x-telo-resource-rules/0/kinds/rows/1", "Acme.B"),
                ("schema/properties/handler/x-telo-ref/kind/0", "Telo.Invocable"),
                ("schema/properties/handler/x-telo-ref/kind/1", "Acme.Other"),
                ("schema/properties/handler/x-telo-ref/callsCoReferrers/kind", "Acme.Peer"),
                ("schema/properties/texts/x-telo-text-keys/0", "Acme.Texts"),
                ("schema/properties/by/x-telo-referrer-rules/0/referrer", "Acme.Holder"),
            ]
            .map(|(path, kind)| (path.to_string(), kind.to_string()))
        );
    }

    #[test]
    fn names_a_librarys_resource_inputs_and_needs() {
        let library = json!({
            "kind": "Telo.Library",
            "metadata": { "name": "Lib" },
            "resources": { "connection": { "kind": "Acme.Connection" } },
            "needs": { "db": { "kind": "Acme.Db" } },
            "extends": "Not.A.Position"
        });
        assert_eq!(
            paths(library),
            [("resources/connection/kind", "Acme.Connection"), ("needs/db/kind", "Acme.Db")].map(|(path, kind)| (path.to_string(), kind.to_string()))
        );
    }

    #[test]
    fn an_annotation_outside_every_schema_region_is_data() {
        let value = json!({
            "kind": "Telo.Value",
            "metadata": { "name": "legacy" },
            "value": { "legacySchema": { "properties": { "handler": { "x-telo-ref": { "kind": "Telo.Invocable" } } } } }
        });
        assert!(paths(value).is_empty());
    }
}
