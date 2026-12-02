//! Which alias table a manifest's own names are written in. Mirrors
//! `../../nodejs/src/module-alias-scope.ts`: a library's documents are analysed in its
//! consumer's pass, but every alias-qualified name on one was written against the alias map of
//! the module that declared it.
//!
//! The two fallbacks are told apart here, and agree on every module that has a table:
//! [`module_alias_scope`] falls back to the entry's table, for a question asked about an
//! arbitrary manifest; [`declaring_module_scope`] falls back to a table naming the built-ins
//! alone for a non-root module, so a library's `Acme.Router` never binds to whatever the
//! consumer imports under that alias.

use std::collections::HashSet;
use std::sync::OnceLock;

use indexmap::IndexMap;

use crate::alias_resolver::{scope_resolver_for_module, AliasResolver};
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Definition;

/// The built-in namespace every module names, crossing no import boundary.
pub const TELO_BUILTIN_MODULE: &str = "Telo";

/// The table of the module that wrote a manifest declared in `module`, else the entry's.
pub fn module_alias_scope<'a>(
    module: Option<&str>,
    aliases: &'a AliasResolver,
    aliases_by_module: &'a IndexMap<String, AliasResolver>,
) -> &'a AliasResolver {
    module.and_then(|module| aliases_by_module.get(module)).unwrap_or(aliases)
}

/// A manifest's kind resolved to its definition in the table of the module that wrote it —
/// the canonical spelling first, so an alias that happens to spell another module's
/// canonical kind cannot win over the one it names.
pub fn definition_in_scope<'r, 'd>(
    registry: &'r DefinitionRegistry<'d>,
    kind: &str,
    module: Option<&str>,
    aliases: &AliasResolver,
    aliases_by_module: &IndexMap<String, AliasResolver>,
) -> Option<&'r Definition<'d>> {
    let canonical = module_alias_scope(module, aliases, aliases_by_module).resolve_kind(kind);
    canonical.and_then(|canonical| registry.resolve(&canonical)).or_else(|| registry.resolve(kind))
}

/// A table with no import: a non-root module with no aliases of its own resolves only the
/// built-ins every module names.
fn no_aliases() -> &'static AliasResolver {
    static NO_ALIASES: OnceLock<AliasResolver> = OnceLock::new();
    NO_ALIASES.get_or_init(|| {
        let mut table = AliasResolver::new();
        table.register_ungated_alias(TELO_BUILTIN_MODULE, TELO_BUILTIN_MODULE);
        table
    })
}

/// The table a declaring module's own alias-form names are canonicalized in: its own, the
/// entry's for a root (or unknown) module, and no import for a non-root module without one.
pub fn declaring_module_scope<'a>(
    own_module: Option<&str>,
    aliases: &'a AliasResolver,
    aliases_by_module: &'a IndexMap<String, AliasResolver>,
    root_modules: &HashSet<String>,
) -> &'a AliasResolver {
    if let Some(own) = scope_resolver_for_module(own_module, root_modules, aliases_by_module) {
        return own;
    }
    match own_module {
        Some(module) if !root_modules.contains(module) => no_aliases(),
        _ => aliases,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tables() -> (AliasResolver, IndexMap<String, AliasResolver>, HashSet<String>) {
        let mut root = AliasResolver::new();
        root.register_import("Router", "consumerRouter", None);
        let mut library = AliasResolver::new();
        library.register_import("Router", "libraryRouter", None);
        (root, [("Lib".to_string(), library)].into_iter().collect(), ["App".to_string()].into())
    }

    #[test]
    fn reads_a_manifest_in_its_declaring_modules_table() {
        let (root, by_module, _) = tables();
        let scope = module_alias_scope(Some("Lib"), &root, &by_module);
        assert_eq!(scope.resolve_kind("Router.Api").as_deref(), Some("libraryRouter.Api"));
        assert_eq!(module_alias_scope(None, &root, &by_module).resolve_kind("Router.Api").as_deref(), Some("consumerRouter.Api"));
        // A module with no table of its own is read in the entry's.
        let unknown = module_alias_scope(Some("Other"), &root, &by_module);
        assert_eq!(unknown.resolve_kind("Router.Api").as_deref(), Some("consumerRouter.Api"));
    }

    #[test]
    fn never_canonicalizes_a_librarys_names_in_the_consumers_table() {
        let (root, by_module, roots) = tables();
        let declared = declaring_module_scope(Some("Other"), &root, &by_module, &roots);
        assert_eq!(declared.resolve_kind("Router.Api"), None);
        assert_eq!(declared.resolve_kind("Telo.Invocable").as_deref(), Some("Telo.Invocable"));
        let library = declaring_module_scope(Some("Lib"), &root, &by_module, &roots);
        assert_eq!(library.resolve_kind("Router.Api").as_deref(), Some("libraryRouter.Api"));
        let entry = declaring_module_scope(Some("App"), &root, &by_module, &roots);
        assert_eq!(entry.resolve_kind("Router.Api").as_deref(), Some("consumerRouter.Api"));
        assert_eq!(declaring_module_scope(None, &root, &by_module, &roots).resolve_kind("Router.Api").as_deref(), Some("consumerRouter.Api"));
    }

    #[test]
    fn resolves_the_canonical_spelling_before_the_written_one() {
        let registry = DefinitionRegistry::new();
        let mut root = AliasResolver::new();
        root.register_ungated_alias(TELO_BUILTIN_MODULE, TELO_BUILTIN_MODULE);
        let by_module = IndexMap::new();
        let found = definition_in_scope(&registry, "Telo.Sequence", None, &root, &by_module).expect("a built-in");
        assert_eq!(found.key(), "Telo.Sequence");
        assert!(definition_in_scope(&registry, "Acme.Missing", None, &root, &by_module).is_none());
    }
}
