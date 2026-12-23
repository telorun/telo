//! The one reader of a module's imports: the `imports:` map of its module document and its
//! top-level `Telo.Import` documents. A PARTIAL twin of `../../nodejs/src/module-imports.ts`:
//! `moduleImports` over a module's own documents as loaded, where no scope member is collected
//! yet, so every `Telo.Import` among them is a top-level one, and `declaringModuleKey`.

use serde_json::Value;

use crate::inline_imports::IMPORT;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};

/// The key of a manifest the entry itself owns — one carrying no `metadata.module`.
pub const ROOT_MODULE_KEY: &str = "";

/// One import of a module: its alias and the module declaring it, none for a module document
/// declaring no name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleImport<'m> {
    pub alias: &'m str,
    pub module: Option<String>,
}

/// The imports `manifests` declare, in the order the documents are read.
pub fn module_imports<'m>(manifests: impl IntoIterator<Item = &'m Value>) -> Vec<ModuleImport<'m>> {
    let mut out = Vec::new();
    for m in manifests {
        if kind_of(m).is_some_and(is_module_document) {
            let Some(map) = m.get("imports").and_then(Value::as_object) else { continue };
            let module = name_of(m).filter(|name| !name.is_empty()).map(str::to_string);
            out.extend(map.keys().map(|alias| ModuleImport { alias, module: module.clone() }));
            continue;
        }
        if kind_of(m) != Some(IMPORT) {
            continue;
        }
        if let Some(alias) = name_of(m).filter(|alias| !alias.is_empty()) {
            out.push(ModuleImport { alias, module: Some(declaring_module_key(m).to_string()) });
        }
    }
    out
}

/// The module a manifest's own names are written in: the declaring module document's name its
/// `moduleGlobals` carry, else its `metadata.module`, else the entry's own key.
pub fn declaring_module_key(manifest: &Value) -> &str {
    let metadata = manifest.get("metadata");
    let declared = metadata
        .and_then(|metadata| metadata.get("moduleGlobals"))
        .and_then(|globals| globals.get("module"))
        .and_then(|module| module.get("name"))
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty());
    declared
        .or_else(|| metadata.and_then(|metadata| metadata.get("module")).and_then(Value::as_str).filter(|module| !module.is_empty()))
        .unwrap_or(ROOT_MODULE_KEY)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_imports_map_and_the_import_documents_in_order() {
        let docs = [
            json!({ "kind": "Telo.Library", "metadata": { "name": "Lib" }, "imports": { "A": "./a", "B": "./b" } }),
            json!({ "kind": "Telo.Import", "metadata": { "name": "C", "module": "Lib" } }),
            json!({ "kind": "Telo.Value", "metadata": { "name": "v" } }),
        ];
        let read: Vec<(&str, Option<String>)> = module_imports(&docs).into_iter().map(|import| (import.alias, import.module)).collect();
        assert_eq!(read, [("A", Some("Lib".into())), ("B", Some("Lib".into())), ("C", Some("Lib".into()))]);
    }

    #[test]
    fn keys_a_forwarded_manifest_by_the_module_that_wrote_it() {
        let copy = json!({ "metadata": { "module": "Api", "moduleGlobals": { "module": { "name": "Domain" } } } });
        assert_eq!(declaring_module_key(&copy), "Domain");
        assert_eq!(declaring_module_key(&json!({ "metadata": { "module": "Api" } })), "Api");
        assert_eq!(declaring_module_key(&json!({ "metadata": {} })), ROOT_MODULE_KEY);
    }
}
