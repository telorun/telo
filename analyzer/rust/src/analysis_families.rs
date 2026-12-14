//! The families of finding a pass emits: one constant each, stamped on a finding where its pass
//! emits it. The stamp is provenance for tests only — nothing is stamped unless a test observes
//! it — so what an analysis returns never carries one. Mirrors
//! `../../nodejs/src/analysis-families.ts`.

use std::cell::Cell;

use crate::types::{AnalysisDiagnostic, DiagnosticData};

/// The whole-application passes that carry conditions.
pub const UNION_PASS_FAMILIES: [&str; 34] = [
    "duplicateNames",
    "unusedDeclarations",
    "sinkAttachment",
    "observedStateDeclarations",
    "markReach",
    "scopedDuplicates",
    "scopedSinks",
    "cycles",
    "rethrowPlacement",
    "zoneRequirements",
    "zoneViolations",
    "durableRegions",
    "throwsCoverage",
    "resourceInputs",
    "optionalInputReferences",
    "templateBody",
    "needTable",
    "texts",
    "moduleDocuments",
    "kindDocuments",
    "scopedKindDocuments",
    "expansion",
    "importHostPaths",
    "moduleCallNames",
    "exports",
    "callableData",
    "scopedCoReferrers",
    "unreachedCoReferrers",
    "dynamicSelectors",
    "observedStateNeverRun",
    "targetDuplicates",
    "consumerExpansion",
    "portBinds",
    "portListeners",
];

/// The document-level stages the passes of `moduleDocuments`, `kindDocuments` and
/// `scopedKindDocuments` judge, each counted where it is evaluated.
pub const DOCUMENT_STAGES: [&str; 42] = [
    "requires",
    "libraryRequires",
    "nativeEntries",
    "sourceEntries",
    "applicationArguments",
    "inputDefaults",
    "inputCycles",
    "libraryInputCycles",
    "moduleArtifact",
    "hostPathDefaults",
    "kindHostPathDefaults",
    "logging",
    "metricViews",
    "moduleMetadata",
    "kindMetadata",
    "extends",
    "baseMapping",
    "providerCoherence",
    "observedStateMapping",
    "schemaCompile",
    "schemaInPlaceCycle",
    "callableKinds",
    "controllerSelectors",
    "bodyReferenceForms",
    "libraryUntagged",
    "nestedStamps",
    "libraryNestedStamps",
    "importAliases",
    "libraryBlocks",
    "libraryMigrations",
    "libraryBrowserExports",
    "libraryScopedKindDocuments",
    "libraryTextKeys",
    "scopedKindDocuments",
    "kindCapability",
    "kindRefSlots",
    "kindSlotAnnotations",
    "kindZoneSlots",
    "kindRules",
    "kindValueTypes",
    "kindAnnotations",
    "kindContracts",
];

/// The per-declaration stages judged once per key of a declaration's own region, each counted
/// where it is evaluated.
pub const OWN_STAGES: [&str; 12] = [
    "kindSite",
    "referenceForms",
    "includePlacement",
    "untaggedInterpolation",
    "applicationInputs",
    "importInputs",
    "importAndSinkLogging",
    "callableInstances",
    "valueTypeSlots",
    "shapeRefSlots",
    "contractInputsForm",
    "textKeysPlacement",
];

/// The per-declaration relational stages judged at relation sites, once per relation key, each
/// counted where it is evaluated.
pub const RELATION_STAGES: [&str; 7] =
    ["stepInvokes", "scopedNameReach", "namedShapeReferences", "ruleCalls", "slotWiring", "applicationNeeds", "fillCycles"];

/// Whether a relational group is one of [`RELATION_STAGES`].
pub fn is_relation_stage(group: &str) -> bool {
    RELATION_STAGES.contains(&group)
}

/// The families judged per site rather than over the union.
pub const SITE_FAMILIES: [&str; 8] = [
    "references",
    "ruleAbsence",
    "presenceReads",
    "scopedNameReach",
    "namedShapeReferences",
    "contractWiring",
    "applicationNeeds",
    "fillCycles",
];

/// The families a whole-application pass emits beside its own, stamped on the finding where it
/// is rendered.
pub const NESTED_PASS_FAMILIES: [&str; 1] = ["durableContracts"];

/// The families judged on the choices as written: a declaration-position choice's name, one
/// entry of its namespace.
pub const CHOICE_FAMILIES: [&str; 1] = ["choiceNames"];

/// The families a union-wide index decides, stamped by that index's reader on every finding
/// whose wording it chooses: a kind spelled through an alias, worded by which of the module's
/// scoped imports carrying the alias is present.
pub const INDEX_FAMILIES: [&str; 1] = ["scopedImportKinds"];

/// A family: one name of [`UNION_PASS_FAMILIES`], [`SITE_FAMILIES`], [`NESTED_PASS_FAMILIES`],
/// [`CHOICE_FAMILIES`] or [`INDEX_FAMILIES`].
pub type AnalysisFamily = &'static str;

/// The families that judge a reference to something a configuration may omit, which a
/// choice-free expansion cannot judge where it proves it present.
pub const PRESENCE_READ_FAMILIES: [AnalysisFamily; 2] = ["optionalInputReferences", "presenceReads"];

thread_local! {
    static OBSERVERS: Cell<usize> = const { Cell::new(0) };
}

/// Families are stamped on what is emitted while this lives.
pub struct FamilyObservation(());

impl Drop for FamilyObservation {
    fn drop(&mut self) {
        OBSERVERS.with(|observers| observers.set(observers.get() - 1));
    }
}

/// Stamp families on what is emitted until the returned observation is dropped.
pub fn observe_families() -> FamilyObservation {
    OBSERVERS.with(|observers| observers.set(observers.get() + 1));
    FamilyObservation(())
}

/// `found` as `family` emitted it.
pub fn in_family(family: AnalysisFamily, found: Vec<AnalysisDiagnostic>) -> Vec<AnalysisDiagnostic> {
    if OBSERVERS.with(Cell::get) == 0 {
        return found;
    }
    found
        .into_iter()
        .map(|mut diagnostic| {
            if family_of(&diagnostic).is_none() {
                diagnostic.data.get_or_insert_with(DiagnosticData::default).family = Some(family.to_string());
            }
            diagnostic
        })
        .collect()
}

/// `diagnostic` as `family` emitted it.
pub fn stamped_in(family: AnalysisFamily, diagnostic: AnalysisDiagnostic) -> AnalysisDiagnostic {
    in_family(family, vec![diagnostic]).remove(0)
}

/// The family that emitted `diagnostic`, where one was observed.
pub fn family_of(diagnostic: &AnalysisDiagnostic) -> Option<&str> {
    diagnostic.data.as_ref()?.family.as_deref()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A family is stamped only while an observer watches, and the first family stamped stays.
    #[test]
    fn stamps_a_family_only_while_observed() {
        let finding = || AnalysisDiagnostic::error("X", "x", DiagnosticData::default());
        assert_eq!(family_of(&in_family("kindDocuments", vec![finding()])[0]), None);
        let observation = observe_families();
        let stamped = stamped_in("kindDocuments", finding());
        assert_eq!(family_of(&stamped), Some("kindDocuments"));
        assert_eq!(family_of(&stamped_in("moduleDocuments", stamped)), Some("kindDocuments"));
        drop(observation);
        assert_eq!(family_of(&stamped_in("kindDocuments", finding())), None);
    }
}
