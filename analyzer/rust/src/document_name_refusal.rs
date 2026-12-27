//! `SCHEMA_VIOLATION` at the `metadata.name` of each document whose name is written but is not text —
//! a number, a boolean, a list, a mapping, a tagged value, an expansion construct. Mirrors
//! `../../nodejs/src/document-name-refusal.ts`: every reader keys a declaration by its name, so the
//! loader drops the document as it drops one whose `kind:` is not text. A construct at a module
//! document's or an import's name is `loader_expansion_refusals`'.

use serde_json::Value;
use telo_templating::expansion_tag_of;

use crate::document_kind_refusal::{describe_value, document_refusal};
use crate::loaded_types::ParseError;
use crate::loader_expansion_refusals::is_import_document;
use crate::position_metadata::DocumentPosition;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, ResourceManifest};

pub fn document_name_refusals(manifests: &mut [Option<ResourceManifest>], positions: &[DocumentPosition]) -> Vec<ParseError> {
    let mut errors = Vec::new();
    for (document_index, slot) in manifests.iter_mut().enumerate() {
        let Some(described) = slot.as_ref().and_then(refused_name) else { continue };
        let message = format!("'metadata.name' must be the document's name written as text, such as 'orders'; {described}");
        errors.push(document_refusal(document_index, "SCHEMA_VIOLATION", message, "metadata.name", positions));
        *slot = None;
    }
    errors
}

/// Why `manifest`'s name is refused, or `None` for one written as text, none, or a construct another
/// reader refuses.
fn refused_name(manifest: &Value) -> Option<String> {
    let metadata = manifest.get("metadata").filter(|metadata| metadata.is_object() && expansion_tag_of(metadata).is_none())?;
    let name = metadata.get("name").filter(|name| !name.is_null() && !name.is_string())?;
    let Some(tag) = expansion_tag_of(name) else {
        return Some(format!("this document's name is {}, so the document is not loaded.", describe_value(name)));
    };
    if is_import_document(manifest) || kind_of(manifest).is_some_and(is_module_document) {
        return None;
    }
    Some(format!(
        "this document's name is written behind '!{tag}', so the document is not loaded. To choose a declaration, write the whole document behind the tag."
    ))
}
