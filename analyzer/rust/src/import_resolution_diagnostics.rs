//! A graph's import failures as coded diagnostics, mirroring
//! `../../nodejs/src/import-resolution-diagnostics.ts`: `INVALID_IMPORT_SOURCE` (not a module
//! reference), `IMPORT_UNRESOLVED` (well-formed, not obtained — `data.sourceFailure` naming
//! the source failure's kind when one left it unobtained), `INVALID_IMPORT_TARGET` (obtained,
//! not importable), `KIND_PREFIX_RESERVED`, and the two a scope member's own fields are refused
//! under — each at its `imports:` entry, or at the member inside its holder.

use crate::loaded_types::{GraphLoadError, ImportFailureReason, LoadedGraph};
use crate::sources::module_reference::is_module_reference;
use crate::types::{AnalysisDiagnostic, DiagnosticData};

/// The code an import failure is reported under.
pub fn import_failure_code(error: &GraphLoadError) -> &'static str {
    match error.reason {
        ImportFailureReason::ReservedPrefix => "KIND_PREFIX_RESERVED",
        ImportFailureReason::UnusableTarget => "INVALID_IMPORT_TARGET",
        ImportFailureReason::BranchPosition => "BRANCH_POSITION_INVALID",
        ImportFailureReason::RepeatOutsideTemplate => "REPEAT_OUTSIDE_TEMPLATE",
        ImportFailureReason::Unresolved if is_module_reference(authored(error)) => "IMPORT_UNRESOLVED",
        ImportFailureReason::Unresolved => "INVALID_IMPORT_SOURCE",
    }
}

/// The reason a scope member refused under `code` at its own fields fails for.
pub fn reason_of_refusal(code: &str) -> ImportFailureReason {
    if code == "BRANCH_POSITION_INVALID" {
        ImportFailureReason::BranchPosition
    } else {
        ImportFailureReason::RepeatOutsideTemplate
    }
}

fn authored(error: &GraphLoadError) -> &str {
    error.source.as_deref().unwrap_or(&error.url)
}

/// The removed bare `<namespace>/<name>@<version>` ref, recognised only to explain itself.
fn is_removed_bare_ref(source: &str) -> bool {
    !source.contains("://") && !source.starts_with('/') && !source.starts_with('.') && source.contains('@') && source.contains('/')
}

/// The sentence an import failure is reported with: "cannot use" for a target that was
/// obtained, "cannot resolve" for one that was not.
pub fn import_failure_message(error: &GraphLoadError) -> String {
    let source = authored(error);
    let via = match &error.alias {
        Some(alias) if !alias.is_empty() => format!("import '{alias}' → '{source}'"),
        _ => format!("'{source}'"),
    };
    match import_failure_code(error) {
        "BRANCH_POSITION_INVALID" | "REPEAT_OUTSIDE_TEMPLATE" => error.message.clone(),
        "INVALID_IMPORT_SOURCE" => {
            let removed = if is_removed_bare_ref(source) {
                " The bare '<namespace>/<name>@<version>' form was removed — rewrite it to the module's 'oci://' ref (`telo search <name>` reports it)."
            } else {
                ""
            };
            format!(
                "Cannot resolve {via}: not a recognized module reference. Expected 'oci://host/repo@tag', 'https://…', or a relative path.{removed}"
            )
        }
        "INVALID_IMPORT_TARGET" | "KIND_PREFIX_RESERVED" => format!("Cannot use {via}: {}", error.message),
        _ => format!("Cannot resolve {via}: {}", error.message),
    }
}

/// Every import failure of `graph`.
pub fn import_resolution_diagnostics(graph: &LoadedGraph) -> Vec<AnalysisDiagnostic> {
    import_failure_diagnostics(&graph.errors)
}

/// The same conversion over a list of failures.
pub fn import_failure_diagnostics(errors: &[GraphLoadError]) -> Vec<AnalysisDiagnostic> {
    errors
        .iter()
        .map(|error| {
            let (resource, path) = match &error.scope {
                Some(scope) => (Some(scope.holder.clone()), Some(scope.path.clone())),
                None => (None, error.alias.as_ref().map(|alias| format!("imports.{alias}"))),
            };
            AnalysisDiagnostic::error(
                import_failure_code(error),
                import_failure_message(error),
                DiagnosticData {
                    file_path: Some(error.from_source.clone()),
                    resource,
                    path,
                    source_line: error.source_line,
                    source_failure: error.source_failure.map(|kind| kind.as_str().to_string()),
                    ..Default::default()
                },
            )
        })
        .collect()
}
