//! The kind-document stages. Mirrors `KIND_STAGES` / `kindDocumentFindings` of
//! `../../nodejs/src/document-findings.ts` over the stages this analyzer has, in Node's
//! order: `schemaInPlaceCycle`, `extends`, `providerCoherence`. A kind document never varies,
//! so each stage runs once. Node's other stages — `kindHostPathDefaults`,
//! `controllerSelectors`, `schemaCompile`, `baseMapping`, `bodyReferenceForms`,
//! `kindMetadata`, `kindAnnotations`, `kindContracts`, `callableKinds` — have no twin here,
//! and the module-document stages stay where the analysis runs them.

use std::collections::HashSet;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::loaded_types::LoadedGraph;
use crate::schema_in_place_cycle_findings::schema_in_place_cycle_findings;
use crate::types::AnalysisDiagnostic;
use crate::validate_extends::{validate_extends, KindDocument};
use crate::validate_provider_coherence::validate_provider_coherence;

/// What the kind stages read.
pub struct KindDocumentScope<'s, 'd> {
    pub defs: &'s DefinitionRegistry<'d>,
    /// The entry's alias table.
    pub aliases: &'s AliasResolver,
    pub root_modules: &'s HashSet<String>,
}

/// What every kind document of `kinds` finds, each stage run once, in Node's order.
pub fn kind_document_findings(graph: &LoadedGraph, kinds: &[KindDocument], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let mut found = schema_in_place_cycle_findings(graph);
    found.extend(validate_extends(kinds, scope.defs, scope.aliases, scope.root_modules));
    found.extend(validate_provider_coherence(kinds, scope.defs, scope.aliases, scope.root_modules));
    found
}
