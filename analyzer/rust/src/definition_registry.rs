//! The kind → definition registry: no controller loading, no lifecycle. A PARTIAL twin of
//! `../../nodejs/src/definition-registry.ts`, the facade over the registered definitions
//! (`definition_kind_map`) and their ancestry (`definition_ancestry`), holding the built-in
//! definitions from its construction. Node's facade also composes the schema stores
//! (`definition-schema-store.ts`) and the reference reach (`definition-reference-reach.ts`),
//! and answers the effective kind; none of those is ported, so their methods are absent rather
//! than answering from a partial registry.

use crate::definition_registration::truthy;
use crate::alias_resolver::AliasResolver;
use crate::builtins::builtin_definitions;
use crate::definition_ancestry::DefinitionAncestry;
use crate::definition_kind_map::DefinitionKindMap;
use crate::kind_declaration::Definition;

#[derive(Debug, Clone)]
pub struct DefinitionRegistry<'d> {
    kind_map: DefinitionKindMap<'d>,
    ancestry: DefinitionAncestry,
}

impl Default for DefinitionRegistry<'_> {
    fn default() -> Self {
        Self::new()
    }
}

impl<'d> DefinitionRegistry<'d> {
    /// A registry holding the built-in definitions, trusted.
    pub fn new() -> Self {
        let mut registry = DefinitionRegistry { kind_map: DefinitionKindMap::default(), ancestry: DefinitionAncestry::default() };
        for definition in builtin_definitions() {
            registry.add(definition.clone(), true);
        }
        registry
    }

    /// Registers a module's definition, replacing one of the same key.
    pub fn register(&mut self, definition: Definition<'d>) {
        self.add(definition, false);
    }

    fn add(&mut self, definition: Definition<'d>, trusted: bool) {
        let key = definition.key();
        // A kind with a schema or a parent claims its id; a synthesized kind's schema is derived.
        let claim = definition
            .module()
            .filter(|module| !module.is_empty())
            .filter(|_| {
                definition.synthesized().is_some()
                    || truthy(definition.schema())
                    || truthy(definition.document().get("extends"))
            })
            .map(|module| (module.to_string(), definition.name().unwrap_or("undefined").to_string()));
        self.ancestry.index_definition(&definition, &key);
        self.kind_map.register_builtin_identity(&definition);
        self.kind_map.store(definition);
        self.kind_map.set_trusted(&key, trusted);
        if let Some((module, name)) = claim {
            self.kind_map.claim_kind_schema_id(&module, &name);
        }
    }

    /// Whether a kind's schema claims `id`, so a named type of that id is a collision.
    pub fn claims_schema_id(&self, id: &str) -> bool {
        self.kind_map.claims_schema_id(id)
    }

    /// Bumped by every registration, a re-registration of a kind included.
    pub fn generation(&self) -> usize {
        self.kind_map.generation()
    }

    pub fn register_module_identity(&mut self, namespace: Option<&str>, module_name: &str) {
        self.kind_map.register_module_identity(namespace, module_name);
    }

    pub fn resolve_ref(&self, x_telo_ref: &str) -> Option<String> {
        self.kind_map.resolve_ref(x_telo_ref)
    }

    pub fn resolve(&self, kind: &str) -> Option<&Definition<'d>> {
        self.kind_map.resolve(kind)
    }

    pub fn kind_key_of(&self, kind: &str, scope: Option<&AliasResolver>) -> Option<String> {
        self.kind_map.kind_key_of(kind, scope)
    }

    /// Whether `key` is a built-in kind.
    pub fn is_trusted(&self, key: &str) -> bool {
        self.kind_map.is_trusted(key)
    }

    pub fn parents_of(&self, kind: &str) -> Vec<String> {
        self.ancestry.parents_of(&self.kind_map, kind)
    }

    pub fn ancestry_resolved(&self, kind: &str) -> bool {
        self.ancestry.ancestry_resolved(&self.kind_map, kind)
    }

    pub fn get_by_extends(&self, abstract_kind: &str) -> Vec<&Definition<'d>> {
        self.ancestry.get_by_extends(&self.kind_map, abstract_kind)
    }

    /// Every registered key, in registration order.
    pub fn kinds(&self) -> Vec<&str> {
        self.kind_map.kinds()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::{json, Value};

    fn declared<'d>(doc: &'d Value, module: &str) -> Definition<'d> {
        kind_declaration_of(doc).expect("a kind document").declared_in(Some(module), Some("/m/telo.yaml"))
    }

    #[test]
    fn holds_every_built_in_kind_trusted() {
        let registry = DefinitionRegistry::new();
        for key in ["Telo.Sequence", "Telo.Invocable", "Telo.Definition", "Telo.PublicUrl", "Telo.Executable"] {
            assert!(registry.resolve(key).is_some(), "{key}");
            assert!(registry.is_trusted(key), "{key}");
        }
        let sequence = registry.resolve("Telo.Sequence").unwrap();
        assert!(sequence.is_kernel_implemented() && sequence.schema().is_some());
        assert!(!registry.resolve("Telo.Template").unwrap().is_kernel_implemented());
        assert!(!registry.resolve("Telo.Invocable").unwrap().is_kernel_implemented());
        let need = registry.resolve("Telo.PublicUrl").unwrap();
        assert_eq!((need.kind(), need.capability()), ("Telo.Definition", Some("Telo.Provider")));
    }

    #[test]
    fn registers_a_modules_kind_under_its_canonical_key() {
        let store = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Store" }, "capability": "Telo.Invocable" });
        let redis = json!({ "kind": "Telo.Definition", "metadata": { "name": "Redis" }, "extends": "Kv.Store", "capability": "Telo.Invocable" });
        let mut registry = DefinitionRegistry::new();
        let before = registry.generation();
        registry.register(declared(&redis, "redis").with_canonical_extends(Some("kv.Store".to_string())));
        assert!(!registry.ancestry_resolved("redis.Redis"), "its parent is not registered yet");
        registry.register(declared(&store, "kv"));
        assert_eq!(registry.generation(), before + 2);
        assert!(!registry.is_trusted("kv.Store"));
        assert_eq!(registry.parents_of("redis.Redis"), ["Telo.Invocable", "kv.Store"]);
        assert!(registry.ancestry_resolved("redis.Redis"));
        let implementations: Vec<String> = registry.get_by_extends("kv.Store").iter().map(|d| d.key()).collect();
        assert_eq!(implementations, ["redis.Redis"]);
        assert!(registry.get_by_extends("Telo.Executable").iter().any(|d| d.key() == "redis.Redis"));
    }

    #[test]
    fn resolves_a_kind_as_written_then_through_a_scope() {
        let thing = json!({ "kind": "Telo.Definition", "metadata": { "name": "Thing" }, "capability": "Telo.Invocable" });
        let mut registry = DefinitionRegistry::new();
        registry.register(declared(&thing, "acme"));
        let mut scope = AliasResolver::new();
        scope.register_import("Acme", "acme", None);
        assert_eq!(registry.kind_key_of("acme.Thing", None).as_deref(), Some("acme.Thing"));
        assert_eq!(registry.kind_key_of("Acme.Thing", Some(&scope)).as_deref(), Some("acme.Thing"));
        assert_eq!(registry.kind_key_of("Acme.Other", Some(&scope)), None);
    }

    #[test]
    fn resolves_the_legacy_reference_form_through_registered_identities() {
        let mut registry = DefinitionRegistry::new();
        registry.register_module_identity(Some("std"), "acme");
        registry.register_module_identity(None, "plain");
        registry.register_module_identity(Some("std"), "Telo");
        assert_eq!(registry.resolve_ref("acme.Thing").as_deref(), Some("acme.Thing"));
        assert_eq!(registry.resolve_ref("std/acme#Thing").as_deref(), Some("acme.Thing"));
        assert_eq!(registry.resolve_ref("telo#Invocable").as_deref(), Some("Telo.Invocable"));
        assert_eq!(registry.resolve_ref("std/acme#"), None);
        assert_eq!(registry.resolve_ref("std/Telo#Invocable"), None);
    }
}
