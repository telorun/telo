//! The manifest root every validator registers under `telo://manifest`, so a schema can
//! `$ref` the shared fragments (`telo://manifest#/$defs/<Name>`). Mirrors
//! `ManifestRootSchema` of `../../nodejs/src/manifest-schemas.ts`: the fragments of
//! `sdk/builtins/fragments/`, each as written, lexically by name — and the validation half of
//! that file's `expandManifestFragments` ([`expand_manifest_fragments`]), and the reference
//! reach's reading of it: a reference to a recursive fragment localized and stamped with its
//! name, followed into the fragment's expanded body ([`expanded_for_reach`]).

use std::sync::{Arc, OnceLock};

use telorun_cel::{read_json_text, JsonValue};
use telorun_cel_value::PropertyMap;

include!(concat!(env!("OUT_DIR"), "/manifest_fragments.rs"));

/// The id the manifest root is registered under.
pub const MANIFEST_SCHEMA_URI: &str = "telo://manifest";

/// A `$defs` key the analyzer reserves for a hoisted copy of a manifest fragment.
pub fn is_hoisted_fragment_def_key(key: &str) -> bool {
    key.starts_with("telo:")
}

/// The keywords whose value maps names an author chose to schemas.
pub const NAME_MAP_KEYWORDS: [&str; 6] =
    ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"];

/// The manifest root: `{ $id: telo://manifest, $defs: { <fragment>… } }`.
pub fn manifest_root_schema() -> Arc<JsonValue> {
    static ROOT: OnceLock<Arc<JsonValue>> = OnceLock::new();
    ROOT.get_or_init(|| {
        let defs: PropertyMap<Arc<JsonValue>> = MANIFEST_FRAGMENT_FILES
            .iter()
            .map(|(name, text)| {
                let fragment = read_json_text(text).unwrap_or_else(|_| panic!("sdk/builtins/fragments/{name}.json: a fragment is JSON"));
                assert!(matches!(&*fragment, JsonValue::Object(_)), "sdk/builtins/fragments/{name}.json: a fragment is a JSON Schema object.");
                (*name, fragment)
            })
            .collect();
        let root: PropertyMap<Arc<JsonValue>> = [
            ("$id", Arc::new(JsonValue::String(MANIFEST_SCHEMA_URI.into()))),
            ("$defs", Arc::new(JsonValue::Object(defs))),
        ]
        .into_iter()
        .collect();
        Arc::new(JsonValue::Object(root))
    })
    .clone()
}

/// The manifest root as the reference reach reads it: each fragment expanded
/// ([`expanded_for_reach`]), a reference to a recursive one stamped and kept. The external resolver
/// of a walk over an expanded schema; `None` for any other id.
pub fn expanded_manifest_document(id: &str) -> Option<&'static serde_json::Value> {
    static ROOT: OnceLock<serde_json::Value> = OnceLock::new();
    (id == MANIFEST_SCHEMA_URI).then(|| {
        ROOT.get_or_init(|| {
            let defs: serde_json::Map<String, serde_json::Value> = MANIFEST_FRAGMENT_FILES
                .iter()
                .map(|(name, text)| {
                    let fragment: serde_json::Value =
                        serde_json::from_str(text).unwrap_or_else(|_| panic!("sdk/builtins/fragments/{name}.json: a fragment is JSON"));
                    (name.to_string(), expanded_for_reach(&fragment))
                })
                .collect();
            serde_json::json!({ "$id": MANIFEST_SCHEMA_URI, "$defs": defs })
        })
    })
}

/// The fragment a `telo://manifest#/$defs/<Name>` reference names, as written.
pub fn manifest_fragment(reference: &str) -> Option<&'static serde_json::Value> {
    static FRAGMENTS: OnceLock<std::collections::HashMap<String, serde_json::Value>> = OnceLock::new();
    FRAGMENTS
        .get_or_init(|| {
            MANIFEST_FRAGMENT_FILES
                .iter()
                .map(|(name, text)| {
                    let fragment = serde_json::from_str(text).unwrap_or_else(|_| panic!("sdk/builtins/fragments/{name}.json: a fragment is JSON"));
                    (format!("{MANIFEST_SCHEMA_URI}#/$defs/{name}"), fragment)
                })
                .collect()
        })
        .get(reference)
}

/// The document `id` names among the built-in schemas: the manifest root, as written — the
/// external resolver of a walk over a built-in schema. `None` for any other id.
pub fn manifest_document(id: &str) -> Option<&'static serde_json::Value> {
    static ROOT: OnceLock<serde_json::Value> = OnceLock::new();
    (id == MANIFEST_SCHEMA_URI).then(|| ROOT.get_or_init(|| crate::ajv_runtime::json_of(&manifest_root_schema())))
}

const FRAGMENT_PREFIX: &str = "telo://manifest#/$defs/";

/// Stamped on a node expanded from a shared fragment, with the fragment's name.
pub const X_TELO_FRAGMENT: &str = "x-telo-fragment";

fn fragment_name_of(node: &serde_json::Value) -> Option<&str> {
    node.get("$ref")?.as_str()?.strip_prefix(FRAGMENT_PREFIX)
}

fn referenced_fragments(node: &serde_json::Value, out: &mut std::collections::HashSet<String>) {
    match node {
        serde_json::Value::Array(items) => items.iter().for_each(|item| referenced_fragments(item, out)),
        serde_json::Value::Object(map) => {
            for (key, value) in map {
                match value.as_str().and_then(|text| text.strip_prefix(FRAGMENT_PREFIX)) {
                    Some(name) if key == "$ref" => {
                        out.insert(name.to_string());
                    }
                    _ => referenced_fragments(value, out),
                }
            }
        }
        _ => {}
    }
}

/// The recursive fragment a reference names once expansion localized it: a
/// `telo://manifest#/$defs/<Name>` reference to a recursive fragment, stamped with its name.
pub fn localized_fragment_name(node: &serde_json::Value) -> Option<&str> {
    let name = fragment_name_of(node)?;
    (recursive_fragments().contains(name) && node.get(X_TELO_FRAGMENT).and_then(serde_json::Value::as_str) == Some(name))
        .then_some(name)
}

/// [`expand_manifest_fragments`] as the reference reach reads its result: every reference to a
/// recursive fragment stamped with its name, as Node's localized reference is.
pub fn expanded_for_reach(schema: &serde_json::Value) -> serde_json::Value {
    let mut expanded = expand_manifest_fragments(schema);
    stamp_recursive_references(&mut expanded);
    expanded
}

/// A document as Node's loader hands it over, each shared fragment it names expanded where it is
/// written, which the Rust loader leaves as references.
pub fn expanded_document(document: &serde_json::Value) -> std::borrow::Cow<'_, serde_json::Value> {
    let mut named = std::collections::HashSet::new();
    referenced_fragments(document, &mut named);
    if named.is_empty() {
        return std::borrow::Cow::Borrowed(document);
    }
    std::borrow::Cow::Owned(expanded_for_reach(document))
}

fn stamp_recursive_references(node: &mut serde_json::Value) {
    match node {
        serde_json::Value::Array(items) => items.iter_mut().for_each(stamp_recursive_references),
        serde_json::Value::Object(_) => {
            if let Some(name) = fragment_name_of(node).filter(|name| recursive_fragments().contains(*name)).map(str::to_string) {
                node[X_TELO_FRAGMENT] = serde_json::Value::String(name);
            }
            if let serde_json::Value::Object(map) = node {
                map.values_mut().for_each(stamp_recursive_references);
            }
        }
        _ => {}
    }
}

/// The node a localized reference to the recursive fragment `name` resolves to: its body,
/// expanded for the reach and stamped with its name, as Node hoists it.
pub fn localized_fragment_body(name: &str) -> Option<&'static serde_json::Value> {
    static BODIES: OnceLock<std::collections::HashMap<String, serde_json::Value>> = OnceLock::new();
    BODIES
        .get_or_init(|| {
            recursive_fragments()
                .iter()
                .filter_map(|name| {
                    let mut body = expanded_for_reach(manifest_fragment(&format!("{FRAGMENT_PREFIX}{name}"))?);
                    body.as_object_mut()?.insert(X_TELO_FRAGMENT.into(), serde_json::Value::String(name.clone()));
                    Some((name.clone(), body))
                })
                .collect()
        })
        .get(name)
}

/// `RECURSIVE_FRAGMENTS`: the fragments that reach themselves through their references.
fn recursive_fragments() -> &'static std::collections::HashSet<String> {
    static RECURSIVE: OnceLock<std::collections::HashSet<String>> = OnceLock::new();
    RECURSIVE.get_or_init(|| {
        let edges: std::collections::HashMap<&str, std::collections::HashSet<String>> = MANIFEST_FRAGMENT_FILES
            .iter()
            .map(|(name, _)| {
                let mut out = std::collections::HashSet::new();
                if let Some(body) = manifest_fragment(&format!("{FRAGMENT_PREFIX}{name}")) {
                    referenced_fragments(body, &mut out);
                }
                (*name, out)
            })
            .collect();
        let mut recursive = std::collections::HashSet::new();
        for start in edges.keys() {
            let mut seen = std::collections::HashSet::new();
            let mut queue: std::collections::VecDeque<String> = edges[start].iter().cloned().collect();
            while let Some(next) = queue.pop_front() {
                if next == *start {
                    recursive.insert(start.to_string());
                    break;
                }
                if !seen.insert(next.clone()) {
                    continue;
                }
                queue.extend(edges.get(next.as_str()).into_iter().flatten().cloned());
            }
        }
        recursive
    })
}

/// `expandManifestFragments`, as a validator reads its result: every reference to a shared
/// fragment that does not recurse replaced by the fragment, expanded, with what the node
/// declares beside the reference merged over it — its `properties` key-wise, its `required`
/// joined, any other key winning — and stamped with the fragment's name. A reference to a
/// recursive fragment keeps pointing at the manifest root, its siblings expanded beside it:
/// Node hoists a copy into the schema's `$defs` instead, which validates the same.
pub fn expand_manifest_fragments(schema: &serde_json::Value) -> serde_json::Value {
    use serde_json::Value;
    match schema {
        Value::Array(items) => Value::Array(items.iter().map(expand_manifest_fragments).collect()),
        Value::Object(map) => {
            let Some(name) = fragment_name_of(schema).filter(|name| !recursive_fragments().contains(*name)) else {
                return Value::Object(map.iter().map(|(key, value)| (key.clone(), expand_manifest_fragments(value))).collect());
            };
            let Some(body) = manifest_fragment(&format!("{FRAGMENT_PREFIX}{name}")) else {
                return Value::Object(map.iter().map(|(key, value)| (key.clone(), expand_manifest_fragments(value))).collect());
            };
            let Value::Object(mut expanded) = expand_manifest_fragments(body) else { return schema.clone() };
            for (key, own) in map {
                if key == "$ref" {
                    continue;
                }
                let own = expand_manifest_fragments(own);
                match (key.as_str(), &own, expanded.get_mut(key)) {
                    ("properties", Value::Object(own), Some(Value::Object(properties))) => {
                        for (name, property) in own {
                            properties.insert(name.clone(), property.clone());
                        }
                    }
                    ("required", Value::Array(own), Some(Value::Array(required))) => {
                        for name in own {
                            if !required.contains(name) {
                                required.push(name.clone());
                            }
                        }
                    }
                    _ => {
                        expanded.insert(key.clone(), own);
                    }
                }
            }
            expanded.insert(X_TELO_FRAGMENT.into(), Value::String(name.to_string()));
            Value::Object(expanded)
        }
        other => other.clone(),
    }
}
