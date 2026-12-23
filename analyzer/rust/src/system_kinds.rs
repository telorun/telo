//! Kinds the kernel implements itself rather than resolving to a controller.
//! Mirrors `../../nodejs/src/system-kinds.ts`.

use serde_json::Value;

use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;

/// The document kinds a manifest file may declare directly.
pub const APPLICATION: &str = "Telo.Application";
pub const LIBRARY: &str = "Telo.Library";
pub const DEFINITION: &str = "Telo.Definition";

/// Built-in kinds an author may instantiate without importing anything.
pub const JSON_SCHEMA: &str = "Telo.JsonSchema";

/// Documents that describe the module itself rather than a resource. A file
/// declares exactly one of them, as its first document.
pub fn is_module_document(kind: &str) -> bool {
    matches!(kind, APPLICATION | LIBRARY)
}

/// Whether `doc` declares a kind or is a `Telo.Import`: what every pass skipping non-instances
/// skips.
pub fn is_kind_document_or_import(doc: &Value) -> bool {
    is_kind_document(doc) || doc.get("kind").and_then(Value::as_str) == Some(IMPORT)
}

/// Kinds whose bodies the reference-form readers (`validate_reference_forms.rs` and the Rust kernel's twin) do not walk.
///
/// A `Telo.Definition` is a blueprint, not an instance: a `!ref` inside one
/// belongs to whatever the kind is instantiated *as*.
pub fn skips_reference_forms(kind: &str) -> bool {
    kind == DEFINITION
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builtins::builtin_entries;

    /// The loader grammar names built-in kinds; each must be one the vocabulary
    /// declares, so a renamed entry cannot leave a name here pointing at nothing.
    #[test]
    fn names_only_built_in_kinds() {
        for kind in [APPLICATION, LIBRARY, DEFINITION, JSON_SCHEMA] {
            assert!(
                builtin_entries().iter().any(|entry| entry.name == kind),
                "'{kind}' names no sdk/builtins entry"
            );
        }
    }
}
