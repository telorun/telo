//! Phase 3 — reference validation over one resource set. Mirrors
//! `../../nodejs/src/validate-references.ts`: every reference site and scope entry of every
//! declaration of the entry's own code, and beside them each step's `invoke:`, which Node judges as
//! a relation stage of its own; then Phase 3b, every `x-telo-schema-from` slot. The names two
//! declarations share are `duplicate_names`', placed where they are written; and the function index
//! Node builds on first use holds nothing here, so a site reads it directly.
//!
//! A place this analysis cannot judge is handed back with why ([`UnreadSite`]), and nothing is
//! reported of it.

use std::collections::HashSet;

use serde_json::Value;
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::analysis_families::in_family;
use crate::configured_named_shapes::TYPE_ROLE;
use crate::declaration_requests::{ListRequestOptions, ListRequests};
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::extends_resolution::role_of;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_declaration::is_kind_document;
use crate::manifest_visitor::{
    visit_manifest, ManifestVisitor, RefSiteEvent, ResourceEnterEvent, SchemaFromSiteEvent, ScopeBoundaryEvent, VisitOptions, VisitWorld,
};
use crate::module_alias_scope::{definition_in_scope, module_alias_scope};
use crate::named_shape_reader::NamedShapeReader;
use crate::reference_site_diagnostics::{
    reference_site_diagnostics, resource_label, scope_entry_diagnostic, scope_entry_kind_diagnostic, ReferenceSiteScope, SiteUnread, SiteVerdict,
};
use crate::resolve_schema_type_refs::canonical_field;
use crate::schema_from_diagnostics::{schema_from_declared_failures, schema_from_failure_diagnostic, schema_from_site_diagnostics, SchemaFromFindings};
use crate::schema_from_sites::{SchemaFromContext, SchemaFromFailure};
use crate::step_invoke_diagnostics::{step_invoke_findings, step_invoke_places, ReachedPlaces};
use crate::type_field_schema::{TypeFieldWorld, TypeFields};
use crate::types::{name_of, AnalysisDiagnostic};

/// A place no reference verdict is made of: the declaration holding it, its path there — none for
/// the declaration whole — and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnreadSite {
    pub resource: String,
    pub path: Option<String>,
    pub why: SiteUnread,
}

/// What the reference passes find, and every place they do not judge.
#[derive(Debug, Default)]
pub struct ReferenceFindings {
    pub diagnostics: Vec<AnalysisDiagnostic>,
    pub unread: Vec<UnreadSite>,
}

impl ReferenceFindings {
    /// Adds what another pass over the same set found.
    pub fn extend(&mut self, other: ReferenceFindings) {
        self.diagnostics.extend(other.diagnostics);
        self.unread.extend(other.unread);
    }

    /// Files the verdict on the place `path` of `resource`.
    pub(crate) fn record(&mut self, resource: &Value, path: &str, verdict: SiteVerdict) {
        match verdict {
            Ok(found) => self.diagnostics.extend(found),
            Err(why) => self.unread.push(UnreadSite { resource: resource_label(resource), path: Some(path.to_string()), why }),
        }
    }

    fn unread_whole(&mut self, resource: &Value, why: ReachUnread) {
        self.unread.push(UnreadSite { resource: resource_label(resource), path: None, why: SiteUnread::Reach(why) });
    }
}

fn module_of(manifest: &Value) -> Option<&str> {
    manifest.pointer("/metadata/module").and_then(Value::as_str)
}

struct SiteVisitor<'f, 's, 'a, 'd> {
    found: &'f mut ReferenceFindings,
    scope: &'s ReferenceSiteScope<'a, 'd>,
}

impl<'d> ManifestVisitor<'d> for SiteVisitor<'_, '_, '_, 'd> {
    fn on_scope(&mut self, event: &ScopeBoundaryEvent) {
        for entry in event.reference_entries {
            let verdict = self.scope.read_reference(event.source, &entry.keys, entry.value).map(|()| vec![scope_entry_diagnostic(event.source, entry)]);
            self.found.record(event.source, &entry.path, verdict);
        }
        self.found.diagnostics.extend(event.kind_entries.iter().map(|entry| scope_entry_kind_diagnostic(event.source, entry)));
    }

    fn on_ref(&mut self, event: &RefSiteEvent) {
        let Some(site) = event.site else { return };
        self.found.record(event.source, event.concrete_path, reference_site_diagnostics(event, site, self.scope));
    }

    fn on_unread(&mut self, source: &Value, why: ReachUnread) {
        self.found.unread_whole(source, why);
    }
}

struct SchemaFromVisitor<'f, 'c, 'a, 'w, 'd> {
    found: &'f mut ReferenceFindings,
    ctx: SchemaFromContext<'c, 'a, 'w, 'd>,
    /// Each failure reported, by the resource raising it.
    reported: HashSet<(String, SchemaFromFailure)>,
}

impl SchemaFromVisitor<'_, '_, '_, '_, '_> {
    fn report(&mut self, r: &Value, failure: SchemaFromFailure) {
        if self.reported.insert((resource_label(r), failure.clone())) {
            self.found.diagnostics.push(schema_from_failure_diagnostic(r, failure));
        }
    }
}

impl<'d> ManifestVisitor<'d> for SchemaFromVisitor<'_, '_, '_, '_, 'd> {
    fn on_resource_enter(&mut self, event: &ResourceEnterEvent<'_, 'd>) {
        let r = event.source;
        match schema_from_declared_failures(r, &self.ctx) {
            Err(SiteUnread::Reach(why)) => self.found.unread_whole(r, why),
            Err(why) => self.found.unread.push(UnreadSite { resource: resource_label(r), path: None, why }),
            Ok(failures) => failures.into_iter().for_each(|failure| self.report(r, failure)),
        }
    }

    fn on_schema_from(&mut self, event: &SchemaFromSiteEvent) {
        let verdict = match schema_from_site_diagnostics(event, &self.ctx) {
            Ok(SchemaFromFindings::Failure(failure)) => return self.report(event.source, failure),
            Ok(SchemaFromFindings::Mismatches(found)) => Ok(found),
            Err(why) => Err(why),
        };
        self.found.record(event.source, event.concrete_path, verdict);
    }
}

/// The reference verdicts over the declarations `scope` holds, their sites read through `reach` and the
/// schemas derived for their slots through `shapes`.
pub fn validate_references<'w, 'd>(
    scope: &ReferenceSiteScope<'_, 'd>,
    reach: &DefinitionReferenceReach<'w, 'd>,
    shapes: &NamedShapeReader<'w, 'w, 'd>,
) -> ReferenceFindings {
    let mut found = ReferenceFindings::default();
    let ReferenceSiteScope { registry, aliases, aliases_by_module, members, .. } = *scope;
    let visited = VisitWorld { defs: registry, aliases, aliases_by_module, reach, scopes: members };
    let declarations: Vec<&Value> =
        scope.set.declarations().into_iter().map(|declaration| declaration.manifest).filter(|r| !is_forwarded_declaration(r)).collect();
    visit_manifest(declarations.iter().copied(), &visited, &is_kind_document, VisitOptions::default(), &mut SiteVisitor { found: &mut found, scope });
    // Unlike the visit, which skips it, a declaration with an empty name has its steps judged, as in
    // Node; one with no name does not.
    for holder in declarations.iter().copied().filter(|r| !is_kind_document(r) && name_of(r).is_some()) {
        match step_invoke_places(holder, scope, reach) {
            // The visit recorded the declaration whole.
            Err(_) => {}
            Ok(places) => {
                let reached = ReachedPlaces::of(holder, reach);
                for at in places {
                    found.record(holder, &concrete_path_of(&at.keys), step_invoke_findings(holder, &at, scope, &reached));
                }
            }
        }
    }
    let requests = ListRequests::new(scope.set.declarations().into_iter().map(|declaration| declaration.manifest), members, ListRequestOptions::default());
    let own_scope = |m: &Value| module_alias_scope(module_of(m), aliases, aliases_by_module);
    let names_shape = |m: &Value, kind: &str| {
        role_of(definition_in_scope(registry, kind, module_of(m), aliases, aliases_by_module), registry).as_deref() == Some(TYPE_ROLE)
    };
    let world = TypeFieldWorld {
        canonical_field: &|m, field| canonical_field(m, field, own_scope(m), &|kind| names_shape(m, kind)),
        holds_unread: &|m, field| {
            let at = format!("/{field}");
            scope.unread_values_of(m).iter().any(|pointer| pointer.strip_prefix(&at).is_some_and(|beneath| beneath.is_empty() || beneath.starts_with('/')))
        },
        undrawn: &|name| scope.undrawn_anywhere(name).cloned(),
    };
    let types = TypeFields::new(&requests, world);
    let ctx = SchemaFromContext::new(scope, reach, shapes, &types);
    let mut visitor = SchemaFromVisitor { found: &mut found, ctx, reported: HashSet::new() };
    visit_manifest(declarations.iter().copied(), &visited, &is_kind_document, VisitOptions::default(), &mut visitor);
    found.diagnostics = in_family("references", found.diagnostics);
    found
}
