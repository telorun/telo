//! The declaring module's config contract carried on a forwarded manifest, so a consumer's
//! analysis can type its CEL globals in the module that wrote them. A PARTIAL twin of
//! `../../nodejs/src/module-globals.ts`: `readModuleGlobals` carries a library's `variables:` /
//! `secrets:` entries as declared. Node reads a library's text parameter (an entry typed `Text` or
//! `Message`) as the text record its importer hands over (`moduleInputBlock`), over a document
//! whose manifest fragments its loader expanded; this loader expands none, and that reading is
//! owed to 3d-16 with the texts. Nothing here reads the stamp yet.

use serde_json::{Map, Value};

/// The `variables` / `secrets` / `ports` blocks and the `metadata` of a module document, or `None`
/// when it declares none of them. `resources` is never carried: a consumer's set holds only a
/// library's forwarded declarations, so a name list built from it would omit the internal ones.
pub fn read_module_globals(lib_doc: Option<&Value>) -> Option<Value> {
    let doc = lib_doc?;
    let mut globals = Map::new();
    for key in ["variables", "secrets", "ports"] {
        if let Some(block) = doc.get(key).filter(|block| block.is_object()) {
            globals.insert(key.to_string(), block.clone());
        }
    }
    if let Some(metadata) = doc.get("metadata").filter(|metadata| metadata.is_object()) {
        globals.insert("module".to_string(), metadata.clone());
    }
    (!globals.is_empty()).then_some(Value::Object(globals))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn carries_the_input_blocks_and_the_module_metadata() {
        let library = json!({ "kind": "Telo.Library", "metadata": { "name": "Lib" }, "variables": { "region": { "type": "string" } }, "resources": { "db": {} }, "secrets": [] });
        assert_eq!(
            read_module_globals(Some(&library)),
            Some(json!({ "variables": { "region": { "type": "string" } }, "module": { "name": "Lib" } }))
        );
        assert_eq!(read_module_globals(Some(&json!({ "kind": "Telo.Library" }))), None);
    }
}
