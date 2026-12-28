//! How a message names a kind: as the reader's file spells it, followed once by the owner's
//! canonical name where the two differ (`Eng.Query (AcmeStore.Query)`). A kind written at the site
//! keeps its spelling; a kind the file only reaches takes the first import, in `imports:` order,
//! that exports it; a kind the file cannot spell is named canonically. A canonical kind is keyed by
//! its module's identity and always printed by the module's name ([`printed_module_name`]).
//! Mirrors `../../nodejs/src/kind-spelling.ts`, the running analysis's tables held the same way; a
//! kernel here prints its kinds by name, so a scope carries no name reader of its own.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use indexmap::IndexMap;

use crate::alias_resolver::AliasResolver;
use crate::module_alias_scope::declaring_module_scope;

/// `canonical` named for a reader of `scope`, `written_as` where the site wrote it.
pub fn print_kind(canonical: &str, scope: Option<&AliasResolver>, written_as: Option<&str>) -> String {
    let named = canonical_kind_name(canonical);
    let spelled = spelling(&named, canonical, scope, written_as);
    if spelled == named { spelled } else { format!("{spelled} ({named})") }
}

/// [`print_kind`], the spelling quoted.
pub fn quote_kind(canonical: &str, scope: Option<&AliasResolver>, written_as: Option<&str>) -> String {
    let named = canonical_kind_name(canonical);
    let spelled = spelling(&named, canonical, scope, written_as);
    if spelled == named { format!("'{spelled}'") } else { format!("'{spelled}' ({named})") }
}

/// The canonical kind `<identity>.<Kind>` as printed: `<name>.<Kind>`, the name read through the
/// running analysis's name reader.
pub fn canonical_kind_name(canonical: &str) -> String {
    match canonical.find('.') {
        Some(dot) if dot > 0 => format!("{}{}", printed_module_name(&canonical[..dot]), &canonical[dot..]),
        _ => canonical.to_string(),
    }
}

/// The name reader of the running analysis: the name module identity `identity` carries, which
/// every message and data field shows; the identity itself outside an analysis.
pub fn printed_module_name(identity: &str) -> String {
    CURRENT.with(|current| current.borrow().as_ref().and_then(|scopes| scopes.module_names.get(identity).cloned()))
        .unwrap_or_else(|| identity.to_string())
}

/// What an import-anchored refusal of a defect written in `file` adds, in the running analysis;
/// empty outside one.
pub fn upgrade_clause_at(file: &str) -> String {
    CURRENT.with(|current| current.borrow().as_ref().and_then(|scopes| scopes.upgrade_clauses.get(file).cloned())).unwrap_or_default()
}

/// A kind written in `scope`, named with its canonical name where they differ.
pub fn print_written_kind(written: &str, scope: Option<&AliasResolver>) -> String {
    print_kind(&canonical_of(written, scope), scope, Some(written))
}

/// [`print_written_kind`], the spelling quoted.
pub fn quote_written_kind(written: &str, scope: Option<&AliasResolver>) -> String {
    quote_kind(&canonical_of(written, scope), scope, Some(written))
}

fn spelling(named: &str, canonical: &str, scope: Option<&AliasResolver>, written_as: Option<&str>) -> String {
    written_as
        .map(str::to_string)
        .or_else(|| scope.and_then(|scope| scope.spell_kind(canonical)))
        .unwrap_or_else(|| named.to_string())
}

fn canonical_of(written: &str, scope: Option<&AliasResolver>) -> String {
    scope.and_then(|scope| scope.resolve_kind(written)).unwrap_or_else(|| written.to_string())
}

/// The alias tables of one analysis: the entry's, and each library's.
pub struct KindScopes {
    pub aliases: AliasResolver,
    pub aliases_by_module: IndexMap<String, AliasResolver>,
    pub root_modules: HashSet<String>,
    /// The registry's name reader: each module identity to the name it carries.
    pub module_names: HashMap<String, String>,
    /// The registry's upgrade clauses, by file source.
    pub upgrade_clauses: HashMap<String, String>,
}

thread_local! {
    static CURRENT: RefCell<Option<Rc<KindScopes>>> = const { RefCell::new(None) };
}

/// Run `body` with `scopes` as the tables a declaration's messages are spelled in, for exactly
/// its run.
pub fn with_kind_scopes<T>(scopes: KindScopes, body: impl FnOnce() -> T) -> T {
    struct Restore(Option<Rc<KindScopes>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let outer = self.0.take();
            CURRENT.with(|current| *current.borrow_mut() = outer);
        }
    }
    let _restore = Restore(CURRENT.with(|current| current.replace(Some(Rc::new(scopes)))));
    body()
}

/// `body` over the table a declaration of `module` is written in, in the running analysis.
fn in_module<T>(module: Option<&str>, body: impl FnOnce(Option<&AliasResolver>) -> T) -> T {
    match CURRENT.with(|current| current.borrow().clone()) {
        Some(scopes) => body(Some(declaring_module_scope(module, &scopes.aliases, &scopes.aliases_by_module, &scopes.root_modules))),
        None => body(None),
    }
}

/// A declaration's own `kind:`, written in `module`, named in the file that wrote it.
pub fn printed_kind_in(kind: &str, module: Option<&str>) -> String {
    in_module(module, |scope| print_written_kind(kind, scope))
}

/// [`printed_kind_in`], the spelling quoted.
pub fn quoted_kind_in(kind: &str, module: Option<&str>) -> String {
    in_module(module, |scope| quote_written_kind(kind, scope))
}

/// The `kind:` of a declaration of module `declared_in`, named for a reader of a file of module
/// `reader`, quoted: as written where both are one module, else as that file reaches it.
pub fn quoted_kind_for(reader: Option<&str>, kind: &str, declared_in: Option<&str>) -> String {
    if reader == declared_in {
        return quoted_kind_in(kind, declared_in);
    }
    quote_kind_in(&in_module(declared_in, |scope| canonical_of(kind, scope)), reader)
}

/// [`quoted_kind_for`], the spelling unquoted.
pub fn printed_kind_for(reader: Option<&str>, kind: &str, declared_in: Option<&str>) -> String {
    if reader == declared_in {
        return printed_kind_in(kind, declared_in);
    }
    print_kind_in(&in_module(declared_in, |scope| canonical_of(kind, scope)), reader)
}

/// The canonical kind `canonical`, named for a reader of a file of `module`.
pub fn print_kind_in(canonical: &str, module: Option<&str>) -> String {
    in_module(module, |scope| print_kind(canonical, scope, None))
}

/// The canonical kind `canonical`, named for a reader of a file of `module`, quoted.
pub fn quote_kind_in(canonical: &str, module: Option<&str>) -> String {
    in_module(module, |scope| quote_kind(canonical, scope, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> AliasResolver {
        let mut table = AliasResolver::new();
        table.register_import("Engine", "AcmeEngine", Some(&["Connection".to_string(), "Query".to_string()]));
        table.register_kind_re_export("Engine", "Query", "Store.Query");
        table
    }

    #[test]
    fn names_a_written_kind_with_its_canonical_name_where_they_differ() {
        assert_eq!(print_written_kind("Engine.Query", Some(&table())), "Engine.Query (Store.Query)");
        assert_eq!(quote_written_kind("Engine.Connection", Some(&table())), "'Engine.Connection' (AcmeEngine.Connection)");
        assert_eq!(print_written_kind("Telo.Sequence", Some(&table())), "Telo.Sequence");
    }

    #[test]
    fn names_a_reached_kind_through_the_first_import_exporting_it() {
        assert_eq!(print_kind("Store.Query", Some(&table()), None), "Engine.Query (Store.Query)");
        assert_eq!(print_kind("Store.Connection", Some(&table()), None), "Store.Connection");
    }
}
