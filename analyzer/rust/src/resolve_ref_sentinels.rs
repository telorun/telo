//! Rewrites every `!ref <name>` sentinel in each non-system resource's value tree to a resolved
//! reference — `{__ref, kind, name}` (local) or `{__ref, kind, name, alias}` (cross-module), in
//! place. Mirrors `../../nodejs/src/resolve-ref-sentinels.ts`.
//!
//! The walk is value-tree-driven: a `!ref` tag is an explicit reference marker, so any sentinel
//! found anywhere is resolved. What it names is the `!ref` engine's verdict the loader attached
//! (`ref_sentinel_target`), never a reading of its text here. Each name is read where it is
//! written — through the scopes of the declarations enclosing it, innermost out, then the module
//! — so a scope member shadows the module-level declaration of its name inside its scope. A
//! dependency's code is walked only for the shapes its contract and signature name, resolved in
//! the module that wrote them; a `Telo.Import` only for its `resources:`; a kind document only for
//! its contract and signature. A name that resolves to nothing is left as written.
//!
//! The caller supplies the two seams: what a name resolves to ([`RefResolution`]) and where a
//! resource's scopes are ([`ScopeSiteSource`]). Two answers are UNREAD rather than resolved or
//! missed, each recorded as an [`UnreadReference`] with its sentinel left in place, so no reader
//! judges it:
//!   - a name read beneath a holder whose reach the scope source cannot read, since a scope it
//!     declares may shadow the name;
//!   - a name whose innermost scope match is a scoped `Telo.Import` member, which Node resolves
//!     through the flattening's scoped-import stamps (`scopedImportReach`; owner 3b-7c).
//!
//! Node records a resolved reference's schema place by identity (`inheritSchemaPlace`); here a
//! place is positional, and the resolved reference stands where its `!ref` stood.
//!
//! [`find_unresolved_sentinels`] has no twin in Node: the Rust kernel resolves no name on demand,
//! so it sweeps a module's documents for the sentinels left as written and refuses them.

use std::rc::Rc;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::{is_tagged_sentinel, ref_sentinel_source, ParsedRef, RefIndex};
use telorun_sdk_core::manifest_path::{concrete_path_of, join_concrete_path};

use crate::alias_resolver::AliasResolver;
use crate::contract_shapes::{forwarded_shape_fields_of, KIND_SHAPE_FIELDS};
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread, ReferenceSites};
use crate::definition_registration::truthy;
use crate::forwarded_declaration::{is_forwarded_declaration, is_forwarded_shape};
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{is_kind_document, ABSTRACT_KIND, DEFINITION_KIND};
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::reference_resolution::{declaration_of, Declaration, RefResolution, ResolutionOutcome};
use crate::resolved_reference::{is_resolved_reference, resolved_reference_with};
use crate::scope_address::{scope_address, ScopeAddress, ScopeSite};
use crate::scope_declarations::{declared_scopes, is_scope_member, keys_under, DeclaredScope};
use crate::scope_members::DeclarationScopes;
use crate::scoped_name_resolver::{address_of, import_path_of, instance_path_through, scope_site_at};
use crate::value_schema_walk::PathSegment;

/// The slice of the definition registry this pass needs: a resource's concrete sites, from which
/// its `x-telo-scope` slots are read — or why they are not read.
pub trait ScopeSiteSource {
    /// The sites of `resource`, its kind read in the alias table of the module it names.
    fn reference_sites(&self, resource: &Value) -> ReferenceSites;
}

impl ScopeSiteSource for DefinitionReferenceReach<'_, '_> {
    fn reference_sites(&self, resource: &Value) -> ReferenceSites {
        let module = resource.get("metadata").and_then(|metadata| metadata.get("module")).and_then(Value::as_str);
        DefinitionReferenceReach::reference_sites(self, resource, module)
    }
}

/// Why a sentinel is left unread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReferenceUnread {
    /// A holder enclosing it has a reach the scope source cannot read.
    HolderReach(ReachUnread),
    /// Its innermost scope match is a scoped `Telo.Import` member (3b-7c).
    ScopedImport,
}

/// A sentinel the pass left unread: the resource holding it, its place there, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnreadReference {
    /// The index of the resource in the walked list.
    pub resource: usize,
    pub keys: Vec<PathSegment>,
    /// The `!ref` text.
    pub source: String,
    pub why: ReferenceUnread,
}

/// A declaration the walk encloses a place in, with the scopes it holds.
#[derive(Debug, Clone)]
pub struct WalkHolder {
    pub address: ScopeAddress,
    pub scopes: Vec<DeclaredScope>,
    /// Why its scopes, or an enclosing holder's, are not read.
    pub unread: Option<ReachUnread>,
}

/// Rewrites every `!ref` sentinel of `resources` in place, and answers the sentinels it left
/// unread. `aliases` is the entry's alias table and `aliases_by_module` each module's; `scopes`
/// says which of `resources` are scope members already collected. Without `defs` a scoped name
/// cannot be told from a module-level one.
pub fn resolve_ref_sentinels(
    resources: &mut [Value],
    aliases: Option<&AliasResolver>,
    aliases_by_module: Option<&IndexMap<String, AliasResolver>>,
    resolution: &mut RefResolution,
    defs: Option<&dyn ScopeSiteSource>,
    scopes: &dyn DeclarationScopes,
) -> Vec<UnreadReference> {
    let mut pass = Pass { aliases, aliases_by_module, resolution, defs, unread: Vec::new(), resource: 0 };
    for (index, resource) in resources.iter_mut().enumerate() {
        pass.resource = index;
        pass.resource_value(resource, scopes);
    }
    pass.unread
}

/// Where a walked value is read: the module that wrote it, the writer's instance path, and the
/// nearest declaration enclosing it.
#[derive(Clone, Copy)]
struct WalkSite<'w> {
    module: Option<&'w str>,
    writer_path: Option<&'w [String]>,
    holder: Option<&'w WalkHolder>,
}

/// How a target is resolved: the ordinary rule, or a dependency document's shape rule.
enum Resolve<'a> {
    Target,
    Shape { module: Option<String>, scope: Option<&'a AliasResolver>, any_instance: bool },
}

enum Answer {
    Resolved(Value),
    Left,
    Unread(ReferenceUnread),
}

struct Pass<'a, 'r, 's> {
    aliases: Option<&'a AliasResolver>,
    aliases_by_module: Option<&'a IndexMap<String, AliasResolver>>,
    resolution: &'a mut RefResolution<'r>,
    defs: Option<&'s dyn ScopeSiteSource>,
    unread: Vec<UnreadReference>,
    resource: usize,
}

fn metadata_str<'v>(manifest: &'v Value, key: &str) -> Option<&'v str> {
    manifest.get("metadata")?.get(key)?.as_str()
}

/// The resolved reference to `name`, of `kind` — left without one, as Node's is, for a
/// declaration writing none.
fn reference_to(kind: Option<&str>, name: &str, alias: Option<&str>, indexes: &[RefIndex]) -> Value {
    let mut reference = resolved_reference_with(kind.unwrap_or_default(), name, alias, indexes);
    if kind.is_none() {
        if let Value::Object(map) = &mut reference {
            map.remove("kind");
        }
    }
    reference
}

fn kind_of(declaration: &Value) -> Option<&str> {
    declaration.get("kind").and_then(Value::as_str)
}

impl<'a> Pass<'a, '_, '_> {
    fn resource_value(&mut self, r: &mut Value, scopes: &dyn DeclarationScopes) {
        if !truthy(r.get("metadata").and_then(|metadata| metadata.get("name"))) || !truthy(r.get("kind")) {
            return;
        }
        let module = metadata_str(r, "module").map(str::to_string);
        let writer_path = import_path_of(Some(r));
        let site = WalkSite { module: module.as_deref(), writer_path: writer_path.as_deref(), holder: None };
        // A dependency's code is walked only for the shapes its contract and signature name.
        if is_forwarded_declaration(r) {
            let fields = if is_forwarded_shape(r) { vec!["schema"] } else { forwarded_shape_fields_of(r) };
            self.walk_shape_fields(r, &fields, site);
            return;
        }
        // A `Telo.Import`'s `resources:` supplies the importer's own instances.
        if kind_of(r) == Some(IMPORT) {
            if let Some(supplied) = r.get_mut("resources") {
                let mut path = vec![PathSegment::Key("resources".to_string())];
                self.walk(supplied, site, &Resolve::Target, &mut path.clone(), &mut path);
            }
            return;
        }
        // A kind document's contract and signature only.
        if is_kind_document(r) {
            if matches!(kind_of(r), Some(DEFINITION_KIND | ABSTRACT_KIND)) {
                self.walk_shape_fields(r, &KIND_SHAPE_FIELDS, site);
            }
            return;
        }
        let holder = address_of(r, scopes).map(|address| self.holder_at(address, r, None));
        let site = WalkSite { holder: holder.as_ref(), ..site };
        let Value::Object(record) = r else { return };
        for (key, value) in record.iter_mut() {
            let mut path = vec![PathSegment::Key(key.clone())];
            self.walk(value, site, &Resolve::Target, &mut path.clone(), &mut path);
        }
    }

    fn walk_shape_fields(&mut self, r: &mut Value, fields: &[&str], site: WalkSite) {
        let resolve = self.shape_resolver_for(r);
        for field in fields {
            if let Some(value) = r.get_mut(*field) {
                let mut path = vec![PathSegment::Key(field.to_string())];
                self.walk(value, site, &resolve, &mut path.clone(), &mut path);
            }
        }
    }

    /// How a shape reference in `doc` resolves: in the scope of the module that declared it. The
    /// ordinary rule applies only to a document of the entry's own module.
    fn shape_resolver_for(&self, doc: &Value) -> Resolve<'a> {
        let module = metadata_str(doc, "module");
        let owned_by_entry =
            !is_forwarded_declaration(doc) && module.is_none_or(|module| !self.aliases_by_module.is_some_and(|tables| tables.contains_key(module)));
        if owned_by_entry {
            return Resolve::Target;
        }
        let scope = module.and_then(|module| self.aliases_by_module?.get(module)).or(self.aliases);
        Resolve::Shape { module: module.map(str::to_string), scope, any_instance: import_path_of(Some(doc)).is_none() }
    }

    /// The execution scopes a declaration holds, read from its kind's `x-telo-scope` slots, each
    /// declared to the local population.
    fn holder_at(&mut self, address: ScopeAddress, resource: &Value, enclosing: Option<&ReachUnread>) -> WalkHolder {
        let (scopes, unread) = match self.defs.map(|defs| defs.reference_sites(resource)) {
            None => (Vec::new(), None),
            Some(Ok(sites)) => (declared_scopes(&sites), None),
            Some(Err(why)) => (Vec::new(), Some(why)),
        };
        for scope in &scopes {
            let site = ScopeSite { holder: Box::new(address.clone()), field: scope.path.clone() };
            let members: Vec<Declaration> = scope.declarations.iter().filter(|entry| is_scope_member(entry)).map(|entry| Rc::new(entry.clone())).collect();
            self.resolution.local.declare_scope(&site, members);
        }
        WalkHolder { address, scopes, unread: unread.or_else(|| enclosing.cloned()) }
    }

    /// `keys` is the place below the nearest enclosing declaration; `path` the place below the
    /// walked resource.
    fn walk(&mut self, value: &mut Value, at: WalkSite, resolve: &Resolve, keys: &mut Vec<PathSegment>, path: &mut Vec<PathSegment>) {
        if let Some(source) = ref_sentinel_source(value) {
            // A text outside the `!ref` grammar is left as written.
            let Some(target) = ref_sentinel_target(value) else { return };
            let source = source.to_string();
            let answer = match at.holder.and_then(|holder| holder.unread.clone()) {
                Some(why) => Answer::Unread(ReferenceUnread::HolderReach(why)),
                None => {
                    let within = at.holder.and_then(|holder| scope_site_at(&holder.address, &holder.scopes, keys));
                    self.resolve(resolve, &target, at, within.as_ref())
                }
            };
            match answer {
                Answer::Resolved(resolved) => *value = resolved,
                Answer::Left => {}
                Answer::Unread(why) => self.unread.push(UnreadReference { resource: self.resource, keys: path.clone(), source, why }),
            }
            return;
        }
        if is_tagged_sentinel(value) || truthy(value.get("__compiled")) {
            return;
        }
        match value {
            Value::Array(items) => {
                for (index, item) in items.iter_mut().enumerate() {
                    keys.push(PathSegment::Index(index));
                    path.push(PathSegment::Index(index));
                    self.walk(item, at, resolve, keys, path);
                    keys.pop();
                    path.pop();
                }
            }
            Value::Object(_) => {
                // A nested inline declaration may declare scopes of its own: its fields read names
                // through them, then through every scope it is written in.
                if let (Some(holder), true) = (at.holder, value.get("kind").is_some_and(Value::is_string)) {
                    let address = nested_address(holder, keys, value);
                    let inner = self.holder_at(address, value, holder.unread.as_ref());
                    let site = WalkSite { holder: Some(&inner), ..at };
                    let Value::Object(map) = value else { return };
                    for (key, child) in map.iter_mut() {
                        path.push(PathSegment::Key(key.clone()));
                        self.walk(child, site, resolve, &mut vec![PathSegment::Key(key.clone())], path);
                        path.pop();
                    }
                    return;
                }
                let Value::Object(map) = value else { return };
                for (key, child) in map.iter_mut() {
                    keys.push(PathSegment::Key(key.clone()));
                    path.push(PathSegment::Key(key.clone()));
                    self.walk(child, at, resolve, keys, path);
                    keys.pop();
                    path.pop();
                }
            }
            _ => {}
        }
    }

    fn resolve(&self, resolve: &Resolve, target: &ParsedRef, at: WalkSite, within: Option<&ScopeSite>) -> Answer {
        match resolve {
            Resolve::Target => self.resolve_target(target, at, within),
            Resolve::Shape { module, scope, any_instance } => {
                let name = target.name.as_str();
                match target.alias.as_deref() {
                    None | Some("Self") => {
                        let outcome = self.resolution.declared.in_module(name, module.as_deref(), None);
                        match declaration_of(&outcome) {
                            Some(declaration) => Answer::Resolved(reference_to(kind_of(declaration), name, None, &target.indexes)),
                            None => Answer::Left,
                        }
                    }
                    Some(alias) => self.resolve_exported(alias, name, *scope, at.writer_path, *any_instance),
                }
            }
        }
    }

    fn resolve_target(&self, target: &ParsedRef, at: WalkSite, within: Option<&ScopeSite>) -> Answer {
        let name = target.name.as_str();
        match target.alias.as_deref() {
            None | Some("Self") => match self.resolution.local.locate(name, at.module, within, None) {
                ResolutionOutcome::Resolved { declaration, address } => {
                    if address.scope.is_some() && kind_of(&declaration) == Some(IMPORT) {
                        return Answer::Unread(ReferenceUnread::ScopedImport);
                    }
                    Answer::Resolved(reference_to(kind_of(&declaration), name, None, &target.indexes))
                }
                // A choice nothing decides stands in with no kind: its `!ref` stays as written.
                ResolutionOutcome::StandIn { .. } | ResolutionOutcome::Unresolved => Answer::Left,
            },
            Some(alias) => {
                // A `Telo.Import` a scope of the chain declares gives the scope its exports,
                // innermost first, ahead of the module's own imports.
                if within.is_some() {
                    if let ResolutionOutcome::Resolved { declaration, address } = self.resolution.local.locate(alias, at.module, within, None) {
                        if address.scope.is_some() && kind_of(&declaration) == Some(IMPORT) {
                            return Answer::Unread(ReferenceUnread::ScopedImport);
                        }
                    }
                }
                self.resolve_exported(alias, name, self.aliases, at.writer_path, false)
            }
        }
    }

    /// `Alias.name` → the instance the import aliased `Alias` exports, read through `scope`, of
    /// the instance the writer's import reaches — any instance for a dependency's own document.
    fn resolve_exported(&self, alias: &str, name: &str, scope: Option<&AliasResolver>, writer_path: Option<&[String]>, any_instance: bool) -> Answer {
        let Some(module) = scope.and_then(|scope| scope.module_for_alias(alias)) else { return Answer::Left };
        let import_path = (!any_instance).then(|| instance_path_through(writer_path, alias));
        let ResolutionOutcome::Resolved { declaration, .. } = self.resolution.exported.in_module(name, Some(module), import_path.as_deref()) else {
            return Answer::Left;
        };
        // The foreign instance's `kind` is written in ITS module's scope: canonicalized to
        // `<module>.<Kind>`, `Self.` mapping to the owning module directly.
        let raw = kind_of(&declaration);
        let foreign = raw.map(|raw| match raw.strip_prefix("Self.") {
            Some(suffix) => format!("{module}.{suffix}"),
            None => self.aliases_by_module.and_then(|tables| tables.get(module)).and_then(|table| table.resolve_kind(raw)).unwrap_or_else(|| raw.to_string()),
        });
        Answer::Resolved(reference_to(foreign.as_deref(), name, Some(alias), &[]))
    }
}

/// The address of a declaration written at `keys` below `holder`: a member of one of the holder's
/// scopes is addressed by its name in that scope; any other declaration — an inline one at a slot
/// — by the place it is written, in the scope it is read in.
pub fn nested_address(holder: &WalkHolder, keys: &[PathSegment], declaration: &Value) -> ScopeAddress {
    let name = metadata_str(declaration, "name");
    let scope = holder.scopes.iter().find(|scope| keys.len() == scope.keys.len() + 1 && keys_under(keys, &scope.keys));
    if let (Some(scope), Some(name)) = (scope, name) {
        return scope_address(&ScopeSite { holder: Box::new(holder.address.clone()), field: scope.path.clone() }, name);
    }
    // The place is spelled by the manifest-path grammar, so a key holding a dot never reads as a
    // nesting of its parts.
    let place = join_concrete_path(&holder.address.member, &concrete_path_of(keys));
    match scope_site_at(&holder.address, &holder.scopes, keys) {
        Some(site) => scope_address(&site, &place),
        None => scope_address(holder.address.module.as_deref(), &place),
    }
}

/// A resolved reference: the shape every downstream consumer sees, regardless of
/// where the reference was written.
pub struct ResolvedRef<'a> {
    pub kind: &'a str,
    pub name: &'a str,
    pub alias: Option<&'a str>,
}

/// Read a resolved reference back out of a value, or `None` if this is not one.
pub fn as_resolved_ref(value: &Value) -> Option<ResolvedRef<'_>> {
    if !is_resolved_reference(value) {
        return None;
    }
    let kind = value.get("kind")?.as_str()?;
    let name = value.get("name")?.as_str()?;
    Some(ResolvedRef {
        kind,
        name,
        alias: value.get("alias").and_then(Value::as_str),
    })
}

/// One leftover sentinel, located for the error message.
pub struct UnresolvedRef {
    /// Slash-joined path from the document root, e.g. `targets/0/invoke`.
    pub path: String,
    /// The `!ref` source text that did not resolve.
    pub source: String,
}

/// Collect every `!ref` this pass could not resolve.
pub fn find_unresolved_sentinels(value: &Value) -> Vec<UnresolvedRef> {
    let mut found = Vec::new();
    walk_paths(value, &mut String::new(), &mut |path, node| {
        if let Some(source) = ref_sentinel_source(node) {
            found.push(UnresolvedRef {
                path: path.to_string(),
                source: source.to_string(),
            });
        }
    });
    found
}

/// Depth-first walk handing each node its slash-joined path. Descends into
/// resolved references too — they are ordinary objects once rewritten, and
/// stopping early would hide anything nested beside them.
fn walk_paths(value: &Value, path: &mut String, visit: &mut impl FnMut(&str, &Value)) {
    visit(path, value);
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                let restore = path.len();
                push_segment(path, &index.to_string());
                walk_paths(item, path, visit);
                path.truncate(restore);
            }
        }
        Value::Object(map) => {
            for (key, item) in map {
                let restore = path.len();
                push_segment(path, key);
                walk_paths(item, path, visit);
                path.truncate(restore);
            }
        }
        _ => {}
    }
}

fn push_segment(path: &mut String, segment: &str) {
    if !path.is_empty() {
        path.push('/');
    }
    path.push_str(segment);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use crate::configured_named_shapes::LibraryNamedShapes;
    use crate::definition_registry::DefinitionRegistry;
    use crate::kind_declaration::kind_declaration_of;
    use crate::named_shape_reader::NamedShapeReader;
    use crate::reference_resolution::list_resolution;
    use crate::scope_members::NO_SCOPE_MEMBERS;
    use telo_templating::make_tagged_sentinel;

    fn sentinel(source: &str) -> Value {
        make_tagged_sentinel("ref", source)
    }

    fn reference(kind: &str, name: &str) -> Value {
        json!({ "__ref": true, "kind": kind, "name": name, "indexes": [] })
    }

    /// Resolves `resources` with no scope source and the alias tables given.
    fn resolved(mut resources: Vec<Value>, aliases: Option<&AliasResolver>, by_module: Option<&IndexMap<String, AliasResolver>>) -> (Vec<Value>, Vec<UnreadReference>) {
        let mut resolution = list_resolution(&resources, &[], &NO_SCOPE_MEMBERS);
        let unread = resolve_ref_sentinels(&mut resources, aliases, by_module, &mut resolution, None, &NO_SCOPE_MEMBERS);
        (resources, unread)
    }

    /// Resolves `resources` through the reach of `definitions`, each declared in `demo`.
    fn resolved_in_scopes(definitions: &[Value], mut resources: Vec<Value>) -> (Vec<Value>, Vec<UnreadReference>) {
        let mut defs = DefinitionRegistry::new();
        for definition in definitions {
            defs.register(kind_declaration_of(definition).expect("a kind document").declared_in(Some("demo"), None));
        }
        let aliases = AliasResolver::new();
        let by_module = IndexMap::new();
        let library = LibraryNamedShapes { shapes: Vec::new(), expansion_ids: Default::default(), choice_identity_modules: Default::default(), replaced_ids: Default::default() };
        let shapes = NamedShapeReader::new(&defs, Vec::new(), library);
        let reach = DefinitionReferenceReach::new(&defs, &aliases, &by_module, &shapes);
        let mut resolution = list_resolution(&resources, &[], &NO_SCOPE_MEMBERS);
        let unread = resolve_ref_sentinels(&mut resources, None, None, &mut resolution, Some(&reach), &NO_SCOPE_MEMBERS);
        (resources, unread)
    }

    #[test]
    fn resolves_bare_and_self_qualified_names_and_a_family_member_with_its_indexes() {
        let (resources, unread) = resolved(
            vec![
                json!({ "kind": "demo.Thing", "metadata": { "name": "localThing", "module": "demo" } }),
                json!({ "kind": "demo.User", "metadata": { "name": "user", "module": "demo" },
                    "bare": sentinel("localThing"), "qualified": sentinel("Self.localThing"), "member": sentinel("localThing[each.key]"),
                    "missing": sentinel("typo") }),
            ],
            None,
            None,
        );
        assert!(unread.is_empty());
        let user = &resources[1];
        assert_eq!(user["bare"], reference("demo.Thing", "localThing"));
        assert_eq!(user["qualified"], reference("demo.Thing", "localThing"));
        assert_eq!(
            user["member"],
            json!({ "__ref": true, "kind": "demo.Thing", "name": "localThing", "indexes": [{ "binding": "each", "member": "key" }] })
        );
        assert_eq!(user["missing"], sentinel("typo"));
    }

    #[test]
    fn resolves_an_aliased_name_to_the_export_of_the_writer_s_instance_and_walks_no_dependency_code() {
        let mut aliases = AliasResolver::new();
        aliases.register_import("Acme", "acme", None);
        let by_module = IndexMap::from([("acme".to_string(), AliasResolver::new())]);
        let (resources, _) = resolved(
            vec![
                json!({ "kind": "demo.User", "metadata": { "name": "user", "module": "demo" },
                    "steps": [{ "invoke": sentinel("Acme.notify") }, { "invoke": sentinel("Acme.nope") }] }),
                json!({ "kind": "Self.Notify", "metadata": { "name": "notify", "module": "acme", "importPath": ["Acme"], "forwardedExport": true },
                    "target": sentinel("user") }),
            ],
            Some(&aliases),
            Some(&by_module),
        );
        assert_eq!(
            resources[0]["steps"][0]["invoke"],
            json!({ "__ref": true, "kind": "acme.Notify", "name": "notify", "alias": "Acme", "indexes": [] })
        );
        assert_eq!(resources[0]["steps"][1]["invoke"], sentinel("Acme.nope"));
        assert_eq!(resources[1]["target"], sentinel("user"));
    }

    #[test]
    fn resolves_a_kind_document_s_contract_and_signature_and_nothing_else_on_it() {
        let meta = |name: &str| json!({ "name": name, "module": "Billing" });
        let (resources, _) = resolved(
            vec![
                json!({ "kind": "Telo.JsonSchema", "metadata": meta("Money"), "schema": { "type": "object" } }),
                json!({ "kind": "Telo.Abstract", "metadata": meta("Pricer"), "extends": "Telo.Callable",
                    "params": [{ "name": "value", "schema": sentinel("Money") }],
                    "returns": { "schema": { "type": "array", "items": sentinel("Money") } } }),
                json!({ "kind": "Telo.Definition", "metadata": meta("Native"), "extends": "Telo.Callable",
                    "returns": { "schema": sentinel("Money") },
                    "schema": { "type": "object", "properties": { "shape": sentinel("Money") } } }),
            ],
            None,
            None,
        );
        let money = reference("Telo.JsonSchema", "Money");
        assert_eq!(resources[1]["params"][0]["schema"], money);
        assert_eq!(resources[1]["returns"]["schema"]["items"], money);
        assert_eq!(resources[2]["returns"]["schema"], money);
        assert_eq!(resources[2]["schema"]["properties"]["shape"], sentinel("Money"));
    }

    fn sequence_definition() -> Value {
        json!({
            "kind": "Telo.Definition",
            "metadata": { "name": "Seq", "module": "demo" },
            "extends": "Telo.Task",
            "schema": {
                "type": "object",
                "properties": {
                    "with": { "x-telo-scope": ["/targets"], "type": "array", "items": { "type": "object" } },
                    "targets": { "type": "array" },
                    "after": {}
                }
            }
        })
    }

    #[test]
    fn reads_a_name_in_the_scope_it_is_written_in_before_the_module_and_holds_dotted_keys_apart() {
        let seq = |member_kind: &str| {
            json!({ "kind": "demo.Seq", "with": [{ "kind": member_kind, "metadata": { "name": "step" } }],
                "targets": [sentinel("step")], "after": sentinel("step") })
        };
        let (resources, unread) = resolved_in_scopes(
            &[sequence_definition()],
            vec![
                json!({ "kind": "demo.Outer", "metadata": { "name": "step", "module": "demo" } }),
                json!({ "kind": "demo.Holder", "metadata": { "name": "holder", "module": "demo" },
                    "slots": { "a.b": seq("demo.First"), "a": { "b": seq("demo.Second") } } }),
            ],
        );
        assert!(unread.is_empty());
        let slots = &resources[1]["slots"];
        assert_eq!(slots["a.b"]["targets"][0], reference("demo.First", "step"));
        assert_eq!(slots["a"]["b"]["targets"][0], reference("demo.Second", "step"));
        assert_eq!(slots["a.b"]["after"], reference("demo.Outer", "step"));
    }

    #[test]
    fn leaves_a_name_whose_innermost_scope_match_is_a_scoped_import_unread() {
        let (resources, unread) = resolved_in_scopes(
            &[sequence_definition()],
            vec![json!({ "kind": "demo.Seq", "metadata": { "name": "run", "module": "demo" },
                "with": [{ "kind": "Telo.Import", "metadata": { "name": "Inner" }, "source": "../inner" }],
                "targets": [sentinel("Inner.thing"), sentinel("Inner")] })],
        );
        assert_eq!(resources[0]["targets"], json!([sentinel("Inner.thing"), sentinel("Inner")]));
        let read: Vec<(String, ReferenceUnread)> = unread.into_iter().map(|each| (each.source, each.why)).collect();
        assert_eq!(read, [("Inner.thing".to_string(), ReferenceUnread::ScopedImport), ("Inner".to_string(), ReferenceUnread::ScopedImport)]);
    }

    #[test]
    fn leaves_every_name_beneath_a_holder_whose_scopes_are_not_read_unread() {
        let token = json!({ "kind": "Telo.NeedType", "metadata": { "name": "Token", "module": "demo" }, "fields": {} });
        let (resources, unread) = resolved_in_scopes(
            &[token],
            vec![
                json!({ "kind": "demo.Thing", "metadata": { "name": "thing", "module": "demo" } }),
                json!({ "kind": "demo.Token", "metadata": { "name": "token", "module": "demo" }, "fields": { "of": sentinel("thing") } }),
            ],
        );
        assert_eq!(resources[1]["fields"]["of"], sentinel("thing"));
        assert_eq!(
            unread,
            [UnreadReference {
                resource: 1,
                keys: vec![PathSegment::Key("fields".to_string()), PathSegment::Key("of".to_string())],
                source: "thing".to_string(),
                why: ReferenceUnread::HolderReach(ReachUnread::SynthesizedKind(crate::kind_declaration::Synthesized::NeedType)),
            }]
        );
    }

    #[test]
    fn addresses_a_scope_member_by_its_name_and_an_inline_declaration_by_its_place() {
        let holder = WalkHolder {
            address: scope_address(Some("demo"), "run"),
            scopes: vec![DeclaredScope {
                path: "with".to_string(),
                keys: vec![PathSegment::Key("with".to_string())],
                declarations: Vec::new(),
                regions: vec![vec!["steps".to_string()]],
                opened_by_dispatch: false,
            }],
            unread: None,
        };
        let member = json!({ "kind": "demo.Thing", "metadata": { "name": "db" } });
        let at_member = nested_address(&holder, &[PathSegment::Key("with".to_string()), PathSegment::Index(0)], &member);
        assert_eq!(at_member.member, "db");
        assert_eq!(at_member.scope.map(|site| site.field), Some("with".to_string()));
        let inline = json!({ "kind": "demo.Thing" });
        let at_slot = nested_address(&holder, &[PathSegment::Key("a.b".to_string()), PathSegment::Key("handler".to_string())], &inline);
        assert_eq!(at_slot.member, "run[\"a.b\"].handler");
        assert_eq!(at_slot.scope, None);
        let in_region = nested_address(&holder, &[PathSegment::Key("steps".to_string()), PathSegment::Index(0), PathSegment::Key("invoke".to_string())], &inline);
        assert_eq!(in_region.scope.map(|site| site.field), Some("with".to_string()));
    }

    #[test]
    fn finds_a_sentinel_left_as_written_and_reports_where() {
        let mut resources = vec![json!({ "kind": "demo.User", "metadata": { "name": "user", "module": "demo" },
            "steps": [{ "invoke": sentinel("Acme.nope") }] })];
        let mut resolution = list_resolution(&resources, &[], &NO_SCOPE_MEMBERS);
        resolve_ref_sentinels(&mut resources, None, None, &mut resolution, None, &NO_SCOPE_MEMBERS);
        let unresolved = find_unresolved_sentinels(&resources[0]);
        assert_eq!(unresolved.len(), 1);
        assert_eq!(unresolved[0].path, "steps/0/invoke");
        assert_eq!(unresolved[0].source, "Acme.nope");
    }
}
