//! The kind → definition registry: no controller loading, no lifecycle. A PARTIAL twin of
//! `../../nodejs/src/definition-registry.ts`, the facade over the registered definitions
//! (`definition_kind_map`), their ancestry and effective kinds (`definition_ancestry`) and the
//! schema store (`definition_schema_store`), holding the built-in definitions from its
//! construction, the name each module identity carries (`module_identity`) and what a written
//! canonical id names from each module (`written_schema_id`). The reference reach Node's facade also composes is the analysis's own
//! (`definition_reference_reach`), built over this registry; the named-shape layer, the withheld
//! shapes, the union plan and the derived shapes are owed to 3e-19, the evaluation environments
//! to the slice reading them.

use std::collections::HashMap;
use std::sync::Arc;

use indexmap::IndexMap;
use serde_json::Value;
use telorun_cel_value::CelValue;

use crate::definition_registration::truthy;
use crate::alias_resolver::{AliasResolver, WrittenModulesAnswer};
use crate::loaded_types::LoadedGraph;
use crate::written_schema_id::WrittenModules;
use crate::builtins::builtin_definitions;
use crate::definition_ancestry::{DefinitionAncestry, EffectiveKind, EffectiveSchema};
use crate::definition_kind_map::DefinitionKindMap;
use crate::definition_schema_store::{CompileAnswer, CompiledValueSchema, KeptValidator, OwnValuePositions, DefinitionSchemaStore, StoreValidation, ValueDefaults};
use crate::kind_declaration::{Definition, Synthesized};
use crate::schema_error_report::SchemaIssue;
use crate::stand_in_findings::StandIns;

#[derive(Debug)]
pub struct DefinitionRegistry<'d> {
    kind_map: DefinitionKindMap<'d>,
    ancestry: DefinitionAncestry,
    schemas: DefinitionSchemaStore,
    /// The name each module identity carries (`module_identity`).
    module_names: HashMap<String, String>,
    /// What an import-anchored refusal of a defect written in each file adds, by file source.
    upgrade_clauses: HashMap<String, String>,
    /// What a written canonical id names from each module of a registered graph.
    written_modules: Arc<WrittenModules>,
}

impl Default for DefinitionRegistry<'_> {
    fn default() -> Self {
        Self::new()
    }
}

impl<'d> DefinitionRegistry<'d> {
    /// A registry holding the built-in definitions, trusted.
    pub fn new() -> Self {
        let mut registry = DefinitionRegistry {
            kind_map: DefinitionKindMap::default(),
            ancestry: DefinitionAncestry::default(),
            schemas: DefinitionSchemaStore::default(),
            module_names: HashMap::new(),
            upgrade_clauses: HashMap::new(),
            written_modules: Arc::default(),
        };
        for definition in builtin_definitions() {
            registry.add(definition.clone(), true);
        }
        registry
    }

    /// Registers a module's definition, replacing one of the same key.
    pub fn register(&mut self, definition: Definition<'d>) {
        self.add(definition, false);
    }

    /// Registers a module's definition with `kinds`, its document with every annotation kind
    /// canonical in its declaring module, where any changed, and `registered`, that copy with
    /// every named shape it references canonical, where it differs.
    pub fn register_with_canonical_kinds(&mut self, definition: Definition<'d>, kinds: Option<Value>, registered: Option<Value>) {
        let key = definition.key();
        self.add(definition, false);
        if let Some(kinds) = kinds {
            self.kind_map.record_canonical_kinds(&key, kinds);
        }
        self.kind_map.record_registered(&key, registered);
    }

    /// `definition`'s document with every annotation kind canonical, as the registry holds it:
    /// the copy registration recorded, else the document as written.
    pub fn with_canonical_kinds<'s>(&'s self, definition: &Definition<'d>) -> &'s Value
    where
        'd: 's,
    {
        self.kind_map.canonical_kinds_of(&definition.key()).unwrap_or(definition.document())
    }

    /// A registered definition's own schema as the registry holds it: its annotation kinds and
    /// named-shape references canonical; none for a synthesized kind, whose schema is not derived
    /// here.
    pub fn registered_schema_of(&self, definition: &Definition<'d>) -> Option<Value> {
        self.kind_map.registered_schema_of(definition)
    }

    /// What the registered kind `kind` means along `extends`.
    pub fn effective_kind(&self, kind: &str) -> Option<EffectiveKind<'_, 'd>> {
        self.effective_kind_over(kind, &|id| self.schemas.registered_shape_for(id))
    }

    /// [`effective_kind`](Self::effective_kind), each named shape read through `shape_of`: for the
    /// schema store, which holds the shapes while it asks.
    pub fn effective_kind_over(&self, kind: &str, shape_of: &dyn Fn(&str) -> Option<Value>) -> Option<EffectiveKind<'_, 'd>> {
        self.ancestry.effective_kind(&self.kind_map, kind, shape_of)
    }

    /// [`effective_kind`](Self::effective_kind) of a definition, by the kind it is registered
    /// under.
    pub fn effective_kind_of(&self, definition: &Definition<'d>) -> Option<EffectiveKind<'_, 'd>> {
        self.effective_kind(&definition.key())
    }

    /// The effective author schema of a definition, by the kind it is registered under — none
    /// when nothing along its author chain declares one or it is not derived here; for one this
    /// registry does not hold, its own.
    pub fn effective_schema_of(&self, definition: &Definition<'d>) -> Option<Value> {
        match self.effective_kind_of(definition) {
            Some(effective) => effective.schema.declared().cloned(),
            None => definition.schema().cloned(),
        }
    }

    /// Why the effective author schema of a definition is not derived here: a synthesized kind
    /// along its author chain, whose fields are not known.
    pub fn not_derived(&self, definition: &Definition<'d>) -> Option<Synthesized> {
        match self.effective_kind_of(definition)?.schema {
            EffectiveSchema::NotDerived(why) => Some(why),
            _ => None,
        }
    }

    /// The kind a claimed schema id addresses.
    pub fn kind_of_schema_id(&self, id: &str) -> Option<String> {
        self.kind_map.kind_of_id(id).map(str::to_string)
    }

    /// Registers a named type's schema under its canonical id; `false` when a kind claims it.
    pub fn register_named_type_schema(&self, id: &str, schema: &Value) -> bool {
        self.schemas.register_named_type_schema(self, id, schema)
    }

    /// Announces a named shape's schema ahead of its registration.
    pub fn announce_named_shape(&self, id: &str, schema: &Value) {
        self.schemas.announce_named_shape(self, id, schema)
    }

    pub fn named_shape_for(&self, id: &str) -> Option<Value> {
        self.schemas.named_shape_for(id)
    }

    pub fn named_shape_at(&self, reference: &str, module: Option<&str>, scope: Option<&AliasResolver>) -> Option<(Value, String)> {
        self.schemas.named_shape_at(self, reference, module, scope)
    }

    pub fn is_registered_schema_id(&self, id: &str) -> bool {
        self.schemas.is_registered_schema_id(id)
    }

    pub fn shared_named_shape_ids(&self) -> std::collections::HashSet<String> {
        self.schemas.shared_named_shape_ids(self)
    }

    pub fn has_schema_id(&self, id: &str) -> Result<bool, String> {
        self.schemas.has_schema_id(self, id)
    }

    pub fn schema_for_id(&self, id: &str) -> Option<Value> {
        self.schemas.schema_for_id(self, id)
    }

    /// Whether `id` addresses a kind whose schema is not derived here.
    pub fn is_not_derived_kind_id(&self, id: &str) -> bool {
        self.schemas.is_not_derived_kind_id(self, id)
    }

    pub fn validate_with_refs(&self, data: &CelValue, schema: &Value, stand_ins: StandIns) -> StoreValidation<Vec<String>> {
        self.schemas.validate_with_refs(self, data, schema, stand_ins)
    }

    pub fn validate_at_pointer(&self, data: &CelValue, document: &Value, keys: &[&str], stand_ins: StandIns) -> StoreValidation<Vec<String>> {
        self.schemas.validate_at_pointer(self, data, document, keys, stand_ins)
    }

    /// The validator `schema` compiles to: none for a schema that does not compile or that recurses
    /// in place, each reported where it is declared; `Err` for one reaching a kind not derived here.
    pub fn kept_validator(&self, schema: &Value) -> Result<Option<KeptValidator>, Synthesized> {
        self.schemas.kept_validator(self, schema)
    }

    pub fn validate_resource_config(
        &self,
        data: &CelValue,
        schema: CompiledValueSchema<'_>,
        stand_ins: StandIns,
        own_values: &OwnValuePositions,
        defaults: ValueDefaults<'_, '_>,
    ) -> StoreValidation<Vec<SchemaIssue>> {
        self.schemas.validate_resource_config(data, schema, stand_ins, own_values, defaults)
    }

    pub fn schema_compile_error(&self, schema: &Value) -> CompileAnswer {
        self.schemas.schema_compile_error(self, schema)
    }

    pub fn with_stand_in_compiler<T>(
        &self,
        stand_ins: &IndexMap<String, Value>,
        body: impl FnOnce(&mut dyn FnMut(&Value, Option<&str>) -> CompileAnswer) -> T,
    ) -> T {
        self.schemas.with_stand_in_compiler(self, stand_ins, body)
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
            self.kind_map.claim_kind_schema_id(&module, &name, &key);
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

    /// Records the name the module identity `identity` carries.
    pub fn register_module_name(&mut self, identity: &str, name: &str) {
        self.module_names.insert(identity.to_string(), name.to_string());
    }

    /// The name reader: the name module identity `identity` carries — the identity itself when
    /// the registry recorded none, which no other module of its graph shares.
    pub fn module_name_of<'a>(&'a self, identity: &'a str) -> &'a str {
        self.module_names.get(identity).map(String::as_str).unwrap_or(identity)
    }

    /// Every identity the registry recorded a name for, with that name.
    pub fn module_names(&self) -> &HashMap<String, String> {
        &self.module_names
    }

    /// Records what an import-anchored refusal of a defect written in each file adds
    /// (`upgrade_clauses_of`), keyed by file source.
    pub fn register_upgrade_clauses(&mut self, clauses: HashMap<String, String>) {
        self.upgrade_clauses.extend(clauses);
    }

    /// Every file the registry recorded an upgrade clause for, with that clause.
    pub fn upgrade_clauses(&self) -> &HashMap<String, String> {
        &self.upgrade_clauses
    }

    /// Every module of `graph` reads a written canonical id through `graph`'s modules and
    /// imports (`written_schema_id`), unless a graph registered before holds it.
    pub fn register_written_modules(&mut self, graph: &LoadedGraph) {
        Arc::make_mut(&mut self.written_modules).register(graph);
    }

    /// The written-id rule's answers, as a module's alias table is bound to them.
    pub fn written_modules_answer(&self) -> WrittenModulesAnswer {
        let written = Arc::clone(&self.written_modules);
        Arc::new(move |name: &str, writer: Option<&str>| written.answer(name, writer))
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

    pub fn ancestry_resolved(&self, kind: &str) -> bool {
        self.ancestry.ancestry_resolved(&self.kind_map, kind)
    }

    pub fn subtypes(&self, kind: &str) -> Vec<&Definition<'d>> {
        self.ancestry.subtypes(&self.kind_map, kind)
    }

    pub fn role_missing_end(&self, kind: &str) -> Option<String> {
        self.ancestry.role_missing_end(&self.kind_map, kind)
    }

    pub fn assignable_kinds(&self, constraint: &str) -> Vec<&Definition<'d>> {
        self.ancestry.assignable_kinds(&self.kind_map, constraint)
    }

    pub fn is_assignable(&self, candidate: &str, constraint: &str, is_declaration: bool) -> bool {
        self.ancestry.is_assignable(&self.kind_map, candidate, constraint, is_declaration)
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
        for key in ["Telo.Sequence", "Telo.Operation", "Telo.Definition", "Telo.PublicUrl", "Telo.Executable"] {
            assert!(registry.resolve(key).is_some(), "{key}");
            assert!(registry.is_trusted(key), "{key}");
        }
        let sequence = registry.resolve("Telo.Sequence").unwrap();
        assert!(sequence.is_kernel_implemented() && sequence.schema().is_some());
        assert!(!registry.resolve("Telo.Template").unwrap().is_kernel_implemented());
        assert!(!registry.resolve("Telo.Operation").unwrap().is_kernel_implemented());
        let need = registry.resolve("Telo.PublicUrl").unwrap();
        assert_eq!((need.kind(), need.extends()), ("Telo.Definition", Some("Telo.Provider")));
    }

    #[test]
    fn registers_a_modules_kind_under_its_canonical_key() {
        let store = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Store" }, "extends": "Telo.Operation" });
        let redis = json!({ "kind": "Telo.Definition", "metadata": { "name": "Redis" }, "extends": "Kv.Store" });
        let mut registry = DefinitionRegistry::new();
        let before = registry.generation();
        registry.register(declared(&redis, "redis").with_canonical_extends(Some("kv.Store".to_string())));
        assert!(!registry.ancestry_resolved("redis.Redis"), "its parent is not registered yet");
        registry.register(declared(&store, "kv"));
        assert_eq!(registry.generation(), before + 2);
        assert!(!registry.is_trusted("kv.Store"));
        assert!(registry.ancestry_resolved("redis.Redis"));
        let implementations: Vec<String> = registry.subtypes("kv.Store").iter().map(|d| d.key()).collect();
        assert_eq!(implementations, ["redis.Redis"]);
        assert!(registry.assignable_kinds("Telo.Executable").iter().any(|d| d.key() == "redis.Redis"));
    }

    #[test]
    fn resolves_a_kind_as_written_then_through_a_scope() {
        let thing = json!({ "kind": "Telo.Definition", "metadata": { "name": "Thing" }, "extends": "Telo.Operation" });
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
        assert_eq!(registry.resolve_ref("telo#Operation").as_deref(), Some("Telo.Operation"));
        assert_eq!(registry.resolve_ref("std/acme#"), None);
        assert_eq!(registry.resolve_ref("std/Telo#Operation"), None);
    }
}
