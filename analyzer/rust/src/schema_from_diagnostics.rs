//! What an `x-telo-schema-from` slot reports: the failures a resource's kind alone decides, and at
//! each site the failures a sibling decides and the mismatches between the value and the schema
//! derived for it. Mirrors `../../nodejs/src/schema-from-diagnostics.ts`.
//!
//! An issue at a host-path slot is reported here as any other is, where the own-schema group leaves it
//! to its reader. A `!ref` left unread beneath the value excuses what is found at it.

use std::collections::HashSet;

use serde_json::Value;
use telorun_sdk_core::manifest_path::join_concrete_path;

use crate::definition_schema_store::{StoreValidation, ValueDefaults};
use crate::manifest_schemas::expanded_document;
use crate::manifest_visitor::SchemaFromSiteEvent;
use crate::own_checks::own_check_world::{KindSchema, OwnSchemaUnread};
use crate::own_checks::own_schema_checks::unread_stand_ins;
use crate::plain_literal_decoding::substitute_decoded_cel_fields;
use crate::quoted_place::with_quoted_path;
use crate::reference_site_diagnostics::{found_at, resource_label, SiteUnread};
use crate::schema_error_report::value_type_refusal_code;
use crate::schema_from_sites::{
    schema_from_is_kind_decidable, schema_from_sites, SchemaFromContext, SchemaFromFailure, SchemaFromForm, SchemaFromRead, SchemaFromSite, SchemaFromSlotSite,
};
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::scope_declarations::key_text;
use crate::types::AnalysisDiagnostic;

/// The code of a mismatch the value's own type does not refuse under a code of its own.
const DEPENDENT_SCHEMA_MISMATCH: &str = "DEPENDENT_SCHEMA_MISMATCH";

/// A failure an `x-telo-schema-from` slot of `r` raises, as reported.
pub fn schema_from_failure_diagnostic(r: &Value, failure: SchemaFromFailure) -> AnalysisDiagnostic {
    found_at(r, &failure.path, failure.code, failure.message)
}

/// The failures `r`'s kind alone decides at its `x-telo-schema-from` slots — a malformed expression,
/// an alias-qualified anchor naming nothing — each once, at the declared pattern, whatever `r` wrote.
pub fn schema_from_declared_failures(r: &Value, ctx: &SchemaFromContext) -> Result<Vec<SchemaFromFailure>, SiteUnread> {
    let module = r.pointer("/metadata/module").and_then(Value::as_str);
    let Some(declared) = ctx.reach.declared_reach_of(r, module).map_err(SiteUnread::Reach)? else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for stop in declared.stops.iter().filter(|stop| !stop.via_anchor) {
        for schema_from in stop.schema_from.iter().map(|written| written.as_str().unwrap_or_default()).filter(|written| schema_from_is_kind_decidable(written)) {
            let slot = SchemaFromSlotSite { field_path: &stop.path, path: &stop.path, keys: &[], value: None, holder: None };
            if let SchemaFromRead::Failure(failure) = schema_from_sites(r, &slot, schema_from, ctx)? {
                if seen.insert((failure.code, failure.message.clone())) {
                    out.push(failure);
                }
            }
        }
    }
    Ok(out)
}

/// What one site finds: the failure its sibling's value decides, or each mismatch between the value and
/// the schema derived for it.
pub enum SchemaFromFindings {
    Failure(SchemaFromFailure),
    Mismatches(Vec<AnalysisDiagnostic>),
}

/// What one concrete `x-telo-schema-from` site finds. A failure the kind decides is
/// [`schema_from_declared_failures`]'.
pub fn schema_from_site_diagnostics(event: &SchemaFromSiteEvent, ctx: &SchemaFromContext) -> Result<SchemaFromFindings, SiteUnread> {
    let r = event.source;
    let slot = SchemaFromSlotSite { field_path: event.field_path, path: event.concrete_path, keys: event.keys, value: Some(event.value), holder: event.holder };
    Ok(match schema_from_sites(r, &slot, event.schema_from, ctx)? {
        SchemaFromRead::Failure(failure) if !schema_from_is_kind_decidable(event.schema_from) => SchemaFromFindings::Failure(failure),
        SchemaFromRead::Nothing | SchemaFromRead::Failure(_) => SchemaFromFindings::Mismatches(Vec::new()),
        SchemaFromRead::Site(site) => SchemaFromFindings::Mismatches(mismatches(event, &site, ctx)?),
    })
}

fn mismatches(event: &SchemaFromSiteEvent, site: &SchemaFromSite, ctx: &SchemaFromContext) -> Result<Vec<AnalysisDiagnostic>, SiteUnread> {
    let (r, path) = (event.source, event.concrete_path);
    let kind = match &*site.schema {
        KindSchema::Read(kind) => kind,
        KindSchema::Unvalidated => return Ok(Vec::new()),
        KindSchema::Unread(why) => return Err(SiteUnread::DerivedSchema(why.clone())),
    };
    let external = |id: &str| kind.document(id);
    let (value, mut stand_ins) = substitute_decoded_cel_fields(&expanded_document(event.value), &kind.schema, None, Some(&external));
    stand_ins.extend(unread_stand_ins(&unread_beneath(event, ctx)));
    let validation = ctx.scope.registry.validate_resource_config(&value, kind.compiled(), stand_ins, &Vec::new, ValueDefaults::None);
    let issues = match validation {
        StoreValidation::Finished(issues) => issues,
        StoreValidation::NotRead(why) => return Err(SiteUnread::DerivedSchema(OwnSchemaUnread::Kind(why))),
        StoreValidation::Unfinished(error) => {
            let message = schema_nesting_exceeded_message(&resource_label(r), &format!("'{path}'"), ValidationUnfinished::of(&error));
            return Ok(vec![found_at(r, path, SCHEMA_NESTING_EXCEEDED, message)]);
        }
    };
    let against = match site.form {
        SchemaFromForm::Instance => site.source.clone(),
        SchemaFromForm::Anchored | SchemaFromForm::Kind => format!("schema from '{}'", site.source),
    };
    let found = issues.iter().map(|issue| {
        let code = value_type_refusal_code(issue);
        let message = format!("{}: '{path}' does not match {against}: {}", resource_label(r), issue.message);
        let mut found = found_at(r, path, code.as_deref().unwrap_or(DEPENDENT_SCHEMA_MISMATCH), message);
        // Anchored at the offending node inside the value, so a list's issues stand at its entries.
        if site.form == SchemaFromForm::Anchored {
            found.data.as_mut().expect("a finding's data").path = Some(join_concrete_path(path, &issue.path));
            found = with_quoted_path(found, path);
        }
        found
    });
    Ok(found.collect())
}

/// The JSON Pointer, from the value of the site, of each value beneath it no verdict is made on.
fn unread_beneath(event: &SchemaFromSiteEvent, ctx: &SchemaFromContext) -> Vec<String> {
    let at: String = event.keys.iter().map(|key| format!("/{}", key_text(key).replace('~', "~0").replace('/', "~1"))).collect();
    let unread = ctx.scope.unread_values_of(event.source);
    unread
        .iter()
        .filter_map(|pointer| match pointer.strip_prefix(&at) {
            Some(beneath) if beneath.is_empty() || beneath.starts_with('/') => Some(beneath.to_string()),
            _ => at.starts_with(&format!("{pointer}/")).then(String::new),
        })
        .collect()
}
