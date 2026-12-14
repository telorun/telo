//! Walking a definition's `extends` chain. A PARTIAL twin of
//! `../../nodejs/src/extends-resolution.ts`: the parent, the ancestor chain, the inherited
//! capability, the controller-bearing ancestor and delegation, each over the registry or over
//! a resolver (`DefResolver`) reading a kind as written; the author-facing schema fold
//! (`effectiveAuthorSchema`, the root-context, rule and text-keys joins included), the chain it
//! folds (`authorSchemaChain`) and what a closed parent decides ([`effective_author_closure`]);
//! the observed state folded along `extends` (`effectiveStatusSchema`) and the fields a merge-form
//! delegating child publishes (`publishedOwnFields`), which the effective kind folds. Of the
//! contract readers only the nearest declaration of a contract field is read
//! ([`effective_contract_field`]); `textKeysDeclarer`, `inheritedRequiredFields`, the contract
//! declarer and the contract-mapping readers have no reader here yet.

use std::collections::HashSet;

use serde_json::Value;

use serde_json::Map;
use telorun_sdk_core::merge_type_schemas;

use crate::definition_registration::truthy;
use crate::root_context_inheritance::with_joined_root_context;
use crate::rule_inheritance::{join_inherited_rules, RULE_ANNOTATIONS};
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Definition;

/// Resolves a kind — canonical, or alias form in the caller's scope — to its definition.
pub type DefResolver<'a, 'r, 'd> = dyn Fn(&str) -> Option<&'r Definition<'d>> + 'a;

/// A capability as Node's truthiness reads it: text, or a truthy value of another type, which
/// names no role.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CapabilityReading<'d> {
    Named(&'d str),
    /// The value as written.
    NotText(&'d Value),
}

impl CapabilityReading<'_> {
    pub fn is(&self, capability: &str) -> bool {
        matches!(self, CapabilityReading::Named(named) if *named == capability)
    }

    /// The capability as a template literal prints it.
    pub fn text(&self) -> String {
        match self {
            CapabilityReading::Named(named) => named.to_string(),
            CapabilityReading::NotText(value) => crate::schema_error_report::js_string(value),
        }
    }
}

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

/// The nearest concrete ancestor providing a controller (its own `controllers:` or a template
/// body) of a definition whose `extends` is `extends` as written — the definition an inherited
/// child delegates to.
pub fn controller_bearing_ancestor<'r, 'd>(extends: Option<&str>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<&'r Definition<'d>> {
    ancestors_from(extends, resolve)
        .into_iter()
        .find(|ancestor| ancestor.kind() != "Telo.Abstract" && has_own_controller_or_template(ancestor.document()))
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
        let Some(parent) = current.extends().filter(|extends| !extends.is_empty()).and_then(resolve) else { break };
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

/// The author-facing schema of a definition, each definition's own schema read through
/// `schema_of` (the copy the registry holds):
/// - with `base:` → its own schema (the parent's fields are internal, set through `base:`);
/// - with `extends` and no `base:` → `merge(parent-effective, own)`, except the two rule
///   annotations, which join the parent's rules and the child's, the root `x-telo-context`, the
///   child's laid over the parent's, and `x-telo-text-keys`, the child's own or absent;
/// - with no `extends` → its own schema unchanged.
pub fn effective_author_schema<'r, 'd>(
    definition: &Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Value {
    fn fold<'r, 'd>(
        definition: &Definition<'d>,
        resolve: &DefResolver<'_, 'r, 'd>,
        schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
        seen: &mut HashSet<String>,
    ) -> Value {
        let own = schema_of(definition).filter(|schema| !schema.is_null()).unwrap_or_else(|| Value::Object(Map::new()));
        let parent = parent_by(definition, resolve);
        let Some(parent) = parent.filter(|_| !seen.contains(&definition.key())) else { return own };
        if truthy(definition.document().get("base")) {
            return own;
        }
        seen.insert(definition.key());
        let parent_schema = fold(parent, resolve, schema_of, seen);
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
    fold(definition, resolve, schema_of, &mut HashSet::new())
}

/// The definitions [`effective_author_schema`] folds into `definition`'s, the root-most first and
/// `definition` last: the `extends` chain up to and including the first with `base:`.
pub fn author_schema_chain<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<&'r Definition<'d>> {
    let mut chain = vec![definition];
    let mut seen = HashSet::from([definition.key()]);
    let mut current = definition;
    while !truthy(current.document().get("base")) {
        let Some(parent) = parent_by(current, resolve) else { break };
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
    fn fold<'r, 'd>(definition: &Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>, seen: &mut HashSet<String>) -> Option<Value> {
        let own = if definition.synthesized().is_some() { None } else { definition.document().get("status").cloned() };
        let Some(parent) = parent_by(definition, resolve).filter(|_| !seen.contains(&definition.key())) else { return own };
        seen.insert(definition.key());
        let parent_status = fold(parent, resolve, seen);
        if truthy(definition.document().get("base")) {
            return parent_status;
        }
        let present = |value: &Option<Value>| value.as_ref().is_some_and(|value| truthy(Some(value)));
        if !present(&parent_status) {
            return own;
        }
        if !present(&own) {
            return parent_status;
        }
        let (parent_status, own) = (parent_status.expect("present"), own.expect("present"));
        Some(Value::Object(merge_type_schemas(&[&parent_status, &own])))
    }
    fold(definition, resolve, &mut HashSet::new())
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

/// The capability a definition declares, as Node's truthiness reads it.
fn own_capability<'d>(definition: &Definition<'d>) -> Option<CapabilityReading<'d>> {
    if definition.synthesized().is_some() {
        return definition.capability().map(|_| CapabilityReading::Named("Telo.Provider"));
    }
    match definition.document().get("capability")? {
        Value::String(text) if text.is_empty() => None,
        Value::String(text) => Some(CapabilityReading::Named(text)),
        Value::Null | Value::Bool(false) => None,
        Value::Number(number) if number.as_f64().is_some_and(|n| n == 0.0) => None,
        other => Some(CapabilityReading::NotText(other)),
    }
}

/// The effective capability: the nearest self-or-ancestor declaring one.
pub fn inherited_capability<'d>(definition: Option<&Definition<'d>>, defs: &DefinitionRegistry<'d>) -> Option<CapabilityReading<'d>> {
    inherited_capability_by(definition, &|kind| defs.resolve(kind))
}

/// [`inherited_capability`], each hop read through `resolve`.
pub fn inherited_capability_by<'r, 'd>(definition: Option<&Definition<'d>>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<CapabilityReading<'d>> {
    let definition = definition?;
    own_capability(definition).or_else(|| ancestors_from(definition.extends(), resolve).into_iter().find_map(own_capability))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    #[test]
    fn inherits_the_nearest_declared_capability() {
        let shape = json!({ "kind": "Telo.Definition", "metadata": { "name": "Shape" }, "extends": "Telo.JsonSchema" });
        let narrower = json!({ "kind": "Telo.Definition", "metadata": { "name": "Narrow" }, "extends": "m.Shape" });
        let looped = json!({ "kind": "Telo.Definition", "metadata": { "name": "Loop" }, "extends": "m.Loop" });
        let odd = json!({ "kind": "Telo.Definition", "metadata": { "name": "Odd" }, "capability": { "x": 1 }, "extends": "Telo.JsonSchema" });
        let mut defs = DefinitionRegistry::new();
        for doc in [&shape, &narrower, &looped, &odd] {
            defs.register(kind_declaration_of(doc).unwrap().declared_in(Some("m"), None));
        }
        let narrow = defs.resolve("m.Narrow").unwrap();
        let chain: Vec<String> = ancestor_chain(narrow, &defs).iter().map(|d| d.key()).collect();
        assert_eq!(chain, ["m.Shape", "Telo.JsonSchema"]);
        assert!(inherited_capability(Some(narrow), &defs).is_some_and(|c| c.is("Telo.Type")));
        assert_eq!(inherited_capability(defs.resolve("m.Loop"), &defs), None);
        assert_eq!(inherited_capability(defs.resolve("m.Odd"), &defs), Some(CapabilityReading::NotText(&json!({ "x": 1 }))));
        assert_eq!(inherited_capability(None, &defs), None);
    }
}
