//! Kind ancestry: the `extends` / role edges, parents and descendants, and the effective kind —
//! what a kind means once its `extends` chain is folded. Mirrors
//! `../../nodejs/src/definition-ancestry.ts`, which the registry facade delegates to. A kind's
//! effective kind is folded on each read rather than kept: the registry is complete before any
//! read here.
//!
//! A kind whose author chain holds a synthesized kind (a need type, a keyed translations
//! declaration) has a schema this analysis does not derive — owed to 3e-20 and 3d-16 — so its
//! effective schema is [`EffectiveSchema::NotDerived`], never an absent one.

use std::collections::{HashMap, HashSet, VecDeque};

use indexmap::IndexMap;
use serde_json::Value;

use crate::capability_roster::is_capability_role;
use crate::definition_kind_map::DefinitionKindMap;
use crate::extends_resolution::{
    author_schema_chain, effective_author_schema, effective_status_schema, inherited_capability_by, published_own_fields, CapabilityReading,
    DefResolver,
};
use crate::kind_declaration::{Definition, Synthesized};
use crate::schema_projection::kind_projection_declarer;
use crate::throws_ceiling::{declared_display_message_entries, effective_throws, DeclaredDisplayMessageEntry};

/// A kind's author-facing schema once its chain is folded.
#[derive(Debug, Clone, PartialEq)]
pub enum EffectiveSchema {
    /// A merge-form child's parent's merged with its own, a `base:` child's own.
    Declared(Value),
    /// Nothing folded declares one.
    Undeclared,
    /// A synthesized kind along the author chain, whose schema is not derived here: the first such
    /// kind's synthesis.
    NotDerived(Synthesized),
}

impl EffectiveSchema {
    /// The schema, where one is declared and derived.
    pub fn declared(&self) -> Option<&Value> {
        match self {
            EffectiveSchema::Declared(schema) => Some(schema),
            _ => None,
        }
    }
}

/// Everything a kind means once its `extends` chain is folded, as one answer — the definition
/// itself stays as its author wrote it.
#[derive(Debug, Clone)]
pub struct EffectiveKind<'r, 'd> {
    pub schema: EffectiveSchema,
    /// The observed state the kind reports, `status:` folded along `extends`.
    pub status: Option<Value>,
    /// The `throws:` block governing the kind, nearest along `extends`.
    pub throws: Option<&'d Value>,
    /// The fields a merge-form delegating child publishes over its parent's reading.
    pub published_own_fields: Vec<String>,
    /// Per code, the display message the nearest declaration gives it.
    pub display_messages: IndexMap<String, DeclaredDisplayMessageEntry>,
    /// The capability, the kind's own or the nearest along `extends`.
    pub capability: Option<CapabilityReading<'d>>,
    /// The definition declaring the kind's projection, nearest along merge-form `extends`.
    pub projection_declarer: Option<&'r Definition<'d>>,
}

#[derive(Debug, Clone, Default)]
pub struct DefinitionAncestry {
    /// Parent kind → direct child kinds.
    extended_by: HashMap<String, Vec<String>>,
}

/// The role a definition's `capability:` names, when it is a roster role other than itself.
fn role_of<'a>(definition: &'a Definition, key: &str) -> Option<&'a str> {
    definition.capability().filter(|capability| *capability != key && is_capability_role(capability))
}

impl DefinitionAncestry {
    /// Indexes the edges a definition adds: the role its `capability:` names — role membership,
    /// not inheritance — and the kind its `extends:` names, canonical where registration
    /// resolved it.
    pub fn index_definition(&mut self, definition: &Definition, key: &str) {
        if let Some(role) = role_of(definition, key) {
            self.add_extended_by(role, key);
        }
        if let Some(parent) = definition.extends().filter(|parent| !parent.is_empty()) {
            self.add_extended_by(parent, key);
        }
    }

    /// The keys of every kind extending `key`, to any depth.
    pub fn descendant_keys(&self, key: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut queue = VecDeque::from([key.to_string()]);
        let mut seen: HashSet<String> = HashSet::from([key.to_string()]);
        while let Some(parent) = queue.pop_front() {
            for child in self.extended_by.get(&parent).into_iter().flatten() {
                if seen.insert(child.clone()) {
                    out.push(child.clone());
                    queue.push_back(child.clone());
                }
            }
        }
        out
    }

    fn add_extended_by(&mut self, parent: &str, child: &str) {
        let children = self.extended_by.entry(parent.to_string()).or_default();
        if !children.iter().any(|existing| existing == child) {
            children.push(child.to_string());
        }
    }

    /// What the registered kind `kind` means along `extends`, every definition read as the
    /// registry holds it; none for a kind it does not hold.
    pub fn effective_kind<'r, 'd>(&self, kinds: &'r DefinitionKindMap<'d>, kind: &str) -> Option<EffectiveKind<'r, 'd>> {
        let definition = kinds.resolve(kind)?;
        let resolve: &DefResolver<'_, 'r, 'd> = &|kind: &str| kinds.resolve(kind);
        let schema_of = |link: &Definition<'d>| kinds.registered_schema_of(link);
        let chain = author_schema_chain(definition, resolve);
        let schema = if let Some(synthesized) = chain.iter().find_map(|link| link.synthesized()) {
            EffectiveSchema::NotDerived(synthesized)
        } else if chain.iter().any(|link| link.document().get("schema").is_some()) {
            EffectiveSchema::Declared(effective_author_schema(definition, resolve, &schema_of))
        } else {
            EffectiveSchema::Undeclared
        };
        Some(EffectiveKind {
            schema,
            status: effective_status_schema(definition, resolve),
            throws: effective_throws(definition, resolve),
            published_own_fields: published_own_fields(definition, resolve, &schema_of),
            display_messages: declared_display_message_entries(definition, resolve),
            capability: inherited_capability_by(Some(definition), resolve),
            projection_declarer: kind_projection_declarer(definition, resolve, &|link| kinds.registered_document(link).clone()),
        })
    }

    /// The kinds a definition is accepted as directly: the role its `capability:` names and the
    /// kind its `extends:` names.
    pub fn parents_of(&self, kinds: &DefinitionKindMap, kind: &str) -> Vec<String> {
        let Some(definition) = kinds.resolve(kind) else { return Vec::new() };
        [role_of(definition, kind), definition.extends()]
            .into_iter()
            .flatten()
            .filter(|parent| !parent.is_empty())
            .map(str::to_string)
            .collect()
    }

    /// Whether every kind this one descends from is registered — when it is, what the kind
    /// implements is fully known.
    pub fn ancestry_resolved(&self, kinds: &DefinitionKindMap, kind: &str) -> bool {
        let mut queue = VecDeque::from([kind.to_string()]);
        let mut seen = HashSet::new();
        while let Some(current) = queue.pop_front() {
            if !seen.insert(current.clone()) {
                continue;
            }
            if kinds.resolve(&current).is_none() {
                return false;
            }
            queue.extend(self.parents_of(kinds, &current));
        }
        true
    }

    /// Every definition that transitively extends `abstract_kind`, or plays the role it names,
    /// to any depth, whatever the registration order.
    pub fn get_by_extends<'m, 'd>(&self, kinds: &'m DefinitionKindMap<'d>, abstract_kind: &str) -> Vec<&'m Definition<'d>> {
        let mut out = Vec::new();
        let mut queue = VecDeque::from([abstract_kind.to_string()]);
        let mut seen: HashSet<String> = HashSet::from([abstract_kind.to_string()]);
        while let Some(parent) = queue.pop_front() {
            for child in self.extended_by.get(&parent).into_iter().flatten() {
                // A kind reached by two paths (its parent and the role it plays) is one kind.
                if !seen.insert(child.clone()) {
                    continue;
                }
                if let Some(definition) = kinds.resolve(child) {
                    out.push(definition);
                }
                queue.push_back(child.clone());
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use crate::definition_registry::DefinitionRegistry;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::{json, Value};

    fn registry(docs: &[&'static Value]) -> DefinitionRegistry<'static> {
        let mut defs = DefinitionRegistry::new();
        for doc in docs {
            let declared = kind_declaration_of(doc).expect("a kind").declared_in(Some("m"), None);
            let extends = declared.extends().map(|extends| extends.replace("Self.", "m."));
            defs.register(declared.with_canonical_extends(extends));
        }
        defs
    }

    fn leak(value: Value) -> &'static Value {
        Box::leak(Box::new(value))
    }

    /// A merge-form child inheriting its parent's controller: its schema and status merged, the
    /// nearest `throws:`, each code's nearest display message, the fields it publishes and the
    /// definition declaring its projection.
    #[test]
    fn folds_what_a_kind_means_along_extends() {
        let parent = leak(json!({
            "kind": "Telo.Definition", "metadata": { "name": "Parent" }, "capability": "Telo.Invocable",
            "controllers": ["pkg:npm/acme"],
            "x-telo-schema-projection": { "collection": "/columns" },
            "schema": { "type": "object", "properties": { "url": { "type": "string" } } },
            "status": { "type": "object", "properties": { "ready": { "type": "boolean" } } },
            "throws": { "codes": { "GONE": { "displayMessage": "Gone." }, "BUSY": { "displayMessage": "Busy." } } }
        }));
        let child = leak(json!({
            "kind": "Telo.Definition", "metadata": { "name": "Child" }, "extends": "Self.Parent",
            "schema": { "properties": { "url": { "type": "string", "pattern": "^https" }, "label": { "type": "string" } } },
            "status": { "properties": { "count": { "type": "integer" } } },
            "throws": { "codes": { "GONE": { "displayMessage": "Moved." }, "SLOW": {} } }
        }));
        let defs = registry(&[parent, child]);
        let effective = defs.effective_kind("m.Child").expect("held");
        assert_eq!(effective.schema.declared().and_then(|schema| schema.get("properties")).map(|p| p.as_object().unwrap().len()), Some(2));
        assert_eq!(effective.status.as_ref().and_then(|status| status.get("properties")).map(|p| p.as_object().unwrap().len()), Some(2));
        assert_eq!(effective.throws, child.get("throws"));
        let messages: Vec<(&str, &Value, &str)> =
            effective.display_messages.iter().map(|(code, entry)| (code.as_str(), &entry.display_message, entry.declarer.as_str())).collect();
        assert_eq!(messages, [("GONE", &json!("Moved."), "m.Child"), ("BUSY", &json!("Busy."), "m.Parent")]);
        assert_eq!(effective.published_own_fields, ["label"]);
        assert_eq!(effective.projection_declarer.map(|definition| definition.key()), Some("m.Parent".to_string()));
        assert!(effective.capability.is_some_and(|capability| capability.is("Telo.Invocable")));
    }

    /// A `base:` child's surface is its own: its parent's status unchanged, no field published, and
    /// no projection inherited.
    #[test]
    fn stops_at_a_base_child() {
        let parent = leak(json!({
            "kind": "Telo.Definition", "metadata": { "name": "Parent" }, "capability": "Telo.Invocable", "controllers": ["pkg:npm/acme"],
            "x-telo-schema-projection-from": "/source",
            "schema": { "properties": { "url": { "type": "string" } } }, "status": { "properties": { "ready": { "type": "boolean" } } }
        }));
        let child = leak(json!({
            "kind": "Telo.Definition", "metadata": { "name": "Child" }, "extends": "Self.Parent", "base": { "url": "x" },
            "schema": { "properties": { "host": { "type": "string" } } }, "status": { "properties": { "count": { "type": "integer" } } }
        }));
        let defs = registry(&[parent, child]);
        let effective = defs.effective_kind("m.Child").expect("held");
        assert_eq!(effective.schema.declared(), child.get("schema"));
        assert_eq!(effective.status.as_ref(), parent.get("status"));
        assert!(effective.published_own_fields.is_empty());
        assert!(effective.projection_declarer.is_none());
    }

    /// A kind whose author chain holds a synthesized kind has a schema not derived here.
    #[test]
    fn does_not_derive_a_synthesized_chain() {
        let texts = leak(json!({ "kind": "Telo.KeyedTranslations", "metadata": { "name": "Texts" }, "keys": {} }));
        let defs = registry(&[texts]);
        assert_eq!(defs.effective_kind("m.Texts").expect("held").schema, super::EffectiveSchema::NotDerived(crate::kind_declaration::Synthesized::KeyedTranslations));
    }
}
