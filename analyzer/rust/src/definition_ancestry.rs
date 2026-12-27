//! Kind ancestry: the `extends:` chain, and the one acceptance rule over it. A kind is accepted
//! wherever a kind on its chain is named; roles are kinds, so a slot naming a role accepts what
//! extends it like any other. A kind's ROLE is the nearest role along that chain. Also the
//! effective kind — what a kind means once its `extends` chain is folded. Mirrors `../../nodejs/src/definition-ancestry.ts`, which the
//! registry facade delegates to. A kind's effective kind is folded on each read rather than
//! kept: the registry is complete before any read here.
//!
//! A kind whose author chain holds a synthesized kind (a need type, a keyed translations
//! declaration) has a schema this analysis does not derive — owed to 3e-20 and 3d-16 — so its
//! effective schema is [`EffectiveSchema::NotDerived`], never an absent one.
//!
//! An effective schema keeps a root `$ref` to a named shape as written, where Node folds the shape
//! into it: every reader here follows the reference, but the one needing the shape's keys at the
//! root, which reads [`with_root_shape`].

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde_json::{json, Value};

use crate::definition_kind_map::DefinitionKindMap;
use crate::extends_resolution::{author_schema_chain, effective_author_schema_over, effective_status_schema, kind_role, published_own_fields, DefResolver};
use crate::manifest_schemas::expanded_for_reach;
use crate::role_roster::is_role;
use crate::kind_declaration::{Definition, Synthesized, ABSTRACT_KIND};
use crate::schema_projection::kind_projection_declarer;
use crate::throws_ceiling::{declared_display_message_entries, effective_throws, DeclaredDisplayMessageEntry};

/// A kind's author-facing schema once its chain is folded.
#[derive(Debug, Clone, PartialEq)]
pub enum EffectiveSchema {
    /// A merge-form child's parent's merged with its own, a `base:` child's own with what its
    /// parent says of undeclared roots.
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
    /// The role: the nearest role along `extends`, self first; none when the chain reaches none.
    pub role: Option<String>,
    /// The definition declaring the kind's projection, nearest along merge-form `extends`.
    pub projection_declarer: Option<&'r Definition<'d>>,
}

#[derive(Debug, Clone, Default)]
pub struct DefinitionAncestry {
    /// Subtype index: parent kind → direct child kinds, `extends:` edges only.
    extended_by: HashMap<String, Vec<String>>,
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
    /// registration resolved it. Drops every answer derived from the registered set.
    pub fn index_definition(&mut self, definition: &Definition, key: &str) {
        self.assignable.get_mut().clear();
        if let Some(parent) = definition.extends().filter(|parent| !parent.is_empty()) {
            add_edge(&mut self.extended_by, parent, key);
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
    /// registry holds it and every named shape through `shape_of`; none for a kind it does not hold.
    pub fn effective_kind<'r, 'd>(
        &self,
        kinds: &'r DefinitionKindMap<'d>,
        kind: &str,
        shape_of: &dyn Fn(&str) -> Option<Value>,
    ) -> Option<EffectiveKind<'r, 'd>> {
        let definition = kinds.resolve(kind)?;
        let resolve: &DefResolver<'_, 'r, 'd> = &|kind: &str| kinds.resolve(kind);
        // A shared fragment is folded as what it holds, as Node's loader hands it over.
        let schema_of = |link: &Definition<'d>| kinds.registered_schema_of(link).map(|schema| expanded_for_reach(&schema));
        let chain = author_schema_chain(definition, resolve);
        let schema = if let Some(synthesized) = chain.iter().find_map(|link| link.synthesized()) {
            EffectiveSchema::NotDerived(synthesized)
        } else if chain.iter().any(|link| link.document().get("schema").is_some()) {
            EffectiveSchema::Declared(effective_author_schema_over(definition, resolve, &schema_of, shape_of))
        } else {
            EffectiveSchema::Undeclared
        };
        Some(EffectiveKind {
            schema,
            status: effective_status_schema(definition, resolve),
            throws: effective_throws(definition, resolve),
            published_own_fields: published_own_fields(definition, resolve, &schema_of),
            display_messages: declared_display_message_entries(definition, resolve),
            role: kind_role(Some(definition), resolve),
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

    /// Where `kind`'s `extends:` chain ends when it is whole — every hop registered, no cycle —
    /// and reaches no role: `KIND_ROLE_MISSING`, the kind declaring no `extends:` (`kind` itself
    /// when it declares none). None otherwise; a missing hop or a cycle is its own finding, so it
    /// is never this one too.
    pub fn role_missing_end(&self, kinds: &DefinitionKindMap, kind: &str) -> Option<String> {
        let mut seen = HashSet::new();
        let mut at = kind.to_string();
        loop {
            if !seen.insert(at.clone()) {
                return None;
            }
            let definition = kinds.resolve(&at)?;
            if is_role(&at) {
                return None;
            }
            match definition.extends().filter(|parent| !parent.is_empty()) {
                Some(parent) => at = parent.to_string(),
                None => return Some(at),
            }
        }
    }

    /// Every registered kind extending `kind`, to any depth — nominal subtyping.
    pub fn subtypes<'m, 'd>(&self, kinds: &'m DefinitionKindMap<'d>, kind: &str) -> Vec<&'m Definition<'d>> {
        definitions_of(kinds, &self.descendant_keys(kind))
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
        let concrete = kinds.resolve(constraint).is_some_and(|target| target.kind() != ABSTRACT_KIND);
        let keys: IndexSet<String> = self.descendant_keys(constraint).into_iter().chain(concrete.then(|| constraint.to_string())).collect();
        let keys = Rc::new(keys);
        self.assignable.borrow_mut().insert(constraint.to_string(), keys.clone());
        keys
    }

    /// THE acceptance rule: is `candidate` (canonical) accepted where `constraint` (canonical)
    /// is required? Every reader asking it reads this.
    ///
    /// The constraint is on the candidate's `extends:` chain, or the candidate is the constraint
    /// itself and that is concrete. Roles are kinds on the chain like any other.
    ///
    /// `is_declaration` — the candidate is a library's `resources:` stand-in, which satisfies an
    /// abstract slot by identity. Lenient where the analysis cannot decide: a constraint or a
    /// candidate the registry never saw is accepted, and so is a candidate whose `extends:`
    /// chain is unresolved.
    pub fn is_assignable(&self, kinds: &DefinitionKindMap, candidate: &str, constraint: &str, is_declaration: bool) -> bool {
        let Some(target) = kinds.resolve(constraint) else { return true };
        if candidate == constraint {
            return target.kind() != ABSTRACT_KIND || is_declaration;
        }
        if self.assignable_keys(kinds, constraint).contains(candidate) {
            return true;
        }
        if kinds.resolve(candidate).is_none() {
            return true;
        }
        !self.ancestry_resolved(kinds, candidate)
    }
}

/// A schema whose root is a `$ref` to a named shape, read as the shape written in place, the
/// root's other keys joining it: both sides' fields, definitions, required names and compositions
/// hold, and where both write one field, or any other key, the root's wins. Any other schema as it is.
pub fn with_root_shape(schema: Value, shape_of: &dyn Fn(&str) -> Option<Value>) -> Value {
    let (Some(Value::Object(mut folded)), Value::Object(own)) = (root_shape_ref(&schema).and_then(shape_of), &schema) else { return schema };
    folded.shift_remove("$id");
    folded.shift_remove("$schema");
    // A union keeps one set of arms, so the shape's own joins as a branch.
    let unions: Vec<Value> = ["anyOf", "oneOf"].iter().filter(|key| own.contains_key(**key)).filter_map(|key| folded.get(*key).map(|arms| json!({ *key: arms }))).collect();
    for (key, value) in own.iter().filter(|(key, _)| *key != "$ref") {
        match (key.as_str(), folded.get_mut(key), value) {
            ("properties" | "$defs" | "definitions", Some(Value::Object(inherited)), Value::Object(own)) => {
                inherited.extend(own.iter().map(|(name, field)| (name.clone(), field.clone())));
            }
            ("required", Some(Value::Array(inherited)), Value::Array(own)) => {
                for name in own {
                    if !inherited.contains(name) {
                        inherited.push(name.clone());
                    }
                }
            }
            ("allOf", Some(Value::Array(inherited)), Value::Array(own)) => inherited.extend(own.iter().cloned()),
            _ => {
                folded.insert(key.clone(), value.clone());
            }
        }
    }
    if !unions.is_empty() {
        match folded.entry("allOf").or_insert_with(|| Value::Array(Vec::new())) {
            Value::Array(all_of) => all_of.extend(unions),
            other => *other = Value::Array(unions),
        }
    }
    Value::Object(folded)
}

/// The named shape a schema's root is a `$ref` to, written canonical (`telo:<Module>/<Type>`).
pub fn root_shape_ref(schema: &Value) -> Option<&str> {
    schema.get("$ref")?.as_str().filter(|id| id.starts_with("telo:") && !id.contains('#'))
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
            (DEFINITION, "Handler", json!({ "extends": "Telo.Operation" })),
            ("Telo.Abstract", "Store", json!({ "extends": "Telo.Provider" })),
            (DEFINITION, "Memory", json!({ "extends": "Acme.Store" })),
            (DEFINITION, "Snapshot", json!({ "extends": "Acme.Memory" })),
            (DEFINITION, "Unrelated", json!({ "extends": "Telo.Provider" })),
            (DEFINITION, "Orphan", json!({ "extends": "Missing.Base" })),
            (DEFINITION, "Shapeless", json!({})),
        ])
    }

    #[test]
    fn accepts_a_kind_where_a_role_on_its_chain_is_named() {
        let defs = related();
        assert!(keys(defs.subtypes("Telo.Operation")).contains(&"Acme.Handler".to_string()));
        assert!(keys(defs.assignable_kinds("Telo.Executable")).contains(&"Acme.Handler".to_string()));
        assert!(defs.is_assignable("Acme.Handler", "Telo.Executable", false));
        assert!(defs.is_assignable("Acme.Handler", "Telo.Operation", false));
        assert!(!defs.is_assignable("Acme.Handler", "Telo.Task", false));
        assert!(defs.is_assignable("Telo.Sequence", "Telo.Executable", false));
        assert!(!defs.is_assignable("Acme.Snapshot", "Telo.Executable", false));
        assert!(defs.is_assignable("Acme.Snapshot", "Telo.Provider", false));
    }

    #[test]
    fn accepts_at_an_ordinary_abstract_exactly_its_extends_subtree() {
        let defs = related();
        assert_eq!(keys(defs.assignable_kinds("Acme.Store")), keys(defs.subtypes("Acme.Store")));
        assert_eq!(keys(defs.assignable_kinds("Acme.Store")), ["Acme.Memory", "Acme.Snapshot"]);
        assert!(!defs.is_assignable("Acme.Unrelated", "Acme.Store", false));
    }

    #[test]
    fn answers_the_co_referrer_question_by_the_same_relation() {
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
    fn accepts_an_unresolved_or_unregistered_candidate() {
        let defs = related();
        assert!(defs.is_assignable("Acme.Orphan", "Acme.Store", false));
        assert!(defs.is_assignable("Acme.Orphan", "Telo.Executable", false));
        assert!(defs.is_assignable("Acme.Nowhere", "Acme.Store", false));
    }

    #[test]
    fn finds_a_whole_chain_reaching_no_role() {
        let defs = related();
        assert_eq!(defs.role_missing_end("Acme.Shapeless").as_deref(), Some("Acme.Shapeless"));
        assert_eq!(defs.role_missing_end("Acme.Snapshot"), None);
        assert_eq!(defs.role_missing_end("Acme.Orphan"), None);
        assert_eq!(defs.role_missing_end("Telo.Operation"), None);
        assert_eq!(defs.role_missing_end("Telo.Executable").as_deref(), Some("Telo.Executable"));
    }

    /// A merge-form child inheriting its parent's controller: its schema and status merged, the
    /// nearest `throws:`, each code's nearest display message, the fields it publishes and the
    /// definition declaring its projection.
    #[test]
    fn folds_what_a_kind_means_along_extends() {
        let parent = leak(json!({
            "kind": "Telo.Definition", "metadata": { "name": "Parent" }, "extends": "Telo.Operation",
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
        assert_eq!(effective.role.as_deref(), Some("Telo.Operation"));
    }

    /// A `base:` child's surface is its own: its parent's status unchanged, no field published, and
    /// no projection inherited.
    #[test]
    fn stops_at_a_base_child() {
        let parent = leak(json!({
            "kind": "Telo.Definition", "metadata": { "name": "Parent" }, "extends": "Telo.Operation", "controllers": ["pkg:npm/acme"],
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
