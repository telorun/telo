//! "Can this kind be written as a resource?", asked in one place. Mirrors
//! `../../nodejs/src/instantiable-kind.ts`: a `Telo.Abstract` names a contract for reference
//! slots and has no controller to construct, so the kernel refuses one at creation.

use std::collections::BTreeSet;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::{Definition, ABSTRACT_KIND};
use crate::kind_spelling::{canonical_kind_name, print_kind};

pub fn is_instantiable_definition(definition: Option<&Definition>) -> bool {
    definition.is_some_and(|definition| definition.kind() != ABSTRACT_KIND)
}

/// The kinds an author could write in place of the abstract `kind`: every instantiable
/// definition extending it, at any depth, each named as the declaring scope spells it
/// (`print_kind`). Sorted.
pub fn user_facing_implementations_of(kind: &str, aliases: &AliasResolver, defs: &DefinitionRegistry) -> Vec<String> {
    let mut out = BTreeSet::new();
    for definition in defs.get_by_extends(kind) {
        if !is_instantiable_definition(Some(definition)) {
            continue;
        }
        let (Some(module), Some(name)) = (definition.module().filter(|m| !m.is_empty()), definition.name().filter(|n| !n.is_empty()))
        else {
            continue;
        };
        out.insert(print_kind(&format!("{module}.{name}"), Some(aliases), None));
    }
    out.into_iter().collect()
}

/// The sentence every abstract-instantiation site reports, worded as the kernel's own refusal.
pub fn abstract_kind_message(quoted_kind: &str, implementations: &[String]) -> String {
    let hint = if implementations.is_empty() {
        "no concrete implementations are registered — import a module that provides one".to_string()
    } else {
        let named: Vec<String> = implementations.iter().map(|kind| canonical_kind_name(kind)).collect();
        format!("instantiate a concrete implementation: {}", named.join(", "))
    };
    format!("Kind {quoted_kind} is abstract and cannot be instantiated directly; {hint}.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    #[test]
    fn offers_each_implementation_in_the_scopes_own_spelling() {
        let store = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Store" }, "capability": "Telo.Invocable" });
        let memory = json!({ "kind": "Telo.Definition", "metadata": { "name": "Memory" }, "capability": "Telo.Invocable", "extends": "kv.Store" });
        let nested = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Cache" }, "capability": "Telo.Invocable", "extends": "kv.Store" });
        let lru = json!({ "kind": "Telo.Definition", "metadata": { "name": "Lru" }, "capability": "Telo.Invocable", "extends": "cache.Cache" });
        let mut defs = DefinitionRegistry::new();
        for (doc, module) in [(&store, "kv"), (&memory, "kv"), (&nested, "cache"), (&lru, "cache")] {
            defs.register(kind_declaration_of(doc).unwrap().declared_in(Some(module), None));
        }
        let mut aliases = AliasResolver::new();
        aliases.register_import("Kv", "kv", None);
        aliases.register_import("Caches", "cache", None);
        assert_eq!(user_facing_implementations_of("kv.Store", &aliases, &defs), ["Caches.Lru (cache.Lru)", "Kv.Memory (kv.Memory)"]);
        assert!(!is_instantiable_definition(defs.resolve("kv.Store")));
        assert!(is_instantiable_definition(defs.resolve("kv.Memory")));
        assert!(!is_instantiable_definition(None));
    }

    #[test]
    fn words_the_refusal_as_the_kernel_does() {
        assert_eq!(
            abstract_kind_message("'Kv.Store'", &["Kv.Memory".to_string()]),
            "Kind 'Kv.Store' is abstract and cannot be instantiated directly; instantiate a concrete implementation: Kv.Memory."
        );
        assert_eq!(
            abstract_kind_message("'Kv.Store'", &[]),
            "Kind 'Kv.Store' is abstract and cannot be instantiated directly; no concrete implementations are registered — import a module that provides one."
        );
    }
}
