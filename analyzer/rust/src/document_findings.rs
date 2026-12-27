//! The kind-document stages. Mirrors `KIND_STAGES` / `kindDocumentFindings` of
//! `../../nodejs/src/document-findings.ts` over the stages this analyzer has, in Node's
//! order: `kindHostPathDefaults`, `schemaCompile`, `schemaInPlaceCycle`, `extends`,
//! `baseMapping`, `kindImplementation`, `kindAnnotations` (its co-referrer, sibling-annotation and
//! `passes` findings), `kindContracts` (its `retryable` marks). A kind document never varies, so
//! each stage runs once. Node's other
//! stages — `controllerSelectors`, `bodyReferenceForms`, `kindMetadata`,
//! `callableKinds` — have no twin here, and the module-document stages stay where the analysis runs them; the named-shape lookup they
//! read (`inputShapeLookup`) is here.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::Value;
use telorun_sdk_core::parse_canonical_type_schema_id;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_annotation_findings::kind_annotation_findings;
use crate::kind_contract_findings::kind_contract_findings;
use crate::loaded_types::LoadedGraph;
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer};
use crate::schema_compile_findings::schema_compile_findings;
use crate::schema_in_place_cycle_findings::schema_in_place_cycle_findings;
use crate::types::AnalysisDiagnostic;
use crate::validate_base_mapping::validate_base_mapping;
use crate::validate_extends::{validate_extends, KindDocument};
use crate::validate_host_path_defaults::kind_host_path_default_findings;
use crate::validate_input_defaults::InputDefaultsScope;
use crate::validate_kind_implementation::validate_kind_implementation;

/// What the kind stages read.
pub struct KindDocumentScope<'s, 'g, 'd> {
    pub defs: &'s DefinitionRegistry<'d>,
    /// The entry's alias table.
    pub aliases: &'s AliasResolver,
    /// Each imported library's own alias table, by module name.
    pub aliases_by_module: &'s IndexMap<String, AliasResolver>,
    pub root_modules: &'s HashSet<String>,
    /// The named shapes of the analyzed set, scope members and extractions included — Node's
    /// `plainShapeReader(allManifests)`.
    pub shapes: &'s NamedShapeReader<'s, 'g, 'd>,
}

/// What every kind document of `kinds` finds, each stage run once, in Node's order.
/// `plane` is every kind document of the declaration plane, the schema stages' documents.
pub fn kind_document_findings(graph: &LoadedGraph, kinds: &[KindDocument], plane: &[KindDocument], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let inputs = InputDefaultsScope { aliases: scope.aliases, aliases_by_module: scope.aliases_by_module, root_modules: scope.root_modules };
    let mut found = kind_host_path_default_findings(kinds, scope.shapes, &inputs, &input_shape_lookup(scope.shapes));
    found.extend(schema_compile_findings(graph, plane, scope));
    found.extend(schema_in_place_cycle_findings(graph, plane, scope));
    found.extend(validate_extends(kinds, scope.defs, scope.aliases, scope.root_modules));
    found.extend(validate_base_mapping(kinds, scope.defs, scope.aliases, scope.root_modules));
    found.extend(validate_kind_implementation(kinds, scope.defs, scope.aliases, scope.root_modules));
    found.extend(kind_annotation_findings(graph, kinds, scope));
    found.extend(kind_contract_findings(kinds, scope));
    found
}

/// `inputShapeLookup`: each named shape by canonical id as the plain reader takes it, canonical in
/// the module declaring it, each read once; none where the reader holds no class of it — absent,
/// or not read.
pub fn input_shape_lookup<'a>(shapes: &'a NamedShapeReader) -> impl Fn(&str) -> Option<Value> + 'a {
    let known: RefCell<HashMap<String, Option<Value>>> = RefCell::default();
    move |id: &str| {
        if let Some(schema) = known.borrow().get(id) {
            return schema.clone();
        }
        let schema = match (parse_canonical_type_schema_id(id), shapes.answer(id)) {
            (Some(_), ShapeAnswer::Present([class, ..])) => Some(class.schema.clone()),
            _ => None,
        };
        known.borrow_mut().insert(id.to_string(), schema.clone());
        schema
    }
}
