//! A library's `resources:` block — the instances it requires from whoever imports it. A
//! PARTIAL twin of `../../nodejs/src/resource-input.ts`: the block's reader, the kind-only
//! stand-in declared behind each entry and its markers, and a library's `lifecycle:`, which the
//! module documents and flatten read, and the values an import supplies, which order the import. The
//! stand-ins' readings and the checks on both are owed to 3b-7c with the resource inputs.

use serde_json::{Map, Value};

use crate::types::kind_of;

/// The `metadata` key marking a stand-in for a `resources:` entry.
pub const INJECTED: &str = "xTeloInjected";

/// True when `manifest` is a synthesized declaration standing in for a library's
/// `resources:` entry rather than a resource the author declared.
pub fn is_injected_declaration(manifest: &Value) -> bool {
    manifest.get("metadata").and_then(|metadata| metadata.get(INJECTED)) == Some(&Value::Bool(true))
}

/// The `metadata` key marking beside [`INJECTED`] the stand-in of an `optional: true` entry.
pub const OPTIONAL_INPUT: &str = "xTeloOptionalInput";

/// One `resources:` entry: its name, the kind it is constrained to as the declaring library
/// writes it, and whether the importer may omit it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResourceInput {
    pub name: String,
    pub kind: String,
    pub description: Option<String>,
    pub optional: bool,
}

/// A module document's `resources:` block: each entry an object naming a non-empty kind.
pub fn read_resource_inputs(module_doc: &Value) -> Vec<ResourceInput> {
    let Some(raw) = module_doc.get("resources").and_then(Value::as_object) else { return Vec::new() };
    raw.iter()
        .filter(|(_, value)| value.is_object())
        .filter_map(|(name, value)| {
            let kind = value.get("kind")?.as_str().filter(|kind| !kind.is_empty())?;
            Some(ResourceInput {
                name: name.clone(),
                kind: kind.to_string(),
                description: value.get("description").and_then(Value::as_str).map(str::to_string),
                optional: value.get("optional") == Some(&Value::Bool(true)),
            })
        })
        .collect()
}

/// A kind-only declaration per `resources:` entry, in the declaring library's own scope: what
/// makes `!ref <entry>` resolve inside the library. `source` is the module document's file.
pub fn injected_declarations(module_doc: &Value, own_module: Option<&str>, source: &str) -> Vec<Value> {
    read_resource_inputs(module_doc)
        .into_iter()
        .map(|input| {
            let mut metadata = Map::new();
            metadata.insert("name".into(), Value::String(input.name));
            if let Some(module) = own_module {
                metadata.insert("module".into(), Value::String(module.to_string()));
            }
            metadata.insert("source".into(), Value::String(source.to_string()));
            metadata.insert(INJECTED.into(), Value::Bool(true));
            if input.optional {
                metadata.insert(OPTIONAL_INPUT.into(), Value::Bool(true));
            }
            let mut out = Map::new();
            out.insert("kind".into(), Value::String(input.kind));
            out.insert("metadata".into(), Value::Object(metadata));
            Value::Object(out)
        })
        .collect()
}

/// The values an import supplies for its target's declared inputs, keyed by entry name.
pub fn read_supplied_resources(import: &Value) -> Option<&Map<String, Value>> {
    import.get("resources")?.as_object()
}

/// Whether a module document declares `lifecycle: shared` — a library singleton every import
/// resolves to; anything else is `isolated`, one instance per import.
pub fn is_shared_lifecycle(module_doc: Option<&Value>) -> bool {
    module_doc.is_some_and(|doc| kind_of(doc) == Some("Telo.Library") && doc.get("lifecycle").and_then(Value::as_str) == Some("shared"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stands_a_kind_only_declaration_behind_each_readable_entry() {
        let library = json!({ "kind": "Telo.Library", "resources": { "db": { "kind": "Acme.Connection" }, "cache": { "kind": "Kv.Store", "optional": true }, "bad": { "kind": "" }, "list": [] } });
        assert_eq!(
            injected_declarations(&library, Some("Lib"), "lib/telo.yaml"),
            [
                json!({ "kind": "Acme.Connection", "metadata": { "name": "db", "module": "Lib", "source": "lib/telo.yaml", "xTeloInjected": true } }),
                json!({ "kind": "Kv.Store", "metadata": { "name": "cache", "module": "Lib", "source": "lib/telo.yaml", "xTeloInjected": true, "xTeloOptionalInput": true } }),
            ]
        );
        assert!(is_shared_lifecycle(Some(&json!({ "kind": "Telo.Library", "lifecycle": "shared" }))));
        assert!(!is_shared_lifecycle(Some(&json!({ "kind": "Telo.Application", "lifecycle": "shared" }))));
    }
}
