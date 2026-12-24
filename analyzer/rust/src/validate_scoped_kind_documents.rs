//! A `Telo.Definition` / `Telo.Abstract` declared as a member of a `with:` scope, judged as the
//! kernel judges it when the scope opens and creates it. Mirrors
//! `../../nodejs/src/validate-scoped-kind-documents.ts`: its `extends:` against the roster
//! (`EXTENDS_NOT_DECLARABLE`, `KIND_ROLE_MISSING`, a built-in name that names no built-in kind as
//! `EXTENDS_UNKNOWN_TARGET`), the document against its built-in entry's schema (`SCHEMA_VIOLATION`)
//! and its schemas for an in-place cycle (`SCHEMA_IN_PLACE_CYCLE`).
//!
//! Two stages: the entry's own scope members, each reported at itself (which the analysis moves to
//! its place inside the declaring resource), and each imported library's, over its full documents,
//! each refusal reported at the entry's `imports:` entry through which the library is first
//! reached. A library's member writing a choice or a repeat anywhere, a scope of its own included,
//! is read once per configuration of its importer (3e-19), so it is not judged.

use std::collections::HashSet;

use serde_json::Value;
use telorun_sdk_core::join_concrete_path;

use crate::builtins::builtin_entries;
use crate::definition_reference_reach::DefinitionReferenceReach;
use crate::definition_schema_store::StoreValidation;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::kind_declaration::is_kind_document;
use crate::module_documents::LoadedLibrary;
use crate::named_shape_reading::holds_expansion;
use crate::quoted_place::{quoting_issue, QuotedPlace};
use crate::reaching_import::{import_anchored_diagnostic, ImportReach};
use crate::role_roster::{declarable_roles, extends_not_declarable_problem, kind_role_missing_message};
use crate::schema_error_report::SchemaIssue;
use crate::schema_in_place_cycle::{in_place_cycle_message, SCHEMA_IN_PLACE_CYCLE};
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::scope_declarations::{declared_scopes, is_scope_member};
use crate::types::{AnalysisDiagnostic, DiagnosticData, DiagnosticResource, WrittenAt};
use crate::validated_schemas::{definition_schema_documents, local_in_place_cycles};

/// The two kind documents whose own grammar the roster and the entry schema judge.
pub type KindDocumentKind = &'static str;

/// A kind document's findings against the schema of its built-in entry.
pub type ValidateScopedKind<'a> = dyn Fn(&Value, KindDocumentKind) -> StoreValidation<Vec<SchemaIssue>> + 'a;

fn kind_of_document(m: &Value) -> Option<KindDocumentKind> {
    match m.get("kind").and_then(Value::as_str) {
        Some("Telo.Definition") => Some("Telo.Definition"),
        Some("Telo.Abstract") => Some("Telo.Abstract"),
        _ => None,
    }
}

/// One refusal: its code, its message, the member path it was found at and the places it quotes.
type Report<'r> = dyn FnMut(&'static str, String, String, Option<Vec<QuotedPlace>>) + 'r;

/// Every built-in kind name, `Telo.`-qualified.
fn builtin_kind_names() -> &'static HashSet<String> {
    static NAMES: std::sync::OnceLock<HashSet<String>> = std::sync::OnceLock::new();
    NAMES.get_or_init(|| builtin_entries().iter().map(|entry| entry.name.clone()).collect())
}

fn judge(member: &Value, kind: KindDocumentKind, validate: &ValidateScopedKind, report: &mut Report) {
    let name = member.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str).unwrap_or_default();
    let label = format!("{kind} '{name}'");
    let parent = member.get("extends");
    if let Some(role) = extends_not_declarable_problem(parent) {
        report(role.code, format!("{label}: {}", role.message), "extends".to_string(), None);
    } else if parent.is_none() {
        report("KIND_ROLE_MISSING", format!("{label}: {}", kind_role_missing_message(None)), String::new(), None);
    } else if let Some(parent) = parent.and_then(Value::as_str).filter(|parent| parent.starts_with("Telo.") && !builtin_kind_names().contains(*parent)) {
        report(
            "EXTENDS_UNKNOWN_TARGET",
            format!("{label}: 'extends' target '{parent}' is not a built-in kind. Extend one of: {}.", declarable_roles().join(", ")),
            "extends".to_string(),
            None,
        );
    }
    match validate(member, kind) {
        StoreValidation::Unfinished(error) => {
            let message = schema_nesting_exceeded_message(&format!("{kind}/{name}"), "the document", ValidationUnfinished::of(&error));
            report(SCHEMA_NESTING_EXCEEDED, message, String::new(), None);
            return;
        }
        // A kind the schema of which is not read here is silent.
        StoreValidation::NotRead(_) => return,
        StoreValidation::Finished(issues) => {
            for issue in &issues {
                let (message, quoted) = quoting_issue(&format!("{kind}/{name}: "), issue, &issue.path, "", 0);
                report("SCHEMA_VIOLATION", message, issue.path.clone(), quoted);
            }
        }
    }
    // Nothing references a scope member's own schema, so only its own local references can close a
    // cycle through it.
    for cycle in local_in_place_cycles(&definition_schema_documents(member)) {
        let message = in_place_cycle_message(&format!("{kind} '{name}'"), &cycle.cycle, &|document| document.to_string());
        report(SCHEMA_IN_PLACE_CYCLE, message, cycle.path, None);
    }
}

/// The entry's own scope members that are kind documents, each reported at itself. `members` are
/// the declarations the analysis recorded as scope members and holds apart.
pub fn validate_scoped_kind_members(members: &[&Value], root_modules: &HashSet<String>, validate: &ValidateScopedKind) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for declaration in members {
        let Some(kind) = kind_of_document(declaration) else { continue };
        if is_forwarded_declaration(declaration) {
            continue;
        }
        let metadata = declaration.get("metadata");
        if metadata.and_then(|metadata| metadata.get("module")).and_then(Value::as_str).is_some_and(|module| !root_modules.contains(module)) {
            continue;
        }
        let resource = DiagnosticResource { kind: kind.to_string(), name: metadata.and_then(|metadata| metadata.get("name")).and_then(Value::as_str).unwrap_or_default().to_string() };
        let file_path = metadata.and_then(|metadata| metadata.get("source")).and_then(Value::as_str).map(str::to_string);
        judge(declaration, kind, validate, &mut |code, message, path, quoted| {
            out.push(AnalysisDiagnostic::error(
                code,
                message,
                DiagnosticData { resource: Some(resource.clone()), file_path: file_path.clone(), path: Some(path), quoted_place: quoted, ..Default::default() },
            ))
        });
    }
    out
}

/// A document that may declare scopes: a named resource, never a module, import or kind document.
fn scope_holder(m: &Value) -> bool {
    let declaration = matches!(m.get("kind").and_then(Value::as_str), Some("Telo.Application" | "Telo.Library" | "Telo.Import")) || is_kind_document(m);
    m.get("kind").and_then(Value::as_str).is_some_and(|kind| !kind.is_empty())
        && !declaration
        && m.get("metadata").and_then(|metadata| metadata.get("name")).is_some_and(Value::is_string)
}

/// `path` beneath `at`, as a scope member's place in its holder is written.
fn join_path(at: &str, path: &str) -> String {
    if at.is_empty() {
        path.to_string()
    } else if path.is_empty() {
        at.to_string()
    } else {
        join_concrete_path(at, path)
    }
}

/// Every imported library's full documents, each refusal reported at the `imports:` entry reaching
/// the library.
pub fn validate_library_scoped_kind_documents(
    libraries: &[LoadedLibrary],
    reach: &DefinitionReferenceReach,
    import_reach: &ImportReach,
    root_modules: &HashSet<String>,
    validate: &ValidateScopedKind,
) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for library in libraries {
        let module = library.identity;
        if root_modules.contains(module) {
            continue;
        }
        let Some(via) = import_reach.of(module) else { continue };
        for (root, source) in library.documents() {
            if !scope_holder(root) {
                continue;
            }
            let metadata = root.get("metadata");
            let written = |path: String| WrittenAt {
                resource: Some(DiagnosticResource {
                    kind: root.get("kind").and_then(Value::as_str).unwrap_or_default().to_string(),
                    name: metadata.and_then(|metadata| metadata.get("name")).and_then(Value::as_str).unwrap_or_default().to_string(),
                }),
                file_path: Some(source.to_string()),
                path: Some(path),
            };
            let mut report = |code: &'static str, message: String, path: String| {
                out.push(import_anchored_diagnostic(code, module, via, &message, Some(written(path))));
            };
            judge_library_scopes(root, "", module, reach, validate, &mut report);
        }
    }
    out
}

/// Every scope member beneath `declaration`, at any depth, read in the aliases of the library, each
/// refusal with the place in the root its own check reports it at (`with[0].extends`).
fn judge_library_scopes(
    declaration: &Value,
    at: &str,
    module: &str,
    reach: &DefinitionReferenceReach,
    validate: &ValidateScopedKind,
    report: &mut dyn FnMut(&'static str, String, String),
) {
    // A reach this analysis does not read declares no scope it can name.
    let Ok(sites) = reach.reference_sites(declaration, Some(module)) else { return };
    for scope in declared_scopes(&sites) {
        for (index, member) in scope.declarations.iter().enumerate() {
            if !is_scope_member(member) || holds_expansion(member) {
                continue;
            }
            let place = join_path(at, &format!("{}[{index}]", scope.path));
            match kind_of_document(member) {
                Some(kind) => judge(member, kind, validate, &mut |code, message, path, _| report(code, message, join_path(&place, &path))),
                None => judge_library_scopes(member, &place, module, reach, validate, report),
            }
        }
    }
}
