//! The identity stamped onto a `Telo.Import` declared as a scope member. Mirrors
//! `../../nodejs/src/scoped-import-stamps.ts`: Node stamps each member the graph holds, in
//! place, or in another reading of the same files (`stampScopedImportsIn`); here the graph is
//! never written, so a member is stamped in every copy of its holder the flattened set carries,
//! found by the edge's place.

use std::collections::HashMap;

use serde_json::{json, Map, Value};
use telo_templating::expansion_tag_of;
use telorun_sdk_core::manifest_path::ConcretePathKey;

use crate::flatten_for_analyzer::write_identity;
use crate::inline_imports::IMPORT;
use crate::loaded_types::{ImportEdge, LoadedGraph, ScopedImportEdge};
use crate::scoped_imports::scoped_member_path;
use crate::types::{kind_of, name_of};

/// Stamp each scoped `Telo.Import` member beneath `manifests` — top-level documents carrying
/// `metadata.source` — with the identity a top-level import is stamped with, `target_stamps`
/// writing what its target declares and exports, plus where it is declared: its holders' names
/// from its module's top level down (`scopeHolders`), its place and its scope's field. Its alias
/// is a scope's instance name, never a module alias, so nothing registers it as one.
pub fn stamp_scoped_imports_in(
    graph: &LoadedGraph,
    manifests: &mut [Value],
    target_stamps: &dyn Fn(&ImportEdge, &mut Map<String, Value>),
) {
    if graph.scoped_import_edges.is_empty() {
        return;
    }
    // The edges a top-level declaration holds, by its file and name.
    let mut by_holder: HashMap<&str, HashMap<&str, Vec<&ScopedImportEdge>>> = HashMap::new();
    for (file, edges) in &graph.scoped_import_edges {
        for edge in edges {
            let Some(holder) = edge.holders.first() else { continue };
            by_holder.entry(file).or_default().entry(&holder.name).or_default().push(edge);
        }
    }
    for manifest in manifests {
        let source = manifest.pointer("/metadata/source").and_then(Value::as_str);
        let Some((&file, holders)) = source.and_then(|source| by_holder.get_key_value(source)) else { continue };
        let Some(edges) = name_of(manifest).and_then(|name| holders.get(name)) else { continue };
        let edges: Vec<&ScopedImportEdge> = edges.iter().filter(|edge| declares(manifest, edge)).copied().collect();
        for edge in edges {
            let Some(member) = member_at(manifest, &edge.place) else { continue };
            if !is_member(member, edge) {
                continue;
            }
            let Value::Object(member) = member else { continue };
            let mut metadata = match member.get("metadata") {
                Some(Value::Object(metadata)) => metadata.clone(),
                _ => Map::new(),
            };
            write_identity(graph, &edge.edge, &mut metadata);
            let path = scoped_member_path(&edge.place);
            metadata.insert("scopeHolders".into(), edge.holders.iter().map(|holder| holder.name.as_str()).collect());
            metadata.insert("scopeField".into(), json!(edge.holders.last().map(|holder| &holder.field)));
            let resource = edge.holder();
            metadata.insert(
                "scopeAnchor".into(),
                json!({ "filePath": file, "resource": { "kind": resource.kind, "name": resource.name }, "path": path }),
            );
            metadata.insert("scopePath".into(), Value::String(path));
            target_stamps(&edge.edge, &mut metadata);
            member.insert("metadata".into(), Value::Object(metadata));
        }
    }
}

/// Whether `manifest` is of the kind — or behind the tag — `edge`'s top-level holder is.
fn declares(manifest: &Value, edge: &ScopedImportEdge) -> bool {
    match expansion_tag_of(manifest) {
        Some(tag) => edge.holder_kind.strip_prefix('!') == Some(tag),
        None => kind_of(manifest) == Some(&edge.holder_kind),
    }
}

/// Whether `member`, found at `edge`'s place, is the import it records: named as it is, or — a
/// branch a choice declares — named by the tag.
fn is_member(member: &Value, edge: &ScopedImportEdge) -> bool {
    kind_of(member) == Some(IMPORT)
        && name_of(member).is_none_or(|name| name == edge.alias)
        && member.get("source").and_then(Value::as_str) == Some(&edge.edge.target_ref)
}

fn member_at<'v>(document: &'v mut Value, place: &[ConcretePathKey]) -> Option<&'v mut Value> {
    place.iter().try_fold(document, |at, key| match key {
        ConcretePathKey::Key(key) => at.get_mut(key),
        ConcretePathKey::Index(index) => at.get_mut(index),
    })
}
