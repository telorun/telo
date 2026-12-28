//! `SCOPED_NAME_OUT_OF_REACH` — a declaration written inside a scope's region but created outside
//! the scope, naming one of the scope's resources. Mirrors
//! `../../nodejs/src/validate-scope-reach.ts`: reported at the reference, in each spelling one
//! takes — a `!ref` left as written, anywhere; a resolved reference, only at a reference site of
//! the kind or at a step's dispatch slot, since elsewhere an object with those keys is data. A
//! scope created around the place that declares the name again shadows it.
//!
//! A declaration whose reach is not read is handed back whole ([`SiteUnread::Reach`]).

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::ref_sentinel_source;
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::analysis_families::in_family;
use crate::declaration_requests::{DeclarationRequests, ListRequestOptions, ListRequests};
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::entry_ownership::is_entry_owned;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_spelling::printed_kind_in;
use crate::module_alias_scope::definition_in_scope;
use crate::reference_site_diagnostics::{error_at, resource_label, ReferenceSiteScope, SiteUnread};
use crate::resolved_reference::{is_resolved_reference, REFERENCE_BINDING_MEMBER};
use crate::scope_declarations::{declared_scopes, keys_under, out_of_reach_sentence};
use crate::scope_members::{own_tagged_values, OutsideScopes};
use crate::scoped_name_resolver::{address_of, scope_site_at};
use crate::step_bodies::{for_each_step, step_bodies_of};
use crate::system_kinds::{is_kind_document_or_import, is_module_document};
use crate::types::{kind_of, name_of, AnalysisDiagnostic};
use crate::validate_references::{ReferenceFindings, UnreadSite};
use crate::value_schema_walk::PathSegment;

fn module_of(manifest: &Value) -> Option<&str> {
    manifest.pointer("/metadata/module").and_then(Value::as_str).filter(|module| !module.is_empty())
}

/// Whether the places of `declaration` are judged: an instance of the entry's own modules.
fn judged(declaration: &Value, root_modules: &HashSet<String>) -> bool {
    let instance = kind_of(declaration).is_some_and(|kind| !is_module_document(kind)) && !is_kind_document_or_import(declaration);
    instance && !is_forwarded_declaration(declaration) && name_of(declaration).is_some() && is_entry_owned(module_of(declaration), root_modules)
}

/// The local name a `!ref` text names, or none for a cross-module one.
fn local_name(source: &str) -> Option<&str> {
    match source.split_once('.') {
        None => Some(source),
        Some((alias, name)) => (alias == "Self").then_some(name),
    }
}

/// The local name a resolved reference names; none for one bound to the declaration it names.
fn resolved_local_name(value: &Value) -> Option<&str> {
    let bound = value.get(REFERENCE_BINDING_MEMBER).is_some_and(|bound| !bound.is_null());
    if !is_resolved_reference(value) || bound || value.get("alias").is_some_and(|alias| alias != "Self") {
        return None;
    }
    value.get("name").and_then(Value::as_str)
}

/// The names `declaration`, created outside of `scopes_around`, reads out of its reach, at every place
/// it writes one.
fn declaration_findings(
    declaration: &Value,
    scopes_around: &OutsideScopes,
    requests: &dyn DeclarationRequests,
    scope: &ReferenceSiteScope,
    reach: &DefinitionReferenceReach,
) -> Result<Vec<AnalysisDiagnostic>, ReachUnread> {
    let module = module_of(declaration);
    let sites = reach.reference_sites(declaration, module)?;
    let scopes = declared_scopes(&sites);
    let mut written: IndexMap<Vec<PathSegment>, &str> = IndexMap::new();
    let mut add = |keys: Vec<PathSegment>, name: Option<_>| {
        if let Some(name) = name {
            written.entry(keys).or_insert(name);
        }
    };
    // A scope member's are its own.
    for (keys, value) in own_tagged_values(declaration, scope.members, &|value| ref_sentinel_source(value).is_some()) {
        if !matches!(keys.first(), Some(PathSegment::Key(key)) if key == "metadata") {
            add(keys, ref_sentinel_source(value).and_then(local_name));
        }
    }
    for site in sites.iter().filter(|site| !site.kinds.is_empty() && !scopes.iter().any(|scope| keys_under(&site.keys, &scope.keys))) {
        add(site.keys.clone(), resolved_local_name(&site.data));
    }
    let definition = kind_of(declaration).and_then(|kind| definition_in_scope(scope.registry, kind, module, scope.aliases, scope.aliases_by_module));
    if let Some(schema) = definition.map(|definition| reach.effective_schema(definition)).transpose()?.flatten() {
        for body in step_bodies_of(declaration, &schema) {
            for_each_step(&body, &schema, &mut |step, path| {
                let invoke = PathSegment::Key(body.invoke_field.clone());
                add(path.iter().cloned().chain([invoke]).collect(), step.get(&body.invoke_field).and_then(resolved_local_name));
            });
        }
    }
    let names = scopes_around.declaring(written.values().copied());
    let Some(address) = address_of(declaration, scope.members) else { return Ok(Vec::new()) };
    let shadowed = |keys: &[PathSegment], name: &str| requests.names().scope_member(name, scope_site_at(&address, &scopes, keys).as_ref()).is_some();
    let declared = written.into_iter().filter_map(|(keys, name)| Some((keys, name, *names.get(name)?)));
    let found = declared.filter(|(keys, name, _)| !shadowed(keys, name)).map(|(keys, name, outside)| {
        let owner = |key: &str| outside.get(key).and_then(Value::as_str).unwrap_or_default();
        let owner_label = format!("{}/{}", printed_kind_in(owner("ownerKind"), module), owner("ownerName"));
        let message = format!("{owner_label}: {}", out_of_reach_sentence(name, outside, module));
        error_at(declaration, &concrete_path_of(&keys), "SCOPED_NAME_OUT_OF_REACH", message)
    });
    Ok(found.collect())
}

/// Every name an instance of the entry's own modules reads out of its reach.
pub fn validate_scope_reach(scope: &ReferenceSiteScope, reach: &DefinitionReferenceReach, root_modules: &HashSet<String>) -> ReferenceFindings {
    let declarations: Vec<&Value> = scope.set.declarations().into_iter().map(|declaration| declaration.manifest).collect();
    let requests = ListRequests::new(declarations.iter().copied(), scope.members, ListRequestOptions::default());
    let mut found = ReferenceFindings::default();
    for declaration in declarations.into_iter().filter(|declaration| judged(declaration, root_modules)) {
        let scopes_around = scope.members.outside_scopes_around(declaration);
        if scopes_around.is_empty() {
            continue;
        }
        match declaration_findings(declaration, &scopes_around, &requests, scope, reach) {
            Ok(diagnostics) => found.diagnostics.extend(diagnostics),
            Err(why) => found.unread.push(UnreadSite { resource: resource_label(declaration), path: None, why: SiteUnread::Reach(why) }),
        }
    }
    found.diagnostics = in_family("scopedNameReach", found.diagnostics);
    found
}
