//! Kind ancestry: two relations kept apart, and the one acceptance rule over them. SUBTYPING is
//! the `extends:` chain and nothing else; ROLE is a kind's effective capability, its own or the
//! nearest along `extends:`. Which roles a slot naming a roster entry accepts is the roster's
//! (`roles_under`), never an edge here. Also the effective kind — what a kind means once its
//! `extends` chain is folded. Mirrors `../../nodejs/src/definition-ancestry.ts`, which the
//! registry facade delegates to. A kind's effective kind is folded on each read rather than
//! kept: the registry is complete before any read here.
//!
//! A kind whose author chain holds a synthesized kind (a need type, a keyed translations
//! declaration) has a schema this analysis does not derive — owed to 3e-20 and 3d-16 — so its
//! effective schema is [`EffectiveSchema::NotDerived`], never an absent one.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use crate::capability_roster::{is_capability_role, is_roster_entry, roles_under};
use crate::definition_kind_map::DefinitionKindMap;
use crate::extends_resolution::{
    author_schema_chain, effective_author_schema, effective_status_schema, inherited_capability_by, published_own_fields, CapabilityReading,
    DefResolver,
};
use crate::kind_declaration::{Definition, Synthesized, ABSTRACT_KIND};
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
    /// Subtype index: parent kind → direct child kinds, `extends:` edges only.
    extended_by: HashMap<String, Vec<String>>,
    /// Role → the kinds whose own `capability:` declares it.
    declared_by: HashMap<String, Vec<String>>,
    /// Each roster entry's role players, until a registration.
    players: RefCell<HashMap<String, Rc<IndexSet<String>>>>,
    /// Each constraint's assignable kinds, until a registration.
    assignable: RefCell<HashMap<String, Rc<IndexSet<String>>>>,
}

fn add_edge(index: &mut HashMap<String, Vec<String>>, from: &str, to: &str) {
    let entries = index.entry(from.to_string()).or_default();
    if !entries.iter().any(|existing| existing == to) {
        entries.push(to.to_string());
    }
}

impl DefinitionAncestry {
    /// Indexes what a definition adds: the `extends:` edge to its parent, canonical where
    /// registration resolved it, and the role its own `capability:` declares. Drops every
    /// answer derived from the registered set.
    pub fn index_definition(&mut self, definition: &Definition, key: &str) {
        self.players.get_mut().clear();
        self.assignable.get_mut().clear();
        if let Some(parent) = definition.extends().filter(|parent| !parent.is_empty()) {
            add_edge(&mut self.extended_by, parent, key);
        }
        if let Some(role) = definition.capability().filter(|capability| is_capability_role(capability)) {
            add_edge(&mut self.declared_by, role, key);
        }
    }

    /// The keys of every kind extending `key`, to any depth — its subtypes.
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

    /// Whether every kind on this one's `extends:` chain is registered — when it is, the kind's
    /// place is fully known.
    pub fn ancestry_resolved(&self, kinds: &DefinitionKindMap, kind: &str) -> bool {
        let mut seen = HashSet::new();
        let mut current = Some(kind);
        while let Some(at) = current.filter(|at| seen.insert(*at)) {
            let Some(definition) = kinds.resolve(at) else { return false };
            current = definition.extends().filter(|parent| !parent.is_empty());
        }
        true
    }

    /// Every registered kind extending `kind`, to any depth — nominal subtyping.
    pub fn subtypes<'m, 'd>(&self, kinds: &'m DefinitionKindMap<'d>, kind: &str) -> Vec<&'m Definition<'d>> {
        definitions_of(kinds, &self.descendant_keys(kind))
    }

    /// The kinds whose role is among the roles under roster entry `entry`: each kind declaring
    /// one of them, and its subtypes that inherit it. Empty for a name outside the roster.
    pub fn role_players<'m, 'd>(&self, kinds: &'m DefinitionKindMap<'d>, entry: &str) -> Vec<&'m Definition<'d>> {
        definitions_of(kinds, self.role_player_keys(kinds, entry).iter())
    }

    fn role_player_keys(&self, kinds: &DefinitionKindMap, entry: &str) -> Rc<IndexSet<String>> {
        if let Some(cached) = self.players.borrow().get(entry) {
            return cached.clone();
        }
        let roles = roles_under(entry);
        let mut players = IndexSet::new();
        for declarer in roles.iter().flat_map(|role| self.declared_by.get(role).into_iter().flatten()) {
            for kind in std::iter::once(declarer.clone()).chain(self.descendant_keys(declarer)) {
                // A subtype restating another role plays that one.
                let capability = inherited_capability_by(kinds.resolve(&kind), &|kind| kinds.resolve(kind));
                if capability.is_some_and(|capability| roles.iter().any(|role| capability.is(role))) {
                    players.insert(kind);
                }
            }
        }
        let players = Rc::new(players);
        self.players.borrow_mut().insert(entry.to_string(), players.clone());
        players
    }

    /// Every registered kind assignable to `constraint` ([`is_assignable`](Self::is_assignable)
    /// without the leniency), the constraint itself included when it is concrete.
    pub fn assignable_kinds<'m, 'd>(&self, kinds: &'m DefinitionKindMap<'d>, constraint: &str) -> Vec<&'m Definition<'d>> {
        definitions_of(kinds, self.assignable_keys(kinds, constraint).iter())
    }

    fn assignable_keys(&self, kinds: &DefinitionKindMap, constraint: &str) -> Rc<IndexSet<String>> {
        if let Some(cached) = self.assignable.borrow().get(constraint) {
            return cached.clone();
        }
        let keys: IndexSet<String> = if is_roster_entry(constraint) {
            self.role_player_keys(kinds, constraint).iter().filter(|kind| *kind != constraint).cloned().collect()
        } else {
            let concrete = kinds.resolve(constraint).is_some_and(|target| target.kind() != ABSTRACT_KIND);
            self.descendant_keys(constraint).into_iter().chain(concrete.then(|| constraint.to_string())).collect()
        };
        let keys = Rc::new(keys);
        self.assignable.borrow_mut().insert(constraint.to_string(), keys.clone());
        keys
    }

    /// THE acceptance rule: is `candidate` (canonical) accepted where `constraint` (canonical)
    /// is required? Every reader asking it reads this.
    ///
    /// - A roster entry (a role, or `Telo.Executable`): the candidate's role is among the roles
    ///   under it, and the candidate is not the entry itself.
    /// - An ordinary abstract: the abstract is on the candidate's `extends:` chain; its own
    ///   capability plays no part.
    /// - A concrete kind: the candidate is it, or it is on the candidate's chain.
    ///
    /// `is_declaration` — the candidate is a library's `resources:` stand-in, which satisfies an
    /// abstract slot by identity. Lenient where the analysis cannot decide: a constraint or a
    /// candidate the registry never saw is accepted, and so is a candidate whose `extends:`
    /// chain is unresolved — at a roster entry only while no capability was found on its
    /// resolved part, since a declared capability is a verdict even with a missing parent.
    pub fn is_assignable(&self, kinds: &DefinitionKindMap, candidate: &str, constraint: &str, is_declaration: bool) -> bool {
        let Some(target) = kinds.resolve(constraint) else { return true };
        if candidate == constraint {
            return target.kind() != ABSTRACT_KIND || is_declaration;
        }
        if self.assignable_keys(kinds, constraint).contains(candidate) {
            return true;
        }
        let Some(definition) = kinds.resolve(candidate) else { return true };
        if self.ancestry_resolved(kinds, candidate) {
            return false;
        }
        !is_roster_entry(constraint) || inherited_capability_by(Some(definition), &|kind| kinds.resolve(kind)).is_none()
    }
}

fn definitions_of<'m, 'd, 'k>(kinds: &'m DefinitionKindMap<'d>, keys: impl IntoIterator<Item = &'k String>) -> Vec<&'m Definition<'d>> {
    keys.into_iter().filter_map(|key| kinds.resolve(key)).collect()
}

#[cfg(test)]
mod tests {
    use super::Definition;
    use crate::definition_registry::DefinitionRegistry;
    use crate::co_referrer_slot::kind_is_a;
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

    fn acme(definitions: &[(&str, &str, Value)]) -> DefinitionRegistry<'static> {
        let mut defs = DefinitionRegistry::new();
        for (kind, name, extra) in definitions {
            let mut document = json!({ "kind": kind, "metadata": { "name": name } });
            document.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
            defs.register(kind_declaration_of(leak(document)).expect("a kind").declared_in(Some("Acme"), None));
        }
        defs
    }

    fn keys(definitions: Vec<&Definition>) -> Vec<String> {
        let mut keys: Vec<String> = definitions.iter().map(|definition| definition.key()).collect();
        keys.sort();
        keys
    }

    fn related() -> DefinitionRegistry<'static> {
        const DEFINITION: &str = "Telo.Definition";
        acme(&[
            (DEFINITION, "Handler", json!({ "capability": "Telo.Invocable" })),
            ("Telo.Abstract", "Store", json!({ "capability": "Telo.Provider" })),
            (DEFINITION, "Memory", json!({ "extends": "Acme.Store" })),
            (DEFINITION, "Snapshot", json!({ "extends": "Acme.Memory" })),
            (DEFINITION, "Unrelated", json!({ "capability": "Telo.Provider" })),
            (DEFINITION, "Job", json!({ "capability": "Telo.Runnable", "extends": "Acme.Base" })),
            (DEFINITION, "Server", json!({ "capability": "Telo.Service", "extends": "Missing.Base" })),
            (DEFINITION, "Orphan", json!({ "extends": "Missing.Base" })),
        ])
    }

    #[test]
    fn stores_a_kind_with_only_a_capability_under_no_parent() {
        let defs = related();
        assert!(!keys(defs.subtypes("Telo.Invocable")).contains(&"Acme.Handler".to_string()));
        assert_eq!(keys(defs.subtypes("Telo.Executable")), ["Telo.Invocable", "Telo.Runnable"]);
    }

    #[test]
    fn accepts_a_kind_at_a_roster_entry_by_its_role() {
        let defs = related();
        assert!(keys(defs.assignable_kinds("Telo.Executable")).contains(&"Acme.Handler".to_string()));
        assert!(defs.is_assignable("Acme.Handler", "Telo.Executable", false));
        assert!(!defs.is_assignable("Acme.Handler", "Telo.Runnable", false));
    }

    #[test]
    fn lists_a_kind_that_both_declares_a_role_and_extends_a_kind_of_it_once() {
        let defs = acme(&[
            ("Telo.Definition", "Schema", json!({ "capability": "Telo.Runnable" })),
            ("Telo.Definition", "Migration", json!({ "capability": "Telo.Runnable", "extends": "Acme.Schema" })),
        ]);
        // The built-in runnable is registered with every registry.
        assert_eq!(keys(defs.assignable_kinds("Telo.Runnable")), ["Acme.Migration", "Acme.Schema", "Telo.Sequence"]);
    }

    #[test]
    fn accepts_at_an_ordinary_abstract_exactly_its_extends_subtree() {
        let defs = related();
        assert_eq!(keys(defs.assignable_kinds("Acme.Store")), keys(defs.subtypes("Acme.Store")));
        assert_eq!(keys(defs.assignable_kinds("Acme.Store")), ["Acme.Memory", "Acme.Snapshot"]);
        assert!(!defs.is_assignable("Acme.Unrelated", "Acme.Store", false));
    }

    #[test]
    fn answers_the_co_referrer_question_by_the_same_two_relations() {
        let defs = related();
        let resolve = |kind: &str| defs.resolve(kind);
        assert!(kind_is_a("Acme.Handler", "Telo.Executable", &resolve));
        assert!(kind_is_a("Acme.Snapshot", "Telo.Provider", &resolve));
        assert!(kind_is_a("Acme.Snapshot", "Acme.Store", &resolve));
        assert!(!kind_is_a("Acme.Unrelated", "Acme.Store", &resolve));
    }

    #[test]
    fn accepts_a_concrete_kind_itself_and_its_subtypes() {
        assert_eq!(keys(related().assignable_kinds("Acme.Memory")), ["Acme.Memory", "Acme.Snapshot"]);
    }

    #[test]
    fn holds_a_candidate_with_an_unresolved_chain_to_its_declared_capability_at_a_roster_entry() {
        let defs = related();
        assert!(!defs.is_assignable("Acme.Server", "Telo.Executable", false));
        assert!(defs.is_assignable("Acme.Job", "Telo.Executable", false));
        assert!(defs.is_assignable("Acme.Orphan", "Telo.Executable", false));
    }

    #[test]
    fn accepts_an_unresolved_or_unregistered_candidate_at_an_ordinary_constraint() {
        let defs = related();
        assert!(defs.is_assignable("Acme.Orphan", "Acme.Store", false));
        assert!(defs.is_assignable("Acme.Server", "Acme.Store", false));
        assert!(defs.is_assignable("Acme.Nowhere", "Acme.Store", false));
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
