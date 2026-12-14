//! A problem a kind document's schema has, as a diagnostic. Mirrors
//! `../../nodejs/src/kind-document-problem.ts`: at the document for the entry's own modules, at
//! the entry's `imports:` entry first reaching a dependency's.

use serde_json::Value;

use crate::kind_spelling::printed_kind_in;
use crate::reaching_import::{import_anchored_diagnostic, ImportReach};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource, WrittenAt};

/// A problem a kind document's schema has, at a place in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindDocumentProblem {
    pub code: &'static str,
    pub message: String,
    pub path: String,
}

/// `problem` at the document `m`, declared in `module` and written in `source` — none for an
/// extraction, which carries no file — that holds it.
pub fn written_kind_document_problem(m: &Value, module: Option<&str>, source: Option<&str>, problem: &KindDocumentProblem) -> AnalysisDiagnostic {
    let kind = kind_of(m).unwrap_or_default();
    AnalysisDiagnostic::error(
        problem.code,
        format!("{} {}", printed_kind_in(kind, module), problem.message),
        DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind.to_string(), name: name_of(m).unwrap_or_default().to_string() }),
            file_path: source.map(str::to_string),
            path: Some(problem.path.clone()),
            ..Default::default()
        },
    )
}

/// `problem` where the entry's author reads it: at the document for the entry's own modules, at
/// the `imports:` entry first reaching a dependency's.
pub fn kind_document_problem_diagnostic(
    m: &Value,
    module: Option<&str>,
    source: Option<&str>,
    problem: &KindDocumentProblem,
    reach: &ImportReach,
) -> AnalysisDiagnostic {
    let written = written_kind_document_problem(m, module, source, problem);
    match module.and_then(|module| reach.of(module).map(|via| (module, via))) {
        Some((module, via)) => {
            let place = written.data.as_ref().map(WrittenAt::of);
            import_anchored_diagnostic(problem.code, module, via, &written.message, place)
        }
        None => written,
    }
}
