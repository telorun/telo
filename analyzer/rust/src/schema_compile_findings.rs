//! The schema compile failures of the kind documents. Mirrors
//! `../../nodejs/src/schema-compile-findings.ts` over one configuration — every reference pair
//! held, as Node's plain analysis reads it.
//!
//! A kind's schema is compiled once with every named shape it references read as its stand-in
//! (`NamedShapeReader::stand_ins`), so its own content decides its own verdict. Each shape it
//! reaches is compiled once on its own, its own named references stood in the same way; a failing
//! reference pair — the document writing the reference and the shape it names — is one
//! `SCHEMA_COMPILE_ERROR` at the kind, where the shape does not compile or holds no node at the
//! pointer. A pattern RE2 refuses is never one of these: the schema fragments report it as
//! `SCHEMA_VIOLATION` where the schema is written. Nor is a document that nests without end because
//! it recurses in place, where that cycle is reported at its declaration
//! (`schema_in_place_cycle_findings.rs`): one mistake is one finding.
//!
//! The kind documents are those of the declaration plane the analysis registered, a dependency's
//! reported at its own line as Node's flattened set holds it. The whole stage is silent while the
//! named-shape reader is not read, a pair whose shape the reader does not read is not judged, and a
//! compile reaching a kind whose schema is not derived here
//! (a synthesized kind, 3e-20 and 3d-16) leaves that verdict silent; a kind document writing a
//! choice or a repeat is not judged, since Node reads it once per configuration (3e-19).

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::ajv_runtime::NESTING_OVERFLOW;
use crate::definition_registry::DefinitionRegistry;
use crate::definition_schema_store::CompileAnswer;
use crate::document_findings::KindDocumentScope;
use crate::kind_declaration::{ABSTRACT_KIND, DEFINITION_KIND};
use crate::kind_spelling::printed_kind_in;
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::declaring_module_scope;
use crate::named_shape_reader::{node_at_pointer, ShapeAnswer, ShapeClass, ShapeEdge};
use crate::named_shape_reading::holds_expansion;
use crate::reaching_import::import_reach;
use crate::resolve_schema_type_refs::canonical_shape_schema;
use crate::schema_in_place_cycle_findings::{cycle_judged_kinds, is_shape_cycle_reported};
use crate::schema_tag_text::schema_with_tags_as_text;
use crate::schema_validation::{json_value_of, schema_pattern_refusal_in};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_extends::KindDocument;
use crate::validated_schemas::{local_in_place_cycles, shape_in_place_cycle, SchemaDocument};

pub const SCHEMA_COMPILE_ERROR: &str = "SCHEMA_COMPILE_ERROR";

/// `canonicalKindSchema`: a kind document's schema canonical in its declaring module — the copy
/// the registry holds when `m` is the document it registered, else each authored shape reference
/// made `telo:<module>/<Type>`; a tag stays the text it compiles as.
pub fn canonical_kind_schema(m: &Value, module: Option<&str>, scope: &KindDocumentScope) -> Option<Value> {
    let schema = m.get("schema").filter(|schema| schema.is_object() || schema.is_array())?;
    let name = name_of(m).unwrap_or("undefined");
    let key = match module.filter(|module| !module.is_empty()) {
        Some(module) => format!("{module}.{name}"),
        None => name.to_string(),
    };
    if let Some(registered) = scope.defs.resolve(&key).filter(|definition| std::ptr::eq(definition.document(), m)) {
        return scope.defs.registered_schema_of(registered);
    }
    let Some(module) = module else { return Some(schema.clone()) };
    let module_scope = declaring_module_scope(Some(module), scope.aliases, scope.aliases_by_module, scope.root_modules);
    Some(canonical_shape_schema(schema, module, module_scope))
}

/// Whether `error` is the schema pattern seam's refusal of a pattern `schema` holds.
fn is_pattern_refusal(schema: &Value, error: &str) -> bool {
    schema_pattern_refusal_in(&json_value_of(&schema_with_tags_as_text(schema))).as_deref() == Some(error)
}

/// What AJV reports for a reference that names nothing.
fn missing_reference(reference: &str, from: &str) -> String {
    format!("can't resolve reference {reference} from id {from}")
}

/// Whether a class compiles where a pair's target is judged: compiles, refused, or not read.
#[derive(Clone)]
enum ClassVerdict {
    Compiles,
    Refused(String),
    NotRead,
}

pub fn schema_compile_findings(graph: &LoadedGraph, kinds: &[KindDocument], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let shapes = scope.shapes;
    // An unread reader judges nothing: Node's verdict here reads shapes this one cannot.
    if shapes.unread_reason().is_some() {
        return Vec::new();
    }
    let written: Vec<(&KindDocument, &str, Value)> = kinds
        .iter()
        .filter(|kind| matches!(kind_of(kind.manifest), Some(DEFINITION_KIND) | Some(ABSTRACT_KIND)) && !holds_expansion(kind.manifest))
        .filter_map(|kind| {
            let name = name_of(kind.manifest).filter(|name| !name.is_empty())?;
            Some((kind, name, canonical_kind_schema(kind.manifest, kind.module, scope)?))
        })
        .collect();
    let roots: Vec<Vec<ShapeEdge>> = written.iter().map(|(_, _, schema)| shapes.edges(schema)).collect();
    let stand_ins = shapes.stand_ins(roots.iter().map(Vec::as_slice));
    let defs: &DefinitionRegistry = scope.defs;
    let cycle_judged: HashSet<*const Value> = cycle_judged_kinds(kinds, &import_reach(graph), scope).into_iter().map(|kind| kind.manifest as *const Value).collect();
    defs.with_stand_in_compiler(&stand_ins, |compile| {
        let mut verdicts: HashMap<(String, usize), ClassVerdict> = HashMap::new();
        let mut class_verdict = |class: &ShapeClass, compile: &mut dyn FnMut(&Value, Option<&str>) -> CompileAnswer| -> ClassVerdict {
            let (id, index) = (class.id.as_str(), class.index);
            if let Some(known) = verdicts.get(&(id.to_string(), index)) {
                return known.clone();
            }
            let verdict = match compile(&class.schema, Some(id)) {
                CompileAnswer::Compiles => ClassVerdict::Compiles,
                CompileAnswer::Error(error) if is_pattern_refusal(&class.schema, &error) => ClassVerdict::Compiles,
                // The cycle reported at the shape is its one finding.
                CompileAnswer::Error(error) if error == NESTING_OVERFLOW
                    && shape_in_place_cycle(id, &class.schema).is_some()
                    && is_shape_cycle_reported(graph, scope, id) => ClassVerdict::Compiles,
                CompileAnswer::Error(error) => ClassVerdict::Refused(error),
                CompileAnswer::NotRead(_) => ClassVerdict::NotRead,
            };
            verdicts.insert((id.to_string(), index), verdict.clone());
            verdict
        };
        let mut out = Vec::new();
        for ((kind, name, schema), edges) in written.iter().zip(&roots) {
            let m = kind.manifest;
            let kind_name = kind_of(m).unwrap_or_default();
            let diagnostic = |text: String| {
                AnalysisDiagnostic::error(
                    SCHEMA_COMPILE_ERROR,
                    format!("{}/{name}: definition schema failed to compile: {text}", printed_kind_in(kind_name, kind.module)),
                    DiagnosticData {
                        resource: Some(DiagnosticResource { kind: kind_name.to_string(), name: name.to_string() }),
                        file_path: Some(kind.source.to_string()),
                        path: Some("schema".to_string()),
                        ..Default::default()
                    },
                )
            };
            if let CompileAnswer::Error(own) = compile(schema, None) {
                let document = || [SchemaDocument { path: "schema".to_string(), schema: schema.clone() }];
                let reported = own == NESTING_OVERFLOW && cycle_judged.contains(&(m as *const Value)) && !local_in_place_cycles(&document()).is_empty();
                if !reported && !is_pattern_refusal(schema, &own) {
                    out.push(diagnostic(own));
                }
            }
            for pair in shapes.reach(edges) {
                let edge = &pair.edge;
                // One configuration holds the shape's one class, or none; a shape not read is
                // not judged.
                let class = match shapes.answer(&edge.target) {
                    ShapeAnswer::NotRead(_) => continue,
                    ShapeAnswer::Absent => None,
                    ShapeAnswer::Present(classes) => classes.first(),
                };
                let text = match class {
                    None => None,
                    Some(class) => match class_verdict(class, compile) {
                        ClassVerdict::NotRead => continue,
                        ClassVerdict::Refused(error) => Some(error),
                        ClassVerdict::Compiles => {
                            if node_at_pointer(&class.schema, &edge.pointer).is_some_and(|node| node.is_object() || node.is_array()) {
                                continue;
                            }
                            None
                        }
                    },
                };
                let from = pair.writer.clone().unwrap_or_else(|| schema.get("$id").and_then(Value::as_str).unwrap_or("#").to_string());
                out.push(diagnostic(text.unwrap_or_else(|| missing_reference(&edge.reference, &from))));
            }
        }
        out
    })
}
