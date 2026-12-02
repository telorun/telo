//! The `Telo.KeyedTranslations` document. A PARTIAL twin of
//! `../../nodejs/src/keyed-translations.ts`: the document's kind, the kind it declares and the
//! kernel entry serving it — what the kind-declaration reader synthesizes the kind's identity
//! from. Reading the keys and the schema they make is owed to the slice porting translations,
//! with the rest of that file.

use serde_json::Value;

pub const KEYED_TRANSLATIONS_KIND: &str = "Telo.KeyedTranslations";

/// The kernel controller entry every keyed translations kind names.
pub const KEYED_TRANSLATIONS_CONTROLLER_ENTRY: &str = "Telo.KeyedTranslations";

/// The abstract every keyed translations kind extends.
pub const TRANSLATIONS_ABSTRACT: &str = "Telo.Translations";

pub fn is_keyed_translations_doc(doc: &Value) -> bool {
    doc.get("kind").and_then(Value::as_str) == Some(KEYED_TRANSLATIONS_KIND)
}
