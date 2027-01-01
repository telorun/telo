//! The verdicts at one place a reference is written: a reference slot's shape, kind and resolution,
//! and what a scope entry may hold. A PARTIAL twin of
//! `../../nodejs/src/reference-site-diagnostics.ts`: the resource set's own scope alone. The
//! door-backed one (`referenceSiteScopeOf`) is owed to 3e-19 with the relation sites, and
//! `computedReferencePaths` to 3c-9.
//!
//! Where this analysis cannot tell what Node finds, a site answers why it is not judged
//! ([`SiteUnread`]), never "nothing found".

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telo_templating::ref_sentinel_source;

use crate::alias_resolver::AliasResolver;
use crate::assemble_analyzed_set::{AnalyzedSet, HolderUnread, SiteReferenceUnread};
use crate::callable_slot::SignatureUnread;
use crate::choice_expansion::is_stand_in_declaration;
use crate::definition_reference_reach::{ReachUnread, Site};
use crate::definition_registry::DefinitionRegistry;
use crate::document_kind_refusal::{non_text_kind, scope_entry_kind_problem};
use crate::flatten_for_analyzer::UnreadInline;
use crate::forwarded_declaration::{is_forwarded_declaration, is_forwarded_export};
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{is_kind_document, Synthesized, ABSTRACT_KIND};
use crate::kind_spelling::{print_kind, printed_kind_in, printed_module_name, quoted_kind_for};
use crate::manifest_visitor::{RefSiteEvent, ScopeEntry};
use crate::module_alias_scope::module_alias_scope;
use crate::module_function_index::ModuleFunctionIndex;
use crate::module_identity::module_identity_of_document;
use crate::normalize_inline_resources::accepts_inline;
use crate::own_checks::own_check_world::OwnSchemaUnread;
use crate::quoted_place::with_quoted_path;
use crate::ref_slot_computed::computed_value;
use crate::reference_field_map::{value_at_slot, SlotValueBranches, ValueBranchOutcome};
use crate::reference_kind_check::{callable_kind_verdict, check_kind};
use crate::resolved_reference::{is_inline_declaration, is_resolved_reference, reference_binding_of};
use crate::resource_input::is_injected_declaration;
use crate::schema_error_report::json_stringify;
use crate::scope_address::ScopeSite;
use crate::scope_members::{DeclarationScopes, ScopeMembers};
use crate::scoped_name_resolver::{
    answer_lookup, import_path_through, manifest_names, reference_lookup, resolve_reference, scope_read_at, ManifestReading, ReferenceLookup, ReferenceName, ReferenceResolver,
    ScopedNameResolver,
};
use crate::type_field_schema::TypeFieldUnread;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::value_schema_walk::PathSegment;

/// Why a place a reference is written is not judged, each reason lifted by its owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SiteUnread {
    /// The reach of the declaration holding it is not read (that reason's owner).
    Reach(ReachUnread),
    /// The `!ref` was left unread, or is refused where it is written.
    Reference(SiteReferenceUnread),
    /// The name misses while a declaration left whole may declare it (that reason's owner).
    UndrawnNames(HolderUnread),
    /// It names what its library writes inline in a declaration that is not read (that reason's owner).
    InlineExport(HolderUnread),
    /// A value branch of the slot reaches a kind whose schema is synthesized (3e-20, 3d-16).
    ValueBranch(Synthesized),
    /// A function stands where a callable abstract is named (3c-11).
    Signature,
    /// An expression at the slot: whether the kind evaluates it is not read (3c-9).
    Computed,
    /// The shape the declaration a slot's anchor references declares is not read (that reason's owner).
    InstanceShape(TypeFieldUnread),
    /// The schema derived for the slot's value is not judged (that reason's owner).
    DerivedSchema(OwnSchemaUnread),
}

impl From<SignatureUnread> for SiteUnread {
    fn from(_: SignatureUnread) -> Self {
        SiteUnread::Signature
    }
}

/// What judging one place finds, or why it is not judged.
pub type SiteVerdict = Result<Vec<AnalysisDiagnostic>, SiteUnread>;

/// A forwarded export of an imported library: a cross-module `!ref` target.
pub fn is_export_target(r: &Value) -> bool {
    named(r) && !is_kind_document(r) && is_forwarded_export(r) && module_identity_of_document(r).is_some()
}

/// A target the reference checks resolve a bare name to: no kind document, import or dependency's
/// code.
pub fn is_resolution_target(r: &Value) -> bool {
    named(r) && !is_kind_document(r) && kind_of(r) != Some(IMPORT) && !is_forwarded_declaration(r)
}

fn named(r: &Value) -> bool {
    name_of(r).is_some_and(|name| !name.is_empty())
}

/// The modules whose import subtree this analysis loaded: each resolved import's target, and each
/// module a forwarded export names.
pub fn loaded_modules_of<'v>(resources: impl IntoIterator<Item = &'v Value>) -> HashSet<String> {
    let loaded = |r: &'v Value| match kind_of(r) {
        Some(IMPORT) => r.pointer("/metadata/resolvedModule").and_then(Value::as_str),
        _ => module_identity_of_document(r).filter(|_| is_export_target(r)),
    };
    resources.into_iter().filter_map(loaded).map(str::to_string).collect()
}

/// What judging one reference site reads beside the site.
pub struct ReferenceSiteScope<'a, 'd> {
    pub registry: &'a DefinitionRegistry<'d>,
    pub aliases: &'a AliasResolver,
    pub aliases_by_module: &'a IndexMap<String, AliasResolver>,
    pub functions: ModuleFunctionIndex<'a, 'd>,
    pub set: &'a AnalyzedSet,
    pub members: &'a ScopeMembers<'a>,
    /// The names libraries write inline in declarations left whole, by the module writing each.
    unread_inlines: HashMap<(&'a str, &'a str), &'a UnreadInline>,
    /// Those names whatever module writes one, each with why.
    unread_inline_names: HashMap<&'a str, &'a HolderUnread>,
    loaded_modules: HashSet<String>,
    chosen_exports: HashSet<(&'a str, &'a str)>,
    exported_by: ScopedNameResolver<&'a Value, ManifestReading<'a>>,
    names: ScopedNameResolver<&'a Value, ManifestReading<'a>>,
    declared_by: ScopedNameResolver<&'a Value, ManifestReading<'a>>,
    /// [`unread_values_of`](Self::unread_values_of) of each declaration of the set, by its address.
    unread_values: HashMap<*const Value, OnceCell<Rc<Vec<String>>>>,
}

/// Every declaration the analysis holds, where a bound reference is read.
struct BoundIn<'s, 'a>(&'s ScopedNameResolver<&'a Value, ManifestReading<'a>>, &'s ScopedNameResolver<&'a Value, ManifestReading<'a>>);

impl<'a> ReferenceResolver<&'a Value> for BoundIn<'_, 'a> {
    fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&&'a Value) -> bool>) -> Option<&'a Value> {
        self.0.resolve(name, from_module, within, accept)
    }

    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<&'a Value> {
        self.1.in_module(name, module, import_path)
    }
}

impl<'a, 'd> ReferenceSiteScope<'a, 'd> {
    /// The scope of the declarations of `set`, its members read through `members`.
    pub fn of(
        unread_inlines: &'a [UnreadInline],
        set: &'a AnalyzedSet,
        members: &'a ScopeMembers<'a>,
        registry: &'a DefinitionRegistry<'d>,
        aliases: &'a AliasResolver,
        aliases_by_module: &'a IndexMap<String, AliasResolver>,
    ) -> Self {
        let resources: Vec<&Value> = set.declarations().into_iter().map(|declaration| declaration.manifest).collect();
        let scopes: &dyn DeclarationScopes = members;
        let targets = resources.iter().copied().filter(|r| is_resolution_target(r));
        ReferenceSiteScope {
            registry,
            aliases,
            aliases_by_module,
            functions: ModuleFunctionIndex { defs: registry, aliases, aliases_by_module },
            set,
            members,
            unread_inlines: unread_inlines.iter().map(|unread| ((unread.module.as_str(), unread.name.as_str()), unread)).collect(),
            unread_inline_names: unread_inlines.iter().map(|unread| (unread.name.as_str(), &unread.why)).collect(),
            loaded_modules: loaded_modules_of(resources.iter().copied()),
            chosen_exports: set.chosen_exports(),
            exported_by: manifest_names(resources.iter().copied().filter(|r| is_export_target(r)), scopes),
            names: manifest_names(targets, scopes),
            declared_by: manifest_names(resources.iter().copied(), scopes),
            unread_values: resources.iter().map(|r| (*r as *const Value, OnceCell::new())).collect(),
        }
    }

    /// [`AnalyzedSet::unread_values_of`], read once for a declaration of the set: it walks the
    /// declaration whole, and every site of one asks, as does every reader of a shape.
    pub(crate) fn unread_values_of(&self, r: &Value) -> Rc<Vec<String>> {
        let read = || Rc::new(self.set.unread_values_of(r));
        // Only the set's own are kept: the address of a passing copy is used again.
        match self.unread_values.get(&(r as *const Value)) {
            Some(known) => known.get_or_init(read).clone(),
            None => read(),
        }
    }

    pub fn module_loaded(&self, module: &str) -> bool {
        self.loaded_modules.contains(module)
    }

    /// The forwarded export `name` of `module`'s instance at `import_path`.
    pub fn exported_in(&self, name: &str, module: &str, import_path: &[String]) -> Option<&'a Value> {
        self.exported_by.in_module(name, Some(module), Some(import_path))
    }

    /// Whether the `!ref` `r` writes through `alias` to `module`'s `name`, which Phase 2.5 left as
    /// written, names nothing the module exports. A module not loaded is not judged, nor is an
    /// export a choice nothing decides stands in for.
    pub fn export_misses(&self, r: &Value, alias: &str, module: &str, name: &str) -> Result<bool, SiteUnread> {
        if !self.module_loaded(module) || self.exported_in(name, module, &import_path_through(Some(r), alias)).is_some_and(is_stand_in_declaration) {
            return Ok(false);
        }
        let owner = self.aliases.declaring_module(alias, name).unwrap_or(module);
        match self.unread_inlines.get(&(owner, name)).filter(|unread| unread.exported) {
            Some(unread) => Err(SiteUnread::InlineExport(unread.why.clone())),
            None => Ok(true),
        }
    }

    /// What a bare name resolves to among the resolution targets, scope first; unread where it
    /// misses and a declaration left whole may declare it.
    pub fn resolve_local(&self, name: &str, module: Option<&str>, within: Option<&ScopeSite>) -> Result<Option<&'a Value>, SiteUnread> {
        match self.names.resolve(name, module, within, None) {
            Some(found) => Ok(Some(found)),
            None => self.undrawn_name(name).map(|()| None),
        }
    }

    /// The declaration the reference `value`, held at `path` of `r`, names; unread where it names none
    /// and a declaration left whole may declare it.
    pub fn resolve_target(&self, r: &Value, value: &Value, path: &str) -> Result<Option<&'a Value>, SiteUnread> {
        let Some(name) = value.get("name").and_then(Value::as_str) else { return Ok(None) };
        let module = declared_module(r);
        let spelled = module_alias_scope(module, self.aliases, self.aliases_by_module);
        let binding = reference_binding_of(value);
        let reference = ReferenceName { name, alias: value.get("alias").and_then(Value::as_str), bound: binding.as_ref() };
        let within = scope_read_at(r, Some(path), self.members);
        let module_for_alias = |alias: &str| spelled.module_for_alias(alias).map(str::to_string);
        let bound_in = BoundIn(&self.names, &self.declared_by);
        let found = resolve_reference(&SiteResolver(self), &reference, module, &module_for_alias, within.as_ref(), Some(r), Some(&bound_in));
        found.map_or_else(|| self.undrawn_name(name).map(|()| None), |found| Ok(Some(found)))
    }

    /// Refuses to call `name` missing from the library `module` while a declaration it leaves whole
    /// writes it inline.
    pub(crate) fn unread_inline(&self, module: &str, name: &str) -> Result<(), SiteUnread> {
        self.unread_inlines.get(&(module, name)).map_or(Ok(()), |unread| Err(SiteUnread::InlineExport(unread.why.clone())))
    }

    /// Refuses to call `name` missing while a declaration of the analysis's own modules left whole
    /// may declare it.
    pub(crate) fn undrawn_name(&self, name: &str) -> Result<(), SiteUnread> {
        self.set.undrawn_name(name).map_or(Ok(()), |why| Err(SiteUnread::UndrawnNames(why.clone())))
    }

    /// Why `name`, read among the declarations of every module, may still be declared: by a
    /// declaration left whole, the analysis's own or a library's.
    pub(crate) fn undrawn_anywhere(&self, name: &str) -> Option<&HolderUnread> {
        self.set.undrawn_name(name).or_else(|| self.unread_inline_names.get(name).copied())
    }

    /// Each declaration a library writes inline in one left whole, by its module and name, and why: what
    /// it leads to is in no set.
    pub(crate) fn undrawn_declarations(&self) -> Vec<(&'a str, &'a str, &'a HolderUnread)> {
        let mut undrawn: Vec<_> = self.unread_inlines.iter().map(|((module, name), unread)| (*module, *name, &unread.why)).collect();
        undrawn.sort_by_key(|(module, name, _)| (*module, *name));
        undrawn
    }

    /// Refuses to judge a reference standing at `keys` of `r` that this analysis does not read.
    pub fn read_reference(&self, r: &Value, keys: &[PathSegment], value: &Value) -> Result<(), SiteUnread> {
        let unread = self.set.reference_unread_at(r, keys, value).or_else(|| {
            let (alias, name) = match ref_sentinel_source(value) {
                Some(source) => source.split_once('.')?,
                None => (value.get("alias")?.as_str()?, value.get("name")?.as_str()?),
            };
            let module = self.aliases.module_for_alias(alias)?;
            self.chosen_exports.contains(&(module, name)).then_some(SiteReferenceUnread::ChosenExport)
        });
        unread.map_or(Ok(()), |why| Err(SiteUnread::Reference(why)))
    }
}

/// How a `!ref` text reads: through an import of the entry, or as a local name.
pub enum WrittenReference<'t> {
    Imported { alias: &'t str, name: &'t str },
    Local(&'t str),
}

/// The import a `!ref` text names, or the local name it is.
pub fn written_reference<'t>(source: &'t str, aliases: &AliasResolver) -> WrittenReference<'t> {
    match source.split_once('.').filter(|(alias, _)| !alias.is_empty()) {
        Some(("Self", name)) => WrittenReference::Local(name),
        Some((alias, name)) if aliases.has_alias(alias) => WrittenReference::Imported { alias, name },
        _ => WrittenReference::Local(source),
    }
}

/// A finding about `r` at `path`, which its message quotes.
pub fn found_at(r: &Value, path: &str, code: &str, message: String) -> AnalysisDiagnostic {
    with_quoted_path(error_at(r, path, code, message), path)
}

/// A finding about `r` at `path`, no place in its message recorded as a quote.
pub fn error_at(r: &Value, path: &str, code: &str, message: String) -> AnalysisDiagnostic {
    let data = DiagnosticData {
        resource: Some(DiagnosticResource { kind: kind_of(r).unwrap_or_default().to_string(), name: name_of(r).unwrap_or_default().to_string() }),
        file_path: r.pointer("/metadata/source").and_then(Value::as_str).map(str::to_string),
        path: Some(path.to_string()),
        ..Default::default()
    };
    AnalysisDiagnostic::error(code, message, data)
}

/// `<Kind>/<name>`, the kind as `r`'s file spells it.
pub fn resource_label(r: &Value) -> String {
    format!("{}/{}", printed_kind_in(kind_of(r).unwrap_or_default(), declared_module(r)), name_of(r).unwrap_or_default())
}

fn declared_module(r: &Value) -> Option<&str> {
    r.pointer("/metadata/module").and_then(Value::as_str)
}

/// Phase 3 at one reference site: the value is a reference, an inline declaration the slot takes or
/// a value one of its branches accepts; a reference's kind satisfies the slot; and it names a
/// declaration.
pub fn reference_site_diagnostics(event: &RefSiteEvent, site: &Site, scope: &ReferenceSiteScope) -> SiteVerdict {
    let ReferenceSiteScope { registry, aliases, .. } = *scope;
    let (r, value, path) = (event.source, event.value, event.concrete_path);
    let found = |code: &str, message: String| vec![found_at(r, path, code, format!("{}: {message}", resource_label(r)))];
    scope.read_reference(r, event.keys, value)?;

    // A `!ref` Phase 2.5 left as written.
    if let Some(source) = ref_sentinel_source(value) {
        let name = match written_reference(source, aliases) {
            WrittenReference::Local(name) => name,
            WrittenReference::Imported { alias, name } => {
                let module = aliases.module_for_alias(alias);
                if let Some(module) = module {
                    if !scope.export_misses(r, alias, module, name)? {
                        return Ok(Vec::new());
                    }
                }
                let module = module.map_or_else(|| alias.to_string(), printed_module_name);
                let message = format!("reference at '{path}' → '{source}' is not exported by module '{module}' (add it to exports.resources)");
                return Ok(found("UNRESOLVED_REFERENCE", message));
            }
        };
        let Some(target) = scope.resolve_local(name, module_identity_of_document(r), event.within.as_ref())? else {
            // A name out of this declaration's reach has its own diagnostic, which says why.
            if !scope.members.outside_scopes_around(r).declaring([name]).is_empty() {
                return Ok(Vec::new());
            }
            return Ok(found("UNRESOLVED_REFERENCE", format!("reference at '{path}' → resource '{name}' not found")));
        };
        if is_stand_in_declaration(target) {
            return Ok(Vec::new());
        }
        let kind = kind_of(target).unwrap_or_default();
        let shown = quoted_kind_for(declared_module(r), kind, declared_module(target));
        let errors = check_kind(kind, &site.kinds, registry, aliases, is_injected_declaration(target), declared_module(r), Some(shown));
        let errors = callable_kind_verdict(errors, Some(target), &site.kinds, &scope.functions)?;
        return Ok(if errors.is_empty() { Vec::new() } else { found("REFERENCE_KIND_MISMATCH", format!("reference at '{path}' → {}", errors.join("; "))) });
    }

    // A bare string is `validate_reference_forms`'.
    if !matches!(value, Value::Object(_) | Value::Array(_)) {
        return Ok(Vec::new());
    }
    // So is a value whose branch could not finish validating.
    let slots: Vec<SlotValueBranches> = site.slots.iter().map(|slot| slot.branches()).collect();
    if value_at_slot(value, &slots, registry).map_err(SiteUnread::ValueBranch)? != ValueBranchOutcome::Refuses {
        return Ok(Vec::new());
    }
    reference_object_diagnostics(event, site, scope)
}

/// [`reference_site_diagnostics`] for an object that is no value the slot takes.
fn reference_object_diagnostics(event: &RefSiteEvent, site: &Site, scope: &ReferenceSiteScope) -> SiteVerdict {
    let ReferenceSiteScope { registry, aliases, aliases_by_module, .. } = *scope;
    let (r, value, path) = (event.source, event.value, event.concrete_path);
    let found = |code: &str, message: String| found_at(r, path, code, format!("{}: {message}", resource_label(r)));
    let inline = accepts_inline(kind_of(r).unwrap_or_default(), site.inline);

    // Phase 2 draws an inline declaration out where the slot takes one.
    if is_inline_declaration(value) {
        if inline {
            return Ok(Vec::new());
        }
        let message = format!(
            "'{path}' holds an inline declaration of {}, but this slot only names a resource — declare it as its own resource and reference it with !ref <name>.",
            kind_of(value).unwrap_or_default()
        );
        return Ok(vec![found("INVALID_REFERENCE", message)]);
    }
    // An object form whose own references are sites of their own, its shape the schema's to judge.
    let nested = value.get("invoke").is_some() || value.get("ref").is_some() || carries_declared_branch_keys(value, site);
    if kind_of(value).is_none() && nested {
        return Ok(Vec::new());
    }
    if computed_value(value).is_some() {
        return Err(SiteUnread::Computed);
    }
    if !is_resolved_reference(value) {
        let spelled = module_alias_scope(declared_module(r), aliases, aliases_by_module);
        let message = format!("the value at '{path}' is not one this slot accepts. It takes {}.", accepted_at_slot(site, inline, registry, spelled));
        return Ok(vec![found("INVALID_REFERENCE", message)]);
    }

    let (kind, name, alias) = (kind_of(value).unwrap_or_default(), value["name"].as_str().unwrap_or_default(), value.get("alias").and_then(Value::as_str));
    let (module, within) = (module_identity_of_document(r), event.within.as_ref());
    let binding = reference_binding_of(value);
    let reference = ReferenceName { name, alias, bound: binding.as_ref() };
    let module_for_alias = |alias: &str| aliases.module_for_alias(alias).map(str::to_string);
    let lookup = reference_lookup(&reference, module, &module_for_alias, within, Some(r));
    let resolver = SiteResolver(scope);
    let bound_in = BoundIn(&scope.names, &scope.declared_by);
    let referent = lookup.as_ref().and_then(|lookup| answer_lookup(lookup, &resolver, Some(&bound_in)));
    let bound = matches!(lookup, Some(ReferenceLookup::Bound { .. }));
    // Whether the referent is a library input's stand-in is read off what the name resolves to here.
    let injected = if bound { referent } else { scope.names.resolve(name, module, within, None) };
    let shown = referent.map(|referent| quoted_kind_for(declared_module(r), kind_of(referent).unwrap_or_default(), declared_module(referent)));
    let errors = check_kind(kind, &site.kinds, registry, aliases, injected.is_some_and(is_injected_declaration), declared_module(r), shown);
    let errors = callable_kind_verdict(errors, referent, &site.kinds, &scope.functions)?;
    let mut out = Vec::new();
    if !errors.is_empty() {
        out.push(found("REFERENCE_KIND_MISMATCH", format!("reference at '{path}' → {}", errors.join("; "))));
    }
    // A module this analysis did not load may declare it.
    let exists = match &lookup {
        None => true,
        Some(ReferenceLookup::Imported { module, .. }) if !scope.module_loaded(module) => true,
        Some(_) => referent.is_some(),
    };
    if !exists {
        scope.undrawn_name(name)?;
        out.push(found("UNRESOLVED_REFERENCE", format!("reference at '{path}' → resource '{name}' not found")));
    }
    Ok(out)
}

/// The names a site's lookup is answered by: the resolution targets, and the forwarded exports.
struct SiteResolver<'s, 'a, 'd>(&'s ReferenceSiteScope<'a, 'd>);

impl<'a> ReferenceResolver<&'a Value> for SiteResolver<'_, 'a, '_> {
    fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&&'a Value) -> bool>) -> Option<&'a Value> {
        self.0.names.resolve(name, from_module, within, accept)
    }

    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<&'a Value> {
        self.0.exported_by.in_module(name, module, import_path)
    }
}

/// Whether `value` holds every required key of one of the slot's own object value branches: the
/// form the slot declares, whose members are not resolved yet.
fn carries_declared_branch_keys(value: &Value, site: &Site) -> bool {
    site.value_branches().filter(|branch| branch.get("type").and_then(Value::as_str) == Some("object")).any(|branch| {
        let required = branch.get("required").and_then(Value::as_array).filter(|required| !required.is_empty());
        required.is_some_and(|required| required.iter().all(|key| key.as_str().is_some_and(|key| value.get(key).is_some())))
    })
}

/// A value branch as a reader names it.
fn value_phrase(branch: &Value) -> String {
    if let Some(constant) = branch.get("const") {
        return format!("the value {}", json_stringify(Some(constant)));
    }
    if let Some(Value::Array(values)) = branch.get("enum") {
        return format!("one of {}", values.iter().map(|value| json_stringify(Some(value))).collect::<Vec<_>>().join(", "));
    }
    let phrase = |name: &str| match name {
        "string" => "a string",
        "integer" => "an integer",
        "number" => "a number",
        "boolean" => "true or false",
        "object" => "an object",
        "array" => "a list",
        "null" => "null",
        _ => return name.to_string(),
    }
    .to_string();
    let types: Vec<String> = match branch.get("type") {
        Some(Value::Array(types)) => types.iter().filter_map(Value::as_str).map(phrase).collect(),
        written => written.and_then(Value::as_str).map(phrase).into_iter().collect(),
    };
    if types.is_empty() { "a value".to_string() } else { types.join(" or ") }
}

/// What a reference slot accepts, read from its own schema, its kinds spelled through `spelled`.
fn accepted_at_slot(site: &Site, inline: bool, registry: &DefinitionRegistry, spelled: &AliasResolver) -> String {
    let of_kind = |written: &String| {
        let canonical = registry.resolve_ref(written).unwrap_or_else(|| written.clone());
        let printed = print_kind(&canonical, Some(spelled), None);
        match registry.resolve(&canonical).is_some_and(|definition| definition.kind() == ABSTRACT_KIND) {
            true => format!("a kind extending {printed}"),
            false => format!("kind {printed} or one extending it"),
        }
    };
    let of_kinds = site.kinds.iter().map(of_kind).collect::<Vec<_>>().join(", or ");
    let branch = |branch: &Value| match branch.get("title").and_then(Value::as_str) {
        Some(title) => format!("{title} — {}", value_phrase(branch)),
        None => value_phrase(branch),
    };
    let mut parts: IndexSet<String> = site.value_branches().map(branch).collect();
    parts.insert(format!("!ref <name> naming a resource of {of_kinds}"));
    if inline {
        parts.insert(format!("an inline declaration {{ kind: <{of_kinds}>, … }}"));
    }
    let last = parts.pop().unwrap_or_default();
    if parts.is_empty() { last } else { format!("{}; or {last}", parts.into_iter().collect::<Vec<_>>().join("; ")) }
}

/// `SCOPE_ENTRY_NOT_INLINE` at a scope entry of `r` written as a reference.
pub fn scope_entry_diagnostic(r: &Value, entry: &ScopeEntry) -> AnalysisDiagnostic {
    let path = &entry.path;
    let name = ref_sentinel_source(entry.value).or_else(|| entry.value.get("name").and_then(Value::as_str)).unwrap_or_default();
    let field = path.split(['.', '[']).next().unwrap_or_default();
    let message = format!(
        "{}: scope entry at '{path}' is a reference (`!ref {name}`), but a scope declares inline resource definitions (a `kind:` with its config). Declare the resource inline under '{field}:', or reference an outer resource from a sibling field such as 'targets:'.",
        resource_label(r)
    );
    found_at(r, path, "SCOPE_ENTRY_NOT_INLINE", message)
}

/// `SCHEMA_VIOLATION` at the `kind:` of a scope entry of `r` whose kind is not text.
pub fn scope_entry_kind_diagnostic(r: &Value, entry: &ScopeEntry) -> AnalysisDiagnostic {
    let path = format!("{}.kind", entry.path);
    let problem = scope_entry_kind_problem(non_text_kind(entry.value).unwrap_or(&Value::Null));
    found_at(r, &path, "SCHEMA_VIOLATION", format!("{}: at '{path}', {problem}", resource_label(r)))
}
