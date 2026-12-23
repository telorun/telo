//! The one answer to "what does this bare name mean, read from here". Mirrors
//! `../../nodejs/src/scoped-name-resolver.ts`.
//!
//! **Scope first, innermost out, then the module** — the order the kernel binds a name in. A name
//! a scope declares resolves to that scope's member and to nothing else, so a member shadows a
//! module-level declaration of the same name inside the scope and nowhere outside it. At module
//! level a name follows [`resolve_scoped_name`]: same module first, a name declared in exactly one
//! module from anywhere, and one declared in several other modules resolves to nothing.
//!
//! Node reads a manifest's scope off the identity of the collected members; here
//! [`ManifestReading`] reads it through the [`DeclarationScopes`] the caller holds, and a base
//! layer's `hidden` set is a predicate. Node memoizes `manifestNames` per list; here the caller
//! keeps the resolver it builds.

use std::borrow::Borrow;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::rc::Rc;

use indexmap::IndexMap;
use serde_json::Value;

use crate::resolved_reference::ReferenceBinding;
use crate::scope_address::{scope_address, scope_site_key, ScopeAddress, ScopeSite};
use crate::scope_declarations::{keys_under, scope_encloses, DeclaredScope};
use crate::scope_members::{declaration_address, declaring_scope_of, scopes_declared_by, DeclarationScopes, NO_SCOPE_MEMBERS};
use crate::value_schema_walk::PathSegment;

/// How a resolver reads a declaration's name and the module that declared it.
pub trait DeclarationReading<T> {
    fn name_of<'t>(&self, declaration: &'t T) -> Option<&'t str>;
    fn module_of<'t>(&self, declaration: &'t T) -> Option<&'t str>;
    /// The scope `declaration` is a member of; none at module level.
    #[allow(unused_variables)]
    fn scope_of(&self, declaration: &T) -> Option<ScopeSite> {
        None
    }
    /// Whether the reading tells a module's instances apart ([`Self::import_path_of`]).
    fn reads_import_paths(&self) -> bool {
        false
    }
    /// The import path of the module instance a dependency's declaration was forwarded as; none
    /// for the analysed modules' own.
    #[allow(unused_variables)]
    fn import_path_of(&self, declaration: &T) -> Option<Vec<String>> {
        None
    }
    /// Whether `a` and `b` are one declaration.
    fn same(&self, a: &T, b: &T) -> bool;
}

/// How a manifest names itself and the module that declared it, its scope read through `scopes`.
#[derive(Clone, Copy)]
pub struct ManifestReading<'s> {
    pub scopes: &'s dyn DeclarationScopes,
}

impl<'s> ManifestReading<'s> {
    pub fn new(scopes: &'s dyn DeclarationScopes) -> Self {
        ManifestReading { scopes }
    }
}

impl ManifestReading<'static> {
    /// The reading before any scope member is collected: every declaration is module-level.
    pub fn before_collection() -> Self {
        ManifestReading { scopes: &NO_SCOPE_MEMBERS }
    }
}

fn metadata_str<'v>(manifest: &'v Value, key: &str) -> Option<&'v str> {
    manifest.get("metadata")?.get(key)?.as_str()
}

impl<T: Borrow<Value>> DeclarationReading<T> for ManifestReading<'_> {
    fn name_of<'t>(&self, declaration: &'t T) -> Option<&'t str> {
        metadata_str(declaration.borrow(), "name")
    }

    fn module_of<'t>(&self, declaration: &'t T) -> Option<&'t str> {
        metadata_str(declaration.borrow(), "module")
    }

    fn scope_of(&self, declaration: &T) -> Option<ScopeSite> {
        declaring_scope_of(declaration.borrow(), self.scopes)
    }

    fn reads_import_paths(&self) -> bool {
        true
    }

    fn import_path_of(&self, declaration: &T) -> Option<Vec<String>> {
        import_path_of(Some(declaration.borrow()))
    }

    fn same(&self, a: &T, b: &T) -> bool {
        std::ptr::eq(a.borrow(), b.borrow())
    }
}

/// The import path a dependency's declaration was forwarded under — one copy per instance of an
/// isolated library — or none.
pub fn import_path_of(declaration: Option<&Value>) -> Option<Vec<String>> {
    let path = declaration?.get("metadata")?.get("importPath")?.as_array()?;
    Some(path.iter().filter_map(Value::as_str).map(str::to_string).collect())
}

/// The import path a reference through `alias`, written in `writer`, reaches: the writer's own
/// instance path (none for the analysed modules) and the alias.
pub fn import_path_through(writer: Option<&Value>, alias: &str) -> Vec<String> {
    instance_path_through(import_path_of(writer).as_deref(), alias)
}

/// [`import_path_through`], from the writer's own instance path.
pub fn instance_path_through(writer_path: Option<&[String]>, alias: &str) -> Vec<String> {
    let mut path = writer_path.map(<[String]>::to_vec).unwrap_or_default();
    path.push(alias.to_string());
    path
}

/// A declaration a name resolved to, and the address it was found at.
#[derive(Debug, Clone)]
pub struct ScopedResolution<T> {
    pub declaration: T,
    pub address: ScopeAddress,
}

/// A resolver beneath another, read as one set: a name's module-level declarations are both
/// layers' in `order`, and a scope is the layer's declaring it. `hidden` says which of the base's
/// declarations the upper layer stands in for.
pub struct ResolverBase<T, R> {
    pub resolver: Rc<ScopedNameResolver<T, R>>,
    pub order: Box<dyn Fn(&T, &T) -> Ordering>,
    pub hidden: Option<Box<dyn Fn(&T) -> bool>>,
}

/// The scoped rule over one population of declarations.
pub struct ScopedNameResolver<T, R> {
    module_level: IndexMap<String, Vec<T>>,
    scopes: HashMap<String, IndexMap<String, T>>,
    reading: R,
    base: Option<ResolverBase<T, R>>,
}

impl<T: Clone, R: DeclarationReading<T>> ScopedNameResolver<T, R> {
    pub fn new(declarations: impl IntoIterator<Item = T>, reading: R, base: Option<ResolverBase<T, R>>) -> Self {
        let mut resolver = ScopedNameResolver { module_level: IndexMap::new(), scopes: HashMap::new(), reading, base };
        for declaration in declarations {
            let Some(name) = resolver.reading.name_of(&declaration).map(str::to_string) else { continue };
            if let Some(site) = resolver.reading.scope_of(&declaration) {
                resolver.declare_scope(&site, [declaration]);
                continue;
            }
            resolver.module_level.entry(name).or_default().push(declaration);
        }
        resolver
    }

    pub fn reading(&self) -> &R {
        &self.reading
    }

    /// Record what `site` declares. A name declared twice keeps its first.
    pub fn declare_scope(&mut self, site: &ScopeSite, members: impl IntoIterator<Item = T>) {
        let declared = self.scopes.entry(scope_site_key(site)).or_default();
        for member in members {
            if let Some(name) = self.reading.name_of(&member) {
                if !declared.contains_key(name) {
                    declared.insert(name.to_string(), member);
                }
            }
        }
    }

    /// What `name` means read in `from_module`, inside `within` when given. A scope member
    /// `accept` refuses still shadows, so the name resolves to nothing rather than to what it
    /// shadows.
    pub fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&T) -> bool>) -> Option<T> {
        self.locate(name, from_module, within, accept).map(|found| found.declaration)
    }

    /// [`Self::resolve`], with the address the name was found at.
    pub fn locate(
        &self,
        name: &str,
        from_module: Option<&str>,
        within: Option<&ScopeSite>,
        accept: Option<&dyn Fn(&T) -> bool>,
    ) -> Option<ScopedResolution<T>> {
        let mut site = within;
        while let Some(at) = site {
            if let Some(member) = self.member_at(&scope_site_key(at), name) {
                return match accept {
                    Some(accept) if !accept(member) => None,
                    _ => Some(ScopedResolution { declaration: member.clone(), address: scope_address(at, name) }),
                };
            }
            site = at.holder.scope.as_ref();
        }
        let mut candidates = self.declarations_of(name);
        if let Some(accept) = accept {
            candidates.retain(|candidate| accept(candidate));
        }
        let declaration = resolve_scoped_name(&candidates, |d| self.reading.module_of(d), from_module)?;
        let address = scope_address(self.reading.module_of(&declaration), name);
        Some(ScopedResolution { declaration, address })
    }

    /// The scope member `name` resolves to inside `within`, or none when no scope of the chain
    /// declares it.
    pub fn scope_member(&self, name: &str, within: Option<&ScopeSite>) -> Option<T> {
        let mut site = within;
        while let Some(at) = site {
            if let Some(member) = self.member_at(&scope_site_key(at), name) {
                return Some(member.clone());
            }
            site = at.holder.scope.as_ref();
        }
        None
    }

    fn member_at(&self, site_key: &str, name: &str) -> Option<&T> {
        self.scopes.get(site_key).and_then(|declared| declared.get(name)).or_else(|| self.base.as_ref()?.resolver.member_at(site_key, name))
    }

    /// Every module-level declaration of `name`, in declaration order.
    pub fn declarations_of(&self, name: &str) -> Vec<T> {
        let own = self.module_level.get(name).cloned().unwrap_or_default();
        let Some(base) = &self.base else { return own };
        let mut below = base.resolver.declarations_of(name);
        if let Some(hidden) = &base.hidden {
            below.retain(|d| !hidden(d));
        }
        if below.is_empty() {
            return own;
        }
        if own.is_empty() {
            return below;
        }
        let mut all = own.clone();
        all.extend(below.into_iter().filter(|d| !own.iter().any(|seen| self.reading.same(seen, d))));
        all.sort_by(|a, b| (base.order)(a, b));
        all
    }

    /// The module-level declaration of `name` by `module` itself. A module imported as several
    /// instances holds one declaration per instance: given the import path a reference reaches,
    /// the one of that instance, and nothing where none is.
    pub fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<T> {
        let declared: Vec<T> = self.declarations_of(name).into_iter().filter(|d| self.reading.module_of(d) == module).collect();
        match import_path {
            Some(path) if declared.len() > 1 && self.reading.reads_import_paths() => {
                declared.into_iter().find(|d| same_path(self.reading.import_path_of(d).as_deref(), path))
            }
            _ => declared.into_iter().next(),
        }
    }
}

/// A resolver over every named manifest of a set, at module level and in the scopes `scopes`
/// files its members in.
pub fn manifest_names<'m>(manifests: impl IntoIterator<Item = &'m Value>, scopes: &'m dyn DeclarationScopes) -> ScopedNameResolver<&'m Value, ManifestReading<'m>> {
    ScopedNameResolver::new(manifests, ManifestReading::new(scopes), None)
}

/// A bare `<name>` read from `from_module`, among the module-level declarations of that name:
/// same module first; a name declared in exactly one module resolves to it whatever the reader's
/// scope; one declared in several other modules and none of the reader's resolves to nothing.
pub fn resolve_scoped_name<T: Clone>(candidates: &[T], module_of: impl for<'x> Fn(&'x T) -> Option<&'x str>, from_module: Option<&str>) -> Option<T> {
    match candidates {
        [] => None,
        [only] => Some(only.clone()),
        _ => candidates.iter().find(|candidate| module_of(candidate) == from_module).cloned(),
    }
}

/// A reference as a reader resolves it: its name, the import alias it is written through, and the
/// binding resolution gave it.
#[derive(Debug, Clone, Copy)]
pub struct ReferenceName<'a> {
    pub name: &'a str,
    pub alias: Option<&'a str>,
    pub bound: Option<&'a ReferenceBinding>,
}

/// The one lookup a reference IS: `Bound` — in its binding's scope or module instance; `Scoped` —
/// a bare name or one through `Self`, scope first; `Imported` — through an import alias, the
/// module-level declaration of the module the alias reaches, of the instance the writer's import
/// reaches.
#[derive(Debug, Clone, PartialEq)]
pub enum ReferenceLookup<'a> {
    Bound { name: &'a str, module: Option<&'a str>, import_path: Option<&'a [String]>, within: Option<&'a ScopeSite> },
    Scoped { name: &'a str, from_module: Option<&'a str>, within: Option<&'a ScopeSite> },
    Imported { name: &'a str, module: String, import_path: Vec<String> },
}

/// The lookup `reference`, written in `from_module` (inside `within`) in `writer`, is; none when
/// its alias reaches no module.
pub fn reference_lookup<'a>(
    reference: &ReferenceName<'a>,
    from_module: Option<&'a str>,
    module_for_alias: &dyn Fn(&str) -> Option<String>,
    within: Option<&'a ScopeSite>,
    writer: Option<&Value>,
) -> Option<ReferenceLookup<'a>> {
    if let Some(bound) = reference.bound {
        return Some(ReferenceLookup::Bound {
            name: reference.name,
            module: bound.module.as_deref(),
            import_path: bound.import_path.as_deref(),
            within: bound.scope.as_ref(),
        });
    }
    match reference.alias {
        None | Some("Self") => Some(ReferenceLookup::Scoped { name: reference.name, from_module, within }),
        Some(alias) => {
            let module = module_for_alias(alias)?;
            Some(ReferenceLookup::Imported { name: reference.name, module, import_path: import_path_through(writer, alias) })
        }
    }
}

/// The two questions a [`ReferenceLookup`] is answered by.
pub trait ReferenceResolver<T> {
    fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&T) -> bool>) -> Option<T>;
    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<T>;
}

impl<T: Clone, R: DeclarationReading<T>> ReferenceResolver<T> for ScopedNameResolver<T, R> {
    fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&T) -> bool>) -> Option<T> {
        ScopedNameResolver::resolve(self, name, from_module, within, accept)
    }

    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<T> {
        ScopedNameResolver::in_module(self, name, module, import_path)
    }
}

/// What a reference written in `from_module` (inside `within`) names, by [`reference_lookup`]: a
/// bare name in `resolver`'s scoped read, an aliased one among its module-level declarations, a
/// bound one in `bound_in` — `resolver` itself unless the reader splits its populations.
pub fn resolve_reference<T>(
    resolver: &dyn ReferenceResolver<T>,
    reference: &ReferenceName,
    from_module: Option<&str>,
    module_for_alias: &dyn Fn(&str) -> Option<String>,
    within: Option<&ScopeSite>,
    writer: Option<&Value>,
    bound_in: Option<&dyn ReferenceResolver<T>>,
) -> Option<T> {
    let lookup = reference_lookup(reference, from_module, module_for_alias, within, writer)?;
    answer_lookup(&lookup, resolver, bound_in)
}

/// [`resolve_reference`]'s answer to one lookup.
pub fn answer_lookup<T>(lookup: &ReferenceLookup, resolver: &dyn ReferenceResolver<T>, bound_in: Option<&dyn ReferenceResolver<T>>) -> Option<T> {
    let bound_in = bound_in.unwrap_or(resolver);
    match lookup {
        ReferenceLookup::Scoped { name, from_module, within } => resolver.resolve(name, *from_module, *within, None),
        ReferenceLookup::Imported { name, module, import_path } => resolver.in_module(name, Some(module), Some(import_path)),
        ReferenceLookup::Bound { name, module, import_path, within } => match within {
            Some(_) => bound_in.resolve(name, *module, *within, None),
            None => bound_in.in_module(name, *module, *import_path),
        },
    }
}

/// Of a module's declarations of one name, the one of the instance at `import_path` when the
/// module is imported as several.
pub fn of_instance<T: Borrow<Value> + Clone>(declared: &[T], import_path: Option<&[String]>) -> Vec<T> {
    match import_path {
        Some(path) if declared.len() > 1 => {
            declared.iter().filter(|d| same_path(import_path_of(Some((*d).borrow())).as_deref(), path)).cloned().collect()
        }
        _ => declared.to_vec(),
    }
}

fn same_path(a: Option<&[String]>, b: &[String]) -> bool {
    a.is_some_and(|a| a == b)
}

/// The scope a place inside `holder` reads names in: the first of the holder's scopes whose
/// regions enclose `keys`, or whose array holds the member `keys` lies inside — a member reads its
/// siblings — or, anywhere else on the holder, the scope the holder itself is declared in.
pub fn scope_site_at(holder: &ScopeAddress, scopes: &[DeclaredScope], keys: &[PathSegment]) -> Option<ScopeSite> {
    let enclosing = scopes
        .iter()
        .find(|scope| scope_encloses(scope, keys) || (keys.len() > scope.keys.len() + 1 && keys_under(keys, &scope.keys)));
    match enclosing {
        Some(scope) => Some(ScopeSite { holder: Box::new(holder.clone()), field: scope.path.clone() }),
        None => holder.scope.clone(),
    }
}

/// [`scope_site_at`] for a dotted concrete path (`steps[0].invoke`).
pub fn scope_site_at_path(holder: &ScopeAddress, scopes: &[DeclaredScope], path: &str) -> Option<ScopeSite> {
    let keys: Vec<PathSegment> =
        path.split(['.', '[', ']']).filter(|key| !key.is_empty()).map(|key| PathSegment::Key(key.to_string())).collect();
    scope_site_at(holder, scopes, &keys)
}

/// A manifest's own address: a scope member's, or its module-level one.
pub fn address_of(manifest: &Value, scopes: &dyn DeclarationScopes) -> Option<ScopeAddress> {
    declaration_address(manifest, scopes)
}

/// The scope a name written in `declaration` reads in: inside a region of a scope it declares
/// (`path` given), that scope; anywhere else on it, the scope it is itself declared in. None at
/// module level.
pub fn scope_read_at(declaration: &Value, path: Option<&str>, scopes: &dyn DeclarationScopes) -> Option<ScopeSite> {
    if !declaration.is_object() {
        return None;
    }
    let declared = match path {
        Some(_) => scopes_declared_by(declaration, scopes),
        None => &[],
    };
    let (Some(path), false) = (path, declared.is_empty()) else { return declaring_scope_of(declaration, scopes) };
    match declaration_address(declaration, scopes) {
        Some(address) => scope_site_at_path(&address, declared, path),
        None => declaring_scope_of(declaration, scopes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn declaration(name: &str, module: &str) -> Value {
        json!({ "kind": "Test.Thing", "metadata": { "name": name, "module": module } })
    }

    fn with_of(holder: ScopeAddress) -> ScopeSite {
        ScopeSite { holder: Box::new(holder), field: "with".to_string() }
    }

    fn is<'v>(found: Option<&'v Value>, expected: &Value) -> bool {
        found.is_some_and(|found| std::ptr::eq(found, expected))
    }

    struct Fixture {
        outer_db: Value,
        sequence: Value,
        scoped_db: Value,
        cache: Value,
        inner_cache: Value,
    }

    fn fixture() -> Fixture {
        Fixture {
            outer_db: declaration("db", "app"),
            sequence: declaration("sequence", "app"),
            scoped_db: declaration("db", "app"),
            cache: declaration("cache", "app"),
            inner_cache: declaration("cache", "app"),
        }
    }

    fn sequence_scope() -> ScopeSite {
        with_of(scope_address(Some("app"), "sequence"))
    }

    fn resolver(f: &Fixture) -> ScopedNameResolver<&Value, ManifestReading<'static>> {
        let mut names = ScopedNameResolver::new([&f.outer_db, &f.sequence], ManifestReading::before_collection(), None);
        names.declare_scope(&sequence_scope(), [&f.scoped_db, &f.cache]);
        names
    }

    #[test]
    fn reads_a_name_at_module_level_with_no_scope_where_no_scope_member_is_in_reach() {
        let f = fixture();
        let names = resolver(&f);
        assert!(is(names.resolve("db", Some("app"), None, None), &f.outer_db));
        assert!(names.resolve("cache", Some("app"), None, None).is_none());
    }

    #[test]
    fn lets_a_scope_member_shadow_the_module_level_declaration_of_its_name_inside_its_scope() {
        let f = fixture();
        let found = resolver(&f).locate("db", Some("app"), Some(&sequence_scope()), None).expect("found");
        assert!(std::ptr::eq(found.declaration, &f.scoped_db));
        assert_eq!(found.address.key(), scope_address(&sequence_scope(), "db").key());
    }

    #[test]
    fn reads_through_nested_scopes_innermost_out_then_the_module() {
        let f = fixture();
        let mut names = resolver(&f);
        let inner = with_of(scope_address(&sequence_scope(), "nested"));
        names.declare_scope(&inner, [&f.inner_cache]);
        assert!(is(names.resolve("cache", Some("app"), Some(&inner), None), &f.inner_cache));
        assert!(is(names.resolve("db", Some("app"), Some(&inner), None), &f.scoped_db));
        assert!(is(names.resolve("sequence", Some("app"), Some(&inner), None), &f.sequence));
    }

    #[test]
    fn resolves_a_shadowed_name_the_reader_cannot_take_to_nothing_never_to_what_it_shadows() {
        let f = fixture();
        let names = resolver(&f);
        let refuse_scoped = |d: &&Value| !std::ptr::eq(*d, &f.scoped_db);
        assert!(names.resolve("db", Some("app"), Some(&sequence_scope()), Some(&refuse_scoped)).is_none());
    }

    #[test]
    fn reads_a_name_several_other_modules_declare_as_nothing_and_one_module_s_from_anywhere() {
        let a = declaration("db", "a");
        let b = declaration("db", "b");
        let only = declaration("cache", "a");
        let names = ScopedNameResolver::new([&a, &b, &only], ManifestReading::before_collection(), None);
        assert!(is(names.resolve("db", Some("b"), None, None), &b));
        assert!(names.resolve("db", Some("c"), None, None).is_none());
        assert!(is(names.resolve("cache", Some("c"), None, None), &only));
    }

    #[test]
    fn answers_a_module_s_declaration_of_the_instance_an_import_path_reaches() {
        let first = json!({ "kind": "T", "metadata": { "name": "db", "module": "lib", "importPath": ["A"] } });
        let second = json!({ "kind": "T", "metadata": { "name": "db", "module": "lib", "importPath": ["B"] } });
        let names = ScopedNameResolver::new([&first, &second], ManifestReading::before_collection(), None);
        assert!(is(names.in_module("db", Some("lib"), Some(&["B".to_string()])), &second));
        assert!(names.in_module("db", Some("lib"), Some(&["C".to_string()])).is_none());
        assert!(is(names.in_module("db", Some("lib"), None), &first));
    }

    #[test]
    fn reads_a_layer_over_a_base_in_order_with_what_it_hides() {
        let below = declaration("db", "a");
        let hidden = declaration("db", "b");
        let own = declaration("db", "c");
        let base = Rc::new(ScopedNameResolver::new([&below, &hidden], ManifestReading::before_collection(), None));
        let hidden_at: *const Value = &hidden;
        let names = ScopedNameResolver::new(
            [&own],
            ManifestReading::before_collection(),
            Some(ResolverBase {
                resolver: base,
                order: Box::new(|a: &&Value, b: &&Value| a["metadata"]["module"].as_str().cmp(&b["metadata"]["module"].as_str())),
                hidden: Some(Box::new(move |d: &&Value| std::ptr::eq(*d, hidden_at))),
            }),
        );
        let modules: Vec<&str> = names.declarations_of("db").iter().map(|d| d["metadata"]["module"].as_str().unwrap()).collect();
        assert_eq!(modules, ["a", "c"]);
    }

    #[test]
    fn looks_a_reference_up_by_its_binding_then_its_alias_then_its_scope() {
        let module_for = |alias: &str| (alias == "Lib").then(|| "lib".to_string());
        let writer = json!({ "metadata": { "importPath": ["Outer"] } });
        let aliased = ReferenceName { name: "db", alias: Some("Lib"), bound: None };
        assert_eq!(
            reference_lookup(&aliased, Some("app"), &module_for, None, Some(&writer)),
            Some(ReferenceLookup::Imported { name: "db", module: "lib".to_string(), import_path: vec!["Outer".to_string(), "Lib".to_string()] })
        );
        let unknown = ReferenceName { name: "db", alias: Some("Nope"), bound: None };
        assert_eq!(reference_lookup(&unknown, Some("app"), &module_for, None, None), None);
        let own = ReferenceName { name: "db", alias: Some("Self"), bound: None };
        assert_eq!(
            reference_lookup(&own, Some("app"), &module_for, None, None),
            Some(ReferenceLookup::Scoped { name: "db", from_module: Some("app"), within: None })
        );
        let binding = ReferenceBinding { module: Some("lib".to_string()), import_path: None, scope: None };
        let bound = ReferenceName { name: "db", alias: Some("Lib"), bound: Some(&binding) };
        assert_eq!(
            reference_lookup(&bound, Some("app"), &module_for, None, None),
            Some(ReferenceLookup::Bound { name: "db", module: Some("lib"), import_path: None, within: None })
        );
    }

    #[test]
    fn reads_a_place_in_the_scope_whose_region_or_array_holds_it() {
        let holder = scope_address(Some("app"), "sequence");
        let scope = DeclaredScope {
            path: "with".to_string(),
            keys: vec![PathSegment::Key("with".to_string())],
            declarations: Vec::new(),
            regions: vec![vec!["steps".to_string()]],
            opened_by_dispatch: false,
        };
        let scopes = [scope];
        let in_region = scope_site_at_path(&holder, &scopes, "steps[0].invoke");
        assert_eq!(in_region.map(|site| site.field), Some("with".to_string()));
        assert!(scope_site_at_path(&holder, &scopes, "with[0].handler").is_some());
        assert_eq!(scope_site_at_path(&holder, &scopes, "with[0]"), None);
        assert_eq!(scope_site_at_path(&holder, &scopes, "other"), None);
    }
}
