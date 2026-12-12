//! The `kindAnnotations` kind-document stage. A PARTIAL twin of
//! `../../nodejs/src/kind-annotation-findings.ts`: of the annotations it judges, only what each
//! `use: call` slot's call passes (`X_TELO_REF_INVALID_PASSES`, `passes_slot`), once per kind,
//! a dependency's at the entry's `imports:` entry first reaching it. The text, path-parameter,
//! co-referrer, browser-export and sibling-annotation findings have no twin here.
//!
//! Each kind is judged over its effective schema where that is its own — a definition's or an
//! abstract's schema, a `base:` child's included; a merge-form child folds its parent's schema,
//! which this analysis does not, so it is not judged here.

use std::collections::HashSet;

use serde_json::Value;

use crate::definition_registration::truthy;
use crate::document_findings::KindDocumentScope;
use crate::extends_resolution::{effective_contract_field, DefResolver};
use crate::kind_declaration::{kind_declaration_of, Definition, ABSTRACT_KIND, DEFINITION_KIND};
use crate::kind_document_problem::{kind_document_problem_diagnostic, KindDocumentProblem};
use crate::kind_spelling::quote_kind_in;
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::definition_in_scope;
use crate::named_shape_reading::NamedShapes;
use crate::passes_slot::{passes_problems, PassesReading, PASSES_CODE};
use crate::reaching_import::import_reach;
use crate::types::{kind_of, name_of, AnalysisDiagnostic};
use crate::validate_extends::KindDocument;
use crate::validate_resource_rules::Place;

/// A kind's own schema, or `None` where it folds a parent's (a merge-form child, a synthesized
/// kind) — which this analysis does not read.
pub fn own_effective_schema<'d>(definition: &Definition<'d>) -> Option<Option<&'d Value>> {
    if definition.synthesized().is_some() || (definition.declares_extends() && !truthy(definition.document().get("base"))) {
        return None;
    }
    Some(definition.schema().filter(|schema| schema.is_object()))
}

/// Every kind document's `passes` problems, once per kind.
pub fn kind_annotation_findings(graph: &LoadedGraph, kinds: &[KindDocument], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let reach = import_reach(graph);
    let shapes = NamedShapes::new(graph);
    let defs = scope.defs;
    let resolve_in = |kind: &str, module: Option<&str>| definition_in_scope(defs, kind, module, scope.aliases, scope.aliases_by_module);
    // The schemas a slot's kind may hold: the kind's own and every implementation's; one this
    // analysis cannot read makes the slot unread.
    let kind_schemas = |kind: &str, module: Option<&str>| -> Option<Vec<Place>> {
        let definition = resolve_in(kind, module)?;
        let mut out = Vec::new();
        for each in std::iter::once(definition).chain(defs.get_by_extends(&definition.key())) {
            if let Some(schema) = own_effective_schema(each)? {
                out.push(Place::root_of(schema, each.module()));
            }
        }
        Some(out)
    };
    let mut out = Vec::new();
    let mut judged = HashSet::new();
    for document in kinds {
        let m = document.manifest;
        if !matches!(kind_of(m), Some(DEFINITION_KIND | ABSTRACT_KIND)) {
            continue;
        }
        let name = name_of(m).unwrap_or_default();
        if !judged.insert(format!("{}\0{name}", document.module.unwrap_or_default())) {
            continue;
        }
        let module = document.module;
        let registered = module.and_then(|module| defs.resolve(&format!("{module}.{name}")));
        let written;
        let own: &Definition = match registered {
            Some(registered) => registered,
            None => {
                let Some(declared) = kind_declaration_of(m) else { continue };
                written = declared.declared_in(module, Some(document.source));
                &written
            }
        };
        let Some(Some(schema)) = own_effective_schema(own) else { continue };
        let resolve: &DefResolver = &|kind: &str| resolve_in(kind, module);
        let slot_input_type = |kind: &str| resolve_in(kind, module).and_then(|slot| effective_contract_field(slot, resolve, "inputType"));
        let quote_kind = |kind: &str| match resolve_in(kind, module) {
            Some(slot) => quote_kind_in(&slot.key(), module),
            None => format!("'{kind}'"),
        };
        let reading = PassesReading {
            module,
            shapes: &shapes,
            kind_schemas: &kind_schemas,
            input_type: effective_contract_field(own, resolve, "inputType"),
            slot_input_type: &slot_input_type,
            quote_kind: &quote_kind,
        };
        for problem in passes_problems(schema, &format!("'{name}'"), &reading) {
            let problem = KindDocumentProblem { code: PASSES_CODE, message: problem.message, path: problem.path };
            out.push(kind_document_problem_diagnostic(m, module, document.source, &problem, &reach));
        }
    }
    out
}
