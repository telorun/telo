//! A call passing arguments to a task, which is entered with none. A PARTIAL twin of
//! `../../nodejs/src/validate-step-inputs.ts`: only `checkCallSite`'s first refusal — a written,
//! non-empty argument map (a reference slot's `inputs:` pointer or a step's) whose target's role
//! is entered through `run` is `REFERENCE_KIND_MISMATCH` at the reference. The arguments against
//! the target's input contract have no reader here.
//!
//! Read over `known_values`' sound subset, never reporting outside it: the entry module's
//! top-level declarations, nothing when a choice or a repeat is written in the module, and a
//! target that is an inline declaration or a `!ref` to one of the module's own top-level
//! declarations no declaration nested in the caller shadows.

use std::collections::HashMap;

use serde_json::Value;
use telo_templating::{is_tagged_sentinel, ref_sentinel_source};

use crate::derived_slots::{slot_call_sites, step_call_sites};
use crate::extends_resolution::role_of;
use crate::graph_registration::RegisteredGraph;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{is_kind_document, DEFINITION_KIND};
use crate::kind_spelling::printed_kind_in;
use crate::known_values::{declares_nested, effective_schema_of};
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::definition_in_scope;
use crate::module_identity::module_identity_of;
use crate::named_shape_reading::holds_expansion;
use crate::quoted_place::with_quoted_path;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::role_roster::{entry_point_of, EntryPoint};
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::value_schema_walk::render_value_path;

/// `REFERENCE_KIND_MISMATCH` for every call of the entry module's top-level declarations passing
/// arguments to a task.
pub fn task_argument_findings(graph: &LoadedGraph, registered: &RegisteredGraph) -> Vec<AnalysisDiagnostic> {
    let documents: Vec<(&Value, &str)> = graph
        .entry()
        .files()
        .flat_map(|file| file.written_documents().map(move |document| (document, file.source.as_str())))
        .collect();
    if documents.iter().any(|(document, _)| holds_expansion(document)) {
        return Vec::new();
    }
    let instances: Vec<(&Value, &str)> = documents
        .into_iter()
        .filter(|(document, _)| {
            kind_of(document).is_some_and(|kind| !is_module_document(kind) && kind != IMPORT) && !is_kind_document(document)
        })
        .collect();
    let mut declarations: HashMap<&str, Option<&Value>> = HashMap::new();
    for (document, _) in &instances {
        if let Some(name) = name_of(document) {
            declarations.entry(name).and_modify(|seen| *seen = None).or_insert(Some(*document));
        }
    }
    let registration = &registered.registration;
    let registry = &registration.registry;
    let module = module_identity_of(graph, &graph.root_source);
    let definition_of =
        |kind: &str| definition_in_scope(registry, kind, module, &registration.aliases, &registration.aliases_by_module);
    // The declaration a call's target names and how a message names it.
    let target_of = |written: &Value, holder: &Value| -> Option<(String, String)> {
        if ref_sentinel_source(written).is_some() {
            let target = ref_sentinel_target(written).filter(|target| target.indexes.is_empty())?;
            match target.alias.as_deref() {
                None | Some("Self") => {}
                Some(alias) if Some(alias) == module => {}
                Some(_) => return None,
            }
            if declares_nested(holder, &target.name, true) {
                return None;
            }
            let found = (*declarations.get(target.name.as_str())?)?;
            return Some((kind_of(found)?.to_string(), target.name));
        }
        if is_tagged_sentinel(written) {
            return None;
        }
        let kind = written.get("kind").and_then(Value::as_str)?;
        Some((kind.to_string(), format!("the inline {}", printed_kind_in(kind, module))))
    };
    let mut out = Vec::new();
    for (document, source) in instances {
        let (Some(kind), Some(name)) = (kind_of(document), name_of(document)) else { continue };
        let Some(definition) = definition_of(kind).filter(|definition| definition.kind() == DEFINITION_KIND) else { continue };
        let Some(place) = effective_schema_of(definition) else { continue };
        let schema: &Value = &place.node;
        for call in slot_call_sites(document, schema).into_iter().chain(step_call_sites(document, schema)) {
            if call.values.as_object().is_none_or(|values| values.is_empty()) {
                continue;
            }
            let Some((target_kind, label)) = target_of(call.invoke, document) else { continue };
            let role = role_of(definition_of(&target_kind), registry);
            if entry_point_of(role.as_deref()) != Some(EntryPoint::Run) {
                continue;
            }
            let path = render_value_path(&call.inputs_path);
            let at = render_value_path(&call.reference);
            let diagnostic = AnalysisDiagnostic::error(
                "REFERENCE_KIND_MISMATCH",
                format!(
                    "{}/{name}: reference at '{at}' → '{label}' extends '{}', which is entered with no arguments, but the call passes arguments at '{path}' — a call passing arguments takes a 'Telo.Operation'.",
                    printed_kind_in(kind, module),
                    role.as_deref().unwrap_or_default()
                ),
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                    file_path: Some(source.to_string()),
                    path: Some(at.clone()),
                    ..Default::default()
                },
            );
            out.push(with_quoted_path(diagnostic, &at));
        }
    }
    out
}
