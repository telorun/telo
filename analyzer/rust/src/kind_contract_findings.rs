//! The `kindContracts` kind-document stage. A PARTIAL twin of
//! `../../nodejs/src/kind-contract-findings.ts`: the `retryable` marks of a kind's throw codes
//! (`THROWS_RETRYABLE_INVALID`), once per kind, a dependency's included — the kernel refuses such
//! a definition at registration, so staying silent only moves the failure to boot. The throw
//! ceiling (`THROWS_NOT_SUBSTITUTABLE`) and the comparisons of a replaced contract or signature
//! (`CONTRACT_MISSING_MAPPING`, `CONTRACT_NOT_SUBSTITUTABLE`) have no twin here.

use std::collections::HashSet;

use crate::document_findings::KindDocumentScope;
use crate::extends_resolution::DefResolver;
use crate::kind_declaration::{kind_declaration_of, Definition, ABSTRACT_KIND, DEFINITION_KIND};
use crate::module_alias_scope::definition_in_scope;
use crate::retryable_codes::retryable_mark_problems;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_extends::KindDocument;

const RETRYABLE_CODE: &str = "THROWS_RETRYABLE_INVALID";

/// Every kind document's contract findings, once per kind.
pub fn kind_contract_findings(kinds: &[KindDocument], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let defs = scope.defs;
    let mut out = Vec::new();
    let mut judged = HashSet::new();
    for document in kinds {
        let m = document.manifest;
        let Some(kind @ (DEFINITION_KIND | ABSTRACT_KIND)) = kind_of(m) else { continue };
        let Some(name) = name_of(m) else { continue };
        let module = document.module;
        if !judged.insert((module.unwrap_or_default(), name)) {
            continue;
        }
        let resolve: &DefResolver = &|kind: &str| {
            defs.resolve(kind).or_else(|| definition_in_scope(defs, kind, module, scope.aliases, scope.aliases_by_module))
        };
        let written;
        let own: &Definition = match module.and_then(|module| defs.resolve(&format!("{module}.{name}"))) {
            Some(registered) => registered,
            None => {
                let Some(declared) = kind_declaration_of(m) else { continue };
                written = declared.declared_in(module, Some(document.source));
                &written
            }
        };
        for problem in retryable_mark_problems(own, resolve) {
            out.push(AnalysisDiagnostic::error(
                RETRYABLE_CODE,
                problem.message,
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                    file_path: Some(document.source.to_string()),
                    path: Some(format!("throws.codes.{}.retryable", problem.code)),
                    ..Default::default()
                },
            ));
        }
    }
    out
}
