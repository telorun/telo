//! Which kind a document declares, and that kind's definition — the one answer every consumer
//! reads instead of testing a document's `kind:` itself. Mirrors
//! `../../nodejs/src/kind-declaration.ts`.
//!
//! A `Telo.Definition` or `Telo.Abstract` is its own definition. A `Telo.NeedType` declares a
//! `Telo.Provider` kind served by the kernel's need-type controller, and a
//! `Telo.KeyedTranslations` the `Telo.Translations` kind its keys are translated by; Node
//! synthesizes each one's schema from the document, which is not ported (owed to the need-type
//! and translations slices). A synthesized [`Definition`] here therefore carries the kind's
//! identity, parent and controller marker, and no schema: a reader asking for one
//! gets none and judges nothing, never a schema that is not the kind's.

use serde_json::Value;

use crate::cel_environment_document::is_cel_environment_doc;
use crate::keyed_translations::{is_keyed_translations_doc, TRANSLATIONS_ABSTRACT};
use crate::need_type::is_need_type_doc;
use crate::role_roster::is_roster_entry;

/// The document kinds that are their own definition.
pub const DEFINITION_KIND: &str = "Telo.Definition";
pub const ABSTRACT_KIND: &str = "Telo.Abstract";

/// The role a need type's synthesized kind extends.
const NEED_TYPE_PARENT: &str = "Telo.Provider";

/// Which document a synthesized definition is derived from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Synthesized {
    NeedType,
    KeyedTranslations,
}

/// A kind's definition: the document declaring it, where it is declared, and what its
/// registration made canonical.
#[derive(Debug, Clone)]
pub struct Definition<'d> {
    document: &'d Value,
    module: Option<String>,
    source: Option<String>,
    /// `extends` made canonical in the declaring module's scope; `None` reads it as written.
    canonical_extends: Option<String>,
    synthesized: Option<Synthesized>,
    kernel_implemented: bool,
}

impl<'d> Definition<'d> {
    /// The definition stamped with the module declaring it (`metadata.module`) and its file
    /// (`metadata.source`; none for a built-in).
    pub fn declared_in(mut self, module: Option<&str>, source: Option<&str>) -> Self {
        self.module = module.map(str::to_string);
        self.source = source.map(str::to_string);
        self
    }

    /// The definition with `extends` canonical, as registration holds it.
    pub fn with_canonical_extends(mut self, extends: Option<String>) -> Self {
        self.canonical_extends = extends;
        self
    }

    /// Marked implemented by the kernel — Node's `controllers: [{ runtime: kernel, … }]`.
    pub fn kernel_implemented(mut self, implemented: bool) -> Self {
        self.kernel_implemented = implemented;
        self
    }

    /// The document the kind is declared by, as written.
    pub fn document(&self) -> &'d Value {
        self.document
    }

    /// `Telo.Definition` or `Telo.Abstract`; a synthesized kind is a definition.
    pub fn kind(&self) -> &str {
        match self.synthesized {
            Some(_) => DEFINITION_KIND,
            None => self.document.get("kind").and_then(Value::as_str).unwrap_or_default(),
        }
    }

    pub fn name(&self) -> Option<&'d str> {
        self.document.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str)
    }

    pub fn module(&self) -> Option<&str> {
        self.module.as_deref()
    }

    pub fn source(&self) -> Option<&str> {
        self.source.as_deref()
    }

    /// The key the kind is registered under: `<module>.<name>`, or its name. A definition
    /// naming nothing is keyed as Node's template literal writes an absent name.
    pub fn key(&self) -> String {
        let name = self.name().unwrap_or("undefined");
        match self.module.as_deref() {
            Some(module) if !module.is_empty() => format!("{module}.{name}"),
            _ => name.to_string(),
        }
    }

    /// The kind it specializes: canonical where registration resolved it, else as written.
    pub fn extends(&self) -> Option<&str> {
        if let Some(canonical) = &self.canonical_extends {
            return Some(canonical);
        }
        match self.synthesized {
            Some(Synthesized::KeyedTranslations) => Some(TRANSLATIONS_ABSTRACT),
            Some(Synthesized::NeedType) => Some(NEED_TYPE_PARENT),
            None => self.document.get("extends").and_then(Value::as_str),
        }
    }

    /// Whether the document declares `extends:` at all, whatever its value.
    pub fn declares_extends(&self) -> bool {
        match self.synthesized {
            Some(_) => true,
            None => self.document.get("extends").is_some(),
        }
    }

    /// Whether it specializes a kind whose schema it folds: it declares `extends:`, naming
    /// anything but a roster entry — a role, or `Telo.Executable`, says what the kind IS and
    /// folds no schema into it.
    pub fn specializes_a_kind(&self) -> bool {
        self.declares_extends() && !self.extends().is_some_and(is_roster_entry)
    }

    /// The author schema it declares; none for a synthesized kind, whose schema is not derived
    /// here.
    pub fn schema(&self) -> Option<&'d Value> {
        match self.synthesized {
            Some(_) => None,
            None => self.document.get("schema"),
        }
    }

    pub fn synthesized(&self) -> Option<Synthesized> {
        self.synthesized
    }

    /// Whether the kernel implements the kind: a built-in playing a declarable role, and every
    /// synthesized kind.
    pub fn is_kernel_implemented(&self) -> bool {
        self.kernel_implemented || self.synthesized.is_some()
    }
}

/// The definition of the kind `doc` declares, or `None` for a document declaring none.
pub fn kind_declaration_of(doc: &Value) -> Option<Definition<'_>> {
    let kind = doc.get("kind").and_then(Value::as_str)?;
    let synthesized = if kind == DEFINITION_KIND || kind == ABSTRACT_KIND {
        None
    } else if is_need_type_doc(doc) {
        Some(Synthesized::NeedType)
    } else if is_keyed_translations_doc(doc) {
        Some(Synthesized::KeyedTranslations)
    } else {
        return None;
    };
    Some(Definition {
        document: doc,
        module: None,
        source: None,
        canonical_extends: None,
        synthesized,
        kernel_implemented: false,
    })
}

/// True when `doc` declares a kind, or an evaluation environment — a document registering a
/// name the kernel reads while it loads a module, which nothing instantiates or references.
pub fn is_kind_document(doc: &Value) -> bool {
    kind_declaration_of(doc).is_some() || is_cel_environment_doc(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_kind_document_is_its_own_definition() {
        let doc = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Store" }, "extends": "Telo.Operation" });
        let definition = kind_declaration_of(&doc).expect("declares a kind").declared_in(Some("kv"), Some("/kv/telo.yaml"));
        assert_eq!((definition.kind(), definition.key(), definition.extends()), ("Telo.Abstract", "kv.Store".to_string(), Some("Telo.Operation")));
        assert!(!definition.specializes_a_kind());
        assert_eq!(definition.source(), Some("/kv/telo.yaml"));
        assert!(definition.synthesized().is_none() && !definition.is_kernel_implemented());
    }

    #[test]
    fn a_need_type_declares_a_provider_served_by_the_kernel() {
        let doc = json!({ "kind": "Telo.NeedType", "metadata": { "name": "Access" }, "fields": { "url": { "type": "string" } } });
        let definition = kind_declaration_of(&doc).expect("declares a kind");
        assert_eq!((definition.kind(), definition.extends()), ("Telo.Definition", Some("Telo.Provider")));
        assert_eq!(definition.synthesized(), Some(Synthesized::NeedType));
        assert!(definition.is_kernel_implemented() && definition.schema().is_none());
    }

    #[test]
    fn a_keyed_translations_document_declares_a_translations_kind() {
        let doc = json!({ "kind": "Telo.KeyedTranslations", "metadata": { "name": "Texts" }, "keys": {} });
        let definition = kind_declaration_of(&doc).expect("declares a kind");
        assert_eq!(definition.extends(), Some("Telo.Translations"));
        assert!(definition.declares_extends() && definition.specializes_a_kind());
    }

    #[test]
    fn reads_extends_canonical_once_registered() {
        let doc = json!({ "kind": "Telo.Definition", "metadata": { "name": "Redis" }, "extends": "Kv.Store" });
        let definition = kind_declaration_of(&doc).unwrap();
        assert_eq!(definition.extends(), Some("Kv.Store"));
        assert_eq!(definition.with_canonical_extends(Some("kv.Store".to_string())).extends(), Some("kv.Store"));
    }

    #[test]
    fn an_environment_is_a_kind_document_declaring_no_kind() {
        let environment = json!({ "kind": "Telo.CelEnvironment", "metadata": { "name": "Browser" } });
        assert!(kind_declaration_of(&environment).is_none() && is_kind_document(&environment));
        assert!(!is_kind_document(&json!({ "kind": "Acme.Server", "metadata": { "name": "s" } })));
    }
}
