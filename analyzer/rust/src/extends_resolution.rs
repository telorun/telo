//! Walking a definition's `extends` chain. A PARTIAL twin of
//! `../../nodejs/src/extends-resolution.ts`: the parent, the ancestor chain, the kind's role,
//! the controller-bearing ancestor and delegation, each over the registry or over
//! a resolver (`DefResolver`) reading a kind as written; the author-facing schema fold
//! (`effectiveAuthorSchema`, the root-context, rule and text-keys joins included), the chain it
//! folds (`authorSchemaChain`) and what a closed parent decides ([`effective_author_closure`]);
//! the observed state folded along `extends` (`effectiveStatusSchema`) and the fields a merge-form
//! delegating child publishes (`publishedOwnFields`), which the effective kind folds; and the
//! parent's required fields such a child leaves on its own surface (`inheritedRequiredFields`). Of
//! the contract readers only the nearest declaration of a contract field is read
//! ([`effective_contract_field`]); `textKeysDeclarer`, the contract declarer and the contract-mapping readers have no reader here yet.

use std::collections::HashSet;

use serde_json::Value;

use serde_json::Map;
use telorun_sdk_core::merge_type_schemas;

use crate::definition_registration::truthy;
use crate::definition_ancestry::with_root_shape;
use crate::root_context_inheritance::{with_inherited_undeclared_roots, with_joined_root_context};
use crate::rule_inheritance::{join_inherited_rules, RULE_ANNOTATIONS};
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Definition;
use crate::role_roster::{is_role, is_roster_entry};

/// Resolves a kind — canonical, or alias form in the caller's scope — to its definition.
pub type DefResolver<'a, 'r, 'd> = dyn Fn(&str) -> Option<&'r Definition<'d>> + 'a;

/// The definition `definition` directly extends — its `extends` canonical, as registration
/// holds it — or `None` when it extends nothing or the target is not registered.
pub fn resolve_parent<'r, 'd>(definition: &Definition<'d>, defs: &'r DefinitionRegistry<'d>) -> Option<&'r Definition<'d>> {
    let extends = definition.extends().filter(|extends| !extends.is_empty())?;
    defs.resolve(extends)
}

/// The `extends` ancestor chain, nearest first, excluding `definition` itself; cycle-guarded.
pub fn ancestor_chain<'r, 'd>(definition: &Definition<'d>, defs: &'r DefinitionRegistry<'d>) -> Vec<&'r Definition<'d>> {
    ancestors_from(definition.extends(), &|kind| defs.resolve(kind))
}

/// The ancestor chain of a definition whose own `extends` is `extends` as written, each hop
/// read through `resolve`: nearest first, cycle-guarded. A registered ancestor's `extends` is
/// the canonical one registration holds.
pub fn ancestors_from<'r, 'd>(extends: Option<&str>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<&'r Definition<'d>> {
    let parent_of = |extends: Option<&str>| extends.filter(|extends| !extends.is_empty()).and_then(resolve);
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut current = parent_of(extends);
    while let Some(ancestor) = current {
        if !seen.insert(ancestor.key()) {
            break;
        }
        chain.push(ancestor);
        current = parent_of(ancestor.extends());
    }
    chain
}

/// Whether a definition document carries its own controller (`controllers:`) or a template
/// body (`invoke:` / `run:` / `targets:` / `provide:` / `mount:` / `resources:`), each as
/// Node's truthiness reads it.
pub fn has_own_controller_or_template(document: &Value) -> bool {
    let controllers = match document.get("controllers") {
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Object(_)) | Some(Value::Number(_)) | Some(Value::Bool(_)) | Some(Value::Null) | None => false,
    };
    controllers || ["invoke", "run", "targets", "provide", "mount", "resources"].iter().any(|key| truthy(document.get(*key)))
}

/// Whether a definition provides a controller: its document carries one or a template body, or
/// the kernel implements it — Node's built-in and synthesized kinds carry a
/// `controllers: [{ runtime: kernel, … }]` entry the document here does not.
pub fn bears_controller(definition: &Definition) -> bool {
    definition.is_kernel_implemented() || has_own_controller_or_template(definition.document())
}

/// Whether the controller a definition provides is code rather than the kernel's template
/// controller: a `controllers:` entry, or the kernel's own implementation.
pub fn bears_controller_code(definition: &Definition) -> bool {
    definition.is_kernel_implemented()
        || definition.document().get("controllers").and_then(Value::as_array).is_some_and(|controllers| !controllers.is_empty())
}

/// The nearest concrete ancestor providing a controller ([`bears_controller`]) of a definition
/// whose `extends` is `extends` as written — the definition an inherited child delegates to.
pub fn controller_bearing_ancestor<'r, 'd>(extends: Option<&str>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<&'r Definition<'d>> {
    ancestors_from(extends, resolve)
        .into_iter()
        .find(|ancestor| ancestor.kind() != "Telo.Abstract" && bears_controller(ancestor))
}

/// Whether a definition document inherits its controller by delegation: it declares
/// `extends`, has no controller or template body of its own, and its nearest concrete
/// ancestor bears one.
pub fn is_inherited_delegation(document: &Value, resolve: &DefResolver) -> bool {
    if !truthy(document.get("extends")) || has_own_controller_or_template(document) {
        return false;
    }
    controller_bearing_ancestor(document.get("extends").and_then(Value::as_str), resolve).is_some()
}

/// What `effectiveAuthorSchema` decides about a closed schema: the property names the
/// effective author schema declares, in order, and its `additionalProperties`. A `base:`
/// child's surface is its own schema; a merge-form child's is its parent's with its own laid
/// over, the last `additionalProperties` declared winning, as `mergeTypeSchemas` folds them.
pub fn effective_author_closure(definition: &Definition, resolve: &DefResolver) -> (Vec<String>, Option<Value>) {
    let mut chain = vec![definition];
    let mut seen = HashSet::from([definition.key()]);
    let mut current = definition;
    // The fold stops at a `base:` child: what lies above it is internal.
    while !truthy(current.document().get("base")) {
        let Some(parent) = current.extends().filter(|extends| !extends.is_empty() && !is_roster_entry(extends)).and_then(resolve) else { break };
        if !seen.insert(parent.key()) {
            break;
        }
        chain.push(parent);
        current = parent;
    }
    let mut properties: Vec<String> = Vec::new();
    let mut additional = None;
    for link in chain.iter().rev() {
        let Some(schema) = link.schema().filter(|schema| schema.is_object()) else { continue };
        if let Some(own) = schema.get("properties").and_then(Value::as_object) {
            for key in own.keys() {
                if !properties.contains(key) {
                    properties.push(key.clone());
                }
            }
        }
        if let Some(value) = schema.get("additionalProperties") {
            additional = Some(value.clone());
        }
    }
    (properties, additional)
}

/// The text-keys annotation, a kind's own or absent: its names are spelled in the declaring
/// module's scope, so it is never copied along `extends`.
const TEXT_KEYS_ANNOTATION: &str = "x-telo-text-keys";

/// The definition `definition` extends, read through `resolve`.
fn parent_by<'r, 'd>(definition: &Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<&'r Definition<'d>> {
    definition.extends().filter(|extends| !extends.is_empty()).and_then(resolve)
}

/// The parent whose author schema folds into `definition`'s: none where it extends a roster entry
/// (a role, or `Telo.Executable`) — what a kind IS, never a schema it extends. A role's own schema
/// reaches a kind through its eval sites alone.
fn folding_parent<'r, 'd>(definition: &Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<&'r Definition<'d>> {
    parent_by(definition, resolve).filter(|parent| !is_roster_entry(&parent.key()))
}

/// The author-facing schema of a definition, each definition's own schema read through
/// `schema_of` (the copy the registry holds):
/// - with `base:` → its own schema (the parent's fields are internal, set through `base:`),
///   beside what the parent says at its root of the roots nothing declares;
/// - with `extends` and no `base:` → `merge(parent-effective, own)`, except the two rule
///   annotations, which join the parent's rules and the child's, the root `x-telo-context`, the
///   child's laid over the parent's, and `x-telo-text-keys`, the child's own or absent;
/// - with no `extends` → its own schema unchanged.
pub fn effective_author_schema<'r, 'd>(
    definition: &Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Value {
    effective_author_schema_over(definition, resolve, schema_of, &|_| None)
}

/// [`effective_author_schema`], what a parent says of undeclared roots followed into the named
/// shapes `shape_of` answers.
pub fn effective_author_schema_over<'r, 'd>(
    definition: &Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
    shape_of: &dyn Fn(&str) -> Option<Value>,
) -> Value {
    let own_of = |at: &Definition<'d>| schema_of(at).filter(|schema| !schema.is_null()).unwrap_or_else(|| Value::Object(Map::new()));
    let (root, children) = folded_chain(definition, resolve);
    children.into_iter().fold(own_of(root), |parent_schema, child| author_schema_over(child, parent_schema, own_of(child), shape_of))
}

/// `own`, the schema `definition` writes, over what its parent's folds to.
fn author_schema_over(definition: &Definition, parent_schema: Value, own: Value, shape_of: &dyn Fn(&str) -> Option<Value>) -> Value {
    if truthy(definition.document().get("base")) {
        return with_inherited_undeclared_roots(own, &with_root_shape(parent_schema, shape_of), shape_of);
    }
    let mut merged = with_joined_root_context(merge_type_schemas(&[&parent_schema, &own]), &[&parent_schema, &own]);
    for annotation in RULE_ANNOTATIONS {
        if let Some(joined) = join_inherited_rules(parent_schema.get(annotation), own.get(annotation)) {
            merged.insert(annotation.to_string(), joined);
        }
    }
    match own.as_object().and_then(|own| own.get(TEXT_KEYS_ANNOTATION)) {
        Some(text_keys) => {
            merged.insert(TEXT_KEYS_ANNOTATION.to_string(), text_keys.clone());
        }
        None => {
            merged.shift_remove(TEXT_KEYS_ANNOTATION);
        }
    }
    Value::Object(merged)
}

/// The definitions a fold along `extends` merges: the root-most, then each laid over what stands
/// before it, `definition` last. A chain closing on itself starts at the definition it closes on,
/// which so stands in it twice.
fn folded_chain<'c, 'r: 'c, 'd>(definition: &'c Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> (&'c Definition<'d>, Vec<&'c Definition<'d>>) {
    let mut children = Vec::new();
    let mut seen = HashSet::new();
    let mut at = definition;
    while let Some(parent) = folding_parent(at, resolve).filter(|_| !seen.contains(&at.key())) {
        seen.insert(at.key());
        children.push(at);
        at = parent;
    }
    children.reverse();
    (at, children)
}

/// The parent's required fields a merge-form child leaves on its own author surface: inherited, and
/// not redeclared by the child. Empty for a child with `base:` and for a kind extending nothing.
pub fn inherited_required_fields<'r, 'd>(
    definition: &Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Vec<String> {
    if truthy(definition.document().get("base")) {
        return Vec::new();
    }
    let Some(parent) = parent_by(definition, resolve) else { return Vec::new() };
    let inherited = effective_author_schema(parent, resolve, schema_of);
    let own = schema_of(definition);
    let own = own.as_ref().and_then(|schema| schema.get("properties")).and_then(Value::as_object);
    let required = inherited.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    required.filter(|field| own.is_none_or(|own| !own.contains_key(*field))).map(str::to_string).collect()
}

/// The definitions [`effective_author_schema`] folds into `definition`'s, the root-most first and
/// `definition` last: the `extends` chain up to and including the first with `base:`.
pub fn author_schema_chain<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<&'r Definition<'d>> {
    let mut chain = vec![definition];
    let mut seen = HashSet::from([definition.key()]);
    let mut current = definition;
    while !truthy(current.document().get("base")) {
        let Some(parent) = folding_parent(current, resolve) else { break };
        if !seen.insert(parent.key()) {
            break;
        }
        chain.push(parent);
        current = parent;
    }
    chain.reverse();
    chain
}

/// The observed state a kind reports (`status:`), folded along `extends`: a `base:` child's is
/// its parent's unchanged, a merge-form child's its parent's merged with its own, a kind extending
/// nothing its own — `None` when nothing in the chain declares one. A synthesized kind declares
/// none.
pub fn effective_status_schema<'r, 'd>(definition: &Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<Value> {
    let own_of = |at: &Definition<'d>| if at.synthesized().is_some() { None } else { at.document().get("status").cloned() };
    let present = |value: &Option<Value>| truthy(value.as_ref());
    let (root, children) = folded_chain(definition, resolve);
    children.into_iter().fold(own_of(root), |parent_status, child| {
        if truthy(child.document().get("base")) {
            return parent_status;
        }
        match (parent_status, own_of(child)) {
            (parent_status, own) if !present(&parent_status) => own,
            (parent_status, own) if !present(&own) => parent_status,
            (parent_status, own) => Some(Value::Object(merge_type_schemas(&[&parent_status?, &own?]))),
        }
    })
}

/// `Object.keys` of a schema's `properties`, in own-property order.
fn property_names(schema: &Value) -> Vec<String> {
    match schema.get("properties") {
        Some(Value::Object(properties)) => {
            let mut names: Vec<String> = properties.keys().cloned().collect();
            names.sort_by_key(|name| match crate::schema_opaque_value::is_array_index(name) {
                Some(index) => (0, index),
                None => (1, 0),
            });
            names
        }
        Some(Value::Array(items)) => (0..items.len()).map(|index| index.to_string()).collect(),
        _ => Vec::new(),
    }
}

/// The fields a merge-form child inheriting its controller by delegation publishes over its
/// parent's reading: those its effective author schema declares and the controller-bearing
/// ancestor's does not. None for a `base:` child, and for one with its own controller.
pub fn published_own_fields<'r, 'd>(
    definition: &Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Vec<String> {
    let document = definition.document();
    // Delegation read off the registered `extends`, as the registry holds it.
    if truthy(document.get("base")) || !truthy(document.get("extends")) || has_own_controller_or_template(document) {
        return Vec::new();
    }
    let Some(ancestor) = controller_bearing_ancestor(definition.extends(), resolve) else { return Vec::new() };
    let inherited = property_names(&effective_author_schema(ancestor, resolve, schema_of));
    property_names(&effective_author_schema(definition, resolve, schema_of)).into_iter().filter(|name| !inherited.contains(name)).collect()
}

/// The contract field `field` (`inputType`, `outputType`) as the nearest declaration along
/// `extends` writes it, self first — `None` when nothing in the chain declares one.
pub fn effective_contract_field<'d>(definition: &Definition<'d>, resolve: &DefResolver<'_, '_, 'd>, field: &str) -> Option<&'d Value> {
    let declared = |definition: &Definition<'d>| definition.document().get(field).filter(|value| !value.is_null());
    declared(definition).or_else(|| ancestors_from(definition.extends(), resolve).into_iter().find_map(declared))
}

/// The ROLE of a kind: the nearest role along its `extends:` chain, self first. None when the
/// chain reaches none — a missing parent, or a chain that ends without one (`KIND_ROLE_MISSING`).
/// A parent named by a role is that role even where the resolver does not hold the built-in.
pub fn kind_role<'r, 'd>(definition: Option<&Definition<'d>>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<String> {
    let mut seen = HashSet::new();
    let mut at = Some(definition?.clone());
    while let Some(current) = at.filter(|current| seen.insert(current.key())) {
        let key = current.key();
        if is_role(&key) {
            return Some(key);
        }
        let parent = current.extends().filter(|extends| !extends.is_empty());
        if let Some(parent) = parent.filter(|parent| is_role(parent)) {
            return Some(parent.to_string());
        }
        at = parent.and_then(resolve).cloned();
    }
    None
}

/// [`kind_role`] over the registry.
pub fn role_of<'d>(definition: Option<&Definition<'d>>, defs: &DefinitionRegistry<'d>) -> Option<String> {
    kind_role(definition, &|kind| defs.resolve(kind))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    #[test]
    fn reads_the_nearest_role_along_extends() {
        let shape = json!({ "kind": "Telo.Definition", "metadata": { "name": "Shape" }, "extends": "Telo.JsonSchema" });
        let narrower = json!({ "kind": "Telo.Definition", "metadata": { "name": "Narrow" }, "extends": "m.Shape" });
        let looped = json!({ "kind": "Telo.Definition", "metadata": { "name": "Loop" }, "extends": "m.Loop" });
        let orphan = json!({ "kind": "Telo.Definition", "metadata": { "name": "Orphan" }, "extends": "Missing.Base" });
        let mut defs = DefinitionRegistry::new();
        for doc in [&shape, &narrower, &looped, &orphan] {
            defs.register(kind_declaration_of(doc).unwrap().declared_in(Some("m"), None));
        }
        let narrow = defs.resolve("m.Narrow").unwrap();
        let chain: Vec<String> = ancestor_chain(narrow, &defs).iter().map(|d| d.key()).collect();
        assert_eq!(chain, ["m.Shape", "Telo.JsonSchema", "Telo.Type"]);
        assert_eq!(role_of(Some(narrow), &defs).as_deref(), Some("Telo.Type"));
        assert_eq!(role_of(defs.resolve("Telo.Operation"), &defs).as_deref(), Some("Telo.Operation"));
        assert_eq!(role_of(defs.resolve("Telo.Executable"), &defs), None);
        assert_eq!(role_of(defs.resolve("m.Loop"), &defs), None);
        assert_eq!(role_of(defs.resolve("m.Orphan"), &defs), None);
        assert_eq!(role_of(None, &defs), None);
    }

    /// The author and status schemas of `name`, one of `kinds`.
    fn folded(kinds: &[Value], name: &str) -> [Value; 2] {
        let mut defs = DefinitionRegistry::new();
        for doc in kinds {
            defs.register(kind_declaration_of(doc).unwrap().declared_in(Some("m"), None));
        }
        let resolve = |kind: &str| defs.resolve(kind);
        let definition = defs.resolve(name).expect("declared");
        let author = effective_author_schema(definition, &resolve, &|definition| definition.schema().cloned());
        [author, effective_status_schema(definition, &resolve).expect("declared along the chain")]
    }

    /// Twin of `../../nodejs/tests/extends-resolution.test.ts`: a `base:` child keeps its own schema
    /// and its parent's status, and a chain closing on itself starts at the kind it closes on.
    #[test]
    fn folds_what_each_kind_writes_over_its_parents() {
        let kind = |name: &str, extends: Value, base: Value| {
            let schema = json!({ "required": [name], "allOf": [name] });
            json!({ "kind": "Telo.Definition", "metadata": { "name": name }, "extends": extends, "base": base, "schema": schema, "status": schema })
        };
        let kinds = [
            kind("Root", json!(null), json!(null)),
            kind("Mapped", json!("m.Root"), json!({})),
            kind("Child", json!("m.Mapped"), json!(null)),
            kind("A", json!("m.B"), json!(null)),
            kind("B", json!("m.A"), json!(null)),
            kind("Out", json!("m.A"), json!(null)),
        ];
        let expected = [
            ("m.Mapped", json!(["Mapped"]), json!(["Root"])),
            ("m.Child", json!(["Mapped", "Child"]), json!(["Root", "Child"])),
            ("m.A", json!(["A", "B", "A"]), json!(["A", "B", "A"])),
            ("m.Out", json!(["A", "B", "A", "Out"]), json!(["A", "B", "A", "Out"])),
        ];
        for (name, author, status) in expected {
            assert_eq!(folded(&kinds, name).map(|schema| schema["allOf"].clone()), [author, status], "{name}");
        }
    }

    #[test]
    fn folds_a_long_chain_of_kinds() {
        const LINKS: usize = 10_000;
        crate::reference_chains::on_a_default_stack(|| {
            let kinds: Vec<Value> = (0..LINKS)
                .map(|at| {
                    let mut declared = json!({ "properties": { "same": { "const": at } } });
                    if at == LINKS - 1 {
                        declared["properties"]["end"] = json!({});
                    }
                    json!({ "kind": "Telo.Definition", "metadata": { "name": format!("K{at}") }, "extends": format!("m.K{}", at + 1), "schema": declared, "status": declared })
                })
                .collect();
            let expected = json!({ "type": "object", "properties": { "same": { "const": 0 }, "end": {} } });
            assert_eq!(folded(&kinds, "m.K0"), [expected.clone(), expected]);
        });
    }
}
