//! The resolution seam: how a builder that reads ANOTHER declaration through a name learns what
//! the name resolves to — one outcome per request, never a list of declarations to search.
//! Mirrors `../../nodejs/src/reference-resolution.ts`.
//!
//! An outcome holds a snapshot of the declaration ([`Declaration`]), taken when the population was
//! built: the readers of an outcome read its kind and its stamps, which `!ref` resolution never
//! rewrites. Node hands the live object.

use std::rc::Rc;

use serde_json::Value;

use crate::choice_expansion::is_stand_in_declaration;
use crate::definition_registration::truthy;
use crate::forwarded_declaration::{is_forwarded_declaration, is_forwarded_export};
use crate::scope_address::{scope_address, ScopeAddress, ScopeSite};
use crate::scope_members::DeclarationScopes;
use crate::scoped_name_resolver::{reference_lookup, ManifestReading, ReferenceLookup, ReferenceName, ScopedNameResolver, ScopedResolution};
use crate::system_kinds::is_kind_document_or_import;

/// A declaration an outcome names, as its population holds it.
pub type Declaration = Rc<Value>;

/// What resolving one name yields.
#[derive(Debug, Clone)]
pub enum ResolutionOutcome {
    Resolved { declaration: Declaration, address: ScopeAddress },
    /// A choice nothing decides: its name, with no kind.
    StandIn { declaration: Declaration, address: ScopeAddress },
    Unresolved,
}

/// The outcome a scoped lookup's answer is.
pub fn outcome_of(found: Option<ScopedResolution<Declaration>>) -> ResolutionOutcome {
    match found {
        None => ResolutionOutcome::Unresolved,
        Some(ScopedResolution { declaration, address }) if is_stand_in_declaration(&declaration) => {
            ResolutionOutcome::StandIn { declaration, address }
        }
        Some(ScopedResolution { declaration, address }) => ResolutionOutcome::Resolved { declaration, address },
    }
}

/// The declaration an outcome names, stand-ins included.
pub fn declaration_of(outcome: &ResolutionOutcome) -> Option<&Declaration> {
    match outcome {
        ResolutionOutcome::Resolved { declaration, .. } | ResolutionOutcome::StandIn { declaration, .. } => Some(declaration),
        ResolutionOutcome::Unresolved => None,
    }
}

/// Name resolution over one population of declarations: the scoped rule — scope first, innermost
/// out, then the module — answered one outcome at a time.
pub trait NameResolution {
    /// What `name`, read in `from_module` inside `within`, resolves to.
    fn locate(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&Value) -> bool>) -> ResolutionOutcome;
    /// The module-level declaration of `name` by `module` itself — of the instance at
    /// `import_path` when the module is imported as several.
    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> ResolutionOutcome;
    /// Record the members a scope a walked declaration holds declares.
    fn declare_scope(&mut self, site: &ScopeSite, members: Vec<Declaration>);
}

/// The three populations `!ref` resolution reads: the analysed modules' own declarations (a bare
/// or `Self` name), the instances imported libraries export (`<Alias>.<name>`), and every
/// declaration by the module that declared it (a shape named in a dependency's contract).
pub struct RefResolution<'r> {
    pub local: Box<dyn NameResolution + 'r>,
    pub exported: Box<dyn NameResolution + 'r>,
    pub declared: Box<dyn NameResolution + 'r>,
}

/// A [`NameResolution`] answered by a resolver over a list.
pub struct ListNameResolution<'s> {
    resolver: ScopedNameResolver<Declaration, ManifestReading<'s>>,
}

/// A [`NameResolution`] over `resolver`.
pub fn resolution_over(resolver: ScopedNameResolver<Declaration, ManifestReading<'_>>) -> ListNameResolution<'_> {
    ListNameResolution { resolver }
}

impl NameResolution for ListNameResolution<'_> {
    fn locate(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&Value) -> bool>) -> ResolutionOutcome {
        let accept = accept.map(|accept| move |declaration: &Declaration| accept(declaration));
        let accept = accept.as_ref().map(|accept| accept as &dyn Fn(&Declaration) -> bool);
        outcome_of(self.resolver.locate(name, from_module, within, accept))
    }

    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> ResolutionOutcome {
        match self.resolver.in_module(name, module, import_path) {
            None => ResolutionOutcome::Unresolved,
            Some(declaration) => outcome_of(Some(ScopedResolution { declaration, address: scope_address(module, name) })),
        }
    }

    fn declare_scope(&mut self, site: &ScopeSite, members: Vec<Declaration>) {
        self.resolver.declare_scope(site, members);
    }
}

/// Every named declaration of `manifests` as one population, its scope members read through
/// `scopes`.
pub fn names_resolution(manifests: impl IntoIterator<Item = Declaration>, scopes: &dyn DeclarationScopes) -> ListNameResolution<'_> {
    resolution_over(ScopedNameResolver::new(manifests, ManifestReading::new(scopes), None))
}

fn named(manifest: &Value) -> bool {
    truthy(manifest.get("metadata").and_then(|metadata| metadata.get("name")))
}

/// The full-list resolution `!ref` resolution reads: `resources` resolve a bare name (a
/// dependency's forwarded code excluded), their forwarded exports and `cross_module_targets`' an
/// aliased one, and every one of `resources` a shape a dependency's contract names.
pub fn list_resolution<'s>(resources: &[Value], cross_module_targets: &[Value], scopes: &'s dyn DeclarationScopes) -> RefResolution<'s> {
    let mut local: Vec<Declaration> = Vec::new();
    let mut exported: Vec<Declaration> = Vec::new();
    let mut declared: Vec<Declaration> = Vec::new();
    for resource in resources {
        if !named(resource) || is_kind_document_or_import(resource) {
            continue;
        }
        let snapshot = Rc::new(resource.clone());
        if !is_forwarded_declaration(resource) {
            local.push(Rc::clone(&snapshot));
        } else if is_forwarded_export(resource) {
            exported.push(Rc::clone(&snapshot));
        }
        declared.push(snapshot);
    }
    for resource in cross_module_targets {
        if named(resource) && !is_kind_document_or_import(resource) && is_forwarded_export(resource) {
            exported.push(Rc::new(resource.clone()));
        }
    }
    RefResolution {
        local: Box::new(names_resolution(local, scopes)),
        exported: Box::new(names_resolution(exported, scopes)),
        declared: Box::new(names_resolution(declared, scopes)),
    }
}

/// What a reference written in `from_module` (inside `within`) names — the seam's lookup over a
/// [`NameResolution`]: a bound reference where its binding locates it, a bare name or one through
/// `Self` the scoped read, one through an import alias the module-level declaration of the module
/// that alias reaches, of the instance `writer`'s import reaches. A bound reference is answered by
/// `bound_in` — `resolution` unless the reader splits its populations.
pub fn resolve_reference_outcome(
    resolution: &dyn NameResolution,
    reference: &ReferenceName,
    from_module: Option<&str>,
    module_for_alias: &dyn Fn(&str) -> Option<String>,
    within: Option<&ScopeSite>,
    writer: Option<&Value>,
    bound_in: Option<&dyn NameResolution>,
) -> ResolutionOutcome {
    let Some(lookup) = reference_lookup(reference, from_module, module_for_alias, within, writer) else {
        return ResolutionOutcome::Unresolved;
    };
    let bound_in = bound_in.unwrap_or(resolution);
    match lookup {
        ReferenceLookup::Scoped { name, from_module, within } => resolution.locate(name, from_module, within, None),
        ReferenceLookup::Imported { name, module, import_path } => resolution.in_module(name, Some(&module), Some(&import_path)),
        ReferenceLookup::Bound { name, module, import_path, within } => match within {
            Some(_) => bound_in.locate(name, module, within, None),
            None => bound_in.in_module(name, module, import_path),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope_members::NO_SCOPE_MEMBERS;
    use serde_json::json;

    fn kind_of(outcome: &ResolutionOutcome) -> Option<&str> {
        declaration_of(outcome).and_then(|declaration| declaration["kind"].as_str())
    }

    #[test]
    fn splits_a_list_into_the_own_the_exported_and_the_declared_populations() {
        let resources = [
            json!({ "kind": "App.Store", "metadata": { "name": "db", "module": "App" } }),
            json!({ "kind": "Self.Writer", "metadata": { "name": "out", "module": "Lib", "forwardedExport": true } }),
            json!({ "kind": "Lib.Helper", "metadata": { "name": "helper", "module": "Lib", "forwardedInternal": true } }),
            json!({ "kind": "Telo.Definition", "metadata": { "name": "Store", "module": "App" } }),
            json!({ "kind": "Telo.Import", "metadata": { "name": "Lib", "module": "App" } }),
        ];
        let cross = [json!({ "kind": "Self.Reader", "metadata": { "name": "in", "module": "Other", "forwardedExport": true } })];
        let resolution = list_resolution(&resources, &cross, &NO_SCOPE_MEMBERS);
        assert_eq!(kind_of(&resolution.local.locate("db", Some("App"), None, None)), Some("App.Store"));
        assert!(matches!(resolution.local.locate("out", Some("App"), None, None), ResolutionOutcome::Unresolved));
        assert!(matches!(resolution.local.locate("Store", Some("App"), None, None), ResolutionOutcome::Unresolved));
        assert_eq!(kind_of(&resolution.exported.in_module("out", Some("Lib"), None)), Some("Self.Writer"));
        assert_eq!(kind_of(&resolution.exported.in_module("in", Some("Other"), None)), Some("Self.Reader"));
        assert!(matches!(resolution.exported.in_module("helper", Some("Lib"), None), ResolutionOutcome::Unresolved));
        assert_eq!(kind_of(&resolution.declared.in_module("helper", Some("Lib"), None)), Some("Lib.Helper"));
    }

    #[test]
    fn answers_a_stand_in_apart_from_a_resolved_declaration() {
        let resources = [json!({ "metadata": { "name": "choice", "xTeloStandIn": true } })];
        let resolution = list_resolution(&resources, &[], &NO_SCOPE_MEMBERS);
        assert!(matches!(resolution.local.locate("choice", None, None, None), ResolutionOutcome::StandIn { .. }));
    }

    #[test]
    fn resolves_a_reference_through_its_alias_in_the_writer_s_instance() {
        let resources = [
            json!({ "kind": "Lib.Store", "metadata": { "name": "db", "module": "lib", "importPath": ["A"], "forwardedExport": true } }),
            json!({ "kind": "Lib.Store", "metadata": { "name": "db", "module": "lib", "importPath": ["B"], "forwardedExport": true } }),
        ];
        let resolution = list_resolution(&resources, &[], &NO_SCOPE_MEMBERS);
        let module_for = |alias: &str| (alias == "B").then(|| "lib".to_string());
        let reference = ReferenceName { name: "db", alias: Some("B"), bound: None };
        let outcome = resolve_reference_outcome(&*resolution.exported, &reference, Some("app"), &module_for, None, None, None);
        let found = declaration_of(&outcome).expect("resolved");
        assert_eq!(found["metadata"]["importPath"], json!(["B"]));
        let missing = ReferenceName { name: "db", alias: Some("C"), bound: None };
        let outcome = resolve_reference_outcome(&*resolution.exported, &missing, Some("app"), &module_for, None, None, None);
        assert!(matches!(outcome, ResolutionOutcome::Unresolved));
    }
}
