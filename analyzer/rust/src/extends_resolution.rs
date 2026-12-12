//! Walking a definition's `extends` chain. A PARTIAL twin of
//! `../../nodejs/src/extends-resolution.ts`: the parent, the ancestor chain, the inherited
//! capability, the controller-bearing ancestor and delegation, each over the registry or over
//! a resolver (`DefResolver`) reading a kind as written. Of the author-facing schema fold only
//! what a closed parent decides is read ([`effective_author_closure`]); the root-context, rule
//! and text-keys joins have no reader here yet. Of the contract readers only the nearest
//! declaration of a contract field is read ([`effective_contract_field`]).

use std::collections::HashSet;

use serde_json::Value;

use crate::definition_registration::truthy;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Definition;

/// Resolves a kind — canonical, or alias form in the caller's scope — to its definition.
pub type DefResolver<'a, 'r, 'd> = dyn Fn(&str) -> Option<&'r Definition<'d>> + 'a;

/// A capability as Node's truthiness reads it: text, or a truthy value of another type, which
/// names no role.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CapabilityReading<'d> {
    Named(&'d str),
    NotText,
}

impl CapabilityReading<'_> {
    pub fn is(&self, capability: &str) -> bool {
        matches!(self, CapabilityReading::Named(named) if *named == capability)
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
        _ => Some(CapabilityReading::NotText),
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
        assert_eq!(inherited_capability(defs.resolve("m.Odd"), &defs), Some(CapabilityReading::NotText));
        assert_eq!(inherited_capability(None, &defs), None);
    }
}
