//! One CEL site judged. A PARTIAL twin of `../../nodejs/src/cel-judge.ts`: what is refused before any
//! expression is typed, `CEL_IN_NON_EVAL_FIELD` — a tag holding CEL in a field nothing evaluates, which
//! reads it as a literal, and one in a delegated field that is not one expression. The typing of what a
//! site reads, and every other refusal, are owed to slices 47 and 48.
//!
//! Silent, each with what lifts it:
//! - a resource whose kind, or one it extends, has a template body or a `base:`, whose expressions are
//!   judged where they are forwarded to, and a kind document: slice 59;
//! - an inline declaration a holder evaluates in its own context (`xTeloInvocationContext`), and a place
//!   beneath a declaration left inline: 47;
//! - a kind whose eval sites are not read, for that reason's owner (`kind_eval_sites`);
//! - an entry module writing a choice or a repeat: 3e-19.

use std::collections::HashSet;

use serde_json::Value;
use telo_templating::builtins::cel_expressions_of;
use telo_templating::{tagged_sentinel_parts, CEL_ENGINE, INTERPOLATE_ENGINE};
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::assemble_analyzed_set::AnalyzedDeclaration;
use crate::definition_registry::DefinitionRegistry;
use crate::entry_ownership::is_entry_owned;
use crate::eval_mode::CelEvalMode;
use crate::eval_paths::{cel_eval_mode_at, step_body_at};
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_declaration::Definition;
use crate::kind_eval_sites::KindEvalSites;
use crate::module_alias_scope::definition_in_scope;
use crate::quoted_place::with_quoted_path;
use crate::reference_site_diagnostics::{error_at, resource_label, ReferenceSiteScope};
use crate::scope_members::own_tagged_values;
use crate::system_kinds::{is_kind_document_or_import, is_module_document};
use crate::template_body::TEMPLATE_BODY_FIELDS;
use crate::types::{kind_of, AnalysisDiagnostic};
use crate::value_schema_walk::PathSegment;

pub const CEL_IN_NON_EVAL_FIELD: &str = "CEL_IN_NON_EVAL_FIELD";

/// Every tag holding CEL that the analyzed set's own declarations write where nothing evaluates it.
pub fn non_eval_field_findings(scope: &ReferenceSiteScope, sites: &KindEvalSites, root_modules: &HashSet<String>) -> Vec<AnalysisDiagnostic> {
    let declarations = scope.set.declarations();
    declarations.iter().flat_map(|declaration| declaration_findings(declaration, scope, sites, root_modules)).collect()
}

fn declaration_findings(
    declaration: &AnalyzedDeclaration,
    scope: &ReferenceSiteScope,
    sites: &KindEvalSites,
    root_modules: &HashSet<String>,
) -> Vec<AnalysisDiagnostic> {
    let AnalyzedDeclaration { manifest: m, module, .. } = *declaration;
    let Some(kind) = kind_of(m) else { return Vec::new() };
    let own = is_entry_owned(module, root_modules) && !is_forwarded_declaration(m);
    if !own || is_kind_document_or_import(m) || m.pointer("/metadata/xTeloInvocationContext").is_some() {
        return Vec::new();
    }
    let Some(definition) = definition_in_scope(scope.registry, kind, module, scope.aliases, scope.aliases_by_module) else { return Vec::new() };
    if hands_values_on(definition, scope.registry) {
        return Vec::new();
    }
    // A module document's fields are judged beside the resources': its built-in schema annotates those
    // evaluated.
    let governed = if is_module_document(kind) { sites.of(definition).map(Some) } else { sites.governed(definition) };
    let Ok(Some(governed)) = governed else { return Vec::new() };
    let own_kind = definition.module().is_some_and(|module| root_modules.contains(module));
    let mut out = Vec::new();
    // What a scope member writes is its own.
    for (keys, value) in own_tagged_values(m, scope.members, &|_| true) {
        let holding = tagged_sentinel_parts(value).filter(|(engine, source)| !cel_expressions_of(engine, source).is_empty());
        let Some((engine, _)) = holding else { continue };
        // A module document's `imports:` is the expression its desugared import carries.
        if (is_module_document(kind) && matches!(keys.first(), Some(PathSegment::Key(key)) if key == "imports")) || crosses_declaration(m, &keys) {
            continue;
        }
        let path = concrete_path_of(&keys);
        let problem = match cel_eval_mode_at(&governed.sites, &path) {
            Some(CelEvalMode::Delegated) if engine != CEL_ENGINE && engine != INTERPOLATE_ENGINE => {
                format!("'!{engine}' at '{path}' is never evaluated — the field is delegated, and whoever evaluates it evaluates one expression. Write '!cel' or '!interpolate'.")
            }
            Some(_) => continue,
            None if own_kind && step_body_at(&governed.sites, &path).is_none() => {
                format!("CEL at '{path}' is never evaluated — the field has no x-telo-eval / x-telo-context annotation, so its value is read as a literal. Annotate the field as a CEL slot or remove the !{engine} tag.")
            }
            None => format!("CEL at '{path}' is never evaluated — the field is read as written. Write a literal in place of the !{engine} tag."),
        };
        let message = format!("{}: {problem}", resource_label(m));
        out.push(with_quoted_path(error_at(m, &path, CEL_IN_NON_EVAL_FIELD, message), &path));
    }
    out
}

/// Whether `definition`'s kind, or one it extends, hands the values of a resource on to others: a
/// template body's entries, or the kind a `base:` maps them onto.
pub(crate) fn hands_values_on(definition: &Definition, registry: &DefinitionRegistry) -> bool {
    let mut seen = HashSet::new();
    let mut at = Some(definition);
    while let Some(definition) = at.filter(|definition| seen.insert(definition.key())) {
        let writes = |field: &str| definition.document().get(field).is_some_and(|value| !value.is_null());
        if writes("base") || TEMPLATE_BODY_FIELDS.iter().any(|field| writes(field)) {
            return true;
        }
        at = definition.extends().and_then(|parent| registry.resolve(parent));
    }
    false
}

/// Whether the place at `keys` lies beneath a declaration written inline in `root`.
fn crosses_declaration(root: &Value, keys: &[PathSegment]) -> bool {
    let mut at = root;
    for key in &keys[..keys.len().saturating_sub(1)] {
        let held = match key {
            PathSegment::Key(key) => at.get(key),
            PathSegment::Index(index) => at.get(*index),
        };
        let Some(held) = held else { return false };
        if held.get("kind").is_some_and(Value::is_string) {
            return true;
        }
        at = held;
    }
    false
}
