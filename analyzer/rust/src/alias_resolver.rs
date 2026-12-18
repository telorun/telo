//! The alias table of one module scope: each alias to the module it names, the `exports.kinds`
//! gate of each import, the kinds an import re-exports and the aliases that cross no import
//! boundary. Mirrors `../../nodejs/src/alias-resolver.ts`, except its evaluation-environment
//! half (`registerEnvironmentExports`, `resolveEnvironment`, `environmentsThrough`): the flatten
//! stamp feeding it and the environment registry are not ported, so a table here holds no
//! environment rather than answering that an import exports none.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Arc;

use indexmap::IndexMap;

use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Definition;
use crate::written_schema_id::WrittenModuleAnswer;

/// The written-id rule's answers (`written_schema_id`): what a name written in a canonical id by
/// a writer module means.
pub type WrittenModulesAnswer = Arc<dyn Fn(&str, Option<&str>) -> Option<WrittenModuleAnswer> + Send + Sync>;

/// The answers a table is bound to, by the registration that made it.
#[derive(Clone, Default)]
struct WrittenModulesBinding(Option<WrittenModulesAnswer>);

impl fmt::Debug for WrittenModulesBinding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.0.is_some() { "bound" } else { "unbound" })
    }
}

/// Why an alias-qualified kind did or did not resolve.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KindResolution {
    /// The canonical `<module>.<Kind>`.
    Ok(String),
    /// The alias is known and its target's `exports.kinds` does not list the kind.
    Gated { module: String, exported: Vec<String> },
    /// An unqualified kind, or an alias this scope never imported.
    Unknown,
}

/// Pure alias → module name resolver.
#[derive(Debug, Clone, Default)]
pub struct AliasResolver {
    import_aliases: IndexMap<String, String>,
    imported_kinds: HashMap<String, Vec<String>>,
    /// `<alias>.<suffix>` → the canonical kind an import transitively re-exports.
    re_exported_kinds: HashMap<String, String>,
    /// Aliases crossing no import boundary, whose module's names are never gated.
    ungated: HashSet<String>,
    /// `<alias>.<name>` → the module declaring an instance or named shape an import re-exports.
    re_exported_resources: HashMap<String, String>,
    written_modules: WrittenModulesBinding,
}

impl AliasResolver {
    pub fn new() -> Self {
        Self::default()
    }

    /// An alias gated to the target's `exports.kinds`: only listed kinds resolve, and an empty
    /// list exports nothing. `None` is a target declaring no `exports.kinds` at all — the
    /// legacy permissive default.
    pub fn register_import(&mut self, alias: &str, target_module: &str, exported_kinds: Option<&[String]>) {
        self.import_aliases.insert(alias.to_string(), target_module.to_string());
        if let Some(kinds) = exported_kinds {
            self.imported_kinds.insert(alias.to_string(), kinds.to_vec());
        }
    }

    /// An alias crossing no import boundary, and therefore never gated — `Self`, a module's
    /// own name, `Telo`.
    pub fn register_ungated_alias(&mut self, alias: &str, target_module: &str) {
        self.import_aliases.insert(alias.to_string(), target_module.to_string());
        self.ungated.insert(alias.to_string());
    }

    /// `<alias>.<suffix>` re-exports the kind canonically named `canonical_kind`.
    pub fn register_kind_re_export(&mut self, alias: &str, suffix: &str, canonical_kind: &str) {
        self.re_exported_kinds.insert(format!("{alias}.{suffix}"), canonical_kind.to_string());
    }

    /// `<alias>.<name>` re-exports the instance or named shape `owner_module` declares.
    pub fn register_resource_re_export(&mut self, alias: &str, name: &str, owner_module: &str) {
        self.re_exported_resources.insert(format!("{alias}.{name}"), owner_module.to_string());
    }

    /// The module declaring the instance or named shape `name` reached through `alias`: the
    /// owner a re-export leads to, else the alias's target — so a re-exported shape keeps its
    /// owner's identity.
    pub fn declaring_module(&self, alias: &str, name: &str) -> Option<&str> {
        self.re_exported_resources.get(&format!("{alias}.{name}")).or_else(|| self.import_aliases.get(alias)).map(String::as_str)
    }

    /// Answers the module a written canonical id names through `answer`.
    pub fn bind_written_modules(&mut self, answer: WrittenModulesAnswer) {
        self.written_modules = WrittenModulesBinding(Some(answer));
    }

    /// The module the name `name` in a canonical id `telo:<name>/<Type>` written in this scope's
    /// module means; `None` where no registered graph answers it, which leaves the id as written.
    pub fn written_module(&self, name: &str) -> Option<WrittenModuleAnswer> {
        let answer = self.written_modules.0.as_ref()?;
        answer(name, self.import_aliases.get("Self").map(String::as_str))
    }

    /// The module an alias names.
    pub fn module_for_alias(&self, alias: &str) -> Option<&str> {
        self.import_aliases.get(alias).map(String::as_str)
    }

    /// An alias-qualified kind resolved, with why it failed: one parse and one gate check.
    pub fn resolve_kind_result(&self, kind: &str) -> KindResolution {
        let Some((prefix, suffix)) = kind.split_once('.') else { return KindResolution::Unknown };
        // A re-exported kind resolves to its true owner, listed in the re-exporting
        // library's own `exports.kinds` — not a gate bypass.
        if let Some(re_exported) = self.re_exported_kinds.get(kind) {
            return KindResolution::Ok(re_exported.clone());
        }
        let Some(module) = self.import_aliases.get(prefix) else { return KindResolution::Unknown };
        if let Some(allowed) = self.imported_kinds.get(prefix) {
            if !allowed.iter().any(|name| name == suffix) {
                return KindResolution::Gated { module: module.clone(), exported: allowed.clone() };
            }
        }
        KindResolution::Ok(format!("{module}.{suffix}"))
    }

    /// `<Alias>.<Kind>` → `<module>.<Kind>`; `None` for an unknown alias or a gated kind.
    pub fn resolve_kind(&self, kind: &str) -> Option<String> {
        match self.resolve_kind_result(kind) {
            KindResolution::Ok(kind) => Some(kind),
            _ => None,
        }
    }

    /// `canonical` as this scope spells it: through the first import, in registration order,
    /// that resolves it — `None` when no import reaches it.
    pub fn spell_kind(&self, canonical: &str) -> Option<String> {
        let (_, name) = canonical.rsplit_once('.')?;
        self.import_aliases
            .keys()
            .filter(|alias| !self.ungated.contains(*alias))
            .map(|alias| format!("{alias}.{name}"))
            .find(|spelled| self.resolve_kind(spelled).as_deref() == Some(canonical))
    }

    pub fn has_alias(&self, alias: &str) -> bool {
        self.import_aliases.contains_key(alias)
    }

    /// Every alias, in registration order.
    pub fn known_aliases(&self) -> Vec<&str> {
        self.import_aliases.keys().map(String::as_str).collect()
    }

    /// Every alias pointing at `target_module`, in registration order.
    pub fn aliases_for(&self, target_module: &str) -> Vec<&str> {
        self.import_aliases.iter().filter(|(_, module)| *module == target_module).map(|(alias, _)| alias.as_str()).collect()
    }
}

/// The alias table of a resource's own lexical scope: a non-root module's own, `None` for the
/// root's (and an unknown module's), where callers fall back to the root table.
pub fn scope_resolver_for_module<'a>(
    own_module: Option<&str>,
    root_modules: &HashSet<String>,
    aliases_by_module: &'a IndexMap<String, AliasResolver>,
) -> Option<&'a AliasResolver> {
    own_module.filter(|module| !root_modules.contains(*module)).and_then(|module| aliases_by_module.get(module))
}

/// Per declaring module alias tables, and the root modules.
pub struct ModuleScopes<'a> {
    pub aliases_by_module: &'a IndexMap<String, AliasResolver>,
    pub root_modules: &'a HashSet<String>,
}

/// A kind resolved to its definition in the scope that declared it: `module`'s own table for a
/// non-root module, then the root table, then the kind as written. A chain crossing several
/// modules re-scopes at every hop by passing each definition's own module.
pub fn module_scoped_definition<'r, 'd>(
    defs: &'r DefinitionRegistry<'d>,
    aliases: Option<&AliasResolver>,
    scopes: Option<&ModuleScopes>,
    kind: &str,
    module: Option<&str>,
) -> Option<&'r Definition<'d>> {
    let scoped = match (module, scopes) {
        (Some(module), Some(scopes)) if !scopes.root_modules.contains(module) => scopes.aliases_by_module.get(module),
        _ => None,
    };
    let through = |table: Option<&AliasResolver>| {
        let canonical = table.and_then(|table| table.resolve_kind(kind));
        defs.resolve(canonical.as_deref().unwrap_or(kind))
    };
    scoped
        .and_then(|table| through(Some(table)))
        .or_else(|| through(aliases))
        .or_else(|| defs.resolve(kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn resolves_an_alias_to_its_module() {
        let mut table = AliasResolver::new();
        table.register_import("Store", "kv", None);
        assert_eq!(table.resolve_kind("Store.Bucket").as_deref(), Some("kv.Bucket"));
        assert_eq!(table.module_for_alias("Store"), Some("kv"));
        assert_eq!(table.resolve_kind_result("Other.Bucket"), KindResolution::Unknown);
        assert_eq!(table.resolve_kind_result("Bucket"), KindResolution::Unknown);
    }

    #[test]
    fn gates_an_import_to_its_exported_kinds() {
        let mut table = AliasResolver::new();
        table.register_import("Store", "kv", Some(&kinds(&["Bucket"])));
        assert_eq!(table.resolve_kind("Store.Bucket").as_deref(), Some("kv.Bucket"));
        assert_eq!(
            table.resolve_kind_result("Store.Internal"),
            KindResolution::Gated { module: "kv".to_string(), exported: kinds(&["Bucket"]) }
        );
        assert_eq!(table.resolve_kind("Store.Internal"), None);
        table.register_import("None", "empty", Some(&[]));
        assert!(matches!(table.resolve_kind_result("None.Anything"), KindResolution::Gated { .. }));
    }

    #[test]
    fn never_gates_an_ungated_alias() {
        let mut table = AliasResolver::new();
        table.register_ungated_alias("Self", "kv");
        assert_eq!(table.resolve_kind("Self.Internal").as_deref(), Some("kv.Internal"));
    }

    #[test]
    fn resolves_a_re_export_to_its_owner_first() {
        let mut table = AliasResolver::new();
        table.register_import("Wrap", "wrapper", Some(&kinds(&["Bucket"])));
        table.register_kind_re_export("Wrap", "Bucket", "kv.Bucket");
        assert_eq!(table.resolve_kind("Wrap.Bucket").as_deref(), Some("kv.Bucket"));
    }

    #[test]
    fn lists_the_aliases_of_a_module_in_registration_order() {
        let mut table = AliasResolver::new();
        table.register_import("B", "kv", None);
        table.register_import("A", "other", None);
        table.register_import("C", "kv", None);
        assert_eq!(table.aliases_for("kv"), ["B", "C"]);
        assert_eq!(table.known_aliases(), ["B", "A", "C"]);
        assert!(table.has_alias("A") && !table.has_alias("D"));
    }

    #[test]
    fn finds_a_root_modules_scope_nowhere() {
        let mut by_module = IndexMap::new();
        by_module.insert("Lib".to_string(), AliasResolver::new());
        let roots: HashSet<String> = ["App".to_string()].into();
        assert!(scope_resolver_for_module(Some("Lib"), &roots, &by_module).is_some());
        assert!(scope_resolver_for_module(Some("App"), &roots, &by_module).is_none());
        assert!(scope_resolver_for_module(None, &roots, &by_module).is_none());
    }
}
