//! Registered definitions: registration, the canonical kind lookup and module identities.
//! A PARTIAL twin of `../../nodejs/src/definition-kind-map.ts`, which the registry facade
//! delegates to: evaluation environments are not ported, and a registered document's
//! canonical-kinds copy and registered copy are looked up by its kind's key alone. The schema
//! ids kinds claim are recorded here; the schema store registers each on its first lookup.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;

use telorun_sdk_core::canonical_type_schema_id;

use crate::alias_resolver::AliasResolver;
use crate::kind_declaration::{Definition, ABSTRACT_KIND};

#[derive(Debug, Clone, Default)]
pub struct DefinitionKindMap<'d> {
    pub(crate) defs: IndexMap<String, Definition<'d>>,
    /// The built-in kinds, whose schemas are not meta-validated.
    trusted_kinds: HashSet<String>,
    /// DEPRECATED module identity table: `<namespace>/<module>` → module name, serving only the
    /// legacy `<namespace>/<module>#<Kind>` form of `x-telo-ref`.
    identity_map: HashMap<String, String>,
    /// The `telo:<module>/<Name>` ids kinds claim, which a named type of the same id collides
    /// with.
    definition_schema_ids: HashSet<String>,
    /// Per kind key, the registered document with its annotation kinds canonical, where any
    /// changed.
    canonical_kinds_by_key: HashMap<String, serde_json::Value>,
    /// Per kind key, the registered copy — its annotation kinds and named-shape references
    /// canonical — where it differs from the document.
    registered_by_key: HashMap<String, serde_json::Value>,
    /// Each kind's claimed `telo:<module>/<Kind>` id, by kind key.
    kind_id_by_key: HashMap<String, String>,
    /// Each claimed kind id, with the kind it addresses.
    kind_ids: HashMap<String, String>,
    registrations: usize,
}

impl<'d> DefinitionKindMap<'d> {
    /// Records the definition under its key, counting the registration; a later registration of
    /// a key replaces the earlier in its place.
    pub fn store(&mut self, definition: Definition<'d>) -> String {
        let key = definition.key();
        self.defs.insert(key.clone(), definition);
        self.registrations += 1;
        key
    }

    /// Records `kinds`, the document registered for `key` with its annotation kinds canonical.
    pub fn record_canonical_kinds(&mut self, key: &str, kinds: serde_json::Value) {
        self.canonical_kinds_by_key.insert(key.to_string(), kinds);
    }

    /// The document registered for `key` with its annotation kinds canonical, where any changed.
    pub fn canonical_kinds_of(&self, key: &str) -> Option<&serde_json::Value> {
        self.canonical_kinds_by_key.get(key)
    }

    /// Records `registered`, the registered copy of the document of `key`, or that it is the
    /// document itself.
    pub fn record_registered(&mut self, key: &str, registered: Option<serde_json::Value>) {
        match registered {
            Some(registered) => self.registered_by_key.insert(key.to_string(), registered),
            None => self.registered_by_key.remove(key),
        };
    }

    /// A definition's document as the registry holds it: the registered copy, else the one with
    /// its annotation kinds canonical, else the document as written.
    pub fn registered_document<'s>(&'s self, definition: &Definition<'d>) -> &'s serde_json::Value
    where
        'd: 's,
    {
        let key = definition.key();
        self.registered_by_key.get(&key).or_else(|| self.canonical_kinds_by_key.get(&key)).unwrap_or(definition.document())
    }

    /// A definition's own schema as the registry holds it — its annotation kinds and named-shape
    /// references canonical; none for a synthesized kind, whose schema is not derived here.
    pub fn registered_schema_of(&self, definition: &Definition<'d>) -> Option<serde_json::Value> {
        if definition.synthesized().is_some() {
            return None;
        }
        self.registered_document(definition).get("schema").cloned()
    }

    /// The legacy `telo` identity, registered with the first built-in abstract.
    pub fn register_builtin_identity(&mut self, definition: &Definition<'d>) {
        if definition.kind() == ABSTRACT_KIND && definition.module() == Some("Telo") {
            self.identity_map.insert("telo".to_string(), "Telo".to_string());
        }
    }

    pub fn set_trusted(&mut self, key: &str, trusted: bool) {
        if trusted {
            self.trusted_kinds.insert(key.to_string());
        } else {
            self.trusted_kinds.remove(key);
        }
    }

    /// Claims a kind's id in the module-scoped id space a named type uses: a kind and a named
    /// type of one module may not share a name. The id addresses the kind's effective schema,
    /// which its parent decides, so the schema store registers it on its first lookup.
    pub fn claim_kind_schema_id(&mut self, module: &str, type_name: &str, key: &str) {
        let id = canonical_type_schema_id(module, type_name);
        self.definition_schema_ids.insert(id.clone());
        if let Some(previous) = self.kind_id_by_key.insert(key.to_string(), id.clone()) {
            if previous != id {
                self.kind_ids.remove(&previous);
            }
        }
        self.kind_ids.insert(id, key.to_string());
    }

    /// The kind a claimed id addresses.
    pub fn kind_of_id(&self, id: &str) -> Option<&str> {
        self.kind_ids.get(id).map(String::as_str)
    }

    /// The id the kind of `key` claims.
    pub fn kind_id_of(&self, key: &str) -> Option<&str> {
        self.kind_id_by_key.get(key).map(String::as_str)
    }

    /// Whether a kind claims `id`, so a named type of that id is a collision.
    pub fn claims_schema_id(&self, id: &str) -> bool {
        self.definition_schema_ids.contains(id)
    }

    /// Whether `key` is a built-in kind.
    pub fn is_trusted(&self, key: &str) -> bool {
        self.trusted_kinds.contains(key)
    }

    /// Bumped by every registration, a re-registration of a kind included.
    pub fn generation(&self) -> usize {
        self.registrations
    }

    /// DEPRECATED. Registers `<namespace>/<module>` for the legacy form of `x-telo-ref`; a module
    /// declaring no namespace, and the built-in module, register nothing.
    pub fn register_module_identity(&mut self, namespace: Option<&str>, module_name: &str) {
        let Some(namespace) = namespace.filter(|namespace| !namespace.is_empty()) else { return };
        if module_name == "Telo" {
            return;
        }
        self.identity_map.insert(format!("{namespace}/{module_name}"), module_name.to_string());
    }

    /// An `x-telo-ref` constraint as a canonical registry key: a canonical kind as it is, the
    /// legacy `<namespace>/<module>#<Kind>` through the identity table; `None` for a malformed
    /// legacy string or an identity never registered.
    pub fn resolve_ref(&self, x_telo_ref: &str) -> Option<String> {
        let Some((identity, kind)) = x_telo_ref.split_once('#') else { return Some(x_telo_ref.to_string()) };
        if kind.is_empty() {
            return None;
        }
        let module = self.identity_map.get(identity)?;
        Some(format!("{module}.{kind}"))
    }

    pub fn resolve(&self, kind: &str) -> Option<&Definition<'d>> {
        self.defs.get(kind)
    }

    /// The registry key a resource's kind resolves to — the kind as written first, then through
    /// `scope`, the declaring module's alias table.
    pub fn kind_key_of(&self, kind: &str, scope: Option<&AliasResolver>) -> Option<String> {
        if self.defs.contains_key(kind) {
            return Some(kind.to_string());
        }
        scope.and_then(|scope| scope.resolve_kind(kind)).filter(|resolved| self.defs.contains_key(resolved))
    }

    /// Every registered key, in registration order.
    pub fn kinds(&self) -> Vec<&str> {
        self.defs.keys().map(String::as_str).collect()
    }
}
