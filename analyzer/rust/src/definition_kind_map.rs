//! Registered definitions: registration, the canonical kind lookup and module identities.
//! A PARTIAL twin of `../../nodejs/src/definition-kind-map.ts`, which the registry facade
//! delegates to: the schema ids kinds claim are recorded as claims alone — no schema is
//! materialized under one — and evaluation environments and the canonical-kinds copies of a
//! registered document are not ported; no pass here reads them.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;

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
    registrations: usize,
}

/// The canonical id of a module's named type — the twin of the SDK's `canonicalTypeSchemaId`,
/// which kinds share.
pub fn canonical_type_schema_id(module: &str, type_name: &str) -> String {
    format!("telo:{module}/{type_name}")
}

/// The module and type a canonical `telo:<module>/<type>` id names; `None` for any other
/// text — the twin of the SDK's `parseCanonicalTypeSchemaId`.
pub fn parse_canonical_type_schema_id(reference: &str) -> Option<(&str, &str)> {
    let (module, type_name) = reference.strip_prefix("telo:")?.split_once('/')?;
    let module_ok = !module.is_empty() && !module.contains(['#', ':']);
    let type_ok = !type_name.is_empty() && !type_name.contains(['#', '/']);
    (module_ok && type_ok).then_some((module, type_name))
}

/// The authority and type an authored `telo://<authority>/<type>` reference names; `None` for
/// any other text, a fragment-bearing built-in included — the twin of the SDK's
/// `parseTeloTypeRef`.
pub fn parse_telo_type_ref(reference: &str) -> Option<(&str, &str)> {
    let (authority, type_name) = reference.strip_prefix("telo://")?.split_once('/')?;
    let authority_ok = !authority.is_empty() && !authority.contains('#');
    let type_ok = !type_name.is_empty() && !type_name.contains(['#', '/']);
    (authority_ok && type_ok).then_some((authority, type_name))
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
    /// type of one module may not share a name.
    pub fn claim_kind_schema_id(&mut self, module: &str, type_name: &str) {
        self.definition_schema_ids.insert(canonical_type_schema_id(module, type_name));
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
