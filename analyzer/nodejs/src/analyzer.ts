import { appendConcreteKey, concretePathOf, joinConcretePath, parseConcretePath } from "@telorun/sdk";
import { effectiveStatusSchema, importerDefResolver } from "./extends-resolution.js";
import { OBSERVED_MAPPING_FIELD } from "./observed-state-mapping.js";
import { scopedImportIndex, type ScopedImportIndex, type ScopedImportReading } from "./scoped-import-index.js";
import { scopedImportKindMessage, type ScopedImportPlace } from "./scoped-import-identity.js";
import { moduleImportAliases, scopeArrayNameCollisions, scopedImportAliasCollisions } from "./validate-scoped-imports.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { assembleAnalyzedSet, duplicateSchemaIdDiagnostic, registerNamedShapeSchemas } from "./assemble-analyzed-set.js";
import { declarationKindFindings } from "./own-checks/declaration-kind-findings.js";
import { ownSchemaChecks, projectionFailureCode } from "./own-checks/own-schema-checks.js";
import { refConstraintDiagnostic, refSlotIssueDiagnostic } from "./schema-annotation-diagnostics.js";
import type { OwnCheckWorld, OwnCreation, OwnFinding } from "./own-checks/own-check-world.js";
import {
  canonicalTypeSchemaId,
  isCompiledValue,
  schemaPattern,
  schemaPatternRefusal,
  parseCanonicalTypeSchemaId,
  parseTeloTypeRef,
  structuralShapeSchema,
  X_TELO_TYPE,
} from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { memberSlotSchemas, membersSlotOf } from "./members-value-slot.js";
import { childNodes, type CelNode } from "@telorun/cel";
import {
  CEL_ENGINE,
  interpolateEngine,
  isPathSentinel,
  PATH_ENGINE,
  extractAccessChains,
  INDEX_SEGMENT,
  moduleCallOf,
  expansionTagLabel,
  isExpansionSentinel,
  isRefSentinel,
  REF_ENGINE,
  isTaggedSentinel,
  plainChainOf,
  type ExpansionSentinel,
} from "@telorun/templating";
import type { DiagnosticData, DiagnosticFix } from "./types.js";
import {
  AliasResolver,
  moduleScopedDefResolver,
  type ModuleScopes,
} from "./alias-resolver.js";
import { AnalysisRegistry } from "./analysis-registry.js";
import { registerDefinitions, type DefinitionRegistration } from "./definition-registration.js";
import { messageLead } from "./declaration-label.js";
import { type KindScopes, kindScopeOf, printWrittenKind, printedKindOf, quoteKind, withKindScopes, printedModuleName, canonicalKindName } from "./kind-spelling.js";
import { BUILTIN_VOCABULARY_KIND } from "./builtin-vocabulary.js";
import {
  buildCelEnvironment,
  buildImportInputCelEnvironment,
  buildTypedCelEnvironment,
  parseCelSource,
  type CelHandlers,
} from "./cel-environment.js";
import { DefinitionRegistry, type VaryingShapeClasses, type DefinitionLookup } from "./definition-registry.js";
import {
  deliversToController,
  type ContractDirection,
  type DefResolver,
  ancestorChain,
  effectiveContractField,
  holdsMappingResources,
  kindRole,
  MAPPING_ROOT,
  mappingPlaceOf,
  resolveParent,
} from "./extends-resolution.js";
import {
  analyzerContractScope,
  contractReads,
  derivesFromDeclaration,
  type ContractScope,
  projectionModules,
  resolveContract,
  valueSchemaHostOf,
} from "./invocation-contract.js";
import {
  buildCallGraph,
  declarationStepsIn,
  nodeIdFor,
  referencePlacesOf,
  referrerSlotsOf,
  type ResourceGraphNode,
  type StepGraphNode,
} from "./call-graph.js";
import { contextFillCycles, fillCycleLists, type FillCycleHost } from "./context-fill-cycle.js";
import { libraryDeclarations, type LibraryDeclarations } from "./library-declarations.js";
import {
  buildDependencyGraph,
  formatCycle,
  scopedCycles,
} from "./dependency-graph.js";
import { conditionedCallGraph, reachedBy, slotSides, type ConditionedCallGraph } from "./conditioned-call-graph.js";
import { cycleFindings } from "./cycle-findings.js";
import {
  buildKernelGlobalsIndex,
  KERNEL_GLOBAL_NAMES,
  mergeKernelGlobalsIntoContext,
  ModuleGlobalsOverlays,
} from "./kernel-globals.js";
import {
  analyzedKind,
  buildObservedStateResourcesSchema,
  importedExportDeclarations,
  observedDeclarations,
  celScopeHolderOf,
  scopedResourcesOf,
  observedStateNames,
  observedStateRequiredDiagnostics,
} from "./validate-observed-state.js";
import { bodyResourcesFor } from "./template-body-resources.js";
import {
  isInstantiableDefinition,
  userFacingImplementationsOf,
} from "./instantiable-kind.js";
import { visitManifest, type ManifestVisitor } from "./manifest-visitor.js";
import { declaringModuleScope, definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { importAliasPath, shapeInstanceThroughKinds, shapeNamesThroughAliases } from "./declarer-instance.js";
import { isModuleKind } from "./module-kinds.js";
import {
  declaringModuleKey,
  moduleCallNamesByModule,
  moduleCallNamesOf,
  ROOT_MODULE_KEY,
} from "./module-call-names.js";
import { ModuleFunctionIndex, plainCallables, type FunctionReader } from "./module-function-index.js";
import { unboundSourceDiagnostics } from "./validate-module-calls.js";
import { unboundCallReason, unboundCallSources } from "./unbound-call-site.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { dependencyNestedStampDiagnostics, nestedStampDiagnostic, writtenNestedStampPlaces } from "./metadata-stamp-refusals.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { resolveRefSentinels } from "./resolve-ref-sentinels.js";
import { refConstraintIssues as refConstraintIssuesOf, type RefConstraintIssue } from "./resolve-schema-ref-kinds.js";
import { requirementSeeds, runZoneAnalysis, type ZoneExportCache } from "./resolve-zone-requirements.js";
import { ShownDeclaration, shownDeclaration } from "./shown-declaration.js";
import { DeclarationReadings, placedSites, readOnce, sitesByPlace, type PlacedSites } from "./declaration-readings.js";
import { DerivationsByLoad, once, type LoadDerivations } from "./load-derivations.js";
import { validateDurableRegions, validateTimeVaryingReads } from "./validate-durable-regions.js";
import { CLOCK_ROOT, clockInScope } from "./clock-root.js";
import { dependencySitesOf, retryFieldsOf } from "./retry-budget.js";
import { validateRepeats } from "./validate-repeats.js";
import { validateZoneViolations } from "./validate-zone-violations.js";
import { ManifestRootSchema, manifestFragmentRef } from "./manifest-schemas.js";
import {
  buildStepContextSchema,
  CelScopeResolver,
  collectErrorContextScopes,
  manifestRootForResolver,
} from "./cel-scope.js";

// The structural walks and the CEL scope rule moved out of this file — the
// first so both halves can reach them, the second so the IDE can ask what a
// cursor sees without pulling the analysis pass in behind it. Re-exported here
// because they were part of this module's surface before the split.
export { gatherPropertySchemas, resolveLocalRef, walkStepArray } from "./schema-walk.js";
export { analyzerContractScope } from "./invocation-contract.js";
import { validateZoneSlotDeclarations, zoneEnlistsHopIssues, type ZoneSlotIssue } from "./validate-zone-slots.js";
import {
  validateSchemaProjection,
  type SchemaProjectionIssue,
} from "./validate-schema-projection.js";
import {
  evaluateResourceRules,
  reportResourceRules,
  reportUnexercisedRule,
  ruleExercised,
  rulePointerReaches,
  ruleCollectionProblem,
  validateResourceRuleDeclarations,
  type ResourceRuleDiagnostic,
  type ResourceRuleIssue,
} from "./validate-resource-rules.js";
import {
  celSourceOf,
  declaredResourceRules,
  pointerToPath,
  readRawResourceRules,
  resourceRuleReads,
  RESOURCE_RULES_ANNOTATION,
  type ResourceRule,
} from "./resource-rule.js";
import { declaredReferrerRules, readRawReferrerRules, readReferrerRules, type ReferrerRule } from "./referrer-rule.js";
import { REFERRER_RULES_ANNOTATION, ruleIdentity } from "./rule-inheritance.js";
import {
  reportReferrerRules,
  reportUnexercisedReferrerRule,
  validateReferrerRuleDeclarations,
  type ReferrerRuleDiagnostic,
  type ReferrerRuleIssue,
} from "./validate-referrer-rules.js";
import {
  analyzerPeersTarget,
  analyzerKindSchemas,
  analyzerReferrerDeclares,
  analyzerReferrerSlot,
} from "./peer-binding.js";
import {
  compileRuleCondition,
  conditionCallRefusals,
  groupByCallRefusals,
  conditionModuleCalls,
  messageCallRefusals,
  readRuleMessage,
  RuleFailureLedger,
  ruleMessageHoles,
} from "./rule-condition.js";
import {
  describeProjectionFailure,
  isReportedAtConsumer,
  projectionScopeOf,
  type ProjectionFailure,
} from "./schema-projection.js";
import {
  validateDynamicSelectors,
  validateRefSlotDeclarations,
  type RefSlotIssue,
} from "./validate-ref-slots.js";
import { retryForProblems } from "./retry-for-slot.js";
import { pathParamsAnnotationProblems } from "./path-params-slot.js";
import { catchesForProblems } from "./catches-for-slot.js";
import { effectiveThrows } from "./throws-ceiling.js";
import { serializableAnnotationProblems } from "./serializable-slot.js";
import { scopeOpenedByProblems, scopeSlotProblems } from "./validate-scope-slots.js";
import { topologyRoleProblems } from "./validate-topology-roles.js";
import { caughtMemberProblems } from "./validate-caught-members.js";
import { CatchLadder, holdsOwnCatchEntryAt } from "./catch-scope.js";
import { createThrowsSites } from "./resolve-throws-union.js";
import type { ThrowsSites } from "./throws-sites.js";
import {
  validateValueTypeSlots,
  type ValueTypeSlotIssue,
} from "./validate-value-type-slots.js";
import {
  validateSensitiveSlots,
} from "./validate-sensitive-slots.js";
import { validateSinkAttachment } from "./validate-sink-attachment.js";
import { liftedBootGraphs } from "./boot-targets.js";
import { startedDeclarations, type StartedDeclarations } from "./started-declarations.js";
import { validateMetricViews } from "./validate-metric-views.js";
import { markReachFindings } from "./mark-reach-findings.js";
import { scopeMemberFindings } from "./scope-member-findings.js";
import {
  duplicateNameFindings,
  observedStateDeclarationFindings,
  fixedPassTable,
  mergedPassTables,
  sinkAttachmentFindings,
  unusedDeclarationFindings,
  type PassBodyFinding,
  type ReadFinding,
  type PassFinding,
  type PassTable,
  type UnionPassName,
} from "./union-passes.js";
import { placedPassFindings, unionWorld } from "./union-placement.js";
import type { WorldReader } from "./world-reader.js";
import { schemaReferenceParts } from "./schema-reference.js";
import { inFamily, isRelationStage, stampedIn, type AnalysisFamily, type DocumentStage } from "./analysis-families.js";
import {
  validateSpanAttributes,
} from "./validate-span-attributes.js";

import {
  authoredSchemaRef,
  canonicalShapeSchema,
  resolveSchemaTypeRefs,
  withCanonicalRefSentinels,
  withCanonicalSignature,
} from "./resolve-schema-type-refs.js";
import { writtenShapeSchema } from "./derived-shape.js";
import { configuredNamedShapes, libraryNamedShapes, namedShapesAmong, shapeSchemaWithCanonicalKinds, viewShapeLookup } from "./configured-named-shapes.js";
import { foldedNamedShapes } from "./named-shape-extends.js";
import { isGeneratedDeclaration } from "./generated-name.js";
import { nestedDeclarationsOf, type NestedCandidate } from "./nested-declarations.js";
import { drawOutNamedInlines, namedInlineScopeOf, withNamedInlinesDrawnOut } from "./named-inline-declarations.js";
import { syntheticOrigins } from "./rewrite-synthetic-origins.js";
import {
  isScopeMemberDeclaration,
  outOfReachNames,
  ScopeMembers,
  walkOwnCelExpressions,
} from "./scope-members.js";
import {
  resolveRefIn,
  fittingUnionBranches,
  selectUnionBranch,
  substituteCelFields,
  VALUE_BRAND_BASE,
  type CompatJudgement,
  type ExternalSchemaResolver,
} from "./schema-compat.js";
import {
  SCHEMA_NESTING_EXCEEDED,
  schemaNestingExceededSentence,
  judgeWithoutShapes,
  validateAgainstSchema,
  type SchemaValidationOutcome,
  type ValidationUnfinished,
} from "./schema-validation.js";
import { shapeNamedBy } from "./referenced-shape.js";
import { reachesInPlaceCycle } from "./schema-in-place-cycle.js";
import { isCallableKind, RETURNS_FROM_ANNOTATION } from "./callable-signature.js";
import { schemaFromIsKindDecidable } from "./schema-from-sites.js";
import { type ShapeAwareValidator } from "./validate-value-schema.js";
import {
  declared,
  issuesOf,
  asking,
  joinJudgements,
  mapJudgement,
  NO_CONDITIONS,
  unfinishedOf,
  answeredAtOnce,
  withConditions,
  type Answers,
  type ConditionJudge,
  type Judgement,
} from "./schema-comparison.js";
import { answerRead, answeringInOrder, judgePlan, prepared, resolveJudgement } from "./schema-judge.js";
import { liftedReaderExtent } from "./reader-extent.js";
import { fillReadingAt, placeSegments } from "./fill-reading.js";
import {
  boundaryPlanJudge,
  deferredPairsOf,
  focusedSchema,
  judgePairSubVerdict,
  judgeSubVerdictValue,
  type BoundaryFills,
  type BoundaryLeaf,
} from "./comparison-boundaries.js";
import { slotKindResolverOf, valueSchemaFromProblems } from "./validate-value-schema-location.js";
import { readSourcesOf } from "./cel-access-chains.js";
import { annotationDeclarationProblems } from "./annotation-declarations.js";
import { idempotentContractProblems, idempotentInputProblems } from "./idempotent-input.js";
import {
  knownValuesAnnotationProblems,
  knownValuesAnnotationsIn,
  knownValuesPlaces,
  type KindPointerReach,
} from "./known-values.js";
import { substituteDecodedCelFields } from "./plain-literal-decoding.js";
import type { StandIns } from "./stand-in-findings.js";

import {
  callSiteAt,
  omittedSlotCallSite,
  slotHolderInputs,
  slotRestInputs,
  slotInputsPath,
  slotCompletedWhenPath,
  stepCallSiteOf,
  stepItemsOf,
  templateCallSite,
  valueSchemaSites,
  type CallSite,
  type DerivedSlotContext,
  type StepItem,
} from "./derived-slots.js";
import {
  DiagnosticSeverity,
  type AnalysisDiagnostic,
  type AnalysisOptions,
} from "./types.js";
import {
  getManifestItem,
  resolveContextAnnotations,
} from "./validate-cel-context.js";
import { resolveTypeFieldToSchema } from "./type-field-schema.js";
import {
  accessorRootsAt,
  accessorFieldAt,
  celEvalModeAt,
  celEvalSites,
  concreteEvalPaths,
  evalPathOfScope,
  governedCelEvalSites,
  kindCelEvalSites,
  NO_CEL_EVAL_SITES,
  type CelEvalSites,
  type NamedShapeLookup,
} from "./eval-paths.js";
import { accessorFields, accessorProblems } from "./accessor-binding.js";
import { accessorFormatMisfit, computedFormatMisfit } from "./accessor-format-fit.js";
import { computedRefSlots, evaluatedField, refSlotComputedReason } from "./ref-slot-computed.js";
import type { ModuleCallDispatch } from "@telorun/templating";
import {
  RESOURCE_RULE_REPORT,
  RULE_CLAIM,
  RuleReports,
  resourceRuleFindings,
  type ReferrerVerdict,
  type RuleReport,
} from "./resource-rule-relation.js";
import { ruleAbsence, type ReferrerRuleSite, type RuleAbsence, type RuleSiteKey } from "./rule-absence.js";
import { referrerRuleCandidates, referrerRuleFindings, referrerRuleReads, slotMayHoldJudged } from "./referrer-rule-relation.js";
import {
  browserExportAnnotationProblems,
  browserExportProblems,
  browserExportSites,
  schemaDeclaresBrowserExport,
} from "./browser-export-slot.js";
import { readBrowserEntries, type BrowserEntry } from "./module-browser.js";
import {
  BINDINGS_ANNOTATION,
  bindingContextProperties,
  bindingPathChain,
  findBindingSites,
  resolveBindingOrder,
  schemaAtChain,
} from "./cel-bindings.js";
import { CEL_RESERVED_WORDS, checkName } from "./identifier-name.js";
import { declarationNameFindings, validateIdentifierNames, writesJudgedNames } from "./validate-identifier-names.js";
import { rethrowPlacement, validateRethrowPlacement } from "./validate-rethrow-placement.js";
import { rethrowFindings } from "./rethrow-findings.js";
import { zoneRequirementFindings } from "./zone-requirement-findings.js";
import { throwsReading, type ThrowsReading } from "./throws-findings.js";
import { definitionResolver } from "./zone-kinds.js";
import { bodyWritingOf } from "./body-writer.js";
import { zoneRegionFindings } from "./zone-region-findings.js";
import { validateExtends } from "./validate-extends.js";
import { validateObservedStateMapping } from "./validate-observed-state-mapping.js";
import { validateImportAndSinkLogging, validateModuleDocumentLogging } from "./validate-logging.js";
import { validateControllerSelectorDocuments, validateModuleDocumentArtifact } from "./validate-module-artifact.js";
import { validateNativeEntries } from "./validate-native-entries.js";
import { validateSourceEntries } from "./validate-source-entries.js";
import { validateIncludePlacement } from "./validate-include-placement.js";
import { validateApplicationArguments } from "./validate-application-arguments.js";
import { kindHostPathDefaultFindings, validateLibraryHostPathDefaults } from "./validate-host-path-defaults.js";
import { untaggedInterpolationInManifests, untaggedInterpolationInLibraries, validateUntaggedInterpolation } from "./untagged-interpolation.js";
import { validateImportHostPaths } from "./validate-import-host-paths.js";
import { bindReaderOf, bindReaderOver } from "./bind-endpoints.js";
import { portBindPass, portListenerPass } from "./port-findings.js";
import { validatePortBinds } from "./validate-port-binds.js";
import { validatePortListeners } from "./validate-port-listeners.js";
import { validateImportInputs } from "./validate-import-inputs.js";
import {
  applicationInputsSlotSchema,
  applicationNeedRefFindings,
  childApplicationOf,
  declaringFileOf,
  validateApplicationInputs,
  type ApplicationInputsScope,
} from "./validate-application-inputs.js";
import { applicationSourceAnnotationProblems, readApplicationSourceSlot } from "./application-source-slot.js";
import { importInputsJoinSchema } from "./import-inputs.js";
import { validateKindDocumentMetadata, validateModuleDocumentMetadata } from "./validate-module-metadata.js";
import { validateRequires } from "./validate-requires.js";
import {
  filesOfModule,
  filesOfUnreadableModules,
  gateRefusals,
  loadedLibraryModuleDocuments,
  requiresGateInput,
  unreadableModuleRefusals,
} from "./requires-gate.js";
import { libraryOptionalReferences, omittedInputFindings, type LibraryReferences } from "./omitted-input-references.js";
import { importInputClasses } from "./import-input-classes.js";
import { isEntryOwned } from "./entry-ownership.js";
import { schemaAnnotationFindings, schemaProjectionDiagnostic, valueTypeSlotDiagnostic } from "./schema-annotation-diagnostics.js";
import { importHostPathFindings } from "./import-host-path-findings.js";
import { inputDefaultFindings, inputShapeLookup, kindDocumentFindings, kindDocumentsOf, moduleDocumentFindings } from "./document-findings.js";
import { NamedShapeReader, PLAIN_READER } from "./named-shape-reader.js";
import { BoundarySplit } from "./boundary-split.js";
import { DecidedInputAgreement, DecidedInputSplit } from "./decided-input-split.js";
import { namedShapeReferenceFinding, namedShapeReferenceSites, shapesNamedIn } from "./named-shape-references.js";
import { schemaCompileFindings } from "./schema-compile-findings.js";
import { moduleInputCycleDiagnostics, schemaInPlaceCycleFindings } from "./schema-in-place-cycle-findings.js";
import { withDrawnMapping } from "./mapping-body.js";
import { validateBaseMapping } from "./validate-base-mapping.js";
import {
  leftoverInputsSchemaFindings,
  refSlotWiringFindings,
  wiringSiteJudged,
  wiringSites,
} from "./validate-invocation-contract.js";
import { kindContractFindings } from "./kind-contract-findings.js";
import {
  callSiteContext,
  checkCallSite,
  type CallScopes,
  type CallSiteArguments,
  type StepInputIssue,
} from "./validate-step-inputs.js";
import { outputToIssuesAt, outputToTargetKeys, referenceOutputIssuesAt } from "./validate-reference-output.js";
import { HOLDER_MEMBER_UNDECLARED, undeclaredHolderMemberIssuesAt } from "./holder-members.js";
import { nestedInlineAnchors, validateNestedInline } from "./validate-nested-inline.js";
import { validateKindImplementation } from "./validate-kind-implementation.js";
import { isStartSlot, kindRoleMissingMessage } from "./role-roster.js";
import { templateDispatchRoleProblems } from "./template-dispatch-role.js";
import { validateReferences } from "./validate-references.js";
import { kindSatisfies, referentKindErrors } from "./reference-kind-check.js";
import {
  computedReferencePaths,
  isExportTarget,
  isResolutionTarget,
  loadedModulesOf,
  referenceSiteDiagnostics,
  referenceSiteScopeOf,
  scopeEntryDiagnostics,
  scopeEntryKindDiagnostics,
} from "./reference-site-diagnostics.js";
import {
  schemaFromDeclaredFailures,
  schemaFromFailureDiagnostic,
  schemaFromSiteDiagnostics,
} from "./schema-from-diagnostics.js";
import { stepInvokeFindings, stepInvokePlaces, stepInvokeShapeProblem } from "./step-invoke-diagnostics.js";
import { feedingSlots, isDispatchOnlySite, type ReachSite } from "./reach-sites.js";
import {
  formPlaces,
  formSiteOf,
  markerFormRefusals,
  refusalOf,
  validateInstanceReferenceForms,
  validateReferenceForms,
  validateTemplateBodyReferenceForms,
  type FormSite,
} from "./validate-reference-forms.js";
import { foundAt, Placement, provenanceOf, type CarriedCover } from "./placement.js";
import { isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration, readSuppliedResources } from "./resource-input.js";
import type { ModuleDocuments } from "./module-documents.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { optionalInputReferenceMessage, optionalInputReferences } from "./optional-input-references.js";
import { isKindDocument, kindDeclarationOf } from "./kind-declaration.js";
import { isKindExample } from "./kind-example.js";
import { needReadingsOf, type NeedReadings } from "./need-readings.js";
import { needTypeOf } from "./need-type.js";
import { keyedTranslationsOf } from "./keyed-translations.js";
import { importNeedsSlotSchema, needTableDiagnostics, registeredNeedTable } from "./validate-needs.js";
import { observesProblems } from "./observing-slot.js";
import { coReferrerCallProblems } from "./co-referrer-slot.js";
import { coReferrerKindIn, coReferrerScopedDiagnostics } from "./validate-co-referrers.js";
import { unreachedCoReferrerDiagnostics } from "./validate-unreached-co-referrers.js";
import { coReferrerStandIns } from "./co-referrer-stand-ins.js";
import { validateResourceInputs } from "./validate-resource-inputs.js";
import { optionalInputReferenceFindings, resourceInputFindings } from "./resource-input-findings.js";
import { templateBodyFindings } from "./template-body-findings.js";
import { needTableFindings } from "./need-table-findings.js";
import { validateExports } from "./validate-exports.js";
import { exportPass, moduleCallNamePass } from "./module-population-findings.js";
import { validateLibraryMigrations } from "./validate-library-migrations.js";
import {
  bodyReferenceKindMessage,
  bodyStringReferenceMessage,
  isBindingForward,
  stringReferenceFix,
  templateEntryChecks,
  templateEntryLabel,
  templateRefUnknownMessage,
  validateTemplateBody,
  type EntryFinding,
} from "./validate-template-body.js";
import { bodyDeclarationRequests, bodyEntryDeclarations } from "./template-body-lookup.js";
import { nearestName, withinSuggestionDistance } from "./nearest-name.js";
import { forEachStep, stepBodiesOf } from "./step-bodies.js";
import { valueAtSlotPlan, valueBranchOutcomeOf } from "./reference-field-map.js";
import { templateHandOversAt, type AnsweringSlot, type TemplateHandOver } from "./template-answer.js";
import { dispatchTargetOf, templateBodies } from "./template-body.js";
import {
  conditionedViewShownAs,
  templateViewShownAs,
  withBodyDispatchEdges,
  withConditionedBodyDispatchEdges,
  withConditionedTemplateDispatchEdges,
  withTemplateDispatchEdges,
} from "./template-dispatch-edges.js";
import {
  declaredScopes,
  outOfReachSentence,
  scopeMembers,
  type DeclaredScope,
} from "./scope-declarations.js";
import type { ScopeAddress, ScopeSite } from "./scope-address.js";
import {
  MANIFEST_READING,
  addressOf,
  importPathOf,
  importPathThrough,
  manifestNames,
  resolveReference,
  scopeReadAt,
  scopeSiteAtPath,
  ScopedNameResolver,
  type ReferenceName,
} from "./scoped-name-resolver.js";
import {
  buildForwardViews,
  buildTemplateForwardViews,
  templateRunnerOf,
  formatPath,
  nestedCandidatesOf,
  nestedConsumerManifest,
  placedViews,
  type BuiltView,
  selfForwardPath,
  linksWhere,
  templateForwardsOf,
  type TemplateForwardViews,
} from "./template-forward.js";
import { configuredDefinition, controllerConfiguration } from "./controller-configuration.js";
import { LoadReads, sameSchema } from "./load-reads.js";
import { isRecordingReads, readingFor, ReadRecorder, recordingReads, recordRead, recordUnread } from "./read-ledger.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { declareInScope, declaringScopeOf, scopeMemberOf, scopedImportsHeldBy } from "./scope-members.js";
import { scopeFieldsOf } from "./scope-fields.js";
import { TEMPLATE_FORWARD_DEFINITION_FIELDS, templateForwardComparison } from "./validate-template-forward.js";
import { validateUnusedDeclarations } from "./validate-unused-declarations.js";
import { validateModuleCallNames } from "./validate-module-call-names.js";
import { validateCallableInstances, validateCallableKindDocuments } from "./validate-callable-kinds.js";
import { validateCallableData } from "./validate-callable-data.js";
import { callableDataPass } from "./callable-data-findings.js";
import { coReferrerPasses } from "./co-referrer-findings.js";
import { targetDuplicatePass } from "./target-duplicate-findings.js";
import { dynamicSelectorPass } from "./dynamic-selector-findings.js";
import { neverRunPass } from "./observed-state-never-run-findings.js";
import { candidateOf } from "./observed-state-never-run.js";
import {
  scopedNameReachFinding,
  scopedNameReachJudged,
  scopedNameReachName,
  scopedNameReachSites,
} from "./validate-scope-reach.js";
import { libraryBrowserExportFindings, libraryTextKeyPlacementFindings } from "./library-document-findings.js";
import { kindAnnotationFindings } from "./kind-annotation-findings.js";
import { kindDocumentProblemDiagnostic, writtenKindDocumentProblem } from "./kind-document-problem.js";
import { libraryBlockDiagnostics } from "./validate-library-blocks.js";
import { applicationReexportDiagnostics } from "./reexport-selection.js";
import { validateLibraryBrowserExports } from "./validate-library-browser-exports.js";
import { validateLibraryScopedKindDocuments, validateScopedKindMembers, type KindDocumentKind } from "./validate-scoped-kind-documents.js";
import { openBodyReads, type NeededRead, type RunningDeclaration } from "./open-body-reads.js";
import type { OpenRead } from "./open-reads.js";
import { entryImports, importAnchoredDiagnostic, importReach, reachedInstances, type ImportReach } from "./reaching-import.js";
import { textSlotAccessorProblems } from "./text-slot-accessor.js";
import { textValuesProblems } from "./text-values.js";
import { scopePathSchema } from "./scope-path-schema.js";
import { misplacedTextKeys, textKeysProblems } from "./text-keys.js";
import { celTypeValueKind, schemaValueKind } from "./text-judgement.js";
import { validationSchemaOf } from "./validation-schema.js";
import { moduleLangOf } from "./module-lang.js";
import { JudgementRuleCost } from "./judgement-rules.js";
import { placeEvaluatedValues } from "./evaluated-values.js";
import { isJudgedDeclaration, judgedRelationFinding, onlyRulesJudged, relationFindingIdentity, withJudgedWithheld, withJudgementReading } from "./judged-declaration.js";
import {
  judgedCopy,
  judgementFindings,
  judgementPopulation,
  type DeclarationFinding,
  type DeclarationJudgement,
  type DeclarationPlacement,
  type JudgedLoad,
} from "./declaration-judgement.js";
import type { PreparedStandIn } from "./prepared-document.js";
import { withJudgementValidators } from "./validator-cache.js";
import { isForwardedDeclaration, isForwardedExport, isReExportedCopy } from "./forwarded-declaration.js";
import { frozenSchemaCopy } from "./frozen-kind-schema.js";
import { validateThrowsCoverage } from "./validate-throws-coverage.js";
import { readStepSlot } from "./step-slot.js";
import { writesNonTextKind } from "./document-kind-refusal.js";
import { carvedResult } from "./step-result-inference.js";
import { expansionCovers, readExpansionSites, type ExpansionReading } from "./expansion-sites.js";
import {
  bodyEntryCoverKey,
  bodyEntryCovers,
  settleBodyVerdicts,
  settleConditionedBodyVerdicts,
  coverKey,
  fileCoverKey,
  finishFindings,
  type PlacedFinding,
  type RefusalCover,
} from "./finishing-pipeline.js";
import { diagnosticIdentity, writtenPlaceOf } from "./diagnostic-identity.js";
import { expandChoices, relocatePath, type ChoiceExpansion } from "./choice-expansion.js";
import { withNarrowedLiterals } from "./narrowed-literals.js";
import {
  bodyChoiceSources,
  branchesOf,
  ownChoicesOf,
  ownChoiceSources,
  pathOf as choicePathOf,
  readChoices,
  STAND_IN,
  type ChoiceReading,
  type ConfigurationDiagnostic,
  type Decisions,
  type HeldReadValue,
  type ReadValue,
  type UnreachableBranch,
  type WrittenExpression,
} from "./choice-reading.js";
import type { ModuleRead } from "./decision-reads.js";
import {
  EVERYWHERE,
  expandUnion,
  holdingOf,
  isAlternatives,
  isEverywhere,
  meet,
  relocatorOf,
  takenAt,
  witnessDecider,
  type ChoiceDecider,
  type ChoiceStep,
  type ConditionedView,
  type ViewPlace,
  type ViewCrossing,
  type Holding,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type Forcing,
  type Projected,
  World,
  viewChainOf,
  worldText,
} from "./conditioned-expansion.js";
import {
  answersName,
  holdsWhole,
  doorCare,
  doorRequests,
  doorReferrers,
  doorResolution,
  DoorRefusal,
  holdingBeyond,
  holdsChoice,
  holdsContentOf,
  narrowingAt,
  narrowingOfReads,
  type InputReads,
  readValueInAt,
  valueInAt,
  type DoorCare,
  type DoorForwards,
  type DoorLayers,
  type DoorScope,
} from "./key-door.js";
import { UnionReferrers, type CarryingView, type ReferringPlace } from "./forward-view-referrers.js";
import { referredIdentity } from "./referred-identity.js";
import { compareCodePoints, FindingOrder } from "./finding-order.js";
import {
  analysisOrder,
  countNodes,
  KeyParts,
  partManifests,
  rankForwardViews,
  templateKeyOf,
  templateVariantsOf,
  type DeclarationPart,
  type RegionPart,
  type TemplateVariantOf,
} from "./key-parts.js";
import { TypedEnvironments } from "./typed-environments.js";
import { SiteContexts } from "./site-contexts.js";
import { ConditionedNameIndex } from "./conditioned-name-index.js";
import { declarationOf, listResolution, namesResolution, resolveReferenceOutcome, type NameResolution } from "./reference-resolution.js";
import { NOT_AN_INPUT, resourceInputBinding } from "./resource-input-binding.js";
import { listRequests, type DeclarationRequests, type EntryHolder, type ForwardEntry, type ReferringSlot } from "./declaration-requests.js";
import { entryCallBy } from "./entry-call.js";
import { derivedShapeOf } from "./derived-shape.js";
import { derivedShapeReader, derivedShapeSynthesis, isDerivedShapeCandidate } from "./derived-shape-reader.js";
import { namedShapeReading } from "./named-shape-reading.js";
import { unwrapInputContract } from "./holder-members.js";
import {
  declaredDefinitionOf,
  importersByModuleOf,
  type DeclaredDefinition,
  type DeclaredDefinitionScope,
  type ImportersByModule,
} from "./declared-definition.js";
import { scopeHolds, valueSchemaSlots } from "./value-schema-slot.js";
import { fieldPlace, placeAt, pointerReads, READS_IDENTITY, READS_WHOLE, type ReadPlace, type Referent, type ReferentPlace, type ReferentReads } from "./read-place.js";
import { valueDerivedSlot } from "./value-derived-contract.js";
import { type SlotOrigin } from "./cel-slot-origin.js";
import { unjudgedSchemaFindings, unreportedReferenceFindings, type UnresolvedSchemaReference } from "./schema-unjudged.js";
import { judgeSlotWith, type JoinSlot } from "./slot-fit-origins.js";
import { recordDocumentPlaces, type WrittenSchemaPlace } from "./schema-provenance.js";
import { withoutNull } from "./output-to-slot.js";
import { ConditionSpace, definitionDimensionKey, FALSE, TRUE, type Condition } from "./presence-condition.js";
import { composedThrough, type ViewBinding } from "./view-binding.js";
import { choiceScopeOf } from "./choice-scope.js";
import { reachedDefinitions, type ReachedDefinitions } from "./reached-definitions.js";
import {
  holdsTemplateConstructs,
  labelBodyFinding,
  representativeKeysIn,
  REPRESENTATIVE_KEY,
  spliceTarget,
  readTemplateDefinitions,
  type DefinitionProjection,
  type TemplateDefinitions,
} from "./template-definition-check.js";
import { emittedInlineName, parseKeys, pathText, TEMPLATE_BODY_FIELDS } from "./template-expansion.js";
import type { BodyAs } from "./placed-through-body.js";
import { readTemplateConsumers, type TemplateConsumers } from "./template-consumers.js";
import { heldEntryImports, type HeldEntryImport } from "./held-entry-imports.js";
import { LibraryValues, suppliedValueFindings } from "./supplied-value-findings.js";
import { substitutionFindings, type SubstitutionInputs, type SuppliedReference, type SuppliedThrower } from "./substitution-findings.js";
import { ModuleUnion } from "./settled-module.js";
import type { VaryingShapes } from "./varying-shapes.js";
import { createResolveCtx, resolveRefManifest, resolveThrowsUnion, type ResolveCtx } from "./resolve-throws-union.js";
import { consumerExpansionPass, type HeldRefusal, type LibraryExpansion, type NestedConsumer } from "./consumer-expansion-findings.js";
import { consumerBody, reportLead, type ConsumerLift } from "./template-consumer-expansion.js";
import { selfForwardMarker } from "./template-consumer-expansion.js";
import {
  ABSENT,
  assignmentKey,
  PRESENT,
  restrictConfigurations,
  type Assignment,
  type Dimension,
} from "./configuration-dimensions.js";
import {
  mergeConditionedDiagnostics,
  mergeConfigurationDiagnostics,
  type ConditionedFinding,
} from "./configuration-merge.js";
import type { InputNarrowing } from "./kernel-globals.js";
import {
  mayBodyEntries,
  writtenBodyEntryNames,
  templateBodySites,
  templateBodyUnits,
  type BodySitePlaces,
  type TemplateBodySite,
  type TemplateBodyUnit,
} from "./template-body-sites.js";
import {
  boundaryToken,
  fillBetween,
  isCarveToken,
  issueCarveToken,
  newCarveContext,
  SCHEMA_CARVE_KEYWORD,
  valueAtPointer,
  withCarveContext,
  type BoundaryFill,
  type CarveContext,
  type SchemaCarveSummary,
} from "./schema-carve.js";
import { CelJudge, copiedFinding, emptyCelFactMaps, foundUnplaced, replayCelFacts, type CelFactMaps, type CelSiteFacts } from "./cel-judge.js";
import { celSiteName, isBodySiteId } from "./cel-site-name.js";
import {
  solveCelSites,
  type CelOccurrenceFacts,
  type CelSiteVerdict,
  type CelRegion,
  type KeyCoverage,
  type KeyRequest,
  type EmptyKeyRequest,
  type SharedKeyRequest,
  type SharedRelationKeyRequest,
  type EmptyOwnKeyRequest,
  type EmptyRelationKeyRequest,
  type RelationSite,
  EMPTY_KEY_SITE,
  type OwnCarveRead,
  type OwnKeyRequest,
  type OwnReached,
  type OwnUnionRequest,
  type OwnVerdict,
  type CelSiteSolution,
  type SolvedKey,
  type OwnSolvedKey,
  type RelationKeyRequest,
  type RelationPairSubVerdictRequest,
  type RelationSubVerdict,
  type RelationSubVerdictRequest,
  type RelationVerdict,
  type WholeNameReader,
} from "./cel-site-solve.js";
import { carvedWhere, nestedPlacesOf, ownSiteHolding, type OwnSite } from "./own-check-sites.js";
import { carveOfStandIn, carveStandIn } from "./carved-place.js";
import type { CarveSummary, UnionPlaces, UnionPlan } from "./schema-findings-judge.js";
import type { UnionOutcome } from "./union-outcome.js";
import { relocatedRendering, rerootedQuotes, withQuotedPath, type WrittenPlace } from "./quoted-place.js";
import {
  everyOptionOf,
  manifestHolding,
  shallowMember,
  placeByUnionKeys,
  placeByProjectedKeys,
  positionsOf,
  regionSkeleton,
  valueAtKeys,
} from "./region-part.js";
import {
  isAtOrAbove,
  type DeclarationIdentity,
  type OwnGroup,
  type DependentRead,
  type DependentReads,
  type EnclosingMembers,
  type RelationDoor,
  type RelationFacts,
  type RelationFinding,
  type RelationInstance,
  type RelationalGroup,
  type SchemaGroup,
  type RelationReader,
  type RelationReaderScope,
  guardedReaders,
  type RelationReaderTable,
  type RelationReads,
  type RelationRegion,
  type RelationRuleInput,
  type RelationTarget,
} from "./relation-sites.js";
import {
  observingKeyCosts,
  reportAnalysisRun,
  reportKeyCost,
  reportIdentifierPass,
  reportOwnStage,
  reportPassBranch,
  reportRelationStage,
  reportBodyFinding,
  reportConditionedPass,
  inAnalysisStage,
  reportDocumentStage,
  withKeyOpen,
} from "./cel-site-judgements.js";

const RULE_SEVERITY = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  information: DiagnosticSeverity.Information,
} as const;

/** A referrer rule's report, at the place it names. */
function referrerRuleDiagnostic(report: ReferrerRuleDiagnostic): AnalysisDiagnostic {
  const diagnostic: AnalysisDiagnostic = {
    severity: RULE_SEVERITY[report.severity],
    code: report.code,
    source: SOURCE,
    message: report.message,
    data: {
      resource: {
        kind: report.manifest.kind,
        name: report.manifest.metadata?.name as string,
      },
      filePath: (report.manifest.metadata as { source?: string } | undefined)?.source,
      path: report.path,
      rule: report.rule,
    },
  };
  return report.path === undefined ? diagnostic : withQuotedPath(diagnostic, report.path);
}

/** One evaluation-time rule failure, re-anchored at the `imports:` entry that
 *  brought the declaring kind in; for a kind of the entry's own modules — or
 *  one no import names — the rule's own declaration is already the right line,
 *  so `fallback` carries it unchanged. */
function anchoredRuleFailure(
  reach: ReturnType<typeof importReach>,
  report: ResourceRuleDiagnostic | ReferrerRuleDiagnostic,
  declaringModule: string | undefined,
  fallback: AnalysisDiagnostic,
): AnalysisDiagnostic {
  const anchor = declaringModule ? reach.of(declaringModule) : undefined;
  if (!anchor) return fallback;
  return {
    severity: RULE_SEVERITY[report.severity],
    code: report.code,
    source: SOURCE,
    message: report.message,
    data: { filePath: anchor.filePath, path: anchor.path, rule: report.rule },
  };
}

/** Each referrer rule a kind document of the entry's own modules declares,
 *  by its declaring kind and code, in declaration order, with the report
 *  saying nothing met it. */
function referrerRuleTallyOf(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  defs: DefinitionRegistry,
  everyModule = false,
): Map<string, { order: number; report: AnalysisDiagnostic }> {
  const tally = new Map<string, { order: number; report: AnalysisDiagnostic }>();
  for (const m of manifests) {
    const declared = kindDeclarationOf(m);
    if (!declared || needTypeOf(declared) || keyedTranslationsOf(declared)) continue;
    const ownModule = (m.metadata as { module?: string } | undefined)?.module;
    if (!everyModule && ownModule && !rootModules.has(ownModule)) continue;
    // A rule's `referrer:` is quoted canonical, as the copy the registry holds reads.
    for (const rule of readReferrerRules((defs.withCanonicalKinds(m) as Record<string, unknown>).schema)) {
      tally.set(`${m.metadata?.module}.${m.metadata?.name}#${rule.code}`, {
        order: tally.size,
        report: referrerRuleDiagnostic(reportUnexercisedReferrerRule(m, rule)),
      });
    }
  }
  return tally;
}

/** The sentinels the expansion reader refuses as written. */
function refusedSentinels(expansion: ExpansionReading | undefined): ReadonlySet<unknown> {
  return new Set((expansion?.sites ?? []).filter((site) => site.refusal).map((site) => site.value));
}

/** The module instance a named shape at canonical `id` is read in from
 *  `within`, named by what is written there: `within`'s own instance where the
 *  shape is its module's; a `Telo.Import`'s own inputs in that import's
 *  instance; a shape `within` writes no reference to in the instance its
 *  kind's `extends:` chain leads to, else — of a module its kind's module
 *  reaches through its own imports — the one that module reaches it through;
 *  otherwise the instance of the alias `within` spells the shape's module
 *  through — its `kind:`, or a `telo://<Alias>/<Type>` it
 *  writes — or the one alias its module imports that module under. A site
 *  naming none of several reads no one instance (`NamedShapeReader.classesIn`). */
function shapeInstanceOf(
  id: string,
  within: ResourceManifest,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): readonly string[] {
  const own = importPathOf(within) ?? [];
  const named = parseCanonicalTypeSchemaId(id);
  const shapeModule = named?.moduleName;
  const metadata = (within.metadata ?? {}) as { module?: unknown; name?: unknown; resolvedModule?: unknown };
  if (within.kind === "Telo.Import" && metadata.resolvedModule === shapeModule && typeof metadata.name === "string") {
    return importPathThrough(within, metadata.name);
  }
  if (shapeModule === undefined || shapeModule === metadata.module) return own;
  const scope = moduleAliasScope(within.metadata, aliases, aliasesByModule);
  const candidates = scope.aliasesFor(shapeModule).filter((each) => each !== "Self");
  if (writtenShapeAliases(within, named!.typeName, candidates, false).length === 0) {
    const { typeName } = named!;
    const written = shapeNamesThroughAliases(within).some(({ alias, name }) => name === typeName && candidates.includes(alias));
    const throughKind =
      (written ? undefined : shapeInstanceThroughKinds(within, shapeModule, typeName, defs, { aliases, aliasesByModule })) ??
      kindModuleInstance(within, shapeModule, scope, aliasesByModule);
    if (throughKind) return throughKind;
  }
  if (candidates.length <= 1) return candidates[0] === undefined ? own : importPathThrough(within, candidates[0]);
  const written = writtenShapeAliases(within, named!.typeName, candidates);
  return written.length === 1 ? importPathThrough(within, written[0]!) : own;
}

/** The instance a shape of `shapeModule` is read in through `within`'s kind,
 *  where the kind is another module's that reaches `shapeModule` along one path
 *  of its own imports: the kind's module's instance, then that path. */
function kindModuleInstance(
  within: ResourceManifest,
  shapeModule: string,
  scope: AliasResolver,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): readonly string[] | undefined {
  if (typeof within.kind !== "string") return undefined;
  const dot = within.kind.indexOf(".");
  if (dot <= 0) return undefined;
  const kindAlias = within.kind.slice(0, dot);
  const kindModule = scope.moduleForAlias(kindAlias);
  if (kindModule === undefined || kindModule === (within.metadata as { module?: unknown } | undefined)?.module) return undefined;
  if (kindModule === shapeModule || scope.resolveKind(within.kind)?.startsWith(`${kindModule}.`) !== true) return undefined;
  const path = importAliasPath(kindModule, shapeModule, aliasesByModule);
  return path ? [...importPathThrough(within, kindAlias), ...path] : undefined;
}

/** The aliases among `candidates` `within` spells a reference to the shape
 *  `typeName` through: its `kind:`'s (unless `byKind` is false), and each
 *  `telo://<Alias>/<typeName>` it writes, as authored. */
function writtenShapeAliases(
  within: ResourceManifest,
  typeName: string,
  candidates: readonly string[],
  byKind = true,
): string[] {
  const out = new Set<string>();
  const kindAlias = typeof within.kind === "string" && within.kind.includes(".") ? within.kind.split(".")[0]! : undefined;
  if (byKind && kindAlias !== undefined && candidates.includes(kindAlias)) out.add(kindAlias);
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const ref = (node as { $ref?: unknown }).$ref;
    const writtenRef = authoredSchemaRef(node) ?? (typeof ref === "string" ? ref : undefined);
    const parsed = writtenRef === undefined ? null : parseTeloTypeRef(writtenRef.split("#")[0]);
    if (parsed && parsed.typeName === typeName && candidates.includes(parsed.authority)) out.add(parsed.authority);
    for (const [key, child] of Object.entries(node)) if (key !== "metadata") visit(child);
  };
  visit(within);
  return [...out];
}

/** The choices `path` passes through, each forced to the option it takes. */
function forcingAlong(path: readonly ChoiceStep[]): Forcing {
  const out = new Map<ExpansionSentinel, string | null>();
  for (const step of path) if (step.branch !== undefined) out.set(step.sentinel, step.branch);
  return out;
}

/** The definitions of the entry's own modules, each of which may declare
 *  rules. */
function ownRuleDeclarersOf(registration: DefinitionRegistration): ResourceManifest[] {
  return registration.definitions.filter(({ manifest }) => isEntryOwned(manifest, registration.rootModules)).map(({ manifest }) => manifest);
}

/** `body` run with a named-shape layer open on `defs` (`shared` deciding which
 *  shapes the shared registry takes); what the layer holds goes with it. */
function withShapeLayer<T>(defs: DefinitionRegistry, shared: (id: string) => boolean, body: () => T): T {
  defs.openShapeLayer(shared);
  try {
    return body();
  } finally {
    defs.closeShapeLayer();
  }
}

/** Registers, in the open named-shape layer, every shape some configuration
 *  varies as a key reads it: a shape the key names directly as the class it
 *  holds at `witness`, through the named-shape reader in the instance
 *  `within` reads it in; any other — a boundary — as its stand-in. The shapes
 *  it holds. */
function registerKeyShapeClasses(
  setup: KeySetup,
  scope: DoorScope,
  within: ResourceManifest,
  witness: World,
  carves: CarveContext,
  reads: readonly OwnCarveRead[],
  focus?: { readonly held: readonly string[] },
): ReadonlySet<string> {
  const reader = setup.namedShapes;
  const holds = new Set<string>();
  const read: WorldReader<Condition> = {
    holds: (held) => setup.union.space.holds(held, witness.assignment),
    taken: () => {
      throw new Error("internal: a named shape's class is read by its condition alone.");
    },
  };
  for (const id of setup.variantShapes) {
    // A sub-verdict reads its own shape and those held with it, no other; a
    // key, those it answers by name and those on the way to its anchor.
    const typeName = parseCanonicalTypeSchemaId(id)!.typeName;
    if (focus ? focus.held.includes(id) : answersName(scope, typeName) || scope.coverage.ways?.has(typeName) === true) {
      const held = reader.classIn(shapeInstanceOf(id, within, setup.defs, setup.aliases, setup.aliasesByModule), id, read);
      if (held) setup.defs.registerNamedTypeSchema(id, held.schema);
      holds.add(id);
      continue;
    }
    const standIn = boundaryStandIn(setup, id);
    const own = reads.filter((read) => read.id === id);
    setup.defs.registerNamedTypeSchema(id, own.length > 0 ? schemaCarveStandIn(standIn, own, carves) : standIn);
  }
  return holds;
}

/** Whether a sub-verdict's class reads anything at its inner boundary at
 *  `request.at` beyond its presence: the fill reading of the schema the
 *  sub-verdict validates with — focused on its position, its own class held,
 *  every other shape some configuration varies its stand-in — at that place. */
function readsBeyondPresence(
  setup: KeySetup,
  request: {
    readonly site: OwnSite;
    readonly witness: World;
    readonly focus: { readonly ref: string; readonly at: readonly (string | number)[]; readonly held: readonly string[] };
    readonly at: readonly (string | number)[];
    readonly carve: string;
  },
): boolean {
  const { defs } = setup;
  return reachAt(setup, request.witness, () =>
    withShapeLayer(defs, (id) => !setup.namedShapes.varies(id), () => {
      const scope: DoorScope = {
        site: request.site.id,
        union: setup.union,
        names: setup.names,
        witness: request.witness,
        coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
        care: setup.careAt(request.witness),
      };
      registerKeyShapeClasses(setup, scope, request.site.declaration.manifest, request.witness, newCarveContext(undefined), [], { held: request.focus.held });
      const schema = focusedSchema(request.focus.at, request.focus.ref);
      return fillReadingAt(schema, schema, (id) => defs.schemaForId(id), request.at.map(String), request.carve).beyondPresence;
    }),
  );
}

/** Each shape's stand-in with a boundary token at each node a reference names,
 *  by the stand-in: one schema in every door. */
const boundaryStandIns = new WeakMap<object, Record<string, any>>();

/** The stand-in of `id`, a boundary's token at each node a reference names
 *  into it: where a filling walk writes the boundary's fill. */
function boundaryStandIn(setup: KeySetup, id: string): Record<string, any> {
  const standIn = setup.shapeStandIns().get(id) ?? {};
  const known = boundaryStandIns.get(standIn);
  if (known) return known;
  const out = structuredClone(standIn);
  for (const pointer of setup.namedShapes.standInPointers().get(id) ?? ["#"]) {
    const node = schemaNodeAtPointer(out, pointer);
    if (node) node[SCHEMA_CARVE_KEYWORD] = boundaryToken(setup.defs, `${id}${pointer}`);
  }
  boundaryStandIns.set(standIn, out);
  return out;
}

/** A deep copy of a stand-in, each token kept as it is. */
function copyKeepingTokens(value: unknown): unknown {
  if (value === null || typeof value !== "object" || isCarveToken(value)) return value;
  if (Array.isArray(value)) return value.map(copyKeepingTokens);
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, copyKeepingTokens(member)]));
}

/** The node of a stand-in `document` at the `#`-prefixed `pointer`. */
function schemaNodeAtPointer(document: Record<string, any>, pointer: string): Record<string, any> | undefined {
  let node: any = document;
  const body = pointer.replace(/^#/, "");
  const segments = body === "" || body === "/" ? [] : body.split("/").slice(1);
  for (const raw of segments) {
    const segment = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (node === null || typeof node !== "object") return undefined;
    node = Array.isArray(node) ? node[Number(segment)] : node[segment];
  }
  return node !== null && typeof node === "object" && !Array.isArray(node) ? node : undefined;
}

/** `standIn` with the `schemaCarve` keyword at the node each of `reads` names,
 *  its token issued by `carves` and its summary at each position entered in
 *  the door's table. */
function schemaCarveStandIn(standIn: Record<string, any>, reads: readonly OwnCarveRead[], carves: CarveContext): Record<string, any> {
  const out = copyKeepingTokens(standIn) as Record<string, any>;
  const tokens = new Map<string, object>();
  for (const read of reads) {
    const carve = `${read.id}${read.pointer}`;
    let node: any = out;
    const body = read.pointer.replace(/^#/, "");
    const segments =
      body === "" || body === "/"
        ? []
        : body
            .split("/")
            .slice(1)
            .map((segment) => decodeURIComponent(segment).replace(/~1/g, "/").replace(/~0/g, "~"));
    segments.forEach((segment, i) => {
      const list = /^\d+$/.test(segments[i + 1] ?? "");
      if (Array.isArray(node)) {
        const index = Number(segment);
        while (node.length <= index) node.push({});
        node = node[index] ??= list ? [] : {};
      } else node = node[segment] ??= list ? [] : {};
    });
    let token = tokens.get(carve);
    if (!token) tokens.set(carve, (token = issueCarveToken(carves, carve)));
    node[SCHEMA_CARVE_KEYWORD] = token;
    let table = carves.table.get(carve);
    if (!table) carves.table.set(carve, (table = new Map()));
    table.set(keysPointer(read.at), read.summary);
  }
  return out;
}

/** The JSON Pointer of `keys`. */
function keysPointer(keys: readonly (string | number)[]): string {
  return keys.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

/** What `judge` finds at `manifest`, each finding naming it. */
function eachFoundAt(manifest: ResourceManifest, judge: (found: AnalysisDiagnostic[]) => void): AnalysisDiagnostic[] {
  const found: AnalysisDiagnostic[] = [];
  judge(found);
  return found.map((d) => copiedFinding(d, foundAt(d, manifest)));
}

/** The code of a probe placement moves to find where a place is written. */
const PLACEMENT_PROBE = "PLACEMENT_PROBE";

/** The name of the site an expression's probe stands for, once placed: where
 *  placement reports it — a place a view's body wrote, which has no written
 *  place, at its consumer's own. */
function placedSiteName(at: AnalysisDiagnostic): string | undefined {
  const data = at.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown };
  if (typeof data.path !== "string") return undefined;
  const holder = { kind: data.resource?.kind, name: data.resource?.name, source: data.filePath };
  return celSiteName(holder, provenanceOf(at)?.bodyEntry ? undefined : data.path, data.path);
}

/** Whether a forward view's place, at union keys, holds a value its upstream
 *  evaluated before forwarding it: no expression of the view there. */
type ViewEvaluation = (view: ConditionedView, place: ViewPlace) => boolean;

/** The bodies declarations written in other bodies run, as `witness` decides
 *  their choices, and in `read` every dimension deciding one that was asked for. */
function nestedBodiesAt(setup: KeySetup, witness: World, shapes: NamedShapeLookup): { readonly bodyAs: BodyAs; readonly read: ReadonlySet<string> } {
  const { space } = setup.union;
  const read = new Set<string>();
  const atWitness = (outcomes: ReturnType<ChoiceReading["readOutcomes"]>) => {
    for (const { condition } of outcomes ?? []) for (const key of space.readBy(condition)) read.add(key);
    return outcomes?.find(({ condition }) => space.holds(condition, witness.assignment));
  };
  const consumers = readTemplateConsumers({
    manifests: [],
    names: namesResolution([]),
    registry: setup.defs,
    shapes,
    aliases: setup.aliases,
    aliasesByModule: setup.aliasesByModule,
    rootModules: new Set(setup.rootModules),
    decidedValue: (holder, source) => atWitness(setup.choices.partialOutcomes(holder, source, space)),
    decidedRead: (runner, each) => atWitness(setup.choices.readOutcomes(runner, each, space)),
  });
  return { read, bodyAs: (entry, runner) => consumers.expansionOf(entry, runner)?.expansion.definition as ResourceDefinition | undefined };
}

/** The findings of one CEL site as its verdict holds them, each placed. */
function celVerdictOf(
  found: readonly AnalysisDiagnostic[],
  placed: (found: AnalysisDiagnostic[]) => AnalysisDiagnostic[],
): Pick<CelSiteVerdict, "diagnostics" | "unplaced"> {
  const unplaced = found.filter(foundUnplaced);
  if (unplaced.length === 0) return { diagnostics: placed([...found]) };
  return { diagnostics: placed(found.filter((d) => !foundUnplaced(d))), unplaced: placed(unplaced) };
}

/** Every value an expression or a template body's read takes, each with the
 *  configurations giving it, or the open reads it depends on there; undefined
 *  before the configurations are known. */
interface ConfigurationValues {
  valueOutcomes(holder: ResourceManifest, source: string): readonly HeldReadValue[] | undefined;
  readOutcomes(runner: ResourceManifest, read: ModuleRead): readonly HeldReadValue[] | undefined;
}

/** What of a module document declares nothing by the kinds it names: what it
 *  asks for or hands on. */
const NAMES_KINDS_ALONE: ReadonlySet<string> = new Set(["kind", "metadata", "imports", "needs", "resources", "exports"]);

/** What is asked before the configurations are known: what is read, no value. */
const UNDECIDED_VALUES: ConfigurationValues = { valueOutcomes: () => undefined, readOutcomes: () => undefined };

/** The entry's consumers expanded over every configuration at once, the
 *  consumers written inside a declaration of the union, and the expansion read
 *  where `holds` says (at a branch no configuration takes, its witness),
 *  `only` the consumers given. */
interface LiftedConsumers {
  readonly lifted: TemplateConsumers;
  readonly nested: ReadonlyMap<ResourceManifest, NestedConsumer>;
  expandIn(holds?: (holding: Holding) => boolean, only?: ReadonlySet<ResourceManifest>): TemplateConsumers;
  /** Each library instance `entries` reach, its own consumers expanded over
   *  the entry's configurations. */
  libraries(entries: readonly HeldEntryImport[]): LibraryExpansion[];
  /** What the bodies the entry's declarations and each library instance
   *  `entries` reach run need of what an import binds openly, and the
   *  expressions read on the way. */
  openReads(entries: readonly HeldEntryImport[]): ReturnType<typeof openBodyReads>;
}

/** `manifests` and each imported library's `callsCoReferrers` holders and
 *  co-referrers (`co-referrer-stand-ins.ts`): the fan-out is closed-world at the
 *  root, so the union holds them as every configuration's run does. */
function withCoReferrerStandIns(
  manifests: ResourceManifest[],
  registry: AnalysisRegistry,
  libraries: AnalysisOptions["moduleDocuments"],
): ResourceManifest[] {
  const context = registry._context();
  const standIns = coReferrerStandIns(manifests, libraries ?? [], {
    defs: context.definitions!,
    aliases: context.aliases!,
    aliasesByModule: context.aliasesByModule ?? new Map(),
  });
  return standIns.length > 0 ? [...manifests, ...standIns] : manifests;
}

/** What every key's environment reads, built once per analysis: the
 *  registries the registration filled, the union, name resolution over it,
 *  and what no configuration varies. */
interface KeySetup {
  readonly manifests: ResourceManifest[];
  readonly options: AnalysisOptions | undefined;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly libraries: ReturnType<typeof libraryDeclarations>;
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  readonly templates: TemplateDefinitions | undefined;
  readonly expansion: ExpansionReading | undefined;
  /** Whether a written document holds a template construct. */
  readonly templated: boolean;
  /** The definitions whose bodies the analysis reads. */
  readonly reached: ReachedDefinitions;
  readonly union: ConditionedExpansion;
  /** The union's forward views. */
  readonly views: ReadonlySet<ConditionedDeclaration>;
  /** The union's forward views by the declaration each was built from. */
  readonly viewsByUpstream: ReadonlyMap<ConditionedDeclaration, readonly ConditionedView[]>;
  readonly names: ConditionedNameIndex;
  /** What a key judged at a witness holds fixed: over the configurations kept
   *  where no branch is forced, over the whole space where one is. */
  readonly careAt: (witness: World) => DoorCare;
  /** Whether a module document varies outside its `targets:`. */
  readonly moduleDocumentsVary: boolean;
  readonly choices: ChoiceReading;
  /** The one reader of the named shapes: the shared registry holds each one it
   *  says no configuration varies. */
  readonly namedShapes: NamedShapeReader;
  /** The stand-in of every named shape: what an own-check key reads a
   *  boundary reference to a shape some configuration varies as. */
  readonly shapeStandIns: () => ReadonlyMap<string, Record<string, any>>;
  /** A named shape some configuration varies, every option kept: what a
   *  relation reader finding sites walks. */
  readonly censusShape: (id: string) => Record<string, any> | undefined;
  /** The named shapes some configuration varies, as the reader's classes:
   *  what every reference reach a key or the census reads goes through. */
  readonly varying: VaryingShapeClasses<Condition> | undefined;
  /** Each declaration normalized once per distinct content and outcomes. */
  readonly parts: KeyParts;
  /** What references a declaration through what is written inline and what is
   *  forwarded: the reader the key solver classes by too. */
  readonly referrers: UnionReferrers;
  /** The union's declarations by name, in union order. */
  readonly byName: ReadonlyMap<string, readonly ConditionedDeclaration[]>;
  readonly moduleDocuments: readonly ConditionedDeclaration[];
  /** Each module document's shared globals base: the document but its
   *  `targets:` — which hold every choice a module document may — normalized
   *  once and read by every key as one identity. */
  readonly moduleBases: (witness: World) => readonly ResourceManifest[];
  /** Each declaring module's globals, built once, a key's narrowed entries laid
   *  over them. */
  readonly globalsOverlays: ModuleGlobalsOverlays;
  /** What each module document's `needs` reads as, built once. */
  readonly needReadings: NeedReadings;
  /** Whether a check's reads of a module input agree across the ways its
   *  dimensions decide it. */
  readonly inputAgreement: DecidedInputAgreement;
  /** The kind documents and the imports. */
  readonly kindsAndImports: readonly ConditionedDeclaration[];
  readonly writtenRefusals: ReadonlySet<AnalysisDiagnostic>;
  readonly libraryManifests: ReadonlyMap<string, ResourceManifest[]>;
  /** Every key's typed CEL environments, by content. */
  readonly typedEnvironments: TypedEnvironments;
  /** Every key's sites' contexts, derived once per distinct context. */
  readonly siteContexts: SiteContexts;
  /** The module functions of the union, one index every key reads by class. */
  readonly functions: ModuleFunctionIndex;
  /** Every import of the union, by the module it loads. */
  readonly importersByModule: ImportersByModule;
  /** The named shapes some configuration varies, by id: each read in a layer
   *  of a key's own. */
  readonly variantShapes: readonly string[];
  /** The scoped imports the union's declarations write, each with where it is
   *  present, read once. */
  scopedImportIndex?: ScopedImportIndex;
  /** The one reading of every declaration's throws sites: the throws stage
   *  and every key's catch ladder read a declaration holding no choice as
   *  written, once. */
  readonly throwsSites: ThrowsSites;
  /** The catch ladder over the one configuration of a space where nothing
   *  varies, built over the empty key's door at its first use: the empty
   *  key's CEL scope rule and the throws stage read one. */
  emptyKeyLadder?: CatchLadder;
}

/** What one analysis over every configuration reads: the union of every
 *  configuration's expansion over the whole space, and the configurations it
 *  keeps — the care of every key some configuration holds. */
export interface AnalysisReading {
  readonly union: ConditionedExpansion;
  readonly universe: Condition;
}

let analysisReadingObserver: ((reading: AnalysisReading) => void) | undefined;

/** Observe what every analysis reads until the returned function is called. */
export function observeAnalysisReadings(listener: (reading: AnalysisReading) => void): () => void {
  analysisReadingObserver = listener;
  return () => {
    if (analysisReadingObserver === listener) analysisReadingObserver = undefined;
  };
}

function reportAnalysisReading(reading: AnalysisReading): void {
  analysisReadingObserver?.(reading);
}

/** The template variant of each template definition one key holds. */
interface TemplateVariantsView {
  get(key: string): TemplateVariantOf | undefined;
  readonly size: number;
  values(): Iterable<TemplateVariantOf>;
}

/** One key's declarations, normalized as an analysis normalizes them. */
/** What one configuration's analysis found. */
/** The kind-document stages the registration loop's findings are, each judged once. */
const KIND_LOOP_STAGES: readonly DocumentStage[] = [
  "kindRole",
  "kindRefSlots",
  "kindSlotAnnotations",
  "kindZoneSlots",
  "kindRules",
  "kindValueTypes",
];

interface ConfigurationAnalysis {
  diagnostics: AnalysisDiagnostic[];
  /** The refusals whose consequences the run's findings hold only where they
   *  do not: the consumer expansions' and the expansion reader's. */
  refusals: readonly RunRefusals[];
  /** What the run's declarations read of one another, where it recorded that. */
  loadReads?: LoadReads;
  /** Whether the run's own observed-state index holds a declaration that reports. */
  reportsObservedState?: boolean;
  /** The rule verdicts of a run that judges them itself, which the finishing
   *  step decides as that run reads them. */
  ruleReports?: RuleReports;
  /** What the written checks of a whole run find in each dependency template
   *  definition it reaches: never reported, they feed the template-definitions
   *  cover. */
  dependencyDefinitionFindings?: AnalysisDiagnostic[];
}

interface KeyNormalization {
  /** The key's own declarations and its forward views, in analysis order. */
  readonly allManifests: ResourceManifest[];
  /** What the key holds of forward views of the union, as regions: nothing
   *  publishes them. */
  readonly viewManifests: readonly ResourceManifest[];
  /** Where each of {@link viewManifests} stands in the layout a run's door
   *  lists forward views in — every view in the union's view order, then what
   *  each view's slots drew out of it, view by view — as `[0, view]` or
   *  `[1, view, drawn]`. */
  readonly layout: ReadonlyMap<ResourceManifest, readonly number[]>;
  /** Both layers, name resolution over them included. */
  readonly layers: DoorLayers;
  /** A declaration's referrers beyond the layers' references. */
  readonly forwards: DoorForwards;
  readonly scopeMembers: ScopeMembers;
  readonly templateVariants: TemplateVariantsView;
  readonly consumers: ReturnType<typeof readTemplateConsumers> | undefined;
  readonly forwardViews: ReturnType<typeof buildTemplateForwardViews> | undefined;
  /** The site's own declaration — or its region, where the key holds one in
   *  its place — and every declaration drawn out of it. */
  readonly group: ReadonlySet<ResourceManifest>;
  /** The same, in analysis order, its forward views last. */
  readonly groupManifests: readonly ResourceManifest[];
  /** The declaration of the site, or its region, as written — before
   *  extraction and reference resolution. */
  readonly raw: ResourceManifest | undefined;
  /** Diagnostics about the key's declarations, at the place each is written. */
  placed(found: AnalysisDiagnostic[]): AnalysisDiagnostic[];
  /** The same, short of a forward view's own place map: a finding about a
   *  view, or about what its slots drew out, at its place in the view. */
  inViews(found: AnalysisDiagnostic[]): AnalysisDiagnostic[];
  /** Every forward view the key holds — built in its door, or held as a
   *  region of the union — with the consumer its findings are reported at. */
  readonly views: readonly ViewOrigin[];
  /** The nodes of the declarations and regions normalized for the key, beside
   *  the shared layer — counted only while key costs are observed. */
  readonly nodes: number;
  /** Of {@link nodes}, those of the regions held of declarations reached by
   *  name, and their extent counted from the union as written. */
  readonly byName: { readonly nodes: number; readonly extent: number };
  /** Each declaration reached by name it normalized whole that is no named
   *  shape, as `<reader>:<name>` — counted only while key costs are observed. */
  readonly wholeByName: readonly string[];
  /** What the door's module documents request answers. */
  readonly moduleDocuments: readonly ResourceManifest[];
}

/**
 * A kind document never varies, and a top-level import never varies in its
 * alias, kind, source or integrity: a choice inside a kind document outside
 * its template body is refused, one at an import's own field is refused by the
 * loader, and either as a branch is refused, so kinds and aliases resolve once
 * for every configuration. An import's inputs are values chosen per option.
 * Anything else here is an internal error.
 */
const IMPORT_LOADER_FIELDS: ReadonlySet<string> = new Set(["kind", "metadata", "source", "integrity"]);

function assertInvariantKindDocuments(union: ConditionedExpansion): void {
  for (const declaration of union.declarations) {
    const isImport = declaration.manifest.kind === "Telo.Import";
    if (!isKindDocument(declaration.manifest) && !isImport) continue;
    const varies =
      declaration.condition !== TRUE ||
      Object.entries(declaration.manifest).some(
        ([key, field]) =>
          !(declaration.manifest.kind === "Telo.Definition" && TEMPLATE_BODY_FIELDS.includes(key)) &&
          !(isImport && !IMPORT_LOADER_FIELDS.has(key)) &&
          holdsChoice(field),
      );
    if (varies) {
      throw new Error(
        `internal: the ${isKindDocument(declaration.manifest) ? "kind document " : ""}${String(declaration.manifest.kind)} '${String(declaration.manifest.metadata?.name)}' varies between configurations.`,
      );
    }
  }
}

/** Every qualified module call a parsed expression makes. */
function qualifiedCallsOf(root: CelNode): string[] {
  const out: string[] = [];
  const visit = (node: CelNode): void => {
    const call = moduleCallOf(node);
    if (call) out.push(call.qualified);
    for (const child of childNodes(node)) visit(child);
  };
  visit(root);
  return out;
}

/** Every template definition `declarations` hold that the analysis reads,
 *  read once, or undefined when none holds a construct. */
function readTemplatesOf(
  declarations: ResourceManifest[],
  registry: AnalysisRegistry,
  choices: ChoiceReading,
  reached: ReachedDefinitions,
): TemplateDefinitions | undefined {
  const read = declarations.filter((m) => m.kind !== "Telo.Definition" || reached.has(m));
  if (!read.some(holdsTemplateConstructs)) return undefined;
  const scope = registry._context();
  return readTemplateDefinitions({
    manifests: read,
    choices,
    reading: readExpansionSites(read, [], scope.definitions!, scope.aliases, scope.aliasesByModule, true),
    registry: scope.definitions!,
    aliases: scope.aliases!,
    aliasesByModule: scope.aliasesByModule ?? new Map(),
  });
}

/** The template definitions an analysis over `declarations` reads. */
function reachedDefinitionsOf(
  declarations: readonly ResourceManifest[],
  registry: AnalysisRegistry,
  libraries: AnalysisOptions["moduleDocuments"],
): ReachedDefinitions {
  const scope = registry._context();
  const entryModules = new Set(
    declarations.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m) as string),
  );
  return reachedDefinitions(
    declarations,
    scope.definitions!,
    scope.aliases!,
    scope.aliasesByModule ?? new Map(),
    entryModules,
    loadedLibraryDeclarations(entryModules, libraries),
  );
}

/** The declarations of every library the entry loads. */
function loadedLibraryDeclarations(
  entryModules: ReadonlySet<string>,
  libraries: AnalysisOptions["moduleDocuments"],
): ResourceManifest[] {
  return (libraries ?? []).filter((d) => !entryModules.has(d.module)).flatMap((d) => d.manifests);
}

/**
 * What the written checks of a template definition find in each dependency
 * definition the analysis reaches — its reference forms, and, where no pass
 * table judges it (`templateBody`), what its text alone decides of its body —
 * read as written, once. Never reported: they feed the template-definitions
 * cover.
 */
function dependencyDefinitionPasses(
  manifests: readonly ResourceManifest[],
  scope: { readonly defs: DefinitionRegistry; readonly aliases: AliasResolver; readonly aliasesByModule: Map<string, AliasResolver> },
  reached: ReachedDefinitions,
  templateBody: boolean,
): AnalysisDiagnostic[] {
  const dependencies = manifests.filter((m) => m.kind === "Telo.Definition" && reached.has(m) && !reached.isOwn(m));
  if (dependencies.length === 0) return [];
  const { defs, aliases, aliasesByModule } = scope;
  const rootModules = new Set(manifests.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m) as string));
  const out: AnalysisDiagnostic[] = [];
  if (templateBody) {
    for (const definition of dependencies) reportKeyCost({ kind: "pass-reading", pass: "templateBody", declaration: definition });
    const judged = new Set(dependencies);
    out.push(
      ...validateTemplateBody([...manifests], defs, aliases, aliasesByModule, rootModules, undefined, (m) => judged.has(m)).filter(
        (d) => !holdsRepresentativeKey(d),
      ),
    );
  }
  for (const definition of dependencies) {
    reportKeyCost({ kind: "pass-reading", pass: "referenceForms", declaration: definition });
    // Judged as a declaration of its own module, which a forwarded one is not.
    const metadata = { ...(definition.metadata as Record<string, unknown>) };
    delete metadata.forwardedExport;
    delete metadata.forwardedInternal;
    delete metadata.forwardedShape;
    out.push(...validateReferenceForms([{ ...definition, metadata } as ResourceManifest], defs, aliases, aliasesByModule));
  }
  return out;
}

/** What the passes read with its body left out: every definition whose body is
 *  read lifted, and every dependency's holding a construct the analysis does
 *  not reach, whose body nothing reads. */
function bodyBlindDefinitions(
  declarations: readonly ResourceManifest[],
  templates: TemplateDefinitions | undefined,
  reached: ReachedDefinitions,
): Set<ResourceManifest> | undefined {
  const out = new Set(templates?.definitions ?? []);
  for (const m of declarations) {
    if (m.kind === "Telo.Definition" && !reached.has(m) && holdsTemplateConstructs(m)) out.add(m);
  }
  return out.size > 0 || templates ? out : undefined;
}

/** The one condition space an analysis reads: the configuration dimensions,
 *  then every template definition's own. */
function analysisSpace(dimensions: readonly Dimension[], templates: TemplateDefinitions | undefined): ConditionSpace {
  return new ConditionSpace([...dimensions, ...(templates?.dimensions ?? [])]);
}

/** The template definition whose body a diagnostic is about, where its body
 *  holds a construct. */
function definitionFindingOf(diagnostic: AnalysisDiagnostic, templates: TemplateDefinitions): ResourceManifest | undefined {
  const data = diagnostic.data as
    | { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown }
    | undefined;
  if (data?.resource?.kind !== "Telo.Definition" || typeof data.path !== "string") return undefined;
  const root = data.path.split(/[.[]/)[0]!;
  if (!TEMPLATE_BODY_FIELDS.includes(root)) return undefined;
  const definition = templates.definitions.find((d) => {
    const meta = d.metadata as { name?: unknown; source?: unknown } | undefined;
    return meta?.name === data.resource!.name && meta?.source === data.filePath;
  });
  return definition;
}

/** What a run holds of a definition whose body is read lifted: the
 *  definition with each template body field it writes held empty — present,
 *  so what the definition declares is read as written, and holding nothing a
 *  pass could enter. The same copy every run. */
const runCopies = new WeakMap<ResourceManifest, ResourceManifest>();
function withoutTemplateBody(definition: ResourceManifest): ResourceManifest {
  let copy = runCopies.get(definition);
  if (!copy) {
    const fields: Record<string, unknown> = { ...definition };
    for (const field of TEMPLATE_BODY_FIELDS) {
      if (fields[field] !== undefined) fields[field] = Object.freeze(Array.isArray(fields[field]) ? [] : {});
    }
    copy = fields as ResourceManifest;
    runCopies.set(definition, copy);
  }
  return copy;
}

/** What a schema pass says about a splice's representative key at the
 *  definition: which key an element emits is the consumer's to decide. */
function holdsRepresentativeKey(d: AnalysisDiagnostic): boolean {
  return atRepresentativeKey({ message: d.message, path: (d.data as { path?: unknown } | undefined)?.path });
}

/** Whether a finding's place or text names a splice's representative key. */
function atRepresentativeKey(finding: { readonly message: string; readonly path?: unknown }): boolean {
  // A family's representative member is named `<family>[⟨key⟩]`, which is a
  // member's identity rather than a splice's placeholder key.
  const placeholder = finding.message.split(`[${REPRESENTATIVE_KEY}]`).join("").includes(REPRESENTATIVE_KEY);
  return placeholder || (typeof finding.path === "string" && finding.path.includes(REPRESENTATIVE_KEY));
}

function isUnderPath(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`);
}

function sameDataPath(a: AnalysisDiagnostic, b: AnalysisDiagnostic): boolean {
  const pa = (a.data as { path?: unknown; filePath?: unknown } | undefined) ?? {};
  const pb = (b.data as { path?: unknown; filePath?: unknown } | undefined) ?? {};
  return pa.path === pb.path && pa.filePath === pb.filePath && b.message.startsWith(a.message);
}

/** The key a template definition's variant is found by, whichever copy of the
 *  definition a pass holds. */
/**
 * The loop bindings in scope at `path` of a templated definition's expanded
 * body. An inline declaration an emitted item holds is extracted into an entry
 * of its own, so a path inside that entry is carried back to the place the
 * declaration was written — through any chain of extractions — before the
 * loops it stands in are read.
 */
function loopBindingsAtPath(
  variant: DefinitionProjection,
  definition: { resources?: unknown },
  path: string,
): Record<string, Record<string, any>> | undefined {
  const direct = variant.bindingsAt(path);
  if (direct) return direct;
  const entries = Array.isArray(definition.resources) ? (definition.resources as any[]) : [];
  let keys = parseKeys(path);
  for (let guard = 0; guard < entries.length + 1; guard++) {
    if (keys[0] !== "resources" || typeof keys[1] !== "number") return undefined;
    const origin = entries[keys[1]]?.metadata?.xTeloOrigin as
      | { parentName?: string; keysFromParent?: (string | number)[]; parentKind?: string }
      | undefined;
    if (!origin?.keysFromParent) return undefined;
    const parent = entries.findIndex((e) => e?.metadata?.name === origin.parentName);
    if (parent < 0) return undefined;
    keys = ["resources", parent, ...origin.keysFromParent, ...keys.slice(2)];
    const found = variant.bindingsAt(pathText(keys));
    if (found) return found;
  }
  return undefined;
}

import { applicationTexts, TextLanguageScope, validateTexts } from "./validate-texts.js";
import { textFindings } from "./text-findings.js";
import type { TextFragment } from "./text-slot.js";

/** One schema per text fragment, frozen, so its validator is compiled once and
 *  kept through every declaration judgement (`validator-cache.ts`). */
const TEXT_FRAGMENT_SCHEMAS: Readonly<Record<TextFragment, Record<string, any>>> = {
  Message: frozenSchemaCopy({ $ref: manifestFragmentRef("Message") }),
  Text: frozenSchemaCopy({ $ref: manifestFragmentRef("Text") }),
  TextCatalog: frozenSchemaCopy({ $ref: manifestFragmentRef("TextCatalog") }),
};

const SELF_PREFIX = "Self.";

/**
 * `StaticAnalyzer.analyze()` requires `metadata.source` (non-empty) and
 * `metadata.sourceLine` (number) on every non-system manifest — see the
 * JSDoc on `analyze()`. Production callers stamp these via the `Loader` /
 * `flattenForAnalyzer` / `emitDocsFor` paths; programmatic callers (tests,
 * scripts) should pre-process inputs with `withSyntheticPositions(...)`.
 * Surfacing the violation here turns silent dedup misbehaviour into a
 * loud, actionable error.
 */
function assertManifestPositions(manifests: ResourceManifest[]): void {
  for (let i = 0; i < manifests.length; i++) {
    const m = manifests[i];
    if (isKindDocument(m)) continue;
    const meta = m.metadata as { source?: string; sourceLine?: number } | undefined;
    const okSource = typeof meta?.source === "string" && meta.source.length > 0;
    const okLine = typeof meta?.sourceLine === "number";
    if (okSource && okLine) continue;
    const label = `${m.kind}/${m.metadata?.name ?? "(unnamed)"}`;
    const missing = [
      !okSource ? "metadata.source" : null,
      !okLine ? "metadata.sourceLine" : null,
    ]
      .filter(Boolean)
      .join(" and ");
    throw new Error(
      `StaticAnalyzer.analyze(): manifest #${i} (${label}) is missing ${missing}. ` +
        `Real callers stamp positions automatically; programmatic callers ` +
        `(tests, ad-hoc scripts) should pass inputs through ` +
        `\`withSyntheticPositions(manifests)\` before calling analyze().`,
    );
  }
}

/** Resolve an alias-prefixed kind value (e.g. `Self.Encoder` or `Acme.Model`)
 *  to its canonical form. `Self.<Name>` resolves to `<ownModule>.<Name>` —
 *  the magic alias for "this library's own module" — and other prefixes
 *  resolve through the declaring file's Telo.Import aliases. */
function resolveSelfOrAlias(
  value: string,
  ownModule: string | undefined,
  scopeResolver: AliasResolver,
): string | undefined {
  if (value.startsWith(SELF_PREFIX) && ownModule) {
    return `${ownModule}.${value.slice(SELF_PREFIX.length)}`;
  }
  return scopeResolver.resolveKind(value);
}

const SOURCE = "telo-analyzer";

/** How to name the owner of a resolved contract in a diagnostic. When the
 *  contract came from the definition's direct parent, echo the author's own
 *  spelling (`extends: Acme.Provider`) — that is the text they can find in
 *  their file. A contract inherited from further up the chain isn't written
 *  anywhere in this file, so the canonical `module.Kind` is what locates it. */
function contractOwnerLabel(
  definition: Record<string, any>,
  contract: { declaredBy?: ResourceDefinition },
): string {
  const declaredBy = contract.declaredBy;
  if (!declaredBy || declaredBy === (definition as unknown as ResourceDefinition)) {
    return String(definition.metadata?.name ?? definition.kind);
  }
  const parentSpelling = definition.extends as string | undefined;
  const canonical = `${declaredBy.metadata.module}.${declaredBy.metadata.name}`;
  if (typeof parentSpelling === "string" && parentSpelling.endsWith(`.${declaredBy.metadata.name}`)) {
    return parentSpelling;
  }
  return canonical;
}


/** The names the references a view holds name: a sibling's view its aimed
 *  references name, anything else as written. */
const viewReferenceNames = new WeakMap<ConditionedDeclaration, ReadonlySet<string>>();
function referenceNamesOfView(view: ConditionedDeclaration): ReadonlySet<string> {
  let names = viewReferenceNames.get(view);
  if (names) return names;
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (isRefSentinel(value)) {
      const target = refSentinelTarget(value);
      if (target) found.add(target.name);
      return;
    }
    if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
    if (isResolvedReference(value as Record<string, unknown>)) {
      found.add((value as { name: string }).name);
      return;
    }
    for (const field of Array.isArray(value) ? value : Object.values(value)) visit(field);
  };
  visit(view.manifest);
  viewReferenceNames.set(view, (names = found));
  return names;
}

function viewsByUpstreamOf(views: readonly ConditionedView[]): Map<ConditionedDeclaration, ConditionedView[]> {
  const out = new Map<ConditionedDeclaration, ConditionedView[]>();
  for (const view of views) {
    const list = out.get(view.upstream);
    if (list) list.push(view);
    else out.set(view.upstream, [view]);
  }
  return out;
}

/** The views of one consumer joined by the references aimed between them,
 *  each view's group by the view. */
const siblingGroups = new WeakMap<ConditionedDeclaration, ReadonlySet<ConditionedView>>();
function siblingGroupOf(views: readonly ConditionedView[], view: ConditionedView): ReadonlySet<ConditionedView> {
  const known = siblingGroups.get(view);
  if (known) return known;
  const byName = new Map<string, ConditionedView[]>();
  for (const each of views) {
    const name = each.manifest.metadata?.name;
    if (typeof name !== "string") continue;
    const list = byName.get(name);
    if (list) list.push(each);
    else byName.set(name, [each]);
  }
  const parent = new Map<ConditionedView, ConditionedView>(views.map((each) => [each, each]));
  const root = (each: ConditionedView): ConditionedView => {
    let at = each;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(each, at);
    return at;
  };
  for (const each of views) {
    for (const name of referenceNamesOfView(each)) {
      for (const target of byName.get(name) ?? []) parent.set(root(target), root(each));
    }
  }
  const groups = new Map<ConditionedView, Set<ConditionedView>>();
  for (const each of views) {
    const at = root(each);
    let group = groups.get(at);
    if (!group) groups.set(at, (group = new Set()));
    group.add(each);
  }
  for (const each of views) siblingGroups.set(each, groups.get(root(each))!);
  return siblingGroups.get(view) ?? new Set([view]);
}

/** `group` and, for each of its references a template further out aimed and a
 *  body forwarded on, the view named there with its own group. */
function withForwardedTargets(setup: KeySetup, group: ReadonlySet<ConditionedView>): Set<ConditionedView> {
  const held = new Set(group);
  // A set iterates what is added to it on the way.
  for (const each of held) {
    const names = referenceNamesOfView(each);
    if (names.size === 0) continue;
    for (let outer = each.upstream; setup.views.has(outer); outer = (outer as ConditionedView).upstream) {
      const views = setup.viewsByUpstream.get((outer as ConditionedView).upstream) ?? [];
      for (const target of views) {
        if (held.has(target) || !names.has(target.manifest.metadata!.name as string)) continue;
        for (const member of siblingGroupOf(views, target)) held.add(member);
      }
    }
  }
  return held;
}

/** The views a relation key judging sites of the views `judged` reads, those
 *  among them: every one beside each a chain of references aimed between them
 *  joins it to, either way, what a reference forwarded through the templates
 *  further out names, and one referencing a declaration whose referrers its
 *  classes read. */
function siblingViewsRead(setup: KeySetup, judged: readonly ConditionedView[], coverage: KeyCoverage): ConditionedView[] {
  const upstreams = new Set(judged.map((view) => view.upstream));
  const groups = new Set(judged.map((view) => siblingGroupOf(setup.viewsByUpstream.get(view.upstream) ?? [], view)));
  const held = withForwardedTargets(setup, new Set([...groups].flatMap((group) => [...group])));
  if (coverage.referrers.size > 0) {
    for (const upstream of upstreams) {
      const referencing = viewsReferencing(setup.viewsByUpstream.get(upstream) ?? []);
      for (const name of coverage.referrers) for (const other of referencing.get(name) ?? []) held.add(other);
    }
  }
  const order = viewOrder(setup.union.views);
  return [...held].sort((a, b) => order.get(a)! - order.get(b)!);
}

/**
 * What a key's door reads of a declaration's referrers beyond the references
 * its layers write ({@link DoorForwards}), over what the key normalized: each
 * place the one relation names ({@link UnionReferrers}, which the key's classes
 * were read by), answered as the manifest the key holds there. One it does not
 * hold is refused, naming the declaration, unless the key builds its group's
 * views itself.
 */
function keyDoorForwards(
  setup: KeySetup,
  witness: World,
  site: string,
  /** The key's parts and regions. */
  own: readonly DoorPart[],
  /** The shared layer's parts, read after the key's own. */
  sharedParts: readonly DoorPart[],
  built: ReturnType<typeof buildTemplateForwardViews> | undefined,
): DoorForwards {
  const local = doorPartIndex(setup, own);
  const shared = sharedDoorPartIndex(setup, sharedParts);
  const declarationOf = {
    get: (m: ResourceManifest) => local.declarationOf.get(m) ?? shared.declarationOf.get(m),
  };
  const named = (name: string): readonly ResourceManifest[] => {
    const mine = local.named(name);
    const theirs = shared.named(name);
    return mine.length === 0 ? theirs : theirs.length === 0 ? mine : [...mine, ...theirs];
  };
  const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: unknown } | undefined)?.module;
  const parentOf = (m: ResourceManifest): ResourceManifest | undefined => {
    const origin = (m.metadata as { xTeloOrigin?: { parentKind?: string; parentName?: string } } | undefined)?.xTeloOrigin;
    if (!origin?.parentName) return undefined;
    return named(origin.parentName).find((each) => each.kind === origin.parentKind && moduleOf(each) === moduleOf(m));
  };
  type HeldPlace = { declaration: ConditionedDeclaration; within: (string | number)[] };
  const places = new Map<ResourceManifest, HeldPlace | undefined>();
  /** The declaration of the union `m` stands for, and where in it. */
  const placeOf = (m: ResourceManifest): HeldPlace | undefined => {
    if (!places.has(m)) places.set(m, readPlaceOf(m));
    return places.get(m);
  };
  const readPlaceOf = (m: ResourceManifest): HeldPlace | undefined => {
    const within: (string | number)[] = [];
    let current = m;
    for (;;) {
      const declaration = declarationOf.get(current);
      const origin = (current.metadata as { xTeloOrigin?: { keysFromParent?: (string | number)[]; stepTarget?: true } } | undefined)?.xTeloOrigin;
      // A view's own drawn-out declarations are its places, as a top-level one's are.
      const parent = origin?.keysFromParent && !origin.stepTarget ? parentOf(current) : undefined;
      if (!parent) {
        if (declaration) return { declaration, within };
        const name = current.metadata?.name;
        const found = typeof name === "string" ? (setup.byName.get(name) ?? []).filter((d) => setup.parts.presentAt(d, witness) && d.manifest.kind === current.kind) : [];
        return found.length === 1 ? { declaration: found[0]!, within } : undefined;
      }
      within.unshift(...origin!.keysFromParent!);
      current = parent;
    }
  };
  /** The declarations of `target` the key holds, by where each is written in it. */
  const placesOf = new Map<ConditionedDeclaration, Map<string, ResourceManifest>>();
  const heldIn = (target: ConditionedDeclaration): Map<string, ResourceManifest> => {
    let known = placesOf.get(target);
    if (known) return known;
    placesOf.set(target, (known = new Map()));
    for (const manifest of [...local.manifestsOf(target), ...shared.manifestsOf(target)]) {
      const place = placeOf(manifest);
      if (place?.declaration === target && !known.has(pathText(place.within))) known.set(pathText(place.within), manifest);
    }
    return known;
  };
  /** The slots of `place`, each on the manifest the key holds there. */
  const heldAt = ({ target, within, slots }: ReferringPlace): ReferringSlot[] => {
    const manifest = heldIn(target).get(pathText(within));
    if (!manifest) {
      const inner = within.length === 0 ? "" : ` at '${pathText(within)}'`;
      throw new DoorRefusal(site, `for what '${String(target.manifest.metadata?.name)}'${inner} references`, [target]);
    }
    return slots.map((slot) => ({ manifest, path: pathText(slot.slice(within.length)) }));
  };
  const heldViews = (views: readonly CarryingView[]): ReferringSlot[] =>
    views.flatMap((carrying) =>
      "undeclared" in carrying || (built !== undefined && heldIn(carrying.view).size === 0) ? [] : carrying.referring.flatMap(heldAt),
    );
  const viewOf = {
    get: (m: ResourceManifest): ConditionedView | undefined => {
      const mine = local.viewOf.get(m);
      if (mine) return mine;
      const theirs = shared.viewOf.get(m);
      return theirs && !local.viewRegion.has(theirs) ? theirs : undefined;
    },
  };
  return {
    parentOf,
    consumerSlotOf: (m) => {
      const at = placeOf(m);
      if (!at || at.within.length === 0) return undefined;
      const parent = parentOf(m);
      const within = (parent && placeOf(parent)?.within) ?? [];
      const place = setup.referrers.consumerSlot(at.declaration, within, at.within, witness);
      return place && heldAt(place)[0];
    },
    entryOf: (m) => {
      const entry = built?.entryOf(m);
      if (entry) {
        // One of a template further out, which the key builds no view of, says whether it is called.
        const held = placeOf(m)?.declaration;
        const called = () => (held && setup.views.has(held) ? setup.referrers.isCalled(held as ConditionedView, witness).called : built!.isCalled(m));
        return forwardEntry(entry, entry.root, entryHolderIn(built!, entry.upstream), TAKES_EVERY, called);
      }
      const view = viewOf.get(m);
      if (!view) return undefined;
      // A consumer written inside a declaration is reported where that one is.
      const consumer = (view.consumer.declaredIn ?? view.consumer).manifest;
      return forwardEntry(view, consumer, holderOfView(view), witnessDecider(setup.union.space, witness), () => setup.referrers.isCalled(view, witness).called);
    },
    forwardedFrom: (m, path) => {
      const known = built?.forwardedFrom(m, path);
      if (known) return known;
      const at = placeOf(m);
      if (!at) return undefined;
      const place = setup.referrers.upstreamPlace(at.declaration, at.within, [...at.within, ...parseKeys(path)], witness);
      return place && heldAt(place)[0];
    },
    viewsOf: (referrer, path) => {
      const at = placeOf(referrer);
      return at ? heldViews(setup.referrers.viewsCarrying(at.declaration, at.within, [[...at.within, ...parseKeys(path)]], witness)) : [];
    },
    isConsumersOwn: (m) => {
      const at = placeOf(m);
      return at !== undefined && setup.referrers.holdsConsumersOwn(at.declaration, at.within, witness);
    },
    viewsAimedAt: (m) => {
      const at = placeOf(m);
      return at && at.within.length === 0 ? heldViews(setup.referrers.viewsAimedAt(at.declaration, witness)) : [];
    },
  };
}

type DoorPart = { readonly declaration: ConditionedDeclaration; readonly manifests: readonly ResourceManifest[] };

interface DoorPartIndex {
  /** The declaration each manifest stands for: the first part holding it. */
  readonly declarationOf: ReadonlyMap<ResourceManifest, ConditionedDeclaration>;
  /** Each view's region: the first manifest of the first part of it. */
  readonly viewRegion: ReadonlyMap<ConditionedDeclaration, ResourceManifest>;
  readonly viewOf: ReadonlyMap<ResourceManifest, ConditionedView>;
  /** The manifests standing for `declaration`, in the parts' order. */
  manifestsOf(declaration: ConditionedDeclaration): readonly ResourceManifest[];
  /** The manifests named `name`, in the parts' order. */
  named(name: string): readonly ResourceManifest[];
}

function doorPartIndex(setup: KeySetup, parts: readonly DoorPart[]): DoorPartIndex {
  const declarationOf = new Map<ResourceManifest, ConditionedDeclaration>();
  const viewRegion = new Map<ConditionedDeclaration, ResourceManifest>();
  const manifestsOf = new Map<ConditionedDeclaration, ResourceManifest[]>();
  for (const part of parts) {
    for (const m of part.manifests) {
      if (declarationOf.has(m)) continue;
      declarationOf.set(m, part.declaration);
      const list = manifestsOf.get(part.declaration);
      if (list) list.push(m);
      else manifestsOf.set(part.declaration, [m]);
    }
    if (setup.views.has(part.declaration) && part.manifests[0] && !viewRegion.has(part.declaration)) viewRegion.set(part.declaration, part.manifests[0]);
  }
  const viewOf = new Map<ResourceManifest, ConditionedView>();
  for (const [view, region] of viewRegion) viewOf.set(region, view as ConditionedView);
  let byName: Map<string, ResourceManifest[]> | undefined;
  return {
    declarationOf,
    manifestsOf: (declaration) => manifestsOf.get(declaration) ?? [],
    viewRegion,
    viewOf,
    named: (name) => {
      if (!byName) {
        byName = new Map();
        for (const m of declarationOf.keys()) {
          const each = m.metadata?.name;
          if (typeof each !== "string") continue;
          const list = byName.get(each);
          if (list) list.push(m);
          else byName.set(each, [m]);
        }
      }
      return byName.get(name) ?? [];
    },
  };
}

/** The shared layer's part index, built once per layer. */
const sharedDoorPartIndexes = new WeakMap<readonly DoorPart[], DoorPartIndex>();
function sharedDoorPartIndex(setup: KeySetup, parts: readonly DoorPart[]): DoorPartIndex {
  let known = sharedDoorPartIndexes.get(parts);
  if (!known) sharedDoorPartIndexes.set(parts, (known = doorPartIndex(setup, parts)));
  return known;
}

/** Each view of one consumer by its place among them. */
const viewOrders = new WeakMap<readonly ConditionedView[], ReadonlyMap<ConditionedView, number>>();
function viewOrder(views: readonly ConditionedView[]): ReadonlyMap<ConditionedView, number> {
  let order = viewOrders.get(views);
  if (!order) viewOrders.set(views, (order = new Map(views.map((each, i) => [each, i]))));
  return order;
}

/** The views of one consumer by each name their references name. */
const referencingIndexes = new WeakMap<readonly ConditionedView[], ReadonlyMap<string, readonly ConditionedView[]>>();
function viewsReferencing(views: readonly ConditionedView[]): ReadonlyMap<string, readonly ConditionedView[]> {
  let index = referencingIndexes.get(views);
  if (!index) {
    const out = new Map<string, ConditionedView[]>();
    for (const each of views) {
      for (const name of referenceNamesOfView(each)) {
        const list = out.get(name);
        if (list) list.push(each);
        else out.set(name, [each]);
      }
    }
    referencingIndexes.set(views, (index = out));
  }
  return index;
}

/** What a key's environment holds beside the shared layer: the site's own
 *  declaration first, then each declaration a class covers whole, by the
 *  readers holding it so (`wholeByName`), and, by the union paths of their
 *  regions, the declarations it reaches by name only as the regions its
 *  classes read. */
function keySelection(
  setup: KeySetup,
  declaration: ConditionedDeclaration,
  coverage: KeyCoverage,
): {
  declarations: ConditionedDeclaration[];
  byName: ReadonlyMap<ConditionedDeclaration, readonly (readonly (string | number)[])[]>;
  wholeByName: ReadonlyMap<ConditionedDeclaration, ReadonlySet<WholeNameReader>>;
} {
  const declarations: ConditionedDeclaration[] = [declaration];
  const wholeByName = new Map<ConditionedDeclaration, ReadonlySet<WholeNameReader>>();
  for (const name of coverage.names) {
    const readers = coverage.wholeReads.get(name) ?? new Set<WholeNameReader>();
    for (const each of setup.byName.get(name) ?? []) {
      declarations.push(each);
      wholeByName.set(each, new Set([...(wholeByName.get(each) ?? []), ...readers]));
    }
  }
  const held = new Set(declarations.slice(1));
  const byName = new Map([...coverage.parts].filter(([target]) => !held.has(target)));
  return { declarations, byName, wholeByName };
}

/** Decides nothing: every element of one configuration is there. */
const TAKES_EVERY: ChoiceDecider = { taken: () => true };

/** `view` as its analysis names it: held by `holder`, called where `decide` says. */
function forwardEntry(
  view: Pick<ConditionedView, "entryKind" | "entryName" | "call" | "body">,
  consumer: ResourceManifest,
  holder: EntryHolder,
  decide: ChoiceDecider,
  called: () => boolean,
): ForwardEntry {
  const call = entryCallBy(view.call, decide);
  return {
    entryKind: view.entryKind,
    entryName: view.entryName,
    consumer,
    holder,
    ...(call ? { call } : {}),
    called,
    dependencyWrote: (path) => view.body?.writer.at(path).dependency === true,
    standsIn: (definition) => view.body?.writer.isOf(definition) === true,
  };
}

/** The holder of an entry in one configuration's views. */
function entryHolderIn(views: TemplateForwardViews, manifest: ResourceManifest): EntryHolder {
  const entry = views.entryOf(manifest);
  return { manifest, ...(entry ? { entry } : isGeneratedDeclaration(manifest) ? { inline: true as const } : {}) };
}

/** The holder of the entry `view` stands for, over the union. */
function holderOfView({ upstream }: ConditionedView): EntryHolder {
  const { manifest } = upstream;
  if ("entryName" in upstream) return { manifest, entry: upstream as ConditionedView };
  return { manifest, ...(upstream.declaredIn && !isScopeMemberDeclaration(manifest) ? { inline: true as const } : {}) };
}

/** A key's verdict, what it read beyond the key's classes held whole and named
 *  by it ({@link holdingBeyond}). */
function judgedBeyond<V extends object>(
  setup: KeySetup,
  family: "cel" | "relation" | "own",
  site: string,
  coverage: KeyCoverage,
  judge: (coverage: KeyCoverage, beyond: ReadonlySet<ConditionedDeclaration>) => V,
): V {
  const { result, beyond } = holdingBeyond(
    coverage,
    (name) => setup.byName.get(name) ?? [],
    (declaration) => setup.views.has(declaration),
    judge,
  );
  if (beyond.length === 0) return result;
  for (const declaration of beyond) reportKeyCost({ kind: "read-beyond", family, site, declaration });
  return { ...result, beyond };
}

/** `region` holding its declaration whole. */
const wholeRegionOf =
  (region: (witness: World) => CelRegion) =>
  (witness: World): CelRegion => {
    const read = region(witness);
    return { ...read, roots: [...read.roots, []] };
  };

/** What `expressions` read of their roots: the steps — a step they cannot reach
 *  is typed open, its target never asked for; undefined where they read `steps`
 *  whole — and the inputs, which a key's classes narrow. */
function rootsReadBy(expressions: readonly { readonly engine: string; readonly source: string }[]): {
  readonly stepsRead: Set<string> | undefined;
  readonly inputsRead: { readonly whole: Set<string>; readonly entries: Set<string> };
} {
  let stepsRead: Set<string> | undefined = new Set();
  const inputsRead = { whole: new Set<string>(), entries: new Set<string>() };
  for (const { engine, source } of expressions) {
    for (const expression of readSourcesOf(engine, source)) {
      const parsed = parseCelSource(expression);
      for (const chain of parsed ? extractAccessChains(parsed.root) : []) {
        const [head, name] = chain;
        if (head === "variables" || head === "secrets" || head === "needs" || head === "resources") {
          if (name === undefined || name === INDEX_SEGMENT) inputsRead.whole.add(head);
          else inputsRead.entries.add(`${head}.${name}`);
        }
        if (head !== "steps" || !stepsRead) continue;
        if (chain.length < 2 || name === INDEX_SEGMENT) stepsRead = undefined;
        else stepsRead.add(name!);
      }
    }
  }
  return { stepsRead, inputsRead };
}

/** Whether a manifest of a key's normalization is an analysis-only view. */
const keyViews = new WeakMap<KeyNormalization, (m: ResourceManifest) => boolean>();
function viewsOf(normalized: KeyNormalization): (m: ResourceManifest) => boolean {
  let known = keyViews.get(normalized);
  if (!known) {
    const views = new Set<ResourceManifest>([...(normalized.forwardViews?.analyzed ?? []), ...normalized.viewManifests]);
    keyViews.set(normalized, (known = (m) => views.has(m)));
  }
  return known;
}

/** Report the nodes one key's door normalized, while key costs are observed. */
function reportDoorNodes(family: "cel" | "schema" | "relation", site: string, normalized: KeyNormalization, focus?: string): void {
  if (!observingKeyCosts()) return;
  reportKeyCost({
    kind: "door-nodes",
    family,
    site,
    ...(focus !== undefined ? { focus } : {}),
    nodes: normalized.nodes,
    byNameNodes: normalized.byName.nodes,
    byNameExtent: normalized.byName.extent,
    wholeByName: normalized.wholeByName.length,
    wholeByNameReads: normalized.wholeByName,
  });
}

/** The nodes of an environment `sites` share: what it normalized is the first's,
 *  and each other's key adds nothing to it. */
function reportSharedDoorNodes(family: "cel" | "relation", sites: readonly string[], normalized: KeyNormalization): void {
  if (!observingKeyCosts()) return;
  reportDoorNodes(family, sites[0]!, normalized);
  for (const site of sites.slice(1)) {
    reportKeyCost({ kind: "door-nodes", family, site, nodes: 0, byNameNodes: 0, byNameExtent: 0, wholeByName: 0, wholeByNameReads: [] });
  }
}

/** Every literal an import supplies, held to the entry its library declares. */
function importInputFindings(world: OwnCheckWorld, m: ResourceManifest): OwnFinding[] {
  reportOwnStage("importInputs");
  return validateImportInputs([m], world.rootModules, world.moduleDocuments, world.defs, world.aliasesByModule).map(asOwnFinding);
}

/** The groups judged at the schema family's sites, and their checks. */
const OWN_GROUPS: ReadonlyArray<readonly [SchemaGroup, (world: OwnCheckWorld, m: ResourceManifest, declared: DeclaredDefinition) => OwnFinding[]]> = [
  ["schema", (world, m, declared) => ownSchemaChecks(world, m, declared)],
  ["identifiers", (world, m) => [...world.identifierNames(m), ...duplicateSchemaIdFindings(world, m).map(asOwnFinding)]],
  ["kindSite", (world, m, declared) => declarationKindFindings(world, m, declared).map(asOwnFinding)],
  [
    "referenceForms",
    (world, m) => {
      const raw = world.rawOf(m);
      if (!raw) return [];
      reportOwnStage("referenceForms");
      return validateInstanceReferenceForms([raw], world.defs, world.aliases, world.aliasesByModule).map((d) => {
        const site = formSiteOf(d);
        return asOwnFinding(site ? { ...d, data: { ...(d.data as object), ownForm: site } as DiagnosticData } : d);
      });
    },
  ],
  [
    "includePlacement",
    (world, m) => {
      reportOwnStage("includePlacement");
      return validateIncludePlacement([m]).map(asOwnFinding);
    },
  ],
  [
    "untaggedInterpolation",
    (world, m) => {
      reportOwnStage("untaggedInterpolation");
      return untaggedInterpolationInManifests([m], world.rootModules).map(asOwnFinding);
    },
  ],
  [
    "applicationInputs",
    (world, m) => {
      const group = world.groupOf(m);
      if (!group) return [];
      reportOwnStage("applicationInputs");
      return validateApplicationInputs(group, world.rootModules, world.applicationSources, applicationInputsScope(world)).map(asOwnFinding);
    },
  ],
  ["importInputs", (world, m) => importInputFindings(world, m)],
  [
    "importAndSinkLogging",
    (world, m) => {
      reportOwnStage("importAndSinkLogging");
      return validateImportAndSinkLogging([m], world.defs, world.aliases, world.aliasesByModule).map(asOwnFinding);
    },
  ],
  [
    "callableInstances",
    (world, m) => {
      reportOwnStage("callableInstances");
      return validateCallableInstances([m], world.defs, world.aliases, world.aliasesByModule, world.rootModules).map(asOwnFinding);
    },
  ],
  [
    "valueTypeSlots",
    (world, m) => {
      const raw = world.rawOf(m);
      if (!raw) return [];
      reportOwnStage("valueTypeSlots");
      // A kind document's are the union's, once.
      if (isKindDocument(raw) || !isEntryOwned(raw, world.rootModules)) return [];
      return schemaAnnotationFindings(raw).map(asOwnFinding);
    },
  ],
  [
    "contractInputsForm",
    (world, m) => contractInputsFormFindings(world, m).map(asOwnFinding),
  ],
  [
    "textKeysPlacement",
    (world, m) => textKeysPlacementFindings(world, m).map(asOwnFinding),
  ],
  [
    "shapeRefSlots",
    (world, m) => {
      const raw = world.rawOf(m);
      const shape = raw && isEntryOwned(raw, world.rootModules) ? namedShapeScope(raw, world) : undefined;
      if (!raw || !shape) return [];
      reportOwnStage("shapeRefSlots");
      // Each message quotes the place of its slot, which a placement moves.
      return [
        ...refConstraintIssuesOf(raw, shape).flatMap((issue) => refConstraintDiagnostic(issue, world.defs, world.moduleDocuments) ?? []),
        ...validateRefSlotDeclarations(raw).map(refSlotIssueDiagnostic),
      ]
        .map((d) => withQuotedPath(d, (d.data as { path: string }).path))
        .map(asOwnFinding);
    },
  ],
];

/** A leftover `inputs:` property map on a kind whose input contract is `inputType:`. */
function contractInputsFormFindings(world: OwnCheckWorld, m: ResourceManifest): AnalysisDiagnostic[] {
  reportOwnStage("contractInputsForm");
  return leftoverInputsSchemaFindings(m, world.defs, world.aliases, world.aliasesByModule, world.rootModules);
}

/** A named `Telo.Type` whose schema id a kind of its module already claims: the
 *  two share `telo://<module>/<Name>`, so a `$ref` to it would resolve to the kind's
 *  schema. */
function duplicateSchemaIdFindings(world: OwnCheckWorld, m: ResourceManifest): AnalysisDiagnostic[] {
  if (!namedShapeScope(m, world)) return [];
  const typeName = m.metadata.name as string;
  const ownModule = (m.metadata as { module: string }).module;
  if (!world.defs.claimsSchemaId(canonicalTypeSchemaId(ownModule, typeName))) return [];
  return [duplicateSchemaIdDiagnostic(m, ownModule, typeName)];
}

/** `x-telo-text-keys` outside a kind's `schema:` on a document the entry's own
 *  modules write. A library's own documents are judged with the module documents. */
function textKeysPlacementFindings(world: OwnCheckWorld, m: ResourceManifest): AnalysisDiagnostic[] {
  reportOwnStage("textKeysPlacement");
  const module = (m.metadata as { module?: string } | undefined)?.module;
  if (module !== undefined && world.libraryModules.has(module)) return [];
  if (!isEntryOwned(m, world.rootModules)) return [];
  // The message quotes the place of its key, which a placement moves.
  return misplacedTextKeys(m as unknown as Record<string, unknown>).map((problem) =>
    withQuotedPath(writtenKindDocumentProblem(m, { code: "TEXT_KEYS_INVALID", ...problem }), problem.path),
  );
}

/** The site rooting a declaration a choice makes, for a finding about its
 *  `metadata`, which is written beside the choice, above every site. */
function identitySiteOf(sites: readonly OwnSite[], keys: readonly (string | number)[], at: readonly (string | number)[]): OwnSite | undefined {
  if (at.length === 0 || keys[0] !== "metadata") return undefined;
  return sites.find((candidate) => candidate.written.length === at.length && candidate.written.every((key, i) => String(key) === String(at[i])));
}

/** The alias scope a named shape's refs resolve in: its declaring module's. */
function namedShapeScope(m: ResourceManifest, world: OwnCheckWorld): AliasResolver | undefined {
  const ownModule = (m.metadata as { module?: string } | undefined)?.module;
  if (!ownModule || !m.metadata?.name || typeof m.schema !== "object" || m.schema === null) return undefined;
  const scope = declaringModuleScope(ownModule, world.aliases, { aliasesByModule: world.aliasesByModule, rootModules: world.rootModules });
  const canonicalKind = scope.resolveKind(m.kind as string) ?? (m.kind as string);
  return kindRole(world.defs.resolve(canonicalKind), (k) => world.defs.resolve(k)) === "Telo.Type" ? scope : undefined;
}

/** What the application-input check reads of a world. */
function applicationInputsScope(world: OwnCheckWorld): ApplicationInputsScope {
  const { defs, aliases, aliasesByModule, rootModules, validationSchemaFor } = world;
  return {
    authorSchemaOf: (resource, module) => {
      const kind = declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(resource.kind);
      const definition = kind ? defs.resolve(kind) : undefined;
      return definition ? validationSchemaFor(definition) : undefined;
    },
    resolveKind: (module, kind) => declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(kind),
    needType: (kind) => needTypeOf(defs.resolve(kind)),
    defs,
  };
}

/** The alias tables a load-time pass over `manifests` spells kinds in: the
 *  registry's, the modules `manifests` declare being its roots. */
function registryKindScopes(registry: AnalysisRegistry, manifests: readonly ResourceManifest[]): KindScopes {
  const ctx = registry._context();
  return {
    aliases: ctx.aliases ?? new AliasResolver(),
    aliasesByModule: ctx.aliasesByModule ?? new Map(),
    rootModules: new Set(
      manifests.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m)).filter((m): m is string => m !== undefined),
    ),
    moduleNameOf: (identity) => registry.moduleNameOf(identity),
    upgradeClauseAt: (file) => registry.upgradeClauseAt(file),
  };
}

/** A finding judged at the place it is reported. */
function asOwnFinding(diagnostic: AnalysisDiagnostic): OwnFinding {
  return { diagnostic, judgedAt: (diagnostic.data as { path?: string }).path ?? "" };
}

/** A finding about the declaration `identity` names, at `path`, judged there. */
function relationFindingAt(
  identity: DeclarationIdentity,
  code: string,
  message: string,
  path: string,
  warning = false,
  quoted?: string | WrittenPlace | readonly (string | WrittenPlace)[],
): RelationFinding {
  const name = identity.metadata.name as string;
  const diagnostic: AnalysisDiagnostic = {
    severity: warning ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
    code,
    source: SOURCE,
    message: `${messageLead(identity, name)}${message}`,
    data: {
      resource: { kind: identity.kind, name },
      filePath: identity.metadata.source as string | undefined,
      path,
    },
  };
  return { diagnostic: quoted === undefined ? diagnostic : withQuotedPath(diagnostic, quoted), judgedAt: path };
}

/** A validation of the value at `path` of the declaration `identity` names that
 *  could not finish, `place` naming the value in the message. */
function nestingFindingAt(
  identity: DeclarationIdentity,
  place: string,
  path: string,
  unfinished: ValidationUnfinished,
): RelationFinding {
  const name = identity.metadata.name as string;
  const diagnostic: AnalysisDiagnostic = {
    severity: DiagnosticSeverity.Error,
    code: SCHEMA_NESTING_EXCEEDED,
    source: SOURCE,
    message: `${messageLead(identity, name)}${schemaNestingExceededSentence(place, unfinished)}`,
    data: { resource: { kind: identity.kind, name }, filePath: identity.metadata.source as string | undefined, path },
  };
  return { diagnostic: path ? withQuotedPath(diagnostic, path) : diagnostic, judgedAt: path };
}

/** Whether the declaration `identity` names is one of the entry's own modules'. */
function isEntryIdentity(identity: DeclarationIdentity, rootModules: ReadonlySet<string>): boolean {
  const module = identity.metadata.module as string | undefined;
  return !module || rootModules.has(module);
}

/** The instance at each of `fields` of a document of `kinds` the region holds. */
function fieldInstances(region: RelationRegion, kinds: ReadonlySet<string>, fields: readonly string[]): RelationInstance[] {
  if (!kinds.has(region.identity.kind)) return [];
  return fields
    .filter((field) => region.holds([field]) && region.valueAt([field]) !== undefined)
    .map((field) => ({ anchor: [field] }));
}

const ANNOTATED_DOCUMENTS: ReadonlySet<string> = new Set(["Telo.Definition", "Telo.Abstract", "Telo.JsonSchema"]);
const CONTRACT_DOCUMENTS: ReadonlySet<string> = new Set(["Telo.Definition", "Telo.Abstract"]);

/** An input contract written inline on a kind document — a schema, or a
 *  `Telo.JsonSchema` written in place — and where it sits; a reference to a
 *  named shape is that shape's own to judge. */
function inlineContractSchema(value: unknown): { schema: Record<string, any>; at: (string | number)[] } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || isResolvedReference(value)) return undefined;
  const contract = value as Record<string, any>;
  if (contract.kind === "Telo.JsonSchema") {
    return contract.schema && typeof contract.schema === "object" && !Array.isArray(contract.schema)
      ? { schema: contract.schema, at: ["inputType", "schema"] }
      : undefined;
  }
  return { schema: contract, at: ["inputType"] };
}

/** The id of the named shape a kind document's contract references, read in the
 *  document's module; none for a contract written in place. */
function namedContractId(
  value: unknown,
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "aliases" | "aliasesByModule">,
): string | undefined {
  if (!isResolvedReference(value)) return undefined;
  const own = identity.metadata.module as string | undefined;
  const module =
    value.alias === undefined || value.alias === "Self"
      ? own
      : moduleAliasScope(identity.metadata, scope.aliases, scope.aliasesByModule).declaringModule(value.alias, value.name);
  return module ? canonicalTypeSchemaId(module, value.name) : undefined;
}

/** How an annotation's pointer is followed through the kind a kind document
 *  declares: from its effective schema, across each reference slot into each
 *  kind the slot names and every kind assignable to it, read in the document's
 *  module. */
function kindPointerReach(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">,
): KindPointerReach | undefined {
  if (!CONTRACT_DOCUMENTS.has(identity.kind)) return undefined;
  const module = identity.metadata.module as string | undefined;
  const name = identity.metadata.name as string | undefined;
  if (!module || !name) return undefined;
  const definition = scope.defs.resolve(`${module}.${name}`);
  const root = scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
  if (!root) return undefined;
  const aliases = moduleAliasScope(identity.metadata, scope.aliases, scope.aliasesByModule);
  return {
    root,
    slotSchemas: (kinds) => {
      const schemas: Record<string, any>[] = [];
      for (const kind of kinds) {
        const canonical = aliases.resolveKind(kind) ?? kind;
        const definitions = [scope.defs.resolve(canonical), ...scope.defs.assignableKinds(canonical)];
        for (const definition of definitions) {
          const schema = scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
          if (!schema) return undefined;
          if (!schemas.includes(schema)) schemas.push(schema);
        }
      }
      return schemas;
    },
  };
}
const TEMPLATE_DOCUMENTS: ReadonlySet<string> = new Set(["Telo.Definition"]);
type TemplateEntryPoint = "inputs" | "result" | AnsweringSlot;

/** What each relation of a template definition's entry points reads beside
 *  its anchor: the dispatch target and the body naming it, or the contract
 *  its `result:` — or, with none, its target's answer — must meet. */
const TEMPLATE_TARGET_READS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  inputs: [["invoke"], ["provide"], ["resources"]],
  result: [["invoke"], ["provide"], ["outputType"], ["extends"]],
  invoke: [["result"], ["inputs"], ["resources"], ["outputType"], ["inputType"], ["extends"]],
  provide: [["result"], ["resources"], ["outputType"], ["extends"]],
};

/** The definition the manifest walk resolves a named declaration's kind to,
 *  in the alias scope of the module that declared it. */
function namedDeclarationDefinition(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">,
): ResourceDefinition | undefined {
  if (typeof identity.kind !== "string" || typeof identity.metadata.name !== "string") return undefined;
  const resolvedKind = moduleAliasScope(identity.metadata, scope.aliases, scope.aliasesByModule)?.resolveKind(identity.kind);
  return (scope.defs.resolve(identity.kind) ?? (resolvedKind ? scope.defs.resolve(resolvedKind) : undefined)) as
    | ResourceDefinition
    | undefined;
}

const NO_AUTHOR_SCHEMA: Record<string, any> = {};

/** A definition's author schema along `extends`, the registry's answer. */
function authorSchemaOf(definition: ResourceDefinition, scope: Pick<RelationReaderScope, "defs">): Record<string, any> {
  return (scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) ?? NO_AUTHOR_SCHEMA;
}

/** Each of `anchors` the region holds, once. */
function uniqueAnchors(anchors: readonly (readonly (string | number)[])[], region: Pick<RelationRegion, "holds">): RelationInstance[] {
  const seen = new Set<string>();
  const out: RelationInstance[] = [];
  for (const anchor of anchors) {
    const path = pathText(anchor);
    if (seen.has(path) || !region.holds(anchor)) continue;
    seen.add(path);
    out.push({ anchor });
  }
  return out;
}

/** The declaration `identity` names, as a manifest holding nothing else. */
function identityManifest(identity: DeclarationIdentity): ResourceManifest {
  return { kind: identity.kind, metadata: identity.metadata } as ResourceManifest;
}

/** A manifest holding only `value` at `anchor` of the declaration `identity`
 *  names: what a rule re-reads its own anchor from. */
function anchorHolder(identity: DeclarationIdentity, anchor: readonly (string | number)[], value: unknown): ResourceManifest {
  return regionSkeleton({ kind: identity.kind, metadata: identity.metadata }, [
    { place: { at: anchor, identities: new Map() }, content: value },
  ]);
}

/** The siblings of the reference slot `site` holds at `anchor` whose output
 *  fills a member of its target's input, as its kind declares them: what
 *  decides whether the holder passes that member. */
function feederPlaces(site: ReachSite | undefined, anchor: readonly (string | number)[]): (string | number)[][] {
  const out: (string | number)[][] = [];
  for (const ref of site?.refs ?? []) {
    for (const { from } of feedingSlots(ref)) {
      const keys = [...anchor.slice(0, -1), from];
      if (!out.some((known) => pathText(known) === pathText(keys))) out.push(keys);
    }
  }
  return out;
}

/** {@link feederPlaces}, and the fields their `alsoReadBy` name: what decides
 *  whether the target must declare the member. */
function memberReaderPlaces(site: ReachSite | undefined, anchor: readonly (string | number)[]): (string | number)[][] {
  const out = feederPlaces(site, anchor);
  for (const ref of site?.refs ?? []) {
    for (const { alsoReadBy } of feedingSlots(ref)) {
      if (alsoReadBy === undefined) continue;
      const keys = [...placeAt(anchor.slice(0, -1), alsoReadBy)];
      if (!out.some((known) => pathText(known) === pathText(keys))) out.push(keys);
    }
  }
  return out;
}

/** The reference sites of `holder`, enumerated once per pass, by place. */
function holderSites(
  holder: ResourceManifest,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "readings">,
): PlacedSites<ReachSite> {
  return sitesByPlace(scope.readings, holder, () => scope.defs.referenceSites(holder, scope.aliases, scope.aliasesByModule));
}

/** The reference site at `anchor` of the declaration a region holds. */
function regionSiteAt(region: RelationRegion, anchor: readonly (string | number)[], scope: RelationReaderScope): ReachSite | undefined {
  const path = pathText(anchor);
  return holderSites(region.holder as ResourceManifest, scope).at(path);
}

/** {@link anchorHolder}, with what each sibling of the slot at `anchor` that
 *  `placesOf` names holds beside it, read through the door. */
function holderWithFeeders(
  identity: DeclarationIdentity,
  anchor: readonly (string | number)[],
  value: unknown,
  door: RelationDoor,
  placesOf = feederPlaces,
): ResourceManifest {
  const holder = anchorHolder(identity, anchor, value);
  const path = pathText(anchor);
  const site = holderSites(holder, door).at(path);
  const feeders = placesOf(site, anchor)
    .map((keys) => ({ place: { at: keys, identities: new Map() }, content: door.place(keys) }))
    .filter((region) => region.content !== undefined);
  if (feeders.length === 0) return holder;
  return regionSkeleton({ kind: identity.kind, metadata: identity.metadata }, [
    { place: { at: anchor, identities: new Map() }, content: value },
    ...feeders,
  ]);
}

/** The scopes a door's call and contract checks resolve in. */
function doorScopes(door: RelationDoor): CallScopes {
  return { aliasesByModule: door.aliasesByModule, rootModules: door.rootModules as Set<string>, libraries: door.libraries };
}

/** A call site's context over a door: a target resolved by the door, in the
 *  scope holding where the reference is written. */
function doorCallContext(door: RelationDoor, anchor: readonly (string | number)[], conditions: ConditionJudge): DerivedSlotContext {
  return {
    defs: door.defs,
    aliases: door.aliases,
    aliasesByModule: door.aliasesByModule,
    rootModules: door.rootModules,
    libraries: door.libraries,
    types: door.requests,
    conditions,
    resolveTarget: (reference, path) => door.resolveTarget(reference, path === undefined ? anchor : parseKeys(path)),
  };
}

/** The step item anchored at `anchor`, read off its own value. */
function stepItemAt(
  identity: DeclarationIdentity,
  anchor: readonly (string | number)[],
  value: unknown,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">,
): StepItem | undefined {
  const effective = scope.defs.effectiveSchemaOf(namedDeclarationDefinition(identity, scope)) as Record<string, any> | undefined;
  if (!effective) return undefined;
  const path = pathText(anchor);
  return stepItemsOf(anchorHolder(identity, anchor, value) as Record<string, any>, effective).find((item) => item.path === path);
}

/** What a step's argument map forwards as a plain chain: the steps whose
 *  results it names, and whether it names the declaration's own inputs. */
function forwardedReads(item: StepItem | undefined): { steps: string[]; inputs: boolean } {
  const steps = new Set<string>();
  let inputs = false;
  const values = item?.value[item.inputsField];
  if (values && typeof values === "object" && !Array.isArray(values)) {
    for (const value of Object.values(values)) {
      const chain = plainChainOf(value);
      if (!chain) continue;
      if (chain.startsWith("inputs.")) inputs = true;
      const step = /^steps\.([A-Za-z_]\w*)/.exec(chain)?.[1];
      if (step) steps.add(step);
    }
  }
  return { steps: [...steps].sort(), inputs };
}

/** Where a declaration's own input contract is read: its `inputType`, or the
 *  declaration whole where its kind's contract derives from it. */
function ownInputContractPlaces(
  identity: DeclarationIdentity,
  scope: ContractScopes,
): (readonly (string | number)[])[] {
  return kindContractDerives(identity, "inputType", scope) ? [[]] : [["inputType"]];
}

/** The step-body fields a declaration's kind declares. */
function stepBodyPlaces(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">,
): (readonly (string | number)[])[] {
  const effective = scope.defs.effectiveSchemaOf(namedDeclarationDefinition(identity, scope)) as Record<string, any> | undefined;
  const props = (effective?.properties ?? {}) as Record<string, any>;
  return Object.keys(props)
    .filter((field) => readStepSlot(props[field]))
    .map((field) => [field]);
}

/** Where a kind's CEL is evaluated, for a slot rule over a declaration of the
 *  entry's own modules — undefined where the rule does not apply: a kind with
 *  no schema, or a template's. */
function slotRuleSites(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules">,
): CelEvalSites | undefined {
  if (!isEntryIdentity(identity, scope.rootModules)) return undefined;
  return definitionEvalSites(namedDeclarationDefinition(identity, scope), scope);
}

/** Where a definition's resources' values are evaluated — undefined for a kind
 *  that is no runtime resource instance's. */
function definitionEvalSites(
  definition: ResourceDefinition | undefined,
  scope: Pick<RelationReaderScope, "defs" | "aliases">,
): CelEvalSites | undefined {
  // Only a runtime resource instance's kind says where its values are
  // evaluated; the role is read along `extends`.
  return governedCelEvalSites(definition, scope.defs, scope.defs.shapeLookup);
}

/** A slot rule's kind schema, for a declaration of the entry's own modules. */
function slotKindSchema(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules">,
): Record<string, any> | undefined {
  if (!isEntryIdentity(identity, scope.rootModules)) return undefined;
  return scope.defs.effectiveSchemaOf(namedDeclarationDefinition(identity, scope)) as Record<string, any> | undefined;
}

/** The object holding an annotated browser-export value: its field, an item of
 *  a list it holds, taken away. */
function exportHolderKeys(keys: readonly (string | number)[]): (string | number)[] {
  let end = keys.length;
  while (end > 0 && typeof keys[end - 1] === "number") end--;
  return keys.slice(0, Math.max(0, end - 1));
}

/** What judging a relational group over a declaration held whole reads. */
interface DirectRelationEnvironment {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
  readonly libraries: LibraryDeclarations | undefined;
  readonly validator: ShapeAwareValidator;
  readonly requests: DeclarationRequests;
  readonly declaredScope: DeclaredDefinitionScope;
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  /** The analysis's function index, as it reads it. */
  readonly functions: FunctionReader;
  moduleLoaded(module: string): boolean;
  /** What each expression of the declaration was typed as. */
  readonly celFacts: CelFactMaps;
  readonly narrowing: InputNarrowing | undefined;
  readonly moduleDocuments: NonNullable<AnalysisOptions["moduleDocuments"]>;
  readonly applicationSources: NonNullable<AnalysisOptions["applicationSources"]>;
  /** Every name a declaration of a module bears. */
  namesIn(module: string | undefined): readonly string[];
  /** The scope each declaration judged is read in, one for its every group. */
  readonly readerScopes: WeakMap<ResourceManifest, RelationReaderScope>;
  /** What the groups read of a declaration once: nothing rewrites one while
   *  they are judged. */
  readonly readings: DeclarationReadings;
}

/** What each object on the way to `anchor` of `manifest` holds beside it,
 *  shallow. */
function enclosingOf(manifest: unknown, anchor: readonly (string | number)[]): EnclosingMembers[] {
  const out: EnclosingMembers[] = [];
  let node = manifest;
  for (let depth = 0; depth < anchor.length; depth++) {
    if (node === null || typeof node !== "object") break;
    if (!Array.isArray(node)) {
      const members: Record<string, unknown> = {};
      for (const [key, member] of Object.entries(node)) if (key !== String(anchor[depth])) members[key] = shallowMember(member);
      out.push({ at: anchor.slice(0, depth), members });
    }
    node = (node as Record<string | number, unknown>)[anchor[depth] as string];
  }
  return out;
}

/** A reader's scope over `m` held whole, its definition read as the analysis
 *  that holds it reads it. */
function directReaderScope(
  m: ResourceManifest,
  declaredScope: DeclaredDefinitionScope,
  libraries: LibraryDeclarations | undefined,
  moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>,
  namesIn: (module: string | undefined) => readonly string[],
  readings?: DeclarationReadings,
): RelationReaderScope {
  return {
    ...(readings ? { readings } : {}),
    namesIn,
    defs: declaredScope.defs,
    aliases: declaredScope.aliases,
    aliasesByModule: declaredScope.aliasesByModule,
    rootModules: declaredScope.rootModules,
    libraries,
    declared: (identity) =>
      declaredDefinitionOf(identity.metadata === m.metadata ? m : identityManifest(identity), declaredScope),
    moduleNames: (identity) => moduleCallNamesOf(moduleCallNames, identity.metadata === m.metadata ? m : identityManifest(identity)),
  };
}

/**
 * Every instance of `group` in `m`, held whole — a plain analysis's
 * declaration, its forward views included, on which every condition is true —
 * judged through a door reading `m` itself and refusing what the instance does
 * not declare it reads.
 */
function directRelationFindings(group: RelationalGroup, m: ResourceManifest, env: DirectRelationEnvironment): RelationFinding[] {
  const { defs, aliases, aliasesByModule, rootModules, libraries, requests } = env;
  const reader = readerOf(group);
  const region = relationRegionOf(m, []);
  let readerScope = env.readerScopes.get(m);
  if (!readerScope) {
    readerScope = directReaderScope(m, env.declaredScope, libraries, env.moduleCallNames, (module) => env.namesIn(module), env.readings);
    env.readerScopes.set(m, readerScope);
  }
  let shown: ShownDeclaration | undefined;
  const instances = reader.instances(region, readerScope);
  const out: RelationFinding[] = [];
  // One door for every instance, reading as the one judged now: an instance is
  // judged to its end before the next is read.
  let anchor: RelationInstance["anchor"] = [];
  let reads: RelationReads = { places: [] };
  let declared: string[] = [];
  const refuse = (what: string): never => {
    throw new Error(`internal: the ${group} rule of ${m.kind}/${m.metadata?.name} asked for ${what}, which it does not read.`);
  };
  const door: RelationDoor = {
    readings: env.readings,
    defs,
    aliases,
    aliasesByModule,
    rootModules,
    libraries,
    requests,
    declared: readerScope.declared,
    moduleNames: (identity) =>
      moduleCallNamesOf(env.moduleCallNames, identity.metadata === m.metadata ? m : identityManifest(identity)),
    moduleCallNames: env.moduleCallNames,
    moduleLoaded: (module) => env.moduleLoaded(module),
    resolveTarget: (reference, keys) => {
      if (!reads.scopes) refuse(`what the reference at '${pathText(keys)}' names`);
      return callSiteContext(m as Record<string, any>, requests, defs, aliases, { aliasesByModule, rootModules, libraries }, NO_CONDITIONS).resolveTarget(
        reference,
        pathText(keys),
      );
    },
    resolveFrom: (holder, reference, path) => {
      if (!reads.scopes) refuse(`what the reference at '${path}' names`);
      return callSiteContext(holder, requests, defs, aliases, { aliasesByModule, rootModules, libraries }, NO_CONDITIONS).resolveTarget(reference, path);
    },
    place: (keys) => {
      if (!declared.includes(pathText(keys))) refuse(`'${pathText(keys)}'`);
      return valueAtKeys(m, keys);
    },
    subject: () => m,
    get callables() {
      return env.functions;
    },
    functions: (caller) => env.functions.dispatchFor(caller),
    facts: (keys) => {
      const within = isAtOrAbove(anchor, keys) || reads.places.some((place) => isAtOrAbove(place, keys));
      if (!reads.facts || !within) refuse(`what the expression at '${pathText(keys)}' was typed as`);
      return relationFactsIn(env.celFacts, m, pathText(keys));
    },
    enclosing: () => {
      if (!reads.enclosing) refuse("what encloses its anchor");
      return enclosingOf(m, anchor);
    },
    shown: () => {
      if (!reads.enclosing) refuse("what encloses its anchor");
      return (shown ??= shownDeclaration(
        m as Record<string, any>,
        instances.flatMap((each) => [each.anchor, ...reader.reads(each, region, readerScope).places]),
      ));
    },
    get narrowing() {
      if (!reads.narrowed) refuse("what the configuration decides of the module's inputs");
      return env.narrowing;
    },
    importInputsSchema: (importDoc) => importInputsJoinSchema(importDoc, env.moduleDocuments, aliasesByModule),
    applicationInputsSchema: (resource, authorSchema) =>
      applicationInputsSlotSchema(resource, authorSchema, env.applicationSources, (kind) => needTypeOf(defs.resolve(kind))),
    declaringFile: (resource) => declaringFileOf(resource, (name) => requests.names.inModule(name, (resource.metadata as { module?: string }).module)),
    childApplication: (file, source) => childApplicationOf(env.applicationSources, file, source),
    steps: () => {
      if (!reads.steps) refuse("the step results");
      const effective = defs.effectiveSchemaOf(namedDeclarationDefinition(identityOf(m), readerScope)) as Record<string, any> | undefined;
      return effective
        ? buildStepContextSchema(m as Record<string, any>, effective, requests, defs, aliases, { aliasesByModule, rootModules, libraries }, new Set(reads.steps))
        : undefined;
    },
  };
  const answers: Answers = {
    compare: (plan) => liftedReaderExtent(() => judgePlan(plan, defs)),
    read: (read) => liftedReaderExtent(() => answerRead(read, defs)),
  };
  for (const instance of instances) {
    anchor = instance.anchor;
    reads = reader.reads(instance, region, readerScope);
    declared = reads.places.map((keys) => pathText(keys));
    const judged = readingFor(m, pathText(instance.anchor), () =>
      answeredAtOnce(answers, () => {
        const judgement = reader.judge(instance, { identity: region.identity, anchor: instance.anchor, value: valueAtKeys(m, instance.anchor), door });
        return resolveJudgement(judgement, (plan) => judgePlan(plan, defs), defs);
      }),
    );
    out.push(...judged);
  }
  return out;
}

/** What a rule at a body entry leaves to each consumer's view: a value the
 *  body forwards, which only a consumer decides. */
const BODY_UNDECIDED_RULES: ReadonlySet<string> = new Set(["RESOURCE_RULE_SKIPPED", "REFERRER_RULE_SKIPPED"]);

/**
 * Every stamp an author wrote on a nested declaration, as written: the entry's
 * own where it is written, and a library's — judged over its own documents — at
 * the entry's import first reaching it. One stage, holding in every
 * configuration.
 */
function nestedStampFindings(
  written: readonly ResourceManifest[],
  libraries: readonly ModuleDocuments[],
  rootModules: ReadonlySet<string>,
  reach: ImportReach,
  scope: { defs: DefinitionRegistry; aliases: AliasResolver; aliasesByModule: Map<string, AliasResolver> },
): AnalysisDiagnostic[] {
  const judged = (manifests: readonly ResourceManifest[]) =>
    writtenNestedStampPlaces(manifests, scope.defs, scope.aliases, scope.aliasesByModule);
  reportDocumentStage("nestedStamps");
  const out = judged(written)
    .filter((place) => isEntryOwned(place.root, rootModules) && !isForwardedDeclaration(place.root))
    .map(nestedStampDiagnostic);
  if (libraries.length > 0) {
    reportDocumentStage("libraryNestedStamps");
    out.push(...dependencyNestedStampDiagnostics({ libraries, rootModules, reach, judged }));
  }
  return inFamily("expansion", out);
}

/** A `named` target reading each declaration the references at `at` name as
 *  its identity alone — a named shape whole. */
function identityTarget(at: readonly (string | number)[]): RelationTarget {
  return { at, hop: "named", reads: READS_IDENTITY, transitive: false };
}

/** What a list of read places of a declaration declares, beneath `prefix`: a
 *  reference place a `named` target, any other place read by place. */
function declaredReads(
  places: readonly ReadPlace[],
  prefix: readonly (string | number)[] = [],
): { places: (readonly (string | number)[])[]; targets: RelationTarget[] } {
  const out: { places: (readonly (string | number)[])[]; targets: RelationTarget[] } = { places: [], targets: [] };
  for (const place of places) {
    if (place.kind === "referrers") throw new Error("internal: a relation read lists every referrer, which no relation reader reads.");
    const at = [...prefix, ...place.keys];
    if (place.kind === "reference") out.targets.push({ at, hop: "named", reads: place.reads, transitive: place.transitive });
    else out.places.push(at);
  }
  return out;
}

/** The resolver of kinds in the root alias scope a reader resolves contracts with. */
function rootDefResolver(scope: Pick<RelationReaderScope, "defs" | "aliases">): DefResolver {
  const { defs, aliases } = scope;
  return importerDefResolver(defs, aliases);
}

const knownValuesReadsByRegistry = new WeakMap<DefinitionLookup, ReferentReads>();

/**
 * What a call's arguments read in the callee for the known values its input
 * contract names: each annotation's pointer, crossing on from the callee. A
 * contract this cannot read inline — a reference to a named shape — reads the
 * callee whole, onward through every reference it holds.
 */
function knownValuesCalleeReads(scope: Pick<RelationReaderScope, "defs" | "aliases">): ReferentReads {
  const known = knownValuesReadsByRegistry.get(scope.defs);
  if (known) return known;
  const resolveDef = rootDefResolver(scope);
  const reads: ReferentReads = (referent): ReferentPlace[] => {
    const own = referent.value.inputType;
    const declared =
      own !== undefined && own !== null
        ? own
        : referent.definition
          ? effectiveContractField(referent.definition as ResourceDefinition, resolveDef, "inputType")
          : undefined;
    if (declared === undefined || declared === null) return [];
    if (typeof declared !== "object" || Array.isArray(declared) || isResolvedReference(declared)) {
      return [{ kind: "reference", keys: [], transitive: true, reads: () => [{ kind: "value", keys: [] }] }];
    }
    const contract = declared as Record<string, any>;
    const schema = contract.kind === "Telo.JsonSchema" ? contract.schema : contract;
    return knownValuesAnnotationsIn(schema, referent.shapeOf).flatMap(knownValuesPlaces);
  };
  knownValuesReadsByRegistry.set(scope.defs, reads);
  return reads;
}

/** The known-values read a call makes of the callee `target` resolves to. */
function knownValuesTarget(
  target: RelationTarget | undefined,
  scope: Pick<RelationReaderScope, "defs" | "aliases">,
): RelationTarget[] {
  return target ? [{ at: target.at, hop: "resolved", reads: knownValuesCalleeReads(scope), transitive: false }] : [];
}

/** The fields of `referent` declaring a re-attempt, and the same fields of each
 *  resource it depends on. */
function retryReads(referent: Referent, scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">): ReferentPlace[] {
  const fields = retryFieldsOf(referent.schema).map((field) => ({ kind: "value" as const, keys: [field] }));
  if (fields.length === 0) return [];
  const { sites } = holderSites(referent.value as ResourceManifest, scope);
  return [
    ...fields,
    ...dependencySitesOf(sites).map(({ keys }) => ({ kind: "reference" as const, keys, transitive: false, reads: () => fields })),
  ];
}

const dispatchReadsByRegistry = new WeakMap<DefinitionLookup, Map<string, ReferentReads>>();

/**
 * What a dispatch to a declaration reads in it, its `direction` contract
 * typing the call: what that contract reads (`contractReads`, the kind's
 * resolved along `extends`), the value slot its kind derives an output
 * contract from, and, for a step, the fields declaring a re-attempt, its own
 * and those of what it depends on — read off the declaration it resolves to,
 * never the kind stamped on the reference. One
 * function per registry and form, so a declaration read twice is read once.
 */
function dispatchContractReads(
  direction: ContractDirection,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">,
  retry: boolean,
): ReferentReads {
  let byForm = dispatchReadsByRegistry.get(scope.defs);
  if (!byForm) dispatchReadsByRegistry.set(scope.defs, (byForm = new Map()));
  const form = `${direction} ${retry}`;
  const known = byForm.get(form);
  if (known) return known;
  const resolveDef = rootDefResolver(scope);
  const reads: ReferentReads = (referent): ReferentPlace[] => {
    const kindContract = referent.definition
      ? effectiveContractField(referent.definition as ResourceDefinition, resolveDef, direction)
      : undefined;
    const slot = direction === "outputType" ? valueDerivedSlot(referent.schema, "outputType") : undefined;
    return [
      ...contractReads(direction, referent.value, kindContract, referent.definition, referent.projectionDeclarer).map((place) => {
        if (place.kind === "referrers") throw new Error("internal: a contract read lists every referrer, which a dispatch never reads.");
        return place;
      }),
      ...(slot ? [{ kind: "value" as const, keys: slot }] : []),
      ...(retry ? retryReads(referent, scope) : []),
    ];
  };
  byForm.set(form, reads);
  return reads;
}

/**
 * The `resolved` target a call makes at `at`: the reference written there,
 * resolved where it is written, and what its `direction` contract reads in the
 * declaration it resolves to — undefined where no reference is written.
 */
function dispatchTarget(
  reference: unknown,
  at: readonly (string | number)[],
  direction: ContractDirection,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">,
  retry = false,
): RelationTarget | undefined {
  // A reference resolving to nothing here is read too: what it resolves to is
  // the read, wherever it does.
  if (!isResolvedReference(reference) && !isRefSentinel(reference)) return undefined;
  return { at, hop: "resolved", reads: dispatchContractReads(direction, scope, retry), transitive: false };
}

/**
 * What a template definition's entry points read depending on what its
 * dispatch slots and body hold: the body entry dispatched — found by the
 * one reader the template call site finds it with — read for its `directions`
 * contracts under its kind, beneath the entry.
 */
function templateDispatchRead(
  identity: DeclarationIdentity,
  scope: ContractScopes,
  directions: readonly ContractDirection[] = ["inputType"],
  /** The one slot asked, where the reader's anchor is it. */
  anchored?: { readonly slot: AnsweringSlot; readonly value: unknown },
): DependentRead {
  const slots: readonly AnsweringSlot[] = anchored ? [anchored.slot] : ["invoke", "provide"];
  return (place): DependentReads => {
    const md: Record<string, any> = {
      kind: identity.kind,
      metadata: identity.metadata,
      ...Object.fromEntries(slots.map((slot) => [slot, anchored ? anchored.value : place([slot])])),
      resources: place(["resources"]),
    };
    for (const slot of slots) {
      const target = dispatchTargetOf(md, slot);
      if (!target?.entry) continue;
      const index = (md.resources as unknown[]).indexOf(target.entry);
      const definition = moduleScopedDefResolver<ResourceDefinition>(scope.defs, scope.aliases, {
        aliasesByModule: scope.aliasesByModule,
        rootModules: scope.rootModules as Set<string>,
        libraries: scope.libraries,
      }).in(target.kind, identity.metadata.module as string | undefined);
      const reads = directions.flatMap((direction) =>
        contractReads(
          direction,
          target.entry!,
          definition ? effectiveContractField(definition, rootDefResolver(scope), direction) : undefined,
          definition as Record<string, any> | undefined,
          scope.defs.effectiveKindOf(definition)?.projectionDeclarer,
        ),
      );
      return declaredReads(reads, ["resources", index]);
    }
    return { places: [] };
  };
}

/** What a contract instance reads beside its anchor: the declaration whole
 *  where its contract derives from it, and what each contract it resolves
 *  reads — at the root, the kind contracts the declaration leaves unwritten. */
function contractInstanceReads(
  instance: RelationInstance,
  region: RelationRegion,
  scope: ContractScopes,
): { places: (readonly (string | number)[])[]; targets: RelationTarget[] } {
  const { identity } = region;
  const definition = contractDefinitionOf(identity, scope);
  const declarer = scope.defs.effectiveKindOf(definition)?.projectionDeclarer as Record<string, any> | undefined;
  const read: ReadPlace[] = [];
  const kindContract = (direction: ContractDirection) =>
    definition ? effectiveContractField(definition, rootDefResolver(scope), direction) : undefined;
  if (instance.anchor.length === 0) {
    const md = region.valueAt([]) as Record<string, any>;
    for (const direction of CONTRACT_DIRECTIONS) {
      if (md[direction] !== undefined && md[direction] !== null) continue;
      read.push(...contractReads(direction, md, kindContract(direction), definition as Record<string, any> | undefined, declarer));
    }
  } else {
    const direction = instance.anchor[0] as ContractDirection;
    read.push(
      ...contractReads(direction, { [direction]: region.valueAt(instance.anchor) }, kindContract(direction), definition as Record<string, any> | undefined, declarer),
    );
  }
  const found = declaredReads(read);
  const whole = instance.anchor.length > 0 && ownContractReadsWhole(instance, identity, region.valueAt(instance.anchor), scope);
  return { places: whole ? [[], ...found.places] : found.places, targets: found.targets };
}

/** What the resource rules of the declaration `identity` names read: the
 *  places they reach and, by name, what each `resolve:` pointer reaches. */
function resourceRuleReadsOf(identity: DeclarationIdentity, scope: RelationReaderScope): RelationReads {
  const groups = ruleSetOf(identity, scope);
  if (!groups) return { places: [] };
  // Each declarer's conditions call through that kind's module names.
  const reads = groups.map(({ declarer, rules }) =>
    resourceRuleReads(
      rules,
      scope.moduleNames({ identityOnly: true, kind: declarer.kind, metadata: (declarer.metadata ?? {}) as Record<string, unknown> }),
    ),
  );
  return {
    places: reads.flatMap((read) => read.places),
    calls: reads.flatMap((read) => read.calls),
    targets: reads.flatMap((read) =>
      read.targets.map((target) => ({ at: target.at, hop: "named" as const, reads: target.reads, transitive: true })),
    ),
    coDeclared: reads.flatMap((read) => read.coDeclared),
  };
}

/** Where every declaration's resource rules are judged: its `kind`, whatever it holds. */
const RULE_ANCHOR: (string | number)[] = ["kind"];

/** The resource rules a declaration's kind is judged by — its own and those it
 *  inherits, each with the kind declaring it — when there are any. */
function ruleSetOf(identity: DeclarationIdentity, scope: Pick<RelationReaderScope, "declared" | "defs" | "aliases">) {
  const declared = scope.declared(identity);
  if (declared.status !== "ok") return undefined;
  const { defs, aliases } = scope;
  const groups = declaredResourceRules(declared.definition, importerDefResolver(defs, aliases));
  return groups.length > 0 ? groups : undefined;
}


/** A referent read for what it is: its kind. */
const READS_KIND: ReferentReads = () => [{ kind: "value", keys: ["kind"] }];

/** Whether Phase 3 judges the references of the declaration `identity` names:
 *  every one but a kind document and a dependency's code. */
function referencesJudged(identity: DeclarationIdentity): boolean {
  const manifest = identityManifest(identity);
  return typeof identity.kind === "string" && !isKindDocument(manifest) && !isForwardedDeclaration(manifest);
}

/** What the reference checks reach of `holder` in one walk: its kind's
 *  definition, every reference site (a schema-from anchor's slots included),
 *  the scope entries written as references, and its `x-telo-schema-from`
 *  sites. */
function referenceWalkOf(holder: ResourceManifest, scope: ReferenceWalkScope) {
  return readOnce(scope.readings, holder, "referenceWalk", () => {
    const walk = readReferenceWalk(holder, scope);
    return {
      ...walk,
      siteAt: placedSites(walk.sites, (site) => site.concretePath).at,
      schemaFromAt: placedSites(walk.schemaFrom, (site) => site.concretePath).at,
    };
  });
}

type ReferenceWalkScope = Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "readings">;

function readReferenceWalk(holder: ResourceManifest, scope: ReferenceWalkScope) {
  const out = {
    definition: undefined as ResourceDefinition | undefined,
    sites: [] as (Parameters<NonNullable<ManifestVisitor["onRef"]>>[0] & { keys: (string | number)[] })[],
    scopeEntries: [] as { path: string; refName: string; keys: (string | number)[] }[],
    scopeKindEntries: [] as { keys: (string | number)[] }[],
    schemaFrom: [] as (Parameters<NonNullable<ManifestVisitor["onSchemaFrom"]>>[0] & { keys: (string | number)[] })[],
  };
  visitManifest(
    [holder],
    scope.defs,
    {
      onResourceEnter: (e) => {
        out.definition = e.definition as ResourceDefinition | undefined;
      },
      onScope: (e) => {
        for (const entry of e.scopeRefEntries) out.scopeEntries.push({ ...entry, keys: parseKeys(entry.path) });
        for (const { path } of e.scopeKindEntries) out.scopeKindEntries.push({ keys: parseKeys(path) });
      },
      onRef: (e) => out.sites.push({ ...e, keys: parseKeys(e.concretePath) }),
      onSchemaFrom: (e) => out.schemaFrom.push({ ...e, keys: parseKeys(e.concretePath) }),
    },
    { aliases: scope.aliases, aliasesByModule: scope.aliasesByModule, skip: isKindDocument, expand: true },
  );
  return out;
}

/** Whether `m` is a resource a template body's bare `!ref` may name beside its
 *  siblings: a named declaration of its module, no kind, module or import
 *  document. */
function isBodyReachTarget(m: ResourceManifest): boolean {
  return typeof m.metadata?.name === "string" && !isKindDocument(m) && m.kind !== "Telo.Import" && !isModuleKind(m.kind);
}

/** Every name a declaration of each module bears among `manifests` that a
 *  template body's bare `!ref` may name, listed on the first ask. */
function bodyReachNames(manifests: () => Iterable<ResourceManifest>): (module: string | undefined) => readonly string[] {
  let byModule: Map<string | undefined, string[]> | undefined;
  return (module) => {
    if (!byModule) {
      byModule = new Map();
      for (const m of manifests()) {
        if (!isBodyReachTarget(m)) continue;
        const key = (m.metadata as { module?: string } | undefined)?.module;
        const list = byModule.get(key) ?? [];
        if (!list.includes(m.metadata!.name as string)) list.push(m.metadata!.name as string);
        byModule.set(key, list);
      }
    }
    return byModule.get(module) ?? [];
  };
}

/** The `x-telo-schema-from` slot context of `r`, through a door: a bare name
 *  read in `r`'s scope, an alias through its module's import. */
function schemaFromDoorContext(door: RelationDoor, r: ResourceManifest): DerivedSlotContext {
  const module = (r.metadata as { module?: string } | undefined)?.module;
  return {
    defs: door.defs,
    aliases: door.aliases,
    aliasesByModule: door.aliasesByModule,
    rootModules: new Set<string>(),
    types: door.requests,
    conditions: NO_CONDITIONS,
    resolveTarget: (ref, path) => {
      if (typeof ref.name !== "string") return undefined;
      const scope = moduleAliasScope(r.metadata, door.aliases, door.aliasesByModule);
      return resolveReference(
        {
          resolve: (name, from, within) => {
            const found = door.requests.names.resolve(name, from, within);
            return isResolutionTarget(found) ? found : undefined;
          },
          inModule: (name, target, importPath) => {
            const found = door.requests.names.inModule(name, target, importPath);
            return found && isExportTarget(found) ? found : undefined;
          },
        },
        ref as ReferenceName,
        module,
        (alias) => scope.moduleForAlias(alias),
        scopeReadAt(r, path),
        r,
        door.requests.names,
      ) as Record<string, any> | undefined;
    },
  };
}

/** What judging the reference site at `anchor` of a region's manifest reads:
 *  the scopes its name resolves in and what it resolves to — the referent's
 *  signature and the functions it calls where the slot takes a callable
 *  abstract — and, for a value a pattern-level alternative may take, each
 *  union member's value at its own position above it. */
function referenceSiteReads(anchor: readonly (string | number)[], region: RelationRegion, scope: RelationReaderScope): RelationReads {
  const site = referenceWalkOf(region.holder as ResourceManifest, scope).siteAt(pathText(anchor));
  if (!site) return { places: [], scopes: true };
  const value = site.value;
  const reference = isRefSentinel(value) || (!!value && typeof value === "object" && isResolvedReference(value as Record<string, unknown>));
  if (!reference) {
    const places: (readonly (string | number)[])[] = [];
    if (value && typeof value === "object") {
      for (const ref of site.refs) {
        for (const alternative of ref.alternatives) {
          for (const { value: at } of alternative.members ?? []) {
            for (let depth = anchor.length; depth >= 0; depth--) {
              if (valueAtKeys(region.holder, anchor.slice(0, depth)) !== at) continue;
              if (!places.some((keys) => pathText(keys) === pathText(anchor.slice(0, depth)))) places.push(anchor.slice(0, depth));
              break;
            }
          }
        }
      }
    }
    return { places, scopes: true };
  }
  const resolveDef: DefResolver = importerDefResolver(scope.defs, scope.aliases);
  const callableSlot = site.entry.refs.some((kind: string) => {
    const def = scope.defs.resolve(scope.defs.resolveRef(kind) ?? kind);
    return !!def && def.kind === "Telo.Abstract" && isCallableKind(def, resolveDef);
  });
  const written = isRefSentinel(value)
    ? value.source
    : `${(value as { alias?: unknown }).alias ?? "Self"}.${(value as { name?: unknown }).name}`;
  return {
    places: [],
    scopes: true,
    targets: [{ at: anchor, hop: "resolved", reads: READS_KIND, transitive: false }],
    ...(callableSlot ? { calls: [written.includes(".") ? written : `Self.${written}`] } : {}),
  };
}

/** The references to named shapes `holder` writes, by place. */
function shapeSitesOf(holder: ResourceManifest, scope: ReferenceWalkScope & Pick<RelationReaderScope, "rootModules">) {
  return readOnce(scope.readings, holder, "shapeReferences", () =>
    placedSites(namedShapeReferenceSites(holder, scope.rootModules, scope), (site) => pathText(site.keys)),
  );
}

/** What a key reads of a lifted template definition beside its region: the
 *  entries its body declares as written and the loop bindings in scope at a
 *  place — facts of the written definition, carried by the normalized
 *  definition the key reads. */
interface BodyFacts {
  readonly written: readonly string[];
  bindingsAt(path: string): readonly string[];
}
const bodyFactsOf = new WeakMap<object, BodyFacts>();

/**
 * A template body entry as a relation subject: the definition's declaration
 * plus the prefix `resources[i]`, the entry stamped as a declaration of the
 * defining module. It is never a declaration of the union: each consumer's
 * forward view is the instance.
 */
interface BodySubject {
  readonly prefix: readonly (string | number)[];
  readonly entry: ResourceManifest;
  /** The definition's own label, `Telo.Definition/<name>`. */
  readonly definition: string;
  /** How a message names the entry. */
  readonly label: string;
  readonly module: string | undefined;
}

/** The body entry of the template document `holder` that `keys` lies in. */
function bodySubjectAt(identity: DeclarationIdentity, holder: unknown, keys: readonly (string | number)[]): BodySubject | undefined {
  if (!TEMPLATE_DOCUMENTS.has(identity.kind) || keys[0] !== "resources" || typeof keys[1] !== "number") return undefined;
  const written = valueAtKeys(holder, ["resources", keys[1]]) as Record<string, any> | undefined;
  if (!written || typeof written !== "object" || Array.isArray(written) || typeof written.kind !== "string") return undefined;
  const module = identity.metadata.module as string | undefined;
  const prefix = ["resources", keys[1]];
  return {
    prefix,
    entry: { ...written, metadata: { ...(written.metadata ?? {}), module } } as ResourceManifest,
    definition: `${identity.kind}/${String(identity.metadata.name)}`,
    label: templateEntryLabel(written as ResourceManifest, pathText(prefix)),
    module,
  };
}

/** Each body entry a template document's region holds, at or beneath its root. */
function bodySubjectsIn(region: RelationRegion): BodySubject[] {
  if (!TEMPLATE_DOCUMENTS.has(region.identity.kind)) return [];
  const entries = (region.holder as { resources?: unknown } | undefined)?.resources;
  if (!Array.isArray(entries)) return [];
  const out: BodySubject[] = [];
  entries.forEach((_entry, index) => {
    const subject = bodySubjectAt(region.identity, region.holder, ["resources", index]);
    if (subject && (region.holds(subject.prefix) || isAtOrAbove(projectedBodyKeys(region.holder, subject.prefix), region.at))) out.push(subject);
  });
  return out;
}

/** The instances `anchors` finds in each body entry of a region, by their keys
 *  in the entry, with the names each reads by presence. */
function bodyInstances(
  region: RelationRegion,
  anchors: (subject: BodySubject) => readonly { readonly keys: readonly (string | number)[]; readonly present?: readonly string[] }[],
): RelationInstance[] {
  const out: RelationInstance[] = [];
  const seen = new Set<string>();
  for (const subject of bodySubjectsIn(region)) {
    for (const found of anchors(subject)) {
      const anchor = [...subject.prefix, ...found.keys];
      const text = pathText(anchor);
      if (seen.has(text) || !region.holds(anchor)) continue;
      seen.add(text);
      out.push({ anchor, ...(found.present ? { present: found.present } : {}) });
    }
  }
  return out;
}

/** A body's entries as a subject's rule reads them at the witness. */
interface BodySiblings {
  /** Every literal entry name, in order. */
  readonly names: readonly string[];
  /** Whether an entry is named by an expression. */
  readonly dynamic: boolean;
  /** Each literally named entry as the template creates it. */
  readonly entries: readonly ResourceManifest[];
  /** Where the first entry of each name holding a kind stands. */
  readonly index: ReadonlyMap<string, number>;
  /** The names inline extraction generated. */
  readonly extracted: ReadonlySet<string>;
}

function bodySiblingsOf(list: unknown, module: string | undefined): BodySiblings {
  const items = Array.isArray(list) ? list : [];
  const names: string[] = [];
  const index = new Map<string, number>();
  const extracted = new Set<string>();
  let dynamic = false;
  items.forEach((item, i) => {
    const name = (item as { metadata?: { name?: unknown } } | null)?.metadata?.name;
    if (typeof name !== "string") {
      if (name !== undefined) dynamic = true;
      return;
    }
    names.push(name);
    if (!index.has(name) && typeof (item as { kind?: unknown }).kind === "string") index.set(name, i);
    if (isGeneratedDeclaration(item as { metadata?: unknown })) extracted.add(name);
  });
  return { names, dynamic, entries: bodyEntryDeclarations({ resources: items }, module), index, extracted };
}

/** The bare or `Self.` names the references at `value` name: the one written
 *  there, or, `every`, each beneath it. */
function localReferenceNames(value: unknown, every: boolean): string[] {
  const out: string[] = [];
  const visit = (at: unknown): void => {
    if (isRefSentinel(at)) {
      const target = refSentinelTarget(at);
      if (target && (!target.alias || target.alias === "Self") && target.indexes.length === 0) out.push(target.name);
      return;
    }
    if (at === null || typeof at !== "object") return;
    if (isResolvedReference(at as Record<string, unknown>)) {
      const ref = at as { name?: unknown; alias?: unknown };
      if (typeof ref.name === "string" && (ref.alias === undefined || ref.alias === "Self")) out.push(ref.name);
      return;
    }
    if (!every || isTaggedSentinel(at)) return;
    for (const field of Array.isArray(at) ? at : Object.values(at)) visit(field);
  };
  visit(value);
  return out;
}

/**
 * A body subject's reads, from what its reader reads of the entry: the
 * entry's identity, its places and references beneath its prefix and — where
 * `siblings` — the body's entries read by name, a reference naming a sibling
 * read as places of the definition at the sibling's prefix, never by name.
 */
function bodySubjectReads(reads: RelationReads, subject: BodySubject, scope: RelationReaderScope, siblings: boolean): RelationReads {
  const at = (keys: readonly (string | number)[]) => [...subject.prefix, ...keys];
  const own = [at(["kind"]), at(["metadata"])];
  if (!siblings) {
    const shifted = (found: DependentReads): DependentReads => ({
      places: found.places.map(at),
      ...(found.targets ? { targets: found.targets.map((target) => ({ ...target, at: at(target.at) })) } : {}),
      ...(found.dependent ? { dependent: shiftedRead(found.dependent) } : {}),
    });
    const shiftedRead = (dependent: DependentRead): DependentRead => (place) => shifted(dependent((keys) => place(at(keys))));
    return { ...reads, ...shifted(reads), places: [...own, ...reads.places.map(at)] };
  }
  const { targets, dependent, ...rest } = reads;
  /** What `found` reads once the body's entries are known: a sibling a
   *  reference names read where it is written. */
  const throughSiblings = (list: unknown, found: DependentReads): DependentReads => {
    const body = bodySiblingsOf(list, subject.module);
    const holder = { resources: Array.isArray(list) ? list : [] };
    const places: (readonly (string | number)[])[] = [];
    const out: RelationTarget[] = [];
    const read = new Map<ReferentReads, Set<number>>();
    const follow = (keys: readonly (string | number)[], reads: ReferentReads, transitive: boolean): void => {
      const names = localReferenceNames(valueAtKeys(holder, keys), true);
      for (const name of names) if (body.index.has(name)) readSibling(body.index.get(name)!, reads, transitive);
      if (names.some((name) => !body.index.has(name))) out.push({ at: keys, hop: "named", reads, transitive });
    };
    const readSibling = (index: number, reads: ReferentReads, transitive: boolean): void => {
      let done = read.get(reads);
      if (!done) read.set(reads, (done = new Set()));
      if (done.has(index)) return;
      done.add(index);
      const entry = holder.resources[index] as Record<string, any>;
      places.push(["resources", index, "kind"], ["resources", index, "metadata"]);
      const definition = definitionInScope(scope.defs, entry.kind, { module: subject.module }, scope.aliases, scope.aliasesByModule) as
        | ResourceDefinition
        | undefined;
      const referent: Referent = {
        value: entry,
        schema: definition ? (scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined,
        shapeOf: (ref) => scope.defs.shapeLookup(ref),
        definition: definition as Record<string, any> | undefined,
        projectionDeclarer: scope.defs.effectiveKindOf(definition)?.projectionDeclarer as Record<string, any> | undefined,
        kindContractOf: (direction) => effectiveContractField(definition, rootDefResolver(scope), direction),
      };
      for (const place of reads(referent)) {
        // Whatever references a sibling inside the body is read with the body.
        if (place.kind === "referrers") continue;
        const keys = ["resources", index, ...place.keys];
        places.push(keys);
        if (place.kind === "reference") follow(keys, place.reads, place.transitive);
        else if (transitive) follow(keys, reads, true);
      }
    };
    for (const target of found.targets ?? []) {
      const where = at(target.at);
      const names = localReferenceNames(valueAtKeys(holder, where), target.hop === "named");
      const sibling = names.filter((name) => body.index.has(name));
      for (const name of sibling) readSibling(body.index.get(name)!, target.reads, target.transitive);
      if (target.hop === "named" ? names.length > sibling.length : sibling.length === 0) out.push({ ...target, at: where });
    }
    return {
      places: [...found.places.map(at), ...places],
      ...(out.length > 0 ? { targets: out } : {}),
      ...(found.dependent
        ? { dependent: (place: (keys: readonly (string | number)[]) => unknown) => throughSiblings(list, found.dependent!((keys) => place(at(keys)))) }
        : {}),
    };
  };
  return {
    ...rest,
    places: [...own, ["resources"], ...reads.places.map(at)],
    dependent: (place) =>
      throughSiblings(place(["resources"]), { places: [], ...(targets ? { targets } : {}), ...(dependent ? { dependent } : {}) }),
  };
}

/** The requests a body subject's rule reads names through: a sibling first,
 *  then what `requests` answers; a sibling's referrers among the siblings. */
function bodySubjectRequests(
  requests: DeclarationRequests,
  siblings: BodySiblings,
  module: string | undefined,
  scope: Pick<RelationDoor, "defs" | "aliases" | "aliasesByModule" | "rootModules" | "libraries">,
): DeclarationRequests {
  const base = bodyDeclarationRequests(requests, siblings.entries, module);
  const derivedScope = {
    defs: scope.defs,
    aliases: scope.aliases,
    aliasesByModule: scope.aliasesByModule,
    rootModules: new Set(scope.rootModules),
    ...(scope.libraries ? { libraries: scope.libraries } : {}),
  };
  let derivedOf: ((declaration: Record<string, any>) => Record<string, any> | undefined) | undefined;
  const out: DeclarationRequests = {
    ...base,
    ...(requests.derivedShapes ? { derivedShapes: requests.derivedShapes } : {}),
    // A shape an entry declares inline is read off it, never registered.
    derivedShapeOf: (declaration) => (derivedOf ??= derivedShapeReader(derivedScope, out))(declaration),
    referrersOf: (m) => {
      if (!siblings.entries.includes(m)) return base.referrersOf(m);
      const out: ReferringSlot[] = [];
      for (const entry of siblings.entries) {
        for (const site of scope.defs.referenceSites(entry, scope.aliases, scope.aliasesByModule)) {
          if (site.refs.length > 0 && localReferenceNames(site.data, false).includes(m.metadata?.name as string)) {
            out.push({ manifest: entry, path: site.path });
          }
        }
      }
      return out;
    },
  };
  return out;
}

/** `door` as a body subject's rule asks it: places, facts and references
 *  beneath the entry's prefix, the entry its subject, a reference naming a
 *  sibling resolved among the body's entries before the defining module's. */
function bodySubjectDoor(door: RelationDoor, subject: BodySubject, siblings: BodySiblings | undefined): RelationDoor {
  const at = (keys: readonly (string | number)[]) => [...subject.prefix, ...keys];
  const sibling = (reference: Record<string, any>): ResourceManifest | undefined => {
    const local = reference.alias === undefined || reference.alias === "Self";
    const name = isRefSentinel(reference) ? localReferenceNames(reference, false)[0] : local ? reference.name : undefined;
    return typeof name === "string" ? siblings?.entries.find((entry) => entry.metadata?.name === name) : undefined;
  };
  const rootModules = subject.module ? new Set([...door.rootModules, subject.module]) : door.rootModules;
  return {
    defs: door.defs,
    aliases: door.aliases,
    aliasesByModule: door.aliasesByModule,
    rootModules,
    libraries: door.libraries,
    requests: siblings
      ? bodySubjectRequests(door.requests, siblings, subject.module, {
          defs: door.defs,
          aliases: door.aliases,
          aliasesByModule: door.aliasesByModule,
          rootModules,
          libraries: door.libraries,
        })
      : door.requests,
    declared: (identity) => door.declared(identity),
    moduleNames: (identity) => door.moduleNames(identity),
    moduleCallNames: door.moduleCallNames,
    moduleLoaded: (module) => door.moduleLoaded(module),
    resolveTarget: (reference, keys) => sibling(reference) ?? door.resolveTarget(reference, at(keys)),
    resolveFrom: (holder, reference, path) => door.resolveFrom(holder, reference, path),
    place: (keys) => door.place(at(keys)),
    subject: () => subject.entry,
    get callables() {
      return door.callables;
    },
    functions: (caller) => door.functions(caller),
    facts: (keys) => door.facts(at(keys)),
    enclosing: () =>
      door
        .enclosing()
        .filter((each) => isAtOrAbove(subject.prefix, each.at))
        .map((each) => ({ ...each, at: each.at.slice(subject.prefix.length) })),
    get narrowing() {
      return door.narrowing;
    },
    importInputsSchema: (importDoc) => door.importInputsSchema(importDoc),
    applicationInputsSchema: (resource, authorSchema) => door.applicationInputsSchema(resource, authorSchema),
    declaringFile: (resource) => door.declaringFile(resource),
    childApplication: (file, source) => door.childApplication(file, source),
    steps: () => {
      throw new Error(`internal: the rule of ${subject.label} on ${subject.definition} asked for step results, which a body subject does not read.`);
    },
  };
}

/** The entries of `siblings` and the subject, each by how a message names it. */
function bodySubjectNames(subject: BodySubject, siblings: BodySiblings | undefined): (manifest: ResourceManifest) => string | undefined {
  return (manifest) => {
    if (manifest === subject.entry) return `${subject.definition}: ${subject.label}`;
    const index = siblings?.entries.includes(manifest) ? siblings.index.get(manifest.metadata?.name as string) : undefined;
    return index === undefined ? undefined : `${subject.definition}: ${templateEntryLabel(manifest, pathText(["resources", index]))}`;
  };
}

/**
 * A finding of a body subject's rule as the definition's: at its entry's place
 * in the definition, under the definition's identity. A rule left to each
 * consumer's view, a rule's tally, a defect in a rule itself and a finding
 * about no entry are left out; a referrer verdict settles per definition.
 */
function bodySubjectFinding(
  found: RelationFinding,
  subject: BodySubject,
  identity: DeclarationIdentity,
  siblings: BodySiblings | undefined,
  rootModules: ReadonlySet<string>,
): RelationFinding | undefined {
  const { diagnostic } = found;
  if (BODY_UNDECIDED_RULES.has(String(diagnostic.code))) return undefined;
  const data = { ...((diagnostic.data ?? {}) as Record<string, unknown>) };
  const resource = data.resource as { kind?: unknown; name?: unknown } | undefined;
  const entryName = subject.entry.metadata?.name;
  const prefix =
    resource?.kind === subject.entry.kind && resource?.name === entryName
      ? subject.prefix
      : typeof resource?.name === "string" && siblings?.index.has(resource.name)
        ? ["resources", siblings.index.get(resource.name)!]
        : undefined;
  if (!prefix) return undefined;
  const name = identity.metadata.name as string;
  const source = identity.metadata.source as string | undefined;
  const definitionKey = JSON.stringify([identity.kind, name, source, identity.metadata.module]);
  const placed = (path: unknown) => pathText([...prefix, ...(typeof path === "string" && path !== "" ? parseKeys(path) : [])]);
  const report = data.ruleReport as RuleReport | ReferrerVerdict | undefined;
  if (diagnostic.code === RESOURCE_RULE_REPORT) {
    if (report?.type !== "referrer") return undefined;
    const { exercise: _exercise, failure: _failure, defect: _defect, ...verdict } = report;
    data.ruleReport = {
      ...verdict,
      claim: `${definitionKey}\0${verdict.claim}`,
      subject: `${definitionKey}\0${verdict.subject}`,
      ...(verdict.once !== undefined ? { once: `${definitionKey}\0${verdict.once}` } : {}),
      at: { kind: identity.kind, name, ...(source !== undefined ? { filePath: source } : {}), path: placed(verdict.at.path) },
    } satisfies ReferrerVerdict;
  }
  if (typeof data[RULE_CLAIM] === "string") data[RULE_CLAIM] = `${definitionKey}\0${data[RULE_CLAIM] as string}`;
  delete data.quotedPlace;
  data.resource = { kind: identity.kind, name };
  data.filePath = source;
  data.path = placed(data.path);
  if (!isEntryIdentity(identity, rootModules)) data[DEFINITION_COVER_ONLY] = true;
  return { diagnostic: { ...diagnostic, data: data as AnalysisDiagnostic["data"] }, judgedAt: placed(found.judgedAt) };
}

/** A finding a body subject's own check phrases, at `path` of the definition. */
function bodyFinding(
  identity: DeclarationIdentity,
  rootModules: ReadonlySet<string>,
  code: string,
  message: string,
  path: string,
  fix?: DiagnosticFix,
): RelationFinding {
  const diagnostic: AnalysisDiagnostic = {
    severity: DiagnosticSeverity.Error,
    code,
    source: SOURCE,
    message: `${messageLead(identity, String(identity.metadata.name))}${message}`,
    data: {
      resource: { kind: identity.kind, name: identity.metadata.name as string },
      filePath: identity.metadata.source as string | undefined,
      path,
      ...(fix ? { fix } : {}),
      ...(isEntryIdentity(identity, rootModules) ? {} : { [DEFINITION_COVER_ONLY]: true }),
    },
  };
  return { diagnostic, judgedAt: path };
}

/** The names of the defining module a body's bare `!ref <target>` may have
 *  meant: the target, and every name a suggestion may offer for it. */
function bodyReachCandidates(target: string, subject: BodySubject, scope: RelationReaderScope): string[] {
  return [target, ...scope.namesIn(subject.module).filter((name) => name !== target && withinSuggestionDistance(target, name))];
}

/** The declarations of the defining module named `name` a body's bare `!ref`
 *  may reach beside its siblings, through the door's guarded names. */
function bodyReachIn(door: RelationDoor, name: string, module: string | undefined): ResourceManifest[] {
  return door.requests.names
    .declarationsOf(name)
    .filter((d) => isBodyReachTarget(d) && (d.metadata as { module?: string } | undefined)?.module === module);
}

/**
 * `TEMPLATE_REF_UNKNOWN` where `!ref <target>`, quoted as `quoted` at `path`
 * of the definition, names no sibling and no resource of the defining module:
 * siblings first, then what the door holds of the module's names — the names
 * a suggestion is chosen among read by presence.
 */
function bodyUnknownReference(
  door: RelationDoor,
  identity: DeclarationIdentity,
  subject: BodySubject,
  siblings: BodySiblings,
  present: readonly string[],
  target: string,
  quoted: string,
  path: string,
): RelationFinding[] {
  if (siblings.names.includes(target)) return [];
  if (bodyReachIn(door, target, subject.module).length > 0) return [];
  const written = (bodyFactsOf.get(door.subject())?.written ?? siblings.names).filter((name) => !siblings.extracted.has(name));
  const { message, suggests } = templateRefUnknownMessage(quoted, target, written, subject.entry.metadata?.name);
  const reachable = present.filter((name) => bodyReachIn(door, name, subject.module).length > 0);
  const suggestion = suggests ? nearestName(target, [...new Set([...written, ...reachable])]) : undefined;
  return [
    bodyFinding(
      identity,
      door.rootModules,
      "TEMPLATE_REF_UNKNOWN",
      message + (suggestion ? ` Did you mean '${suggestion}'?` : ""),
      path,
      suggestion ? { replacement: suggestion } : undefined,
    ),
  ];
}

/** The reference sites of a body entry a bare reference or a string is
 *  written at, each with the names its target may have meant. */
function bodyReferenceAnchors(subject: BodySubject, scope: RelationReaderScope) {
  const out: { keys: (string | number)[]; present?: readonly string[] }[] = [];
  for (const site of scope.defs.referenceSites(subject.entry, scope.aliases, scope.aliasesByModule)) {
    if (site.refs.length === 0 || site.data == null) continue;
    if (typeof site.data === "string") {
      out.push({ keys: site.keys });
      continue;
    }
    if (isResolvedReference(site.data as Record<string, unknown>)) {
      out.push({ keys: site.keys });
      continue;
    }
    if (!isTaggedSentinel(site.data)) continue;
    const target = refSentinelTarget(site.data);
    if (!target || (target.alias && target.alias !== "Self")) continue;
    out.push({ keys: site.keys, present: bodyReachCandidates(target.name, subject, scope) });
  }
  return out;
}

/**
 * A reference site of a body entry: a bare `!ref` names a sibling or a
 * resource of the defining module (`TEMPLATE_REF_UNKNOWN`) of a kind the slot
 * takes (`REFERENCE_KIND_MISMATCH`) — a sibling read where it is written, a
 * module resource through the door's guarded names — and a string is no
 * reference (`INVALID_REFERENCE_FORM`).
 */
function bodyReferenceChecks(
  instance: RelationInstance,
  { identity, value, door }: RelationRuleInput,
): Judgement<RelationFinding[]> {
  const subject = bodySubjectAt(identity, door.subject(), instance.anchor);
  if (!subject) return [];
  const inner = instance.anchor.slice(subject.prefix.length);
  const site = door.defs
    .referenceSites(subject.entry, door.aliases, door.aliasesByModule)
    .find((each) => pathText(each.keys) === pathText(inner));
  if (!site || site.refs.length === 0 || value == null) return [];
  const path = pathText(instance.anchor);
  if (typeof value === "string") {
    return declared([valueAtSlotPlan(value, site.refs)], ([verdict]) =>
      valueBranchOutcomeOf(verdict!) !== "refuses"
        ? []
        : [
            bodyFinding(
              identity,
              door.rootModules,
              "INVALID_REFERENCE_FORM",
              bodyStringReferenceMessage(site.path, String(subject.entry.kind), value),
              path,
              stringReferenceFix(value),
            ),
          ],
    );
  }
  const kinds = [...new Set(site.refs.flatMap((ref) => ref.slot.kinds))];
  const slots = referenceSiteScopeOf(door).callableSlots;
  const definingScope = moduleAliasScope(identity.metadata, door.aliases, door.aliasesByModule);
  const mismatch = (errors: readonly string[]) =>
    errors.length === 0 ? [] : [bodyFinding(identity, door.rootModules, "REFERENCE_KIND_MISMATCH", bodyReferenceKindMessage(site.path, subject.label, errors), path)];
  const list = door.place(["resources"]);
  const siblings = bodySiblingsOf(list, subject.module);
  // What stood here inline is an entry of its own, whose kind is judged there first.
  if (!isRefSentinel(value)) {
    const { name } = value as { name?: unknown };
    const drawn = typeof name === "string" && siblings.extracted.has(name) ? (list as ResourceManifest[])[siblings.index.get(name)!] : undefined;
    if (!drawn || bodyKindFindings(drawn, path, identity, door).length > 0) return [];
    const mapped = mappingPlaceOf(drawn);
    return mapJudgement(
      referentKindErrors(drawn, drawn.kind, kinds, door.defs as DefinitionRegistry, definingScope, slots, definingScope),
      mapped === undefined
        ? mismatch
        : (errors) => errors.map((error) => bodyFinding(identity, door.rootModules, "REFERENCE_KIND_MISMATCH", `the declaration at '${mapped}' → ${error}`, path)),
    );
  }
  const target = refSentinelTarget(value);
  if (!target || (target.alias && target.alias !== "Self")) return [];
  const unknown = bodyUnknownReference(
    door,
    identity,
    subject,
    siblings,
    instance.present ?? [],
    target.name,
    `'${site.path}: !ref ${value.source}' on ${subject.label}`,
    path,
  );
  // The kind it names, as for a top-level reference: a sibling first, then a
  // resource of the defining module — the kernel's order.
  const siblingIndex = siblings.index.get(target.name);
  const referents: { referent: ResourceManifest; scope: AliasResolver }[] =
    siblingIndex !== undefined
      ? [
          {
            referent: (list as ResourceManifest[])[siblingIndex]!,
            scope: definingScope,
          },
        ]
      : target.indexes.length > 0 || siblings.names.includes(target.name) || siblings.dynamic
        ? []
        : bodyReachIn(door, target.name, subject.module).map((referent) => ({
            referent,
            scope: moduleAliasScope(referent.metadata, door.aliases, door.aliasesByModule),
          }));
  return mapJudgement(
    joinJudgements(referents.map(({ referent, scope }) => referentKindErrors(referent, value.source, kinds, door.defs as DefinitionRegistry, scope, slots, definingScope))),
    (verdicts) => [...unknown, ...verdicts.flatMap(mismatch)],
  );
}

/** What a reference site of a body entry reads: the entry's identity, the
 *  body's entries read by name, the names its target may have meant by
 *  presence, and the kind of what a bare `!ref` names. */
function bodyReferenceReads(instance: RelationInstance, region: RelationRegion, scope: RelationReaderScope): RelationReads {
  const subject = bodySubjectAt(region.identity, region.holder, instance.anchor)!;
  const value = region.valueAt(instance.anchor);
  if (typeof value === "string") return bodySubjectReads({ places: [] }, subject, scope, false);
  const inner = instance.anchor.slice(subject.prefix.length);
  return bodySubjectReads(
    {
      places: [],
      scopes: true,
      targets: [{ at: inner, hop: "resolved", reads: READS_KIND, transitive: false }],
      ...(instance.present ? { present: instance.present } : {}),
    },
    subject,
    scope,
    true,
  );
}

/** Each step's `invoke: !ref` of a body entry naming a sibling or the
 *  defining module's resource, with the names its target may have meant. */
function bodyStepInvokeAnchors(subject: BodySubject, scope: RelationReaderScope) {
  const out: { keys: (string | number)[]; present: readonly string[] }[] = [];
  const definition = definitionInScope(scope.defs, subject.entry.kind, { module: subject.module }, scope.aliases, scope.aliasesByModule) as
    | ResourceDefinition
    | undefined;
  const kindSchema = definition ? (scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
  if (!kindSchema) return out;
  for (const steps of stepBodiesOf(subject.entry as Record<string, unknown>, kindSchema)) {
    forEachStep(steps, kindSchema, (step, stepPath) => {
      const value = step[steps.invokeField];
      if (stepInvokeShapeProblem(value)) {
        out.push({ keys: [...parseKeys(stepPath), steps.invokeField], present: [] });
        return;
      }
      if (!isRefSentinel(value)) return;
      const target = refSentinelTarget(value);
      if (!target || (target.alias && target.alias !== "Self")) return;
      out.push({ keys: [...parseKeys(stepPath), steps.invokeField], present: bodyReachCandidates(target.name, subject, scope) });
    });
  }
  return out;
}

/** A step's `invoke: !ref` of a body entry: resolved against the siblings and
 *  the defining module's resources — its target is reached at dispatch,
 *  outside the reference reach. */
function bodyStepInvokeChecks(instance: RelationInstance, { identity, value, door }: RelationRuleInput): RelationFinding[] {
  const subject = bodySubjectAt(identity, door.subject(), instance.anchor);
  if (!subject) return [];
  const shape = stepInvokeShapeProblem(value);
  if (shape) {
    const at = pathText(instance.anchor);
    return [bodyFinding(identity, door.rootModules, "INVALID_REFERENCE", `the step invoke at '${pathText(instance.anchor.slice(subject.prefix.length))}' on ${subject.label} ${shape}`, at)];
  }
  if (!isRefSentinel(value)) return [];
  const target = refSentinelTarget(value);
  if (!target || (target.alias && target.alias !== "Self")) return [];
  const siblings = bodySiblingsOf(door.place(["resources"]), subject.module);
  if (siblings.dynamic) return [];
  const inner = instance.anchor.slice(subject.prefix.length);
  const field = String(inner[inner.length - 1]);
  return bodyUnknownReference(
    door,
    identity,
    subject,
    siblings,
    instance.present ?? [],
    target.name,
    `'${pathText(inner.slice(0, -1))}.${field}: !ref ${value.source}' on ${subject.label}`,
    pathText(instance.anchor),
  );
}

/** Each position of a body entry an expression at or above a reference slot
 *  holds. */
function bodyComputedSlots(entry: ResourceManifest, scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">) {
  return computedRefSlots(scope.defs.referencePositions(entry, scope.aliases, scope.aliasesByModule));
}

/** `REF_SLOT_COMPUTED` at a body entry: every position is expanded at the
 *  template's `init()`, but a bare `self.<path>` or loop-binding forward,
 *  which hands on what the consumer wrote. */
function bodyComputedSlotChecks(instance: RelationInstance, { identity, door }: RelationRuleInput): RelationFinding[] {
  const subject = bodySubjectAt(identity, door.subject(), instance.anchor);
  if (!subject) return [];
  const inner = pathText(instance.anchor.slice(subject.prefix.length));
  const prefix = pathText(subject.prefix);
  const bindingsAt = bodyFactsOf.get(door.subject())?.bindingsAt;
  return bodyComputedSlots(subject.entry, door)
    .filter((slot) => slot.path === inner)
    .filter((slot) => !(slot.tag === "cel" && isBindingForward(slot.source, bindingsAt?.(joinConcretePath(prefix, slot.path)) ?? [])))
    .map((slot) =>
      bodyFinding(
        identity,
        door.rootModules,
        "REF_SLOT_COMPUTED",
        refSlotComputedReason(slot, { at: `on ${subject.label}`, forwardable: true }),
        joinConcretePath(prefix, slot.path),
      ),
    );
}

/** A body subject's rule findings, judged through its door and placed in the
 *  definition. */
function bodyRuleChecks(
  instance: RelationInstance,
  { identity, door }: RelationRuleInput,
  rule: (subject: BodySubject, inner: readonly (string | number)[], door: RelationDoor, named: (m: ResourceManifest) => string | undefined) => Judgement<RelationFinding[]>,
): Judgement<RelationFinding[]> {
  const subject = bodySubjectAt(identity, door.subject(), instance.anchor);
  if (!subject) return [];
  const siblings = bodySiblingsOf(door.place(["resources"]), subject.module);
  const inner = instance.anchor.slice(subject.prefix.length);
  return mapJudgement(rule(subject, inner, bodySubjectDoor(door, subject, siblings), bodySubjectNames(subject, siblings)), (found) =>
    found.flatMap((each) => bodySubjectFinding(each, subject, identity, siblings, door.rootModules) ?? []),
  );
}

/** The resource rules of a body entry's kind: anchored at its `kind`. */
function bodyResourceRuleAnchors(subject: BodySubject, scope: RelationReaderScope) {
  return ruleSetOf(identityOf(subject.entry), scope) ? [{ keys: ["kind"] }] : [];
}

/** What a body entry's resource rules read, as a body subject's reads. */
function bodyResourceRuleReads(instance: RelationInstance, region: RelationRegion, scope: RelationReaderScope): RelationReads {
  const subject = bodySubjectAt(region.identity, region.holder, instance.anchor)!;
  return bodySubjectReads(resourceRuleReadsOf(identityOf(subject.entry), scope), subject, scope, true);
}

/** The places a body entry references a declaration at, where a referrer rule
 *  may judge it. */
function bodyReferrerRuleAnchors(subject: BodySubject, scope: RelationReaderScope) {
  const identity = identityOf(subject.entry);
  if (referrerRuleCandidates(identity.kind, scope).length === 0 || scope.declared(identity).status !== "ok") return [];
  return referencePlacesOf(subject.entry, scope.defs, { aliases: scope.aliases, aliasesByModule: scope.aliasesByModule })
    .filter((place) => slotMayHoldJudged(place.kinds, scope))
    .map((place) => ({ keys: parseKeys(place.path) }));
}

/** What a body entry's referrer rules read, as a body subject's reads. */
function bodyReferrerRuleReads(instance: RelationInstance, region: RelationRegion, scope: RelationReaderScope): RelationReads {
  const subject = bodySubjectAt(region.identity, region.holder, instance.anchor)!;
  return bodySubjectReads(referrerRuleReads(instance.anchor.slice(subject.prefix.length), subject.entry.kind, scope), subject, scope, true);
}

/** The conditions a kind document's rules write, each where it is written and
 *  with the code its refusal is reported under. */
/** Each rule's condition, `groupBy` and `!interpolate` message, with the CEL sources each evaluates. */
function ruleConditionsOf(document: unknown): { anchor: (string | number)[]; sources: string[]; code: string }[] {
  const schema = (document as { schema?: unknown } | null)?.schema;
  const out: { anchor: (string | number)[]; sources: string[]; code: string }[] = [];
  for (const [annotation, raw, code] of [
    [RESOURCE_RULES_ANNOTATION, readRawResourceRules(schema), "RESOURCE_RULE_INVALID"],
    [REFERRER_RULES_ANNOTATION, readRawReferrerRules(schema), "REFERRER_RULE_INVALID"],
  ] as const) {
    if (!Array.isArray(raw)) continue;
    raw.forEach((entry, index) => {
      if (!entry || typeof entry !== "object") return;
      for (const field of ["condition", "groupBy", "message"] as const) {
        const sources = ruleExpressionSources(field, (entry as Record<string, unknown>)[field]);
        if (sources.length > 0) out.push({ anchor: ["schema", annotation, index, field], sources, code });
      }
    });
  }
  return out;
}

/** The CEL a rule's field evaluates: the expression itself, or the message's holes. */
function ruleExpressionSources(field: string | number | undefined, value: unknown): string[] {
  if (field === "message") return ruleMessageHoles(readRuleMessage(value)).map((hole) => hole.expr);
  const source = celSourceOf(value);
  return source ? [source] : [];
}

const RULE_DOCUMENTS: ReadonlySet<string> = new Set(["Telo.Definition", "Telo.Abstract"]);

/** The resolver of kinds the wiring rule reads: a kind in the registry as
 *  written, else through the alias scope of the declaration naming it. */
function wiringDefResolver(scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">): DefResolver {
  return (kind, from) => {
    const aliases = moduleAliasScope(from?.metadata, scope.aliases, scope.aliasesByModule);
    return scope.defs.resolve(kind) ?? scope.defs.resolve(aliases.resolveKind(kind) ?? kind);
  };
}

/** The reference slots of the declaration `identity` names the wiring rule judges. */
function wiringSitesOf(identity: DeclarationIdentity, holder: unknown, scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules">) {
  if (!isEntryIdentity(identity, scope.rootModules) || typeof identity.metadata.name !== "string") return [];
  if (identity.kind === "Telo.Definition" || identity.kind === "Telo.Abstract") return [];
  const definition = wiringDefResolver(scope)(identity.kind, identityManifest(identity) as unknown as ResourceDefinition);
  const schema = definition ? (scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
  return schema ? wiringSites(schema, holder) : [];
}

/** The slot of the child application a declaration of an annotated kind runs:
 *  the field naming its source and the keys its `needs:` map is written at. */
function applicationNeedSlotOf(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules">,
): { field: string; keys: readonly string[] } | undefined {
  if (!isEntryIdentity(identity, scope.rootModules) || typeof identity.metadata.name !== "string") return undefined;
  const manifest = identityManifest(identity);
  if (isModuleKind(identity.kind) || identity.kind === "Telo.Import" || isKindDocument(manifest) || isForwardedDeclaration(manifest) || isInjectedDeclaration(manifest)) {
    return undefined;
  }
  const definition = namedDeclarationDefinition(identity, scope);
  const schema = definition ? (scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
  const slot = schema ? readApplicationSourceSlot(schema) : undefined;
  return slot?.feeds.needs ? { field: slot.field, keys: slot.feeds.needs } : undefined;
}

/** What the fill-cycle reader asks of its scope: a declaration's kind and the
 *  schema it declares. */
function fillCycleScope(scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">) {
  return {
    shapes: scope.defs.shapeLookup,
    definitionOf: (m: ResourceManifest) =>
      definitionInScope(scope.defs, m.kind, m.metadata, scope.aliases, scope.aliasesByModule) as ResourceDefinition | undefined,
    schemaOf: (definition: ResourceDefinition | undefined) => scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined,
  };
}

/** Whether the fill-cycle reader judges the declaration `identity` names. */
function fillCyclesJudged(identity: DeclarationIdentity, scope: Pick<RelationReaderScope, "rootModules">): boolean {
  return isEntryIdentity(identity, scope.rootModules) && typeof identity.kind === "string" && !isKindDocument(identityManifest(identity));
}

/**
 * One relation reader per relational group: each instance is found by the
 * census and keyed by its anchor and reads.
 */
const RELATION_READERS: RelationReaderTable = guardedReaders({
  // Phase 3 at each reference slot: the value a reference, an inline
  // declaration or a value the slot takes, of a kind the slot accepts, naming
  // a resource that exists.
  references: {
    // What a pattern-level alternative is validated against is the union
    // member as written, references beneath it included.
    carves: false,
    instances: (region, scope) =>
      TEMPLATE_DOCUMENTS.has(region.identity.kind)
        ? bodyInstances(region, (subject) => bodyReferenceAnchors(subject, scope))
        : referencesJudged(region.identity)
          ? uniqueAnchors(referenceWalkOf(region.holder as ResourceManifest, scope).sites.map((site) => site.keys), region)
          : [],
    reads: (instance, region, scope) =>
      bodySubjectAt(region.identity, region.holder, instance.anchor)
        ? bodyReferenceReads(instance, region, scope)
        : referenceSiteReads(instance.anchor, region, scope),
    judge: (instance, input) => {
      if (bodySubjectAt(input.identity, input.door.subject(), instance.anchor)) {
        return mapJudgement(bodyReferenceChecks(instance, input), (found) =>
          found.map((each) => ({ ...each, diagnostic: stampedIn("references", each.diagnostic) })),
        );
      }
      const { door } = input;
      const subject = door.subject();
      const path = pathText(instance.anchor);
      const walk = referenceWalkOf(subject, door);
      const site = walk.siteAt(path);
      if (!site) return [];
      reportConditionedPass("references");
      const computed = readOnce(door.readings, subject, "computedReferences", () =>
        computedReferencePaths(subject, walk.definition, door.defs, door.aliases, door.aliasesByModule),
      ).has(path);
      return mapJudgement(referenceSiteDiagnostics(subject, site, computed, referenceSiteScopeOf(door)), (found) =>
        found.map((diagnostic) => ({ diagnostic: stampedIn("references", diagnostic), judgedAt: path })),
      );
    },
  },
  // Phase 3 at each step's dispatch slot, where the reference reach stops:
  // the value a reference to an instance, or an inline declaration, of a kind
  // a step can invoke.
  stepInvokes: {
    instances: (region, scope) =>
      TEMPLATE_DOCUMENTS.has(region.identity.kind)
        ? bodyInstances(region, (subject) => bodyStepInvokeAnchors(subject, scope))
        : referencesJudged(region.identity) && typeof region.identity.metadata.name === "string"
          ? uniqueAnchors(stepInvokePlaces(region.holder as Record<string, any>, scope.defs, scope.aliases), region)
          : [],
    reads: (instance, region, scope) => {
      const subject = bodySubjectAt(region.identity, region.holder, instance.anchor);
      if (subject) return bodySubjectReads({ places: [], ...(instance.present ? { present: instance.present } : {}) }, subject, scope, true);
      const value = region.valueAt(instance.anchor);
      const reference = isRefSentinel(value) || (!!value && typeof value === "object" && isResolvedReference(value as Record<string, unknown>));
      return reference
        ? { places: [], scopes: true, targets: [{ at: instance.anchor, hop: "resolved", reads: READS_KIND, transitive: false }] }
        : { places: [] };
    },
    judge: (instance, input) => {
      if (bodySubjectAt(input.identity, input.door.subject(), instance.anchor)) {
        return bodyStepInvokeChecks(instance, input).map((each) => ({ ...each, diagnostic: stampedIn("references", each.diagnostic) }));
      }
      const { value, door } = input;
      const path = pathText(instance.anchor);
      return stepInvokeFindings(door.subject(), value, path, door).map((diagnostic) => ({
        diagnostic: stampedIn("references", diagnostic),
        judgedAt: path,
      }));
    },
  },
  // A name a declaration created outside a scope reads where it is written
  // inside the scope's region: the reference, reading the scopes created
  // around it, which declare the name again.
  scopedNameReach: {
    instances: (region, scope) => {
      const holder = region.holder as ResourceManifest;
      if (!scopedNameReachJudged(holder, scope.rootModules)) return [];
      const reach = outOfReachNames(holder);
      if (reach.size === 0) return [];
      return uniqueAnchors(
        scopedNameReachSites(holder, reach, scope.defs, scope.aliases, scope.aliasesByModule).map((site) => site.keys),
        region,
      );
    },
    reads: () => ({ places: [], scopes: true }),
    judge: (instance, { value, door }) => {
      const name = scopedNameReachName(value);
      if (name === undefined) return [];
      const path = pathText(instance.anchor);
      const found = scopedNameReachFinding(
        door.subject(),
        name,
        path,
        (shadowed, within) => door.requests.names.scopeMember(shadowed, within) !== undefined,
        door.defs,
        door.aliases,
        door.aliasesByModule,
      );
      return found ? [{ diagnostic: stampedIn("scopedNameReach", found), judgedAt: path }] : [];
    },
  },
  // A reference to a named shape, judged by whether some declaration answers
  // its name in its writer's scope.
  namedShapeReferences: {
    instances: (region, scope) =>
      uniqueAnchors(
        shapeSitesOf(region.holder as ResourceManifest, scope).sites.map((site) => site.keys),
        region,
      ),
    reads: (instance, region, scope) => {
      const site = shapeSitesOf(region.holder as ResourceManifest, scope).at(pathText(instance.anchor));
      // A written canonical id is answered by the graph's names alone.
      if (site?.form === "writtenId") return { places: [] };
      return { places: [], scopes: true, ...(site ? { shapes: [site.name] } : {}) };
    },
    judge: (instance, { value, door }) => {
      const subject = door.subject();
      const site = shapeSitesOf(subject, door).at(pathText(instance.anchor));
      if (!site) return [];
      const found = namedShapeReferenceFinding(subject, site, value, {
        defs: door.defs,
        aliases: door.aliases,
        aliasesByModule: door.aliasesByModule,
        resolve: (name, module, within) => door.requests.names.resolve(name, module, within),
        inModule: (name, module) => door.requests.names.inModule(name, module) ?? door.libraries?.declaration(module, name),
      });
      return found ? [{ diagnostic: stampedIn("namedShapeReferences", found), judgedAt: pathText(instance.anchor) }] : [];
    },
  },
  // A scope entry written as a reference rather than declared inline, or
  // declared with a kind that is not text.
  scopeEntries: {
    instances: (region, scope) => {
      if (!referencesJudged(region.identity)) return [];
      const walk = referenceWalkOf(region.holder as ResourceManifest, scope);
      return uniqueAnchors([...walk.scopeEntries, ...walk.scopeKindEntries].map((entry) => entry.keys), region);
    },
    reads: () => ({ places: [] }),
    judge: (instance, { identity, value }) => {
      reportConditionedPass("references");
      const path = pathText(instance.anchor);
      const found = writesNonTextKind(value)
        ? scopeEntryKindDiagnostics(identityManifest(identity), [{ path, kind: value.kind }])
        : scopeEntryDiagnostics(identityManifest(identity), [
            { path, refName: isRefSentinel(value) ? value.source : String((value as { name?: unknown } | undefined)?.name) },
          ]);
      return found.map((diagnostic) => ({ diagnostic: stampedIn("references", diagnostic), judgedAt: path }));
    },
  },
  // What a kind's `x-telo-schema-from` expressions refuse whatever a resource
  // writes: at its `kind`, once per declaration.
  schemaFromKinds: {
    instances: (region, scope) => {
      if (!referencesJudged(region.identity) || !region.holds(["kind"])) return [];
      const manifest = identityManifest(region.identity);
      const declared = scope.defs.declaredReachOf(manifest, scope.aliases, scope.aliasesByModule);
      return declared?.stops.some((stop) => !stop.viaAnchor && stop.schemaFrom.some(({ schemaFrom }) => schemaFromIsKindDecidable(schemaFrom)))
        ? [{ anchor: ["kind"] }]
        : [];
    },
    reads: () => ({ places: [] }),
    judge: (_instance, { identity, door }) => {
      reportConditionedPass("references");
      const manifest = identityManifest(identity);
      return schemaFromDeclaredFailures(manifest, door.defs, door.aliases, door.aliasesByModule, schemaFromDoorContext(door, manifest)).map(
        (failure) => ({ diagnostic: stampedIn("references", schemaFromFailureDiagnostic(manifest, failure)), judgedAt: failure.path }),
      );
    },
  },
  // An `x-telo-schema-from` slot's value against the schema its anchor names:
  // the slot, reading its sibling anchor and the place its pointer names in
  // what the anchor references.
  schemaFrom: {
    // The value is validated as written, nested slots included.
    carves: false,
    instances: (region, scope) =>
      referencesJudged(region.identity)
        ? uniqueAnchors(referenceWalkOf(region.holder as ResourceManifest, scope).schemaFrom.map((site) => site.keys), region)
        : [],
    reads: (instance, region, scope) => {
      const site = referenceWalkOf(region.holder as ResourceManifest, scope).schemaFromAt(pathText(instance.anchor));
      const expression = site?.entry.schemaFrom ?? "";
      const absolute = expression.startsWith("/");
      const body = absolute ? expression.slice(1) : expression;
      const slash = body.indexOf("/");
      const anchorName = body.slice(0, slash);
      // A kind path names no sibling; a relative anchor is a sibling of the slot
      // in the object holding it.
      if (!site || slash === -1 || (!absolute && anchorName.includes("."))) return { places: [] };
      if (!absolute && (instance.anchor.length === 0 || typeof instance.anchor[instance.anchor.length - 1] === "number")) return { places: [] };
      const at = absolute ? [anchorName] : [...instance.anchor.slice(0, -1), anchorName];
      return {
        places: [at],
        scopes: true,
        // What the pointer reads in what the anchor references.
        targets: [{ at, hop: "resolved", reads: pointerReads([`/${body}`]), transitive: false }],
      };
    },
    judge: (instance, { door }) => {
      const subject = door.subject();
      const path = pathText(instance.anchor);
      const site = referenceWalkOf(subject, door).schemaFromAt(path);
      if (!site) return [];
      reportConditionedPass("references");
      return mapJudgement(schemaFromSiteDiagnostics(subject, site, door.defs, schemaFromDoorContext(door, subject)), (found) =>
        [...found.failures.map((failure) => schemaFromFailureDiagnostic(subject, failure)), ...found.diagnostics].map((diagnostic) => ({
          diagnostic: stampedIn("references", diagnostic),
          judgedAt: path,
        })),
      );
    },
  },
  // An inline declaration extraction leaves in place at a reference slot: its
  // kind, whether it can be instantiated, and its config, recursively.
  nested: {
    instances: (region, scope) => {
      const declared = scope.declared(region.identity);
      const schema = declared.status === "ok" ? scope.defs.effectiveSchemaOf(declared.definition) : undefined;
      if (!schema) return [];
      return nestedInlineAnchors(region.holder, schema as Record<string, any>)
        .filter(({ keys }) => region.holds(keys))
        .map(({ keys }) => ({ anchor: keys }));
    },
    // By name it reads only the named shapes the inline declaration names.
    reads: (instance) => ({ places: [], targets: [identityTarget(instance.anchor)] }),
    judge: (instance, input) => nestedInlineChecks(instance, input),
  },
  // A contract slot typed from a referenced declaration that does not
  // resolve: at the contract the instance writes, and — for a kind's contract
  // derived from the declaration — at the declaration, which it reads whole.
  contracts: {
    instances: (region, scope) => {
      const { identity } = region;
      if (typeof identity.kind !== "string" || isModuleKind(identity.kind) || isKindDocumentOrImport({ kind: identity.kind }) || !isEntryIdentity(identity, scope.rootModules)) {
        return [];
      }
      if (!contractDefinitionOf(identity, scope)) return [];
      const out: RelationInstance[] = [];
      for (const direction of CONTRACT_DIRECTIONS) {
        const own = region.valueAt([direction]);
        if (region.holds([direction]) && own !== undefined && own !== null) out.push({ anchor: [direction] });
      }
      if (region.at.length === 0 && CONTRACT_DIRECTIONS.some((d) => kindContractDerives(identity, d, scope))) out.push({ anchor: [] });
      return out;
    },
    reads: (instance, region, scope) => contractInstanceReads(instance, region, scope),
    judge: (instance, input) => contractProjectionChecks(instance, input),
  },
  // A module call written where a field's plain text is evaluated with no
  // module function bound: the text.
  unboundCalls: {
    instances: (region, scope) => {
      const definition = namedDeclarationDefinition(region.identity, scope);
      if (!definition) return [];
      const schema = authorSchemaOf(definition, scope);
      return uniqueAnchors(
        unboundCallSources(region.holder, schema).map((source) => parseKeys(source.path)),
        region,
      );
    },
    reads: () => ({ places: [] }),
    judge: (instance, { identity, value, door }) => {
      const definition = namedDeclarationDefinition(identity, door);
      if (!definition || typeof value !== "string") return [];
      const path = pathText(instance.anchor);
      const reason = unboundCallReason(authorSchemaOf(definition, door), path);
      if (reason === undefined) return [];
      return unboundSourceDiagnostics(
        identityManifest(identity),
        identity.metadata.source as string | undefined,
        [{ path, source: value, reason }],
        door.moduleNames(identity),
        { isOwned: (manifest) => isOwnedByEntry(manifest, door.rootModules) },
      ).map((diagnostic) => ({ diagnostic, judgedAt: path }));
    },
  },
  // What a reference slot's target returns against what the slot reads, and
  // against the input member of the sibling target an `outputTo` feeds: the
  // slot, reading its target (and the sibling's).
  referenceOutputs: {
    instances: (region, scope) => {
      if (!namedDeclarationDefinition(region.identity, scope)) return [];
      const { sites } = holderSites(region.holder as ResourceManifest, scope);
      const out: RelationInstance[] = [];
      const seen = new Set<string>();
      for (const site of sites) {
        if (!site.refs.some((ref) => ref.slot.outputType || ref.slot.outputTo)) continue;
        if (seen.has(site.path) || !region.holds(site.keys)) continue;
        seen.add(site.path);
        const outputTo = site.refs.find((ref) => ref.slot.outputTo)?.slot.outputTo;
        out.push({ anchor: site.keys, ...(outputTo ? { related: [outputToTargetKeys(site.keys, outputTo.slot)] } : {}) });
      }
      return out;
    },
    reads: (instance, region, scope) => {
      const target = dispatchTarget(region.valueAt(instance.anchor), instance.anchor, "outputType", scope);
      const sibling = instance.related?.[0];
      return {
        places: instance.related ?? [],
        scopes: true,
        ...(target ? { targets: [target] } : {}),
        ...(sibling
          ? {
              dependent: (place) => {
                const fed = dispatchTarget(place(sibling), sibling, "inputType", scope);
                return { places: [], ...(fed ? { targets: [fed] } : {}) };
              },
            }
          : {}),
      };
    },
    judge: (instance, { identity, value, door }) => {
      const holder = anchorHolder(identity, instance.anchor, value);
      const path = pathText(instance.anchor);
      const site = holderSites(holder, door).at(path);
      if (!site) return [];
      const resolve = (reference: Record<string, any>, at?: string) =>
        door.resolveTarget(reference, at === undefined ? instance.anchor : parseKeys(at));
      return withConditions((conditions) => {
        const finding = (code: string) => (issue: { path: string; message: string }) =>
          relationFindingAt(identity, code, `at '${issue.path}', ${issue.message}`, issue.path, false, issue.path);
        const outputs = mapJudgement(
          referenceOutputIssuesAt(holder, site, door.requests, door.defs, door.aliases, doorScopes(door), conditions, resolve),
          (issues) => issues.map(finding("REFERENCE_OUTPUT_MISMATCH")),
        );
        const sibling = instance.related?.[0];
        if (!sibling) return outputs;
        const fed = mapJudgement(
          outputToIssuesAt(holder, site, door.place(sibling), pathText(sibling), door.requests, door.defs, door.aliases, doorScopes(door), conditions, resolve),
          (issues) => issues.map(finding("CONTRACT_INPUTS_MISMATCH")),
        );
        return mapJudgement(joinJudgements([outputs, fed]), (parts) => parts.flat());
      });
    },
  },
  // What a reference slot's holder passes its target itself — its `inputType`
  // members and the member a sibling's `outputTo` fills — against the members
  // the target's input contract declares: the slot, reading its target.
  slotHolderMembers: {
    instances: (region, scope) => {
      if (!namedDeclarationDefinition(region.identity, scope)) return [];
      const { sites } = holderSites(region.holder as ResourceManifest, scope);
      return uniqueAnchors(
        sites.filter((site) => slotHolderInputs(site) !== undefined).map((site) => site.keys),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const target = dispatchTarget(region.valueAt(instance.anchor), instance.anchor, "inputType", scope);
      return {
        places: memberReaderPlaces(regionSiteAt(region, instance.anchor, scope), instance.anchor),
        scopes: true,
        ...(target ? { targets: [target] } : {}),
      };
    },
    judge: (instance, { identity, value, door }) => {
      const holder = holderWithFeeders(identity, instance.anchor, value, door, memberReaderPlaces);
      const path = pathText(instance.anchor);
      const site = holderSites(holder, door).at(path);
      if (!site) return [];
      const resolve = (reference: Record<string, any>, at?: string) =>
        door.resolveTarget(reference, at === undefined ? instance.anchor : parseKeys(at));
      return withConditions((conditions) =>
        mapJudgement(
          undeclaredHolderMemberIssuesAt(holder, site, door.requests, door.defs, door.aliases, doorScopes(door), conditions, resolve),
          (issues) => issues.map((issue) => relationFindingAt(identity, HOLDER_MEMBER_UNDECLARED, issue.message, issue.path)),
        ),
      );
    },
  },
  // What each reference slot's target is wired to — a run site's contract
  // refusing `{}`, inputs the slot's kind cannot supply, a live rest member:
  // the slot, reading its target's input contract.
  slotWiring: {
    instances: (region, scope) => {
      const resolveDef = wiringDefResolver(scope);
      return uniqueAnchors(
        wiringSitesOf(region.identity, region.holder, scope)
          .filter((site) => wiringSiteJudged(site, resolveDef))
          .map((site) => site.keys),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const value = region.valueAt(instance.anchor);
      const items = Array.isArray(value) ? value.map((item, index) => ({ item, at: [...instance.anchor, index] })) : [{ item: value, at: instance.anchor }];
      const targets = items.flatMap(({ item, at }) => dispatchTarget(item, at, "inputType", scope) ?? []);
      return {
        places: feederPlaces(regionSiteAt(region, instance.anchor, scope), instance.anchor),
        scopes: true,
        ...(targets.length > 0 ? { targets } : {}),
      };
    },
    judge: (instance, { identity, value, door }) => {
      const holder = holderWithFeeders(identity, instance.anchor, value, door);
      const path = pathText(instance.anchor);
      const site = wiringSitesOf(identity, holder, door).find((each) => each.path === path);
      if (!site) return [];
      return withConditions((conditions) => {
        const contractScope = analyzerContractScope(door.defs, door.aliases, doorScopes(door), door.requests, conditions);
        return asking((ask) =>
          mapJudgement(
            refSlotWiringFindings(
              identityManifest(identity),
              site,
              {
                resolveDef: wiringDefResolver(door),
                targetOf: (reference, at) => door.resolveTarget(reference as Record<string, any>, parseKeys(at)) as ResourceManifest | undefined,
                contractOf: (target, definition) =>
                  definition ? resolveContract("inputType", target as Record<string, any> | undefined, definition, contractScope)?.schema : undefined,
              },
              ask,
            ),
            (found) => found.map((diagnostic) => ({ diagnostic: stampedIn("contractWiring", diagnostic), judgedAt: path })),
          ),
        );
      });
    },
  },
  // A whole `!ref` a resource running a child application supplies as one of
  // its needs: the entry of the `needs:` map, reading the application source it
  // runs and the declaration the reference names.
  applicationNeeds: {
    instances: (region, scope) => {
      const slot = applicationNeedSlotOf(region.identity, scope);
      const written = slot ? valueAtKeys(region.holder as Record<string, any>, slot.keys) : undefined;
      if (!slot || !written || typeof written !== "object" || Array.isArray(written)) return [];
      return uniqueAnchors(
        Object.entries(written)
          .filter(([, value]) => isResolvedReference(value as Record<string, unknown>) || isRefSentinel(value))
          .map(([key]) => [...slot.keys, key]),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const slot = applicationNeedSlotOf(region.identity, scope);
      return {
        places: slot ? [[slot.field]] : [],
        scopes: true,
        targets: [{ at: instance.anchor, hop: "resolved", reads: READS_WHOLE, transitive: false }],
      };
    },
    judge: (instance, { identity, value, door }) => {
      const slot = applicationNeedSlotOf(identity, door);
      const source = slot ? door.place([slot.field]) : undefined;
      const file = door.declaringFile(door.subject());
      if (!slot || !isResolvedReference(value as Record<string, unknown>) || typeof source !== "string" || typeof file !== "string") return [];
      const key = String(instance.anchor[instance.anchor.length - 1]);
      const need = door.childApplication(file, source)?.needs.find((each) => each.name === key);
      if (!need) return [];
      const reference = value as { kind: string; name: string; alias?: string };
      const module = identity.metadata.module as string | undefined;
      const path = pathText(instance.anchor);
      const external = reference.alias !== undefined && reference.alias !== "Self";
      const scopes = { aliasesByModule: door.aliasesByModule, rootModules: door.rootModules as Set<string> };
      return applicationNeedRefFindings({
        resource: identityManifest(identity),
        module,
        source,
        need,
        key,
        path,
        reference,
        target: external ? undefined : (door.resolveTarget(reference as Record<string, any>, instance.anchor) as ResourceManifest | undefined),
        scope: {
          resolveKind: (declaring, kind) => declaringModuleScope(declaring, door.aliases, scopes).resolveKind(kind),
          needType: (kind) => needTypeOf(door.defs.resolve(kind)),
        },
      }).map((found) => ({
        diagnostic: stampedIn("applicationNeeds", {
          severity: DiagnosticSeverity.Error,
          code: found.code,
          source: SOURCE,
          message: found.message,
          // A scope member is reported at its own token, which the placement moves to its holder.
          data: { resource: { kind: identity.kind, name: identity.metadata.name as string }, filePath: scopeMemberOf(door.subject()) ? identity.metadata.source : file, path: found.path },
        }),
        judgedAt: found.path,
      }));
    },
  },
  // Entries of a list that fill a binding's members and read each other's
  // through it in a cycle: the list, reading the entries and what they reach.
  fillCycles: {
    instances: (region, scope) =>
      fillCyclesJudged(region.identity, scope)
        ? uniqueAnchors(fillCycleLists(region.holder as ResourceManifest, fillCycleScope(scope)).map((path) => parseKeys(path)), region)
        : [],
    reads: (instance) => ({
      places: [],
      scopes: true,
      targets: [{ at: instance.anchor, hop: "named", reads: READS_WHOLE, transitive: true }],
    }),
    judge: (instance, { identity, door }) => {
      const owner = door.subject();
      const referenceEdges = (m: ResourceManifest) => {
        const edges: { path: string; to: ResourceManifest }[] = [];
        for (const site of holderSites(m, door).sites) {
          const items: [unknown, string][] = Array.isArray(site.data)
            ? site.data.map((item, index) => [item, `${site.path}[${index}]`])
            : [[site.data, site.path]];
          for (const [item, path] of items) {
            const to = isResolvedReference(item as Record<string, unknown>)
              ? (door.resolveFrom(m as Record<string, any>, item as Record<string, any>, path) as ResourceManifest | undefined)
              : undefined;
            if (to && !isKindDocument(to)) edges.push({ path, to });
          }
        }
        return edges;
      };
      const host: FillCycleHost = { ...fillCycleScope(door), edgesFrom: referenceEdges };
      return contextFillCycles(owner, host, pathText(instance.anchor)).map((found) => {
        const path = found.path;
        const meta = found.manifest.metadata as { source?: string; name?: string } | undefined;
        return {
          diagnostic: stampedIn("fillCycles", {
            severity: DiagnosticSeverity.Error,
            code: "CONTEXT_FILL_CYCLE",
            source: SOURCE,
            message: `${messageLead(found.manifest, meta?.name)}${found.message}`,
            data: { resource: { kind: found.manifest.kind, name: meta?.name as string }, filePath: meta?.source, path },
          }),
          judgedAt: path,
        };
      });
    },
  },
  // The arguments a reference slot's `inputs:` pointer names against its
  // target's input contract: the slot, reading the argument map and the target.
  slotInputs: {
    instances: (region, scope) => {
      if (!namedDeclarationDefinition(region.identity, scope)) return [];
      const out: RelationInstance[] = [];
      const seen = new Set<string>();
      for (const site of holderSites(region.holder as ResourceManifest, scope).sites) {
        const inputsPath = slotInputsPath(site);
        if (inputsPath === undefined || !region.holds(site.keys) || seen.has(site.path)) continue;
        seen.add(site.path);
        const completedWhen = slotCompletedWhenPath(site);
        out.push({
          anchor: site.keys,
          related: [parseKeys(inputsPath), ...(completedWhen !== undefined ? [parseKeys(completedWhen)] : [])],
        });
      }
      return out;
    },
    reads: (instance, region, scope) => {
      const target = dispatchTarget(region.valueAt(instance.anchor), instance.anchor, "inputType", scope);
      return {
        places: [...(instance.related ?? []), ...feederPlaces(regionSiteAt(region, instance.anchor, scope), instance.anchor)],
        scopes: true,
        ...(target ? { targets: [target, ...knownValuesTarget(target, scope)] } : {}),
      };
    },
    judge: (instance, { identity, value, door }) => {
      const inputsKeys = instance.related?.[0];
      if (!inputsKeys || !value || typeof value !== "object" || Array.isArray(value)) return [];
      const values = door.place(inputsKeys);
      const manifest = identityManifest(identity);
      return withConditions((conditions) => {
        const ctx = doorCallContext(door, instance.anchor, conditions);
        let site: CallSite | undefined;
        const holder = holderWithFeeders(identity, instance.anchor, value, door);
        const path = pathText(instance.anchor);
        const reached = holderSites(holder, door).at(path);
        if (values === undefined) {
          // No map is written: judged as the default its property declares.
          site = reached && omittedSlotCallSite(reached, manifest as Record<string, any>, ctx);
        } else if (values && typeof values === "object" && !Array.isArray(values)) {
          site = { ...callSiteAt("slot", pathText(inputsKeys), values as Record<string, any>, value as Record<string, any>, manifest as Record<string, any>, ctx), reference: path };
          const holderInputs = reached && slotHolderInputs(reached);
          if (holderInputs) site = { ...site, holder: holderInputs };
        }
        if (!site) return [];
        const restInputs = reached && slotRestInputs(reached);
        if (restInputs) site = { ...site, restInputs };
        // A target that obtains what the map leaves unbound, where the slot's
        // `completedWhen` sibling holds a literal `true`.
        const completedKeys = instance.related?.[1];
        if (completedKeys && door.place(completedKeys) === true) site = { ...site, completed: true };
        return mapJudgement(
          checkCallSite(site, manifest as Record<string, any>, door.requests, door.defs, door.aliases, doorScopes(door), conditions),
          (issues) => issues.map((issue) => callInputFinding(manifest, issue)),
        );
      });
    },
  },
  // A step's arguments against its target's input contract, and a live value a
  // re-attempt would lose: the step, reading its target, the results of the
  // steps its arguments forward and the declaration's own input contract.
  stepInputs: {
    instances: (region, scope) => {
      const definition = namedDeclarationDefinition(region.identity, scope);
      const effective = scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
      if (!effective) return [];
      return uniqueAnchors(
        stepItemsOf(region.holder as Record<string, any>, effective).map((item) => parseKeys(item.path)),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const item = stepItemAt(region.identity, instance.anchor, region.valueAt(instance.anchor), scope);
      const forwarded = forwardedReads(item);
      const target = item && dispatchTarget(item.value[item.invokeField], [...instance.anchor, item.invokeField], "inputType", scope, true);
      return {
        places: forwarded.inputs ? ownInputContractPlaces(region.identity, scope) : [],
        scopes: true,
        ...(target ? { targets: [target, ...knownValuesTarget(target, scope)] } : {}),
        ...(forwarded.steps.length > 0 ? { steps: forwarded.steps } : {}),
      };
    },
    judge: (instance, { identity, value, door }) => {
      const item = stepItemAt(identity, instance.anchor, value, door);
      if (!item) return [];
      const manifest = identityManifest(identity);
      return withConditions((conditions) => {
        const site = stepCallSiteOf(item, manifest as Record<string, any>, doorCallContext(door, instance.anchor, conditions));
        if (!site) return [];
        const forwarded = forwardedReads(item);
        let holder: Record<string, any> = manifest as Record<string, any>;
        if (forwarded.inputs) {
          for (const keys of ownInputContractPlaces(identity, door)) {
            const read = door.place(keys);
            if (keys.length === 0) holder = read as Record<string, any>;
            else if (read !== undefined) holder = { ...holder, [keys[0] as string]: read };
          }
        }
        const stepContext = forwarded.steps.length > 0 ? door.steps() : undefined;
        return mapJudgement(
          checkCallSite(site, holder, door.requests, door.defs, door.aliases, doorScopes(door), conditions, stepContext),
          (issues) => issues.map((issue) => callInputFinding(manifest, issue)),
        );
      });
    },
  },
  // The names a bindings field declares, and a kind pointing the annotation at
  // several fields: the field, reading whether the declaration has a step
  // body; the kind, for the field the annotation is ambiguous about.
  bindings: {
    instances: (region, scope) => {
      const definition = namedDeclarationDefinition(region.identity, scope);
      const sites =
        definition &&
        findBindingSites(scope.defs.effectiveSchemaOf(definition) as Record<string, any>, scope.defs.shapeLookup);
      if (!sites) return [];
      const out: RelationInstance[] = [];
      if (sites.fields.length > 1 && region.holds(["kind"])) out.push({ anchor: ["kind"] });
      if (region.holds([sites.field]) && region.valueAt([sites.field]) !== undefined) out.push({ anchor: [sites.field] });
      return out;
    },
    reads: (instance, region, scope) => ({
      places: instance.anchor[0] === "kind" ? [] : stepBodyPlaces(region.identity, scope),
    }),
    judge: (instance, input) => bindingChecks(instance, input),
  },
  // An accessor field a plain chain or a literal.
  accessors: {
    instances: (region, scope) => {
      const sites = slotRuleSites(region.identity, scope);
      if (!sites) return [];
      return uniqueAnchors(
        accessorFields(region.holder as Record<string, unknown>, sites).map((field) => field.keys),
        region,
      );
    },
    reads: () => ({ places: [] }),
    judge: (instance, { identity, value, door }) => {
      const sites = slotRuleSites(identity, door);
      const path = pathText(instance.anchor);
      const site = sites && accessorFieldAt(sites, path);
      if (!site) return [];
      // A chain rooted at a name the field does not bind is left to the
      // expression's own verdict.
      return accessorProblems({ site, path, keys: [...instance.anchor], value, roots: accessorRootsAt(sites, path) })
        .filter((problem) => problem.unboundRoot === undefined)
        .map((problem) => {
          const found = relationFindingAt(identity, "ACCESSOR_NOT_PLAIN_CHAIN", problem.message, problem.path);
          if (!problem.fix) return found;
          const data = { ...(found.diagnostic.data as DiagnosticData), fix: problem.fix };
          return { ...found, diagnostic: { ...found.diagnostic, data } };
        });
    },
  },
  // A value naming a browser export one the declaring module's entries hold:
  // the object holding the annotated fields and the entry they name, reading
  // the module's `exports.browser`.
  browserExports: {
    instances: (region, scope) => {
      const kindSchema = slotKindSchema(region.identity, scope);
      if (!kindSchema) return [];
      return uniqueAnchors(
        browserExportSites(kindSchema, region.holder).map((site) => exportHolderKeys(parseKeys(site.path))),
        region,
      );
    },
    reads: () => ({ places: [] }),
    judge: (instance, { identity, value, door }) => {
      const kindSchema = slotKindSchema(identity, door);
      if (!kindSchema) return [];
      const holder = pathText(instance.anchor);
      const sites = browserExportSites(kindSchema, anchorHolder(identity, instance.anchor, value)).filter(
        (site) => pathText(exportHolderKeys(parseKeys(site.path))) === holder,
      );
      return browserExportProblems(sites, browserEntriesIn(door.requests, identityManifest(identity), door.rootModules)).map(
        (problem) => relationFindingAt(identity, problem.code, problem.message, problem.path),
      );
    },
  },
  // AN EXPRESSION IS NEVER EVALUATED AT OR ABOVE A REFERENCE SLOT — the
  // kernel's own expansion refuses it (`ERR_REF_SLOT_COMPUTED`) from this same
  // reader: each position holding one.
  computedRefSlots: {
    instances: (region, scope) => {
      if (TEMPLATE_DOCUMENTS.has(region.identity.kind)) {
        return bodyInstances(region, (subject) => bodyComputedSlots(subject.entry, scope).map((slot) => ({ keys: parseKeys(slot.path) })));
      }
      const sites = slotRuleSites(region.identity, scope);
      if (!sites) return [];
      const positions = scope.defs.referencePositions(region.holder as ResourceManifest, scope.aliases, scope.aliasesByModule);
      return uniqueAnchors(
        computedRefSlots(positions, (path) => evaluatedField(sites, path)).map((slot) => parseKeys(slot.path)),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const subject = bodySubjectAt(region.identity, region.holder, instance.anchor);
      return subject ? bodySubjectReads({ places: [] }, subject, scope, false) : { places: [] };
    },
    judge: (instance, input) => {
      if (bodySubjectAt(input.identity, input.door.subject(), instance.anchor)) return bodyComputedSlotChecks(instance, input);
      const { identity, value, door } = input;
      const sites = slotRuleSites(identity, door);
      if (!sites) return [];
      const path = pathText(instance.anchor);
      const positions = door.defs.referencePositions(anchorHolder(identity, instance.anchor, value), door.aliases, door.aliasesByModule);
      return computedRefSlots(positions, (at) => evaluatedField(sites, at))
        .filter((slot) => slot.path === path)
        .map((slot) => relationFindingAt(identity, "REF_SLOT_COMPUTED", refSlotComputedReason(slot), slot.path, false, slot.path));
    },
  },
  // An accessor chain naming a string of a format its field does not take, at
  // a declaration of the entry's own modules and every template-body entry it
  // declares: the chain's declared source against the field's formats.
  accessorFormats: {
    instances: (region, scope) =>
      uniqueAnchors(
        accessorChainFieldsOf(region.holder as Record<string, unknown>, region.identity, scope).map((field) => field.keys),
        region,
      ),
    // The way to the field selects the union branch declaring it.
    reads: () => ({ places: [], facts: true, enclosing: true }),
    judge: (instance, input) => asking((ask) => accessorFormatChecks(instance, input, ask.shape)),
  },
  // Each value an expression produces against the slot it flows into: the
  // expression, judged once for every slot it flows into and reported by the
  // phase whose slot finds it — its declaration's own fields, a template's
  // top-level `inputs:`, or a call's argument map.
  slotFitOwn: slotFitReader("own"),
  slotFitTemplate: slotFitReader("template"),
  slotFitCalls: slotFitReader("calls"),
  // A kind document's or a named shape's annotations, as declared — in the
  // entry's own modules.
  annotations: {
    instances: (region) => [
      ...fieldInstances(region, ANNOTATED_DOCUMENTS, ["schema"]),
      ...fieldInstances(region, CONTRACT_DOCUMENTS, ["inputType"]),
    ],
    // By name it reads only the named shapes the schema names.
    reads: (instance) => ({ places: [], targets: [identityTarget(instance.anchor)] }),
    judge: (instance, { identity, value, door }) => {
      if (!isEntryIdentity(identity, door.rootModules)) return [];
      const reach = kindPointerReach(identity, door);
      if (instance.anchor[0] === "inputType") {
        // An input contract's annotations other than the known values and the
        // idempotent inputs are read by nothing here; both are held to the kind
        // declaring the contract, or taking the shape it names.
        const inline = inlineContractSchema(value);
        if (!inline) {
          const named = namedContractId(value, identity, door);
          if (named === undefined) return [];
          return asking((ask) =>
            idempotentContractProblems({ $ref: named }, instance.anchor, ask.shape, reach).map((problem) =>
              relationFindingAt(identity, "SCHEMA_VIOLATION", problem.message, problem.path),
            ),
          );
        }
        return asking((ask) =>
          [
            ...knownValuesAnnotationProblems(inline.schema, inline.at, ask.shape, reach),
            ...idempotentInputProblems(inline.schema, inline.at),
            ...idempotentContractProblems(inline.schema, inline.at, ask.shape, reach),
          ].map((problem) => relationFindingAt(identity, "SCHEMA_VIOLATION", problem.message, problem.path)),
        );
      }
      return asking((ask) =>
        annotationDeclarationProblems(
          value,
          ["schema"],
          ask.shape,
          (name) => environmentRefusal(name, moduleAliasScope(identity.metadata, door.aliases, door.aliasesByModule), door.defs),
          (schema) => ask.compare({ kind: "value", value: null, schema, shapes: "none" }).verdict !== "uncompiled",
          identity.kind !== "Telo.JsonSchema",
          reach,
        ).map((problem) => relationFindingAt(identity, problem.code, problem.message, problem.path, problem.warning)),
      );
    },
  },
  // A kind's resource rules over a declaration: anchored at its `kind` (the
  // rules judge the declaration, which they read by place), reading the
  // places its rules reach and, by name, what each `resolve:` pointer reaches.
  resourceRules: {
    // A body subject's reads hold the siblings its rules reach, each an
    // instance of this group in turn.
    carves: false,
    instances: (region, scope) => {
      if (TEMPLATE_DOCUMENTS.has(region.identity.kind)) return bodyInstances(region, (subject) => bodyResourceRuleAnchors(subject, scope));
      const groups = ruleSetOf(region.identity, scope);
      if (!groups) return [];
      return region.holds(RULE_ANCHOR) ? [{ anchor: RULE_ANCHOR }] : [];
    },
    reads: (instance, region, scope) =>
      bodySubjectAt(region.identity, region.holder, instance.anchor)
        ? bodyResourceRuleReads(instance, region, scope)
        : resourceRuleReadsOf(region.identity, scope),
    judge: (instance, input) =>
      bodySubjectAt(input.identity, input.door.subject(), instance.anchor)
        ? bodyRuleChecks(instance, input, (subject, _inner, door, named) =>
            asking((ask) => resourceRuleFindings(identityOf(subject.entry), door, ask, named)),
          )
        : asking((ask) => resourceRuleFindings(input.identity, input.door, ask)),
  },
  // A kind's referrer rules over each declaration referencing one of its
  // resources: at each place it references another declaration, reading what
  // the rules its kind may be judged by read in it and, by name, in what the
  // reference names.
  referrerRules: {
    // The other places a referrer references a declaration at are what its
    // rules read: a peer, a resolved slot.
    carves: false,
    instances: (region, scope) => {
      const { identity } = region;
      if (TEMPLATE_DOCUMENTS.has(identity.kind)) return bodyInstances(region, (subject) => bodyReferrerRuleAnchors(subject, scope));
      if (typeof identity.kind !== "string" || isKindDocumentOrImport({ kind: identity.kind })) return [];
      if (referrerRuleCandidates(identity.kind, scope).length === 0 || scope.declared(identity).status !== "ok") return [];
      const places = referencePlacesOf(region.holder as ResourceManifest, scope.defs, {
        aliases: scope.aliases,
        aliasesByModule: scope.aliasesByModule,
      });
      return uniqueAnchors(
        places.filter((place) => slotMayHoldJudged(place.kinds, scope)).map((place) => parseKeys(place.path)),
        region,
      );
    },
    reads: (instance, region, scope) =>
      bodySubjectAt(region.identity, region.holder, instance.anchor)
        ? bodyReferrerRuleReads(instance, region, scope)
        : referrerRuleReads(instance.anchor, region.identity.kind, scope),
    judge: (instance, input) =>
      bodySubjectAt(input.identity, input.door.subject(), instance.anchor)
        ? bodyRuleChecks(instance, input, (_subject, inner, door, named) =>
            asking((ask) => referrerRuleFindings(inner, input.value, door, ask, named)),
          )
        : asking((ask) => referrerRuleFindings(instance.anchor, input.value, input.door, ask)),
  },
  // The module functions a kind's rule condition calls, of the entry's own
  // modules: the condition, reading by name each callee and the callables its
  // body calls onward.
  ruleCalls: {
    instances: (region, scope) => {
      if (!RULE_DOCUMENTS.has(region.identity.kind) || !isEntryIdentity(region.identity, scope.rootModules)) return [];
      const names = scope.moduleNames(region.identity);
      return uniqueAnchors(
        ruleConditionsOf(region.holder)
          .filter(({ sources }) => sources.some((source) => conditionModuleCalls(source, names).length > 0))
          .map(({ anchor }) => anchor),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const names = scope.moduleNames(region.identity);
      const sources = ruleExpressionSources(instance.anchor.at(-1), region.valueAt(instance.anchor));
      return { places: [], calls: sources.flatMap((source) => conditionModuleCalls(source, names)) };
    },
    judge: (instance, { identity, value, door }) => {
      const code = ruleConditionsOf(door.subject()).find((rule) => pathText(rule.anchor) === pathText(instance.anchor))?.code;
      if (!code) return [];
      const path = pathText(instance.anchor);
      const subject = door.subject();
      const names = door.moduleNames(identity);
      const flagsOf = (qualified: string) => door.callables.ofCall(subject, qualified);
      const message = instance.anchor.at(-1) === "message" ? readRuleMessage(value) : undefined;
      const source = message ? undefined : celSourceOf(value);
      if (!message && !source) return [];
      const refusals = message
        ? messageCallRefusals(message, names, flagsOf)
        : (instance.anchor.at(-1) === "groupBy" ? groupByCallRefusals : conditionCallRefusals)(source!, names, flagsOf);
      return refusals.map(
        (message) => ({
          diagnostic: stampedIn("ruleAbsence", {
            severity: DiagnosticSeverity.Error,
            code,
            source: SOURCE,
            message,
            data: { resource: { kind: identity.kind, name: identity.metadata.name as string }, filePath: identity.metadata.source as string | undefined, path },
          }),
          judgedAt: path,
        }),
      );
    },
  },
  // A template definition's entry points against the contracts they meet.
  templateTargets: {
    // What a slot hands on unchanged is judged for the entry's own modules: a
    // dependency's is its own check's, so a published kind keeps loading.
    instances: (region, scope) =>
      fieldInstances(region, TEMPLATE_DOCUMENTS, isEntryIdentity(region.identity, scope.rootModules) ? ["inputs", "result", "invoke", "provide"] : ["inputs", "result"]),
    // `inputs:` reads the dispatched entry's input contract, found through
    // its dispatch slots; `result:` the named shapes its output contract names;
    // a dispatch slot the kind's contracts and the dispatched entry's own.
    reads: (instance, region, scope) => {
      const entry = instance.anchor[0] as TemplateEntryPoint;
      const places = TEMPLATE_TARGET_READS[entry]!;
      if (entry === "inputs") return { places, dependent: templateDispatchRead(region.identity, scope) };
      if (entry === "result") return { places, targets: [identityTarget(["outputType"])] };
      const directions: ContractDirection[] = entry === "invoke" ? ["outputType", "inputType"] : ["outputType"];
      return {
        places,
        targets: directions.map((direction) => identityTarget([direction])),
        dependent: templateDispatchRead(region.identity, scope, directions, { slot: entry, value: region.valueAt([entry]) }),
      };
    },
    judge: (instance, input) => {
      const entry = instance.anchor[0] as TemplateEntryPoint;
      return entry === "inputs" || entry === "result" ? templateTargetChecks(entry, input) : templateHandOverChecks(entry, input);
    },
  },
  // A template body's splice against the mapping it emits into: each
  // representative entry a `...` splice emits, held to every value a key of
  // the mapping takes, read off its entry's kind.
  templateSplices: {
    instances: (region) => {
      if (!TEMPLATE_DOCUMENTS.has(region.identity.kind)) return [];
      const entries = (region.holder as { resources?: unknown }).resources;
      if (!Array.isArray(entries)) return [];
      return uniqueAnchors(
        entries.flatMap((entry, index) => representativeKeysIn(entry).map((keys) => ["resources", index, ...keys])),
        region,
      );
    },
    reads: (instance) => ({ places: [["resources", instance.anchor[1]!, "kind"]] }),
    judge: (instance, input) => templateSpliceChecks(instance, input),
  },
  // What each body entry of a template definition is held to by its kind —
  // its schema and its accessor fields — read off the entry and its kind. A
  // dependency's definition is judged for the template-definitions cover alone.
  templateEntries: {
    // An entry is validated as written, an inline declaration drawn out of it
    // (an instance of this group beneath it) included.
    carves: false,
    instances: (region) => {
      if (!TEMPLATE_DOCUMENTS.has(region.identity.kind)) return [];
      const entries = (region.holder as { resources?: unknown }).resources;
      if (!Array.isArray(entries)) return [];
      return uniqueAnchors(
        entries.flatMap((entry, index) =>
          entry && typeof entry === "object" && !Array.isArray(entry) && typeof (entry as { kind?: unknown }).kind === "string"
            ? [["resources", index]]
            : [],
        ),
        region,
      );
    },
    reads: () => ({ places: [] }),
    judge: (instance, input) => templateEntryFindings(instance, input),
  },
  // What a template definition of the entry's own modules declares for each
  // value its body forwards with a bare `self.<path>`, against the entry field
  // receiving it: each forward, reading the definition's schema and the
  // entry's kind.
  templateForwards: {
    instances: (region, scope) => {
      if (!TEMPLATE_DOCUMENTS.has(region.identity.kind) || !isEntryIdentity(region.identity, scope.rootModules)) return [];
      if (isForwardedDeclaration(region.holder)) return [];
      const entries = (region.holder as { resources?: unknown }).resources;
      if (!Array.isArray(entries)) return [];
      return uniqueAnchors(
        entries.flatMap((entry, index) =>
          entry && typeof entry === "object" && !Array.isArray(entry) && typeof (entry as { kind?: unknown }).kind === "string"
            ? templateForwardsOf(entry).map((forward) => ["resources", index, ...forward.at])
            : [],
        ),
        region,
      );
    },
    reads: (instance) => ({ places: templateForwardReads(instance.anchor[1] as number) }),
    judge: (instance, input) => templateForwardChecks(instance, input),
  },
});

/** The groups judged per instance, at relation sites. */
const RELATION_GROUPS = Object.keys(RELATION_READERS) as RelationalGroup[];
const UNCARVED_GROUPS: ReadonlySet<string> = new Set(RELATION_GROUPS.filter((group) => RELATION_READERS[group].carves === false));

function readerOf(group: string): RelationReader {
  const reader = RELATION_READERS[group as RelationalGroup];
  if (!reader) throw new Error(`internal: no relation reader for '${group}'.`);
  return reader;
}

/** A normalized region as a reader reads it. */
function relationRegionOf(manifest: ResourceManifest, at: readonly (string | number)[]): RelationRegion {
  const holds = (keys: readonly (string | number)[]) => isAtOrAbove(at, projectedBodyKeys(manifest, keys));
  return {
    identity: identityOf(manifest),
    at,
    holds,
    valueAt: (keys) => (holds(keys) ? valueAtKeys(manifest, keys) : undefined),
    holder: manifest,
  };
}

/** What the expression at `path` of `m` was typed as, in `facts`. */
function relationFactsIn(facts: CelFactMaps, m: ResourceManifest, path: string): RelationFacts | undefined {
  const type = facts.typeByPath.get(m)?.get(path);
  const checkedType = facts.checkedTypeByPath.get(m)?.get(path);
  const literal = facts.literalByPath.get(m)?.get(path);
  const produced = facts.sourceSchemaByPath.get(m)?.get(path);
  const origins = facts.originsByPath.get(m)?.get(path);
  const variants = facts.variantFacts.get(m)?.get(path);
  const source = facts.sourceByPath.get(m)?.get(path);
  if ([type, literal, produced, origins, variants, source].every((v) => v === undefined)) return undefined;
  return {
    ...(source !== undefined ? { source } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(checkedType !== undefined ? { checkedType } : {}),
    ...(literal !== undefined ? { literal } : {}),
    ...(produced !== undefined ? { produced } : {}),
    ...(origins !== undefined ? { origins } : {}),
    ...(variants !== undefined ? { variants } : {}),
  };
}

/** Every instance of `reader` in a normalization's manifests at or beneath
 *  the projected keys `at` of its declaration: each with the manifest holding
 *  it, where that manifest stands, and its anchor in the declaration. */
function instancesIn(
  reader: RelationReader,
  manifests: readonly ResourceManifest[],
  at: readonly (string | number)[],
  scope: RelationReaderScope,
) {
  const out: {
    readonly manifest: ResourceManifest;
    readonly position: readonly (string | number)[];
    readonly region: RelationRegion;
    readonly instance: RelationInstance;
    readonly anchor: readonly (string | number)[];
  }[] = [];
  withKeyOpen(() => {
    for (const [manifest, position] of positionsOf(manifests)) {
      const local = isAtOrAbove(position, at) ? at.slice(position.length) : isAtOrAbove(at, position) ? [] : undefined;
      if (!local) continue;
      const region = relationRegionOf(manifest, local);
      for (const instance of reader.instances(region, scope)) {
        out.push({ manifest, position, region, instance, anchor: [...position, ...projectedBodyKeys(manifest, instance.anchor)] });
      }
    }
  });
  return out;
}

/** What placement is asked for the `i`th own finding, of `m`: where it was
 *  judged, and where it says it is. One naming no resource, a declaration
 *  written without a name, is `m`'s all the same. */
function ownFindingProbes(m: ResourceManifest, { diagnostic, judgedAt }: OwnFinding, i: number): AnalysisDiagnostic[] {
  const data = diagnostic.data as Record<string, unknown> & { path?: string };
  const resource = { kind: m.kind, name: m.metadata?.name };
  return [judgedAt, data.path ?? ""].map((path) => ({ ...diagnostic, code: `${PLACEMENT_PROBE}:${i}`, data: { resource, ...data, path } as DiagnosticData }));
}

/** Where the place at `keys` of a lifted template definition normalized with
 *  its body as `variant` decides it (`normalized`) is written: an entry inline
 *  normalization drew out of another followed back to it. */
function writtenBodyKeys(normalized: ResourceManifest, variant: DefinitionProjection, keys: readonly (string | number)[]): (string | number)[] {
  return parseKeys(variant.expansion.relocate(pathText(projectedBodyKeys(normalized, keys))));
}

const indexedEntries = new WeakMap<readonly unknown[], ReadonlyMap<string, number>>();
/** The index of the first entry of each name among a normalized body's. */
function entryIndexes(entries: readonly unknown[]): ReadonlyMap<string, number> {
  let known = indexedEntries.get(entries);
  if (!known) {
    const out = new Map<string, number>();
    entries.forEach((entry, i) => {
      const name = (entry as { metadata?: { name?: unknown } } | null)?.metadata?.name;
      if (typeof name === "string" && !out.has(name)) out.set(name, i);
    });
    indexedEntries.set(entries, (known = out));
  }
  return known;
}

/** Where the place at `keys` of a normalized template document stands in the
 *  document as projected: an entry inline normalization drew out of another
 *  followed back to its place in that entry, as {@link positionsOf} places a
 *  declaration drawn out of a top-level one, and one of a `base:` mapping at its
 *  place in it — the mapping whole for its own kind and metadata, which it does
 *  not write. Any other place is its own. */
function projectedBodyKeys(holder: unknown, keys: readonly (string | number)[]): readonly (string | number)[] {
  const document = holder as { kind?: unknown; resources?: unknown } | null;
  if (!document || typeof document.kind !== "string" || !TEMPLATE_DOCUMENTS.has(document.kind)) return keys;
  const entries = document.resources;
  let at = keys;
  for (let depth = 0; Array.isArray(entries) && at[0] === "resources" && typeof at[1] === "number" && depth < entries.length; depth++) {
    const inMapping = mappingPlaceOf(entries[at[1]]);
    if (inMapping !== undefined) {
      if (inMapping === MAPPING_ROOT && (at[2] === "kind" || at[2] === "metadata")) return [MAPPING_ROOT];
      return [...parseKeys(inMapping), ...at.slice(2)];
    }
    const origin = (
      entries[at[1]] as
        | { metadata?: { xTeloOrigin?: { parentName?: unknown; keysFromParent?: readonly (string | number)[]; pathFromParent?: unknown } } }
        | undefined
    )?.metadata?.xTeloOrigin;
    const fromParent = origin?.keysFromParent ?? (typeof origin?.pathFromParent === "string" ? parseKeys(origin.pathFromParent) : undefined);
    if (typeof origin?.parentName !== "string" || !fromParent) break;
    const parent = entryIndexes(entries).get(origin.parentName);
    if (parent === undefined) break;
    at = ["resources", parent, ...fromParent, ...at.slice(2)];
  }
  return at;
}

/** Where the place at `keys` of the manifest holding `found` stands in its
 *  declaration as projected, whichever part of it was normalized with it. */
function writtenPlaceIn(found: ReturnType<typeof instancesIn>[number], keys: readonly (string | number)[]): readonly (string | number)[] {
  return [...found.position, ...projectedBodyKeys(found.manifest, keys)];
}

/** Every instance of `group` a lifted template definition's body — or the
 *  `base:` mapping of a definition holding inline declarations — holds at
 *  `witness`, by where its anchor is written: found in the definition
 *  normalized whole, its body as the witness decides it. */
function liftedBodyInstances(setup: KeySetup, group: string, declaration: ConditionedDeclaration, witness: World): LiftedInstances {
  const part = setup.parts.regionsAt(declaration, [[]], witness);
  let byGroup = liftedInstances.get(part);
  if (!byGroup) liftedInstances.set(part, (byGroup = new Map()));
  const key = `${group}\0${worldText(witness)}`;
  let known = byGroup.get(key);
  if (!known) byGroup.set(key, (known = readLiftedInstances(setup, group, declaration, witness, part)));
  return known;
}

interface LiftedInstances {
  readonly part: RegionPart;
  /** Where each instance's anchor is written, in the reader's order. */
  readonly anchors: readonly (readonly (string | number)[])[];
  /** The first instance written at each place, by its text. */
  readonly byAnchor: ReadonlyMap<string, ReturnType<typeof instancesIn>[number]>;
}

/** The instances of each group a lifted body's normalization holds, by it, at
 *  each world it is read at. */
const liftedInstances = new WeakMap<RegionPart, Map<string, LiftedInstances>>();

function readLiftedInstances(setup: KeySetup, group: string, declaration: ConditionedDeclaration, witness: World, part: RegionPart): LiftedInstances {
  const variant = setup.parts.lifted(declaration.manifest) ? setup.parts.bodyOf(declaration.manifest, witness) : undefined;
  const definition = part.manifests[0]!;
  // What a body subject reads beside its region: the body as written and the
  // loops its places stand in.
  if (variant && setup.templates && !bodyFactsOf.has(definition)) {
    const written = writtenBodyEntryNames(setup.templates.readingOf(declaration.manifest), setup);
    bodyFactsOf.set(definition, {
      written,
      bindingsAt: (path) => Object.keys(loopBindingsAtPath(variant, definition as { resources?: unknown }, path) ?? {}),
    });
  }
  const found = withCensusShapes(setup, () =>
    reachAt(setup, witness, () =>
      instancesIn(readerOf(group), part.manifests, [], keyReaderScope(setup)).filter(
        (each) =>
          each.manifest === definition &&
          (TEMPLATE_BODY_FIELDS.includes(String(each.anchor[0])) || inMappingBody(setup, declaration, each.anchor)),
      ),
    ),
  );
  const anchors = found.map((each) => (variant ? writtenBodyKeys(definition, variant, each.anchor) : each.anchor));
  const byAnchor = new Map<string, (typeof found)[number]>();
  found.forEach((each, i) => {
    const text = pathText(anchors[i]!);
    if (!byAnchor.has(text)) byAnchor.set(text, each);
  });
  return { part, anchors, byAnchor };
}

/** Whether a relation anchor at `keys` of `declaration` is in the body of a
 *  template definition the analysis does not read: one nothing reaches. */
function inUnreadBody(setup: KeySetup, declaration: ConditionedDeclaration, keys: readonly (string | number)[]): boolean {
  return (
    TEMPLATE_DOCUMENTS.has(declaration.manifest.kind) &&
    !setup.reached.has(declaration.manifest) &&
    TEMPLATE_BODY_FIELDS.includes(String(keys[0]))
  );
}

/** Whether a relation anchor at `keys` of `declaration` is in a lifted
 *  template body, or in a mapping read as one: found and judged in the
 *  definition whole. */
function inLiftedBody(setup: KeySetup, declaration: ConditionedDeclaration, keys: readonly (string | number)[]): boolean {
  if (TEMPLATE_BODY_FIELDS.includes(String(keys[0]))) return setup.parts.lifted(declaration.manifest);
  return inMappingBody(setup, declaration, keys);
}

/** Whether `keys` of `declaration` lies in the `base:` mapping of a definition
 *  holding inline declarations, which normalization reads as a body. */
function inMappingBody({ defs, aliases, aliasesByModule }: KeySetup, { manifest }: ConditionedDeclaration, keys: readonly (string | number)[]): boolean {
  if (keys[0] !== MAPPING_ROOT || manifest.kind !== "Telo.Definition") return false;
  return holdsMappingResources(withDrawnMapping(manifest as unknown as ResourceDefinition, { defs, aliases, aliasesByModule }));
}

/** The instance of `group` a lifted template body holds at `written` at
 *  `witness`, with the whole it is found in — an internal error where the
 *  reader no longer reports it there. */
function liftedBodyInstance(setup: KeySetup, group: string, declaration: ConditionedDeclaration, written: readonly (string | number)[], witness: World, site: string) {
  const { part, byAnchor } = liftedBodyInstances(setup, group, declaration, witness);
  const found = byAnchor.get(pathText(written));
  if (!found) throw new Error(`internal: the ${group} reader lost the anchor of ${site} at '${pathText(written)}'.`);
  return { part, found };
}

/** The instance of `group` anchored at a region's root — an internal error
 *  where the reader no longer reports it there (a lost anchor). */
/** Whether a comparison's leaf leaves its holder's verdict as it is: it
 *  meets no boundary, phrases nothing over a carve and defers no pair. */
function quietLeaf(leaf: BoundaryLeaf): boolean {
  return leaf.kind === "value"
    ? leaf.boundaries.length === 0 && leaf.textReads.length === 0
    : leaf.judgement.unions.length === 0 && deferredPairsOf(leaf.judgement).length === 0;
}

/** What the expressions of the manifests a relation door holds were typed
 *  as, once per holding: every instance judged in them reads the same. */
const heldFactMaps = new WeakMap<object, CelFactMaps>();
/** Where each manifest a relation door holds stands, once per holding. */
const heldPositions = new WeakMap<object, ReturnType<typeof positionsOf>>();

function instanceAtRoot(group: string, part: RegionPart, site: string, scope: RelationReaderScope) {
  const found = instancesIn(readerOf(group), part.manifests, part.at, scope).find(
    (each) => pathText(each.anchor) === pathText(part.at),
  );
  if (!found) throw new Error(`internal: the ${group} reader lost the anchor of ${site} at '${pathText(part.at)}'.`);
  return found;
}

/** The instances a group's reader finds in each part held whole, by anchor. */
const wholeInstances = new WeakMap<DeclarationPart, Map<string, Map<string, ReturnType<typeof instancesIn>[number]>>>();

/** The instance of `group` anchored at `unionKeys` of `declaration`, found in it
 *  whole — an internal error where the reader no longer reports it there. */
function instanceInWhole(
  setup: KeySetup,
  group: string,
  declaration: ConditionedDeclaration,
  unionKeys: readonly (string | number)[],
  witness: World,
  site: string,
): ReturnType<typeof instancesIn>[number] {
  const part = setup.parts.partAt(declaration, witness);
  let byGroup = wholeInstances.get(part);
  if (!byGroup) wholeInstances.set(part, (byGroup = new Map()));
  let byAnchor = byGroup.get(group);
  if (!byAnchor) {
    byGroup.set(group, (byAnchor = new Map()));
    const found = withCensusShapes(setup, () => reachAt(setup, witness, () => instancesIn(readerOf(group), part.manifests, [], keyReaderScope(setup))));
    for (const each of found) byAnchor.set(pathText(each.anchor), each);
  }
  const at = placeByUnionKeys(setup.union, declaration, unionKeys, witness);
  const found = at.present ? byAnchor.get(pathText(at.at)) : undefined;
  if (!found) throw new Error(`internal: the ${group} reader lost the anchor of ${site} at '${pathText(unionKeys)}'.`);
  return { ...found, region: relationRegionOf(found.manifest, found.instance.anchor) };
}

function identityOf(manifest: ResourceManifest): DeclarationIdentity {
  return {
    identityOnly: true,
    kind: manifest.kind,
    metadata: (manifest.metadata ?? {}) as Record<string, unknown>,
  };
}

/** What reads a derived shape off a declaration a key's environment holds —
 *  one a template body places, which no run registered. */
function keyDerivedShapes(setup: KeySetup): (requests: DeclarationRequests) => (declaration: Record<string, any>) => Record<string, any> | undefined {
  const scope = {
    defs: setup.defs,
    aliases: setup.aliases,
    aliasesByModule: setup.aliasesByModule,
    rootModules: new Set(setup.rootModules),
    ...(setup.libraries ? { libraries: setup.libraries } : {}),
  };
  return (requests) => derivedShapeReader(scope, requests);
}

/** `body` with every reference reach decided at `witness`: a slot a varying
 *  named shape declares — a cut point of the declaration — held where its
 *  condition holds there, read through the shape's classes alone. */
function reachAt<T>(setup: KeySetup, witness: World, body: () => T): T {
  if (!setup.varying) return withKeyOpen(body);
  const { space } = setup.union;
  const holds = (condition: Condition) => condition === TRUE || space.holds(condition, witness.assignment);
  return withKeyOpen(() => setup.defs.withDecidedReach(setup.varying!, holds, body, holds));
}

/** The cut points of `declaration` at `witness`: each reference slot of its
 *  kind's reach — and of every declaration inline normalization draws out of it
 *  there — that only some classes of a varying named shape declare, by its
 *  projected keys, with where it is a slot. A slot of an extracted declaration
 *  holds under the sides of the cut points over it the witness takes. */
function slotCutsAt(setup: KeySetup, declaration: ConditionedDeclaration, witness: World): { keys: (string | number)[]; sides: Condition[] }[] {
  const { varying, union, defs, aliases, aliasesByModule } = setup;
  if (!varying || typeof declaration.manifest.kind !== "string") return [];
  const { space } = union;
  const projected = union.project(declaration.manifest, witness.assignment, witness.forcing);
  if (!projected.present) return [];
  const cutsOf = (manifest: ResourceManifest, at: readonly (string | number)[], enclosing: Condition) =>
    defs.conditionedReferenceSites(manifest, varying, aliases, aliasesByModule).flatMap((site) => {
      const sides = slotSides(site, space);
      return sides.length === 1 ? [] : [{ keys: [...at, ...site.keys], sides: sides.map((side) => space.and(side.condition, enclosing)) }];
    });
  const cuts = cutsOf(projected.value as ResourceManifest, [], TRUE);
  const extracted = [...positionsOf(setup.parts.partAt(declaration, witness).manifests)].filter(([, position]) => position.length > 0);
  for (const [manifest, position] of extracted.sort(([, a], [, b]) => a.length - b.length)) {
    if (typeof manifest.kind !== "string") continue;
    const enclosing = cuts.reduce(
      (held, cut) => (isAtOrAbove(cut.keys, position) ? space.and(held, cut.sides.find((side) => space.holds(side, witness.assignment)) ?? FALSE) : held),
      TRUE,
    );
    cuts.push(...cutsOf(manifest, position, enclosing));
  }
  return cuts;
}

/** `body` with every named shape some configuration varies registered with
 *  each option of its choices kept: where a relation reader FINDS sites, which
 *  exist wherever any configuration's shape puts them. */
function withCensusShapes<T>(setup: KeySetup, body: () => T): T {
  if (setup.variantShapes.length === 0) return body();
  // The same registrations at every opening: one layer, kept between them.
  return setup.defs.withKeptShapeLayer(
    setup,
    (id) => !setup.namedShapes.varies(id),
    () => {
      for (const id of setup.variantShapes) {
        const shape = setup.censusShape(id);
        if (shape) setup.defs.registerNamedTypeSchema(id, shape);
      }
    },
    body,
  );
}

/** What a supplied reference names over the configurations, and what a call of
 *  each declaration may raise, wherever within `held`. */
function conditionedThrowers(
  graph: ConditionedCallGraph,
  names: ConditionedNameIndex,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  throws: ThrowsReading,
  { value, importer, module, within }: SuppliedReference,
  held: Condition,
): SuppliedThrower[] {
  const target = refSentinelTarget(value);
  if (!target) return [];
  const imported = target.alias !== undefined && target.alias !== "Self";
  const from = imported ? moduleAliasScope({ module }, aliases, aliasesByModule).moduleForAlias(target.alias!) : undefined;
  if (imported && from === undefined) return [];
  const outcomes = imported
    ? names.inModule("exported", target.name, from, importPathThrough(importer, target.alias!))
    : names.locate("localNodes", target.name, module, within);
  return outcomes.flatMap((outcome) => {
    const condition = graph.space.and(held, outcome.condition);
    const { to } = reachedBy(outcome);
    if (condition === FALSE || to === undefined || !graph.node(to)) return [];
    const id = graph.declarationOf(to);
    return [{ manifest: graph.manifestOf(id), codes: throws.codesOf(id, condition) }];
  });
}

/** The named shapes some configuration varies, each read in the module instance
 *  its reader names it in. */
function varyingShapesOf(setup: KeySetup): { varying?: VaryingShapes } {
  const { varying, namedShapes, defs, aliases, aliasesByModule } = setup;
  if (!varying) return {};
  return {
    varying: {
      classes: varying,
      classAt: (id, within, read) => namedShapes.classTold(shapeInstanceOf(id, within, defs, aliases, aliasesByModule), id, read),
      classIn: (id, instance, read) => namedShapes.classTold(instance, id, read),
      several: (id) => namedShapes.severalRead(id),
      holding: (shapes, body) =>
        withShapeLayer(defs, (id) => !setup.namedShapes.varies(id), () => {
          for (const [id, schema] of shapes) defs.registerNamedTypeSchema(id, schema);
          return body();
        }),
    },
  };
}

/** How a key's catch ladder reads the contract of the kind a caller names: a
 *  shape some configuration varies as `read` takes it in the instance the
 *  caller names it through, none where nothing tells the instance. `unsettled`
 *  is told each shape that reads so in some configurations only. */
function contractShapesFor(
  setup: KeySetup,
  read: WorldReader<Condition>,
  unsettled: (id: string) => void,
): ((caller: ResourceManifest) => NamedShapeLookup) | undefined {
  const { varying, namedShapes, defs, aliases, aliasesByModule } = setup;
  if (!varying) return undefined;
  return (caller) => (id) => {
    if (!namedShapes.varies(id)) return defs.shapeLookup(id);
    const instance = shapeInstanceOf(id, caller, defs, aliases, aliasesByModule);
    if (!namedShapes.settledIn(instance, id)) unsettled(id);
    return namedShapes.classTold(instance, id, read)?.schema;
  };
}

/** Reads a condition at `witness`; a named shape's class is read by nothing else. */
function shapeClassesAt(setup: KeySetup, witness: World): WorldReader<Condition> {
  return {
    holds: (held) => setup.union.space.holds(held, witness.assignment),
    taken: () => {
      throw new Error("internal: a named shape's class is read by its condition alone.");
    },
  };
}

const unionLoadedModules = new WeakMap<ConditionedExpansion, Set<string>>();

/** The modules whose import subtree the analysis loaded, read off the union:
 *  an import and a forwarded export are no choice's, so the set holds in
 *  every configuration. */
function loadedModulesOfUnion(union: ConditionedExpansion): Set<string> {
  let known = unionLoadedModules.get(union);
  if (!known) {
    known = loadedModulesOf(union.declarations.filter((d) => d.condition !== FALSE && !d.unreachable).map((d) => d.manifest));
    unionLoadedModules.set(union, known);
  }
  return known;
}

const keyReaderScopes = new WeakMap<KeySetup, RelationReaderScope>();

/** What a key's readers read beside a region: the setup's registries, a
 *  forward view of the union read as analysis-only. */
function keyReaderScope(setup: KeySetup): RelationReaderScope {
  let known = keyReaderScopes.get(setup);
  if (!known) {
    const views = new Set(
      setup.union.views.map((view) => {
        const meta = view.manifest.metadata as { name?: unknown; source?: unknown } | undefined;
        return JSON.stringify([view.manifest.kind, meta?.name, meta?.source]);
      }),
    );
    const declaredScope: DeclaredDefinitionScope = {
      defs: setup.defs,
      aliases: setup.aliases,
      aliasesByModule: setup.aliasesByModule,
      rootModules: new Set(setup.rootModules),
      importersByModule: setup.importersByModule,
      analysisOnly: (m) => views.has(JSON.stringify([m.kind, m.metadata?.name, (m.metadata as { source?: unknown } | undefined)?.source])),
    };
    known = {
      defs: setup.defs,
      aliases: setup.aliases,
      aliasesByModule: setup.aliasesByModule,
      rootModules: setup.rootModules,
      libraries: setup.libraries,
      declared: (identity) =>
        declaredDefinitionOf({ kind: identity.kind, metadata: identity.metadata } as ResourceManifest, declaredScope),
      moduleNames: (identity) => moduleCallNamesOf(setup.moduleCallNames, { kind: identity.kind, metadata: identity.metadata } as ResourceManifest),
      namesIn: bodyReachNames(() => setup.union.declarations.filter((d) => d.condition !== FALSE).map((d) => d.manifest)),
    };
    keyReaderScopes.set(setup, known);
  }
  return known;
}

/**
 * The rules no instance exercised over every configuration: what each rule
 * site's keys carry, where a resource of each referrer rule's kind is
 * declared — at module level, drawn out of a declaration, as a scope member or
 * as a forward view.
 */
function ruleAbsenceOf(setup: KeySetup, solution: CelSiteSolution, universe: Condition, order: FindingOrder, reach: ReturnType<typeof importReach>): RuleAbsence {
  const { union, parts, defs, aliases, aliasesByModule, rootModules } = setup;
  const { space } = union;
  const carriersOf = <T>(key: OwnSolvedKey, type: string): T[] =>
    key.verdict.diagnostics.flatMap((d) => {
      const found = (d.data as { ruleReport?: { type?: string } } | undefined)?.ruleReport;
      return d.code === RESOURCE_RULE_REPORT && found?.type === type ? [found as T] : [];
    });
  const resourceKeys: RuleSiteKey<RuleReport>[] = [];
  const referrerSites: ReferrerRuleSite[] = [];
  for (const site of solution.relationSites.values()) {
    if (site.group !== "resourceRules" && site.group !== "referrerRules") continue;
    const keys = (solution.ownKeys.get(site.id) ?? []).filter((key) => !key.dead);
    if (site.group === "resourceRules") {
      for (const key of keys) {
        resourceKeys.push({ condition: space.and(key.condition, site.condition), carriers: carriersOf<RuleReport>(key, "exercise") });
      }
      continue;
    }
    referrerSites.push({
      id: site.id,
      condition: site.condition,
      keys: keys.map((key) => ({ condition: key.condition, carriers: carriersOf<ReferrerVerdict>(key, "referrer") })),
    });
  }
  const referrerTally = referrerRuleTallyOf(
    union.declarations.map((d) => d.manifest),
    rootModules,
    defs,
  );
  // Where a resource of a kind declaring each tallied referrer rule holds, and
  // — for every referrer rule whose condition does not compile, a dependency's
  // included — where each resource of its kind is declared, in written order.
  const referrerSeen = new Map<string, Condition>();
  const uncompiled = new Map<string, UncompiledReferrerRule>();
  if (referrerRuleTallyOf(union.declarations.map((d) => d.manifest), rootModules, defs, true).size > 0) {
    const scope = keyReaderScope(setup);
    const resolve: DefResolver = importerDefResolver(defs, aliases);
    const talliedOf = new Map<string, readonly string[]>();
    const tallied = (kind: unknown, metadata: unknown): readonly string[] => {
      if (typeof kind !== "string") return [];
      const text = JSON.stringify([kind, (metadata as { module?: unknown } | undefined)?.module ?? null]);
      let known = talliedOf.get(text);
      if (!known) {
        const declared = scope.declared({ identityOnly: true, kind, metadata: (metadata ?? {}) as Record<string, unknown> });
        known =
          declared.status !== "ok"
            ? []
            : declaredReferrerRules(declared.definition, resolve).flatMap(({ declarer, rules }) =>
                rules
                  .map((rule) => `${(declarer.metadata as { module?: string } | undefined)?.module}.${declarer.metadata?.name}#${rule.code}`)
                  .filter((key) => referrerTally.has(key)),
              );
        talliedOf.set(text, known);
      }
      return known;
    };
    const failingOf = new Map<string, readonly UncompiledReferrerRule[]>();
    /** The rules of `kind`'s chain whose condition does not compile. */
    const failing = (kind: unknown, metadata: unknown): readonly UncompiledReferrerRule[] => {
      if (typeof kind !== "string") return [];
      const text = JSON.stringify([kind, (metadata as { module?: unknown } | undefined)?.module ?? null]);
      let known = failingOf.get(text);
      if (!known) {
        const declared = scope.declared({ identityOnly: true, kind, metadata: (metadata ?? {}) as Record<string, unknown> });
        known =
          declared.status !== "ok"
            ? []
            : declaredReferrerRules(declared.definition, resolve).flatMap(({ declarer, rules }) =>
                rules.flatMap((rule) => {
                  const compiled = compileRuleCondition(
                    rule.condition,
                    scope.moduleNames({ identityOnly: true, kind: (declarer as unknown as { kind: string }).kind, metadata: (declarer.metadata ?? {}) as Record<string, unknown> }),
                  );
                  if (!("reason" in compiled)) return [];
                  const module = (declarer.metadata as { module?: string } | undefined)?.module;
                  return [{
                    key: `${module}.${declarer.metadata?.name}#${rule.code}`,
                    declarer: declarer as unknown as ResourceManifest,
                    module,
                    rule,
                    reason: compiled.reason,
                    entries: [],
                  }];
                }),
              );
        failingOf.set(text, known);
      }
      return known;
    };
    const seen = (keys: readonly string[], condition: Condition, manifest: ResourceManifest, kind: unknown, metadata: unknown) => {
      for (const key of keys) referrerSeen.set(key, space.or(referrerSeen.get(key) ?? FALSE, condition));
      for (const failed of failing(kind, metadata)) {
        const found = uncompiled.get(failed.key) ?? { ...failed, entries: [] };
        uncompiled.set(failed.key, found);
        found.entries.push({ manifest, condition });
      }
    };
    for (const declaration of [...union.declarations, ...union.views]) {
      const { manifest } = declaration;
      seen(tallied(manifest.kind, manifest.metadata), declaration.condition, manifest, manifest.kind, manifest.metadata);
      // What extraction draws out of it and its scope members.
      const nested: { record: Record<string, unknown>; holding: Holding }[] = [];
      const visit = (value: unknown, holding: Holding, root: boolean): void => {
        if (holding.condition === FALSE) return;
        if (isAlternatives(value)) {
          for (const option of value.options) if (option.present) visit(option.value, meet(space, holding, holdingOf(option)), root);
          return;
        }
        if (!value || typeof value !== "object" || isTaggedSentinel(value) || (value as { __compiled?: unknown }).__compiled) return;
        if (Array.isArray(value)) {
          for (const item of value) visit(item, holding, false);
          return;
        }
        const record = value as Record<string, unknown>;
        if (!root && (tallied(record.kind, manifest.metadata).length > 0 || failing(record.kind, manifest.metadata).length > 0)) nested.push({ record, holding });
        for (const field of Object.values(record)) visit(field, holding, false);
      };
      visit(manifest, { condition: declaration.condition, path: declaration.path }, true);
      if (nested.length === 0) continue;
      // Read through the conditioned reach, as the own checks' places are.
      const places = nestedPlacesOf(union, declaration, (projected, witness) => parts.nestedAt(projected, witness));
      for (const { record, holding } of nested) {
        const place = places.of(record);
        if (typeof place === "object") {
          const written = { kind: record.kind, metadata: manifest.metadata } as unknown as ResourceManifest;
          seen(tallied(record.kind, manifest.metadata), space.and(holding.condition, place.condition), written, record.kind, manifest.metadata);
        }
      }
    }
  }
  // A condition that does not compile is judged once per rule, held where a
  // resource of its kind is declared, and shown at the first such declaration
  // in written order.
  const failures: { diagnostic: AnalysisDiagnostic; condition: Condition }[] = [];
  for (const failed of uncompiled.values()) {
    const ours = !failed.module || rootModules.has(failed.module);
    const byKind = new Map<string, { manifest: ResourceManifest; condition: Condition }>();
    let before = FALSE as Condition;
    for (const entry of compareDeclarationsFirst(order, failed.entries)) {
      const first = space.and(entry.condition, space.not(before));
      before = space.or(before, entry.condition);
      if (first === FALSE) continue;
      const known = byKind.get(String(entry.manifest.kind));
      byKind.set(String(entry.manifest.kind), { manifest: known?.manifest ?? entry.manifest, condition: space.or(known?.condition ?? FALSE, first) });
    }
    for (const { manifest, condition } of byKind.values()) {
      for (const report of reportReferrerRules(manifest, failed.declarer, [{ kind: "failed", rule: failed.rule, reason: failed.reason }], ours)) {
        failures.push({
          diagnostic: anchoredRuleFailure(reach, report, failed.module, referrerRuleDiagnostic(report)),
          condition: space.and(condition, universe),
        });
      }
    }
  }
  return ruleAbsence({
    space,
    universe,
    resourceKeys,
    referrerTally,
    referrerSeen,
    referrerSites,
    failures,
    order,
  });
}

/** A referrer rule whose condition does not compile, and the declarations of
 *  the kinds carrying it. */
interface UncompiledReferrerRule {
  readonly key: string;
  readonly declarer: ResourceManifest;
  readonly module: string | undefined;
  readonly rule: ReferrerRule;
  readonly reason: string;
  readonly entries: { manifest: ResourceManifest; condition: Condition }[];
}

/** `entries` in the order their declarations are written, a tie by kind. */
function compareDeclarationsFirst<E extends { manifest: ResourceManifest }>(order: FindingOrder, entries: readonly E[]): E[] {
  return order.sortBy(
    entries,
    (a, b) => order.compareDeclarations(a.manifest, b.manifest) || compareCodePoints(String(a.manifest.kind), String(b.manifest.kind)),
  );
}

/** The scopes a declaration's calls and contracts resolve in. */
function callScopesOf(world: OwnCheckWorld) {
  return { aliasesByModule: world.aliasesByModule, rootModules: world.rootModules, libraries: world.libraries };
}

/**
 * One entry point of a template definition against the contract it meets: its
 * top-level `inputs:` against its dispatch target's `inputType`, or its
 * `result:` against its own output contract — read off the anchor and the
 * places it reads by place.
 */
function templateTargetChecks(
  entry: "inputs" | "result",
  { identity, value, door }: RelationRuleInput,
): Judgement<RelationFinding[]> {
  const { defs, aliases, aliasesByModule, rootModules, libraries } = door;
  const md: Record<string, any> = { kind: identity.kind, metadata: identity.metadata, [entry]: value };
  for (const [field] of TEMPLATE_TARGET_READS[entry]!) {
    const read = door.place([field!]);
    if (read !== undefined) md[field!] = read;
  }
  const scopes = { aliasesByModule, rootModules: rootModules as Set<string>, libraries };
  const mismatch = (
    targetKind: string,
    valueSchema: Record<string, any>,
    written: unknown,
    path: string,
    /** Only the enumerated call site (`inputs:`) is decoded — the kernel
     *  decodes a definition's argument map at creation and never its
     *  `result:` mapping, which is produced at dispatch. */
    decode = false,
  ): Judgement<RelationFinding[]> =>
    declared([{ kind: "value", value: written, schema: valueSchema, substitute: { decode } }], ([verdict]) => {
      const unfinished = unfinishedOf(verdict!);
      if (unfinished) return [nestingFindingAt(identity, `'${path}'`, path, unfinished)];
      return issuesOf(verdict!).map((issue) =>
        relationFindingAt(
          identity,
          "TEMPLATE_TARGET_MISMATCH",
          `${path} does not satisfy ${printWrittenKind(targetKind, kindScopeOf(identity))}'s contract: ${issue.message}`,
          joinConcretePath(path, issue.path),
          false,
          { text: path, mark: "" },
        ),
      );
    });
  if (entry === "inputs") {
    // Top-level `inputs:` carries the values passed to the dispatch target —
    // the site the shared reader names, which the kernel decodes literals
    // through too.
    return withConditions((conditions) => {
      const templateInputs = templateCallSite(md, {
        defs,
        aliases,
        aliasesByModule,
        rootModules: scopes.rootModules,
        types: door.requests,
        conditions,
        resolveTarget: () => undefined,
      });
      return templateInputs?.contract
        ? mismatch(templateInputs.invoke.kind as string, templateInputs.contract.schema, templateInputs.values, templateInputs.path, true)
        : [];
    });
  }
  // Top-level `result:` maps the target's output onto THIS definition's
  // output contract — its own `outputType`, else the nearest ancestor's.
  const { invoke, provide } = md;
  const hasDispatchObject =
    (provide && typeof provide === "object" && !Array.isArray(provide)) ||
    (invoke && typeof invoke === "object" && !Array.isArray(invoke));
  if (!hasDispatchObject || !md.result || typeof md.result !== "object") return [];
  return withConditions((conditions) => {
    const contractScope = analyzerContractScope(defs, aliases, scopes, door.requests, conditions);
    const contract = resolveContract("outputType", undefined, md as unknown as ResourceDefinition, contractScope);
    return contract ? mismatch(contractOwnerLabel(md, contract), contract.schema, md.result, "result") : [];
  });
}

/** What one hand-over of a template definition's dispatch slot breaks, and what
 *  to write instead. */
function handOverSentence(slot: AnsweringSlot, md: Record<string, any>, handOver: TemplateHandOver, conflicts: string, kinds: ReturnType<typeof kindScopeOf>): string {
  const target = `${printWrittenKind(handOver.kind, kinds)} '${handOver.name}'`;
  const owner = printWrittenKind(contractOwnerLabel(md, handOver.contract), kinds);
  return handOver.of === "answer"
    ? `${slot} hands on the answer of ${target}, which does not satisfy ${owner}'s contract: ${conflicts}. ` +
        `Write 'result:' to map it onto the contract.`
    : `${slot} hands the inputs ${owner}'s contract admits on to ${target}, which does not take them all: ${conflicts}. ` +
        `Write 'inputs:' with the members '${handOver.name}' takes, or dispatch to a target that takes them.`;
}

/** A template definition's dispatch slot: what it hands on unchanged — the
 *  answer with no `result:`, the caller's inputs with no `inputs:` — against the
 *  contract each meets, every conflict in one finding. */
function templateHandOverChecks(slot: AnsweringSlot, { identity, value, door }: RelationRuleInput): Judgement<RelationFinding[]> {
  const { defs, aliases, aliasesByModule, rootModules, libraries } = door;
  const md: Record<string, any> = { kind: identity.kind, metadata: identity.metadata, [slot]: value };
  for (const [field] of TEMPLATE_TARGET_READS[slot]!) {
    const read = door.place([field!]);
    if (read !== undefined) md[field!] = read;
  }
  return withConditions((conditions) => {
    const handOvers = templateHandOversAt(md, slot, { defs, aliases, aliasesByModule, rootModules, libraries, types: door.requests, conditions, resolveTarget: () => undefined });
    if (handOvers.length === 0) return [];
    return declared(
      handOvers.map((handOver) => handOver.comparison),
      (verdicts) => {
        const sentences = handOvers.flatMap((handOver, index) => {
          const verdict = verdicts[index]!;
          const conflicts = verdict.verdict === "refuses" ? (verdict.conflicts ?? []) : [];
          return conflicts.length === 0 ? [] : [handOverSentence(slot, md, handOver, conflicts.map((conflict) => conflict.message).join("; "), kindScopeOf(identity))];
        });
        return sentences.length === 0 ? [] : [relationFindingAt(identity, "TEMPLATE_TARGET_MISMATCH", sentences.join(" "), slot)];
      },
    );
  });
}

/**
 * A splice's representative entry against the mapping it emits into: the value
 * held to every value schema a key of the mapping takes, read off the body
 * entry's kind in the declaring module's scope.
 */
function templateSpliceChecks(instance: RelationInstance, { identity, value, door }: RelationRuleInput): Judgement<RelationFinding[]> {
  const kind = door.place(["resources", instance.anchor[1]!, "kind"]);
  if (typeof kind !== "string") return [];
  const resolved = moduleAliasScope(identity.metadata, door.aliases, door.aliasesByModule)?.resolveKind(kind);
  const definition = door.defs.resolve(resolved ?? kind) ?? door.defs.resolve(kind);
  const schema = definition ? (door.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
  if (!schema) return [];
  const target = spliceTarget(schema, instance.anchor.slice(2, -1));
  if (!target) return [];
  const path = pathText(instance.anchor);
  if ("closed" in target) {
    return [relationFindingAt(identity, "SCHEMA_VIOLATION", "the mapping a '...' splice emits into takes no entry beside the ones written", path)];
  }
  return declared(
    [{ kind: "value", value, schema: target.schema, substitute: { decode: true, root: schema } }],
    ([verdict]) => {
      const unfinished = unfinishedOf(verdict!);
      const name = identity.metadata.name as string;
      if (unfinished) {
        const diagnostic: AnalysisDiagnostic = {
          severity: DiagnosticSeverity.Error,
          code: SCHEMA_NESTING_EXCEEDED,
          source: SOURCE,
          message: `${messageLead(identity, name)}${schemaNestingExceededSentence(`the value a '...' splice emits at '${path}'`, unfinished)}`,
          data: { resource: { kind: identity.kind, name }, filePath: identity.metadata.source as string | undefined, path },
        };
        return [{ diagnostic, judgedAt: path }];
      }
      const issues = issuesOf(verdict!);
      if (issues.length === 0) return [];
      return [
        relationFindingAt(
          identity,
          "SCHEMA_VIOLATION",
          `the value a '...' splice emits fits no value the mapping takes at any key — ${issues.map((issue) => issue.message).join("; ")}`,
          path,
        ),
      ];
    },
  );
}

/** Marks a finding of a dependency's template definition: its own check's,
 *  never reported in this analysis, read by the template-definitions cover. */
const DEFINITION_COVER_ONLY = "definitionCoverOnly";

/** Whether `diagnostic` feeds the template-definitions cover alone. */
function definitionCoverOnly(diagnostic: AnalysisDiagnostic): boolean {
  return (diagnostic.data as Record<string, unknown> | undefined)?.[DEFINITION_COVER_ONLY] === true;
}

/** Why the kernel creates nothing of the kind of `declared`, a declaration the
 *  body or mapping of `identity` writes at `path`: nothing declares it, or its
 *  module does not import, does not export or can only extend it. */
function bodyKindFindings(
  declared: ResourceManifest,
  path: string,
  identity: DeclarationIdentity,
  door: RelationDoor,
): RelationFinding[] {
  const module = identity.metadata.module as string | undefined;
  const asked = {
    kind: declared.kind,
    metadata: { name: (declared.metadata?.name as string | undefined) ?? path, ...(module === undefined ? {} : { module }) },
  } as ResourceManifest;
  const answer = door.declared(identityOf(asked));
  if (answer.status === "ok") return [];
  const world = {
    defs: door.defs as DefinitionRegistry,
    aliases: door.aliases,
    aliasesByModule: door.aliasesByModule,
    rootModules: door.rootModules as Set<string>,
    libraries: door.libraries,
    scopedImportNamed: () => undefined,
  };
  const mapped = mappingPlaceOf(declared);
  const lead = mapped === undefined || mapped === MAPPING_ROOT ? "" : `the declaration at '${mapped}': `;
  return declarationKindFindings(world, asked, answer).map(({ code, message, data }) =>
    bodyFinding(identity, door.rootModules, String(code), `${lead}${message}`, `${path}.kind`, (data as { fix?: DiagnosticFix } | undefined)?.fix),
  );
}

/**
 * A template body entry against its own kind: validated as the kernel
 * validates it when the template creates it, and its accessor fields read for
 * a plain chain.
 */
function templateEntryFindings(instance: RelationInstance, { identity, value, door }: RelationRuleInput): Judgement<RelationFinding[]> {
  const entry = value as ResourceManifest;
  if (!entry || typeof entry.kind !== "string") return [];
  const canonical = moduleAliasScope(identity.metadata, door.aliases, door.aliasesByModule)?.resolveKind(entry.kind);
  const definition = door.defs.resolve(entry.kind) ?? (canonical ? door.defs.resolve(canonical) : undefined);
  const refused = bodyKindFindings(entry, pathText(instance.anchor), identity, door);
  if (refused.length > 0 || !definition) return refused;
  const name = identity.metadata.name as string;
  const cover = isEntryIdentity(identity, door.rootModules) ? {} : { [DEFINITION_COVER_ONLY]: true };
  const checks = templateEntryChecks(
    `${printedKindOf(identity)}/${name}`,
    entry,
    pathText(instance.anchor),
    definition,
    door.defs,
    door.aliases,
    door.aliasesByModule,
  );
  const found = (finding: EntryFinding): RelationFinding => ({
    diagnostic: {
      severity: DiagnosticSeverity.Error,
      code: finding.code,
      source: SOURCE,
      message: finding.message,
      data: {
        resource: { kind: identity.kind, name },
        filePath: identity.metadata.source as string | undefined,
        path: finding.path,
        ...(finding.fix ? { fix: finding.fix } : {}),
        ...(finding.quotedPlace ? { quotedPlace: finding.quotedPlace } : {}),
        ...cover,
      },
    },
    judgedAt: finding.path,
  });
  // What the kind says of a splice's representative key is the consumer's to
  // decide, which key its element emits; the splice's own fit is judged apart.
  const kept = (findings: readonly EntryFinding[]) => findings.filter((finding) => !atRepresentativeKey(finding)).map(found);
  const accessors = kept(checks.accessors);
  const { validation } = checks;
  if (!validation) return accessors;
  return declared(
    [{ kind: "value", value: entry, schema: validation.schema, substitute: { decode: true }, ownValues: validation.ownValues }],
    ([verdict]) => {
      const unfinished = unfinishedOf(verdict!);
      return [...kept(checks.phrase(unfinished ? { unfinished } : { issues: issuesOf(verdict!) })), ...accessors];
    },
  );
}

/** What a forward reads beside its anchor: the definition fields its declared
 *  side is read from, and its entry's kind and metadata. */
function templateForwardReads(index: number): (readonly (string | number)[])[] {
  return [...TEMPLATE_FORWARD_DEFINITION_FIELDS.map((field) => [field]), ["resources", index, "kind"], ["resources", index, "metadata"]];
}

/**
 * One forward of a template body against the entry field receiving it: the
 * schema the definition declares for the forwarded path compared with the
 * field's, `TEMPLATE_FORWARD_INCOMPATIBLE` where it is not assignable.
 */
function templateForwardChecks(instance: RelationInstance, { identity, value, door }: RelationRuleInput): Judgement<RelationFinding[]> {
  const index = instance.anchor[1] as number;
  const definition: Record<string, any> = { kind: identity.kind, metadata: identity.metadata };
  for (const field of TEMPLATE_FORWARD_DEFINITION_FIELDS) {
    const read = door.place([field]);
    if (read !== undefined) definition[field] = read;
  }
  const entry = {
    kind: door.place(["resources", index, "kind"]),
    metadata: door.place(["resources", index, "metadata"]),
  } as ResourceManifest;
  const self = selfForwardPath(value);
  if (!self) return [];
  const forward = { at: instance.anchor.slice(2), self, route: [], options: [] };
  const comparison = templateForwardComparison(definition, entry, index, forward, door.defs, door.aliases, door.aliasesByModule, door.rootModules);
  if (!comparison) return [];
  return declared(
    [{ kind: "schema", source: { schema: comparison.declared }, target: { schema: comparison.target } }],
    ([verdict]) => {
      const conflicts = verdict!.verdict === "refuses" ? (verdict!.conflicts ?? []) : [];
      if (conflicts.length === 0) return [];
      const name = identity.metadata.name as string;
      const diagnostic: AnalysisDiagnostic = {
        severity: DiagnosticSeverity.Error,
        code: "TEMPLATE_FORWARD_INCOMPATIBLE",
        source: SOURCE,
        message: comparison.message(conflicts.map((conflict) => conflict.message)),
        data: { resource: { kind: identity.kind, name }, filePath: identity.metadata.source as string | undefined, path: comparison.path },
      };
      return [{ diagnostic, judgedAt: comparison.path }];
    },
  );
}

const CONTRACT_DIRECTIONS = ["inputType", "outputType"] as const;

/** The definition a declaration's contracts resolve against, in its module. */
function contractDefinitionOf(
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules" | "libraries">,
): ResourceDefinition | undefined {
  const { defs, aliases, aliasesByModule, rootModules, libraries } = scope;
  return moduleScopedDefResolver<ResourceDefinition>(defs, aliases, {
    aliasesByModule,
    rootModules: rootModules as Set<string>,
    libraries,
  }).in(identity.kind, identity.metadata.module as string | undefined);
}

type ContractScopes = Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules" | "libraries">;

/** Whether the kind's `direction` contract, resolved along `extends`, derives
 *  a part of itself from the declaration it binds to. */
function kindContractDerives(identity: DeclarationIdentity, direction: ContractDirection, scope: ContractScopes): boolean {
  const definition = contractDefinitionOf(identity, scope);
  if (!definition) return false;
  const { defs, aliases } = scope;
  const kindContract = effectiveContractField(definition, importerDefResolver(defs, aliases), direction);
  return derivesFromDeclaration(kindContract);
}

/** Whether the contract a declaration writes at the instance's anchor — or the
 *  kind's, where it does not resolve — reads the declaration whole. */
function ownContractReadsWhole(
  instance: RelationInstance,
  identity: DeclarationIdentity,
  value: unknown,
  scope: ContractScopes,
): boolean {
  return derivesFromDeclaration(value) || kindContractDerives(identity, instance.anchor[0] as ContractDirection, scope);
}

/**
 * A slot of a declaration's contract typed from a referenced declaration
 * (`x-telo-schema-projection-from`) that does not resolve: the contract would
 * silently reopen, so it is reported where the projection source is.
 * Entry-module-scoped. One instance judges the contract a declaration writes;
 * the one at the declaration judges each kind contract it does not replace.
 */
function contractProjectionChecks(instance: RelationInstance, input: RelationRuleInput): Judgement<RelationFinding[]> {
  return withConditions((conditions) => contractProjectionFindings(instance, input, conditions));
}

/** {@link contractProjectionChecks}, a conditional modifier default's `if`
 *  judged by `conditions`. */
function contractProjectionFindings(
  instance: RelationInstance,
  { identity, value, door }: RelationRuleInput,
  conditions: ConditionJudge,
): RelationFinding[] {
  const ownModule = identity.metadata.module as string | undefined;
  const contractScope = analyzerContractScope(
    door.defs,
    door.aliases,
    { aliasesByModule: door.aliasesByModule, rootModules: door.rootModules as Set<string>, libraries: door.libraries },
    door.requests,
    conditions,
  );
  const definition = contractScope.resolveIn(identity.kind, ownModule);
  if (!definition) return [];
  let md: Record<string, any>;
  let directions: readonly ContractDirection[];
  if (instance.anchor.length === 0) {
    md = value as Record<string, any>;
    directions = CONTRACT_DIRECTIONS.filter((d) => md[d] === undefined || md[d] === null);
  } else {
    const direction = instance.anchor[0] as ContractDirection;
    const whole = ownContractReadsWhole(instance, identity, value, door)
      ? (door.place([]) as Record<string, any> | undefined)
      : undefined;
    md = whole ?? { kind: identity.kind, metadata: identity.metadata, [direction]: value };
    directions = [direction];
  }
  const failures: ProjectionFailure[] = [];
  for (const direction of directions) resolveContract(direction, md, definition, contractScope, failures);
  const out: RelationFinding[] = [];
  for (const failure of failures) {
    if (!isReportedAtConsumer(failure)) continue;
    const path = failure.pointer.replace(/^\//, "");
    out.push({
      diagnostic: {
        severity: DiagnosticSeverity.Error,
        code: projectionFailureCode(failure),
        source: SOURCE,
        message: `${identity.kind}: ${describeProjectionFailure(failure)}`,
        data: {
          resource: { kind: identity.kind, name: identity.metadata.name as string },
          filePath: identity.metadata.source as string | undefined,
          path,
        },
      },
      judgedAt: path,
    });
  }
  return out;
}

/** A call-site finding at `issue.path`. */
function callInputFinding(m: ResourceManifest, issue: StepInputIssue): OwnFinding {
  const name = (m.metadata as any)?.name as string | undefined;
  return {
    diagnostic: withQuotedPath(
      {
        severity: DiagnosticSeverity.Error,
        code: issue.code ?? "CONTRACT_INPUTS_MISMATCH",
        source: SOURCE,
        message:
          issue.whole
            ? `${messageLead(m, name)}${issue.message}`
            : issue.code === "LIVE_VALUE_RETRIED"
            ? `${messageLead(m, name)}at '${issue.path}', ${issue.message}`
            : issue.unfinished
              ? `${messageLead(m, name)}${schemaNestingExceededSentence(`the inputs at '${issue.path}'`, issue.unfinished)}`
            : issue.omitted
              ? `${messageLead(m, name)}the call at '${issue.path}' writes no 'inputs:', so ${issue.targetLabel} is sent ` +
                `the default ${JSON.stringify(issue.omitted.default)} its argument map declares, which does not satisfy ` +
                `its declared inputType: ${issue.message}. Write 'inputs:' at '${issue.omitted.inputsPath}' with the arguments it needs.${issue.askedFor ? ` ${issue.askedFor}` : ""}`
              : `${messageLead(m, name)}inputs at '${issue.path}' do not satisfy ${issue.targetLabel}'s declared inputType: ` +
                `${issue.message}${issue.askedFor ? `. ${issue.askedFor}` : ""}`,
        data: {
          resource: { kind: m.kind, name: name ?? "" },
          filePath: (m.metadata as { source?: string } | undefined)?.source,
          path: issue.path,
        },
      },
      issue.path,
    ),
    judgedAt: issue.path,
  };
}

/** Whether some place of `m` an annotated context covers is one the clock is in scope at. */
function bindingsReadPerCall(
  m: ResourceManifest,
  definition: ResourceDefinition | undefined,
  effectiveSchema: Record<string, any> | undefined,
  scopes: readonly string[],
  defs: DefinitionLookup,
): boolean {
  const governed = governedCelEvalSites(definition, defs, defs.shapeLookup);
  const own = celEvalSites(effectiveSchema, defs.shapeLookup);
  return scopes.some((scope) =>
    concreteEvalPaths(m, evalPathOfScope(scope) ?? scope).some((segments) => {
      const path = concretePathOf(segments);
      return clockInScope(governed ? celEvalModeAt(governed, path) : undefined, own, path);
    }),
  );
}

/**
 * The names a declaration's bindings field declares — a cycle among them, a
 * name shadowing one in scope, naming a module or a CEL keyword, or breaking
 * the naming tiers — at the field, or, at the kind, a schema pointing the
 * annotation at more than one field.
 */
function bindingChecks(instance: RelationInstance, { identity, value, door }: RelationRuleInput): RelationFinding[] {
  const { defs } = door;
  const definition = namedDeclarationDefinition(identity, door);
  const effectiveSchema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
  const m = identityManifest(identity);
  const out: RelationFinding[] = [];
  const report = (diagnostic: AnalysisDiagnostic) =>
    out.push({ diagnostic, judgedAt: (diagnostic.data as { path?: string }).path ?? "" });
  const ambiguity = instance.anchor[0] === "kind";
  // Whether the declaration has a step body: what puts `steps` in scope.
  const stepContext = !ambiguity && stepBodyPlaces(identity, door).some((keys) => Array.isArray(door.place(keys)));
  const celBindingSites = findBindingSites(effectiveSchema as Record<string, any>, defs.shapeLookup);
  if (celBindingSites) {
    const declared = ambiguity ? undefined : value;
    const bindingsName = (m.metadata as any)?.name as string | undefined;
    const bindingsFile = (m.metadata as { source?: string } | undefined)?.source;
    const resourceRef = { kind: m.kind, name: bindingsName ?? "" };

    // Which field holds the bindings would otherwise be decided by
    // schema walk order, silently.
    if (ambiguity && celBindingSites.fields.length > 1) {
      report({
        severity: DiagnosticSeverity.Error,
        code: "BINDING_FIELD_AMBIGUOUS",
        source: SOURCE,
        message: `${messageLead(m, bindingsName)}the kind's schema points '${BINDINGS_ANNOTATION}' at more than one field (${celBindingSites.fields.join(", ")}). Every annotated context must name the same bindings field.`,
        data: { resource: resourceRef, filePath: bindingsFile, path: celBindingSites.field },
      });
    }

    if (declared !== null && typeof declared === "object" && !Array.isArray(declared)) {
      for (const cycle of resolveBindingOrder(
        declared as Record<string, unknown>,
        door.moduleNames(identity),
      ).cycles) {
        report({
          severity: DiagnosticSeverity.Error,
          code: "BINDING_CYCLE",
          source: SOURCE,
          message: `${messageLead(m, bindingsName)}'${celBindingSites.field}' has a cycle — ${cycle.join(" → ")}. A binding is resolved from the ones it references, so it cannot reference itself, directly or through others.`,
          data: {
            resource: resourceRef,
            filePath: bindingsFile,
            path: `${celBindingSites.field}.${cycle[0]}`,
          },
        });
      }

      // Every name the CEL environment already binds at this site: the
      // kernel globals (registered straight onto the environment, not
      // contributed by any annotation), the scope the annotated contexts
      // declare, and the two the analyzer merges per site. Shadowing one
      // would leave the binding silently unreachable there — as would
      // naming it after a CEL keyword, which never lexes as a reference.
      const inScope = new Set<string>([...KERNEL_GLOBAL_NAMES, ...celBindingSites.scopeNames]);
      // The clock is in scope only where a place reading the bindings is evaluated per call.
      if (bindingsReadPerCall(m, definition, effectiveSchema, celBindingSites.scopes, defs)) inScope.add(CLOCK_ROOT);
      if (stepContext) inScope.add("steps");
      if (collectErrorContextScopes(effectiveSchema).size > 0) inScope.add("error");
      const keywords = new Set<string>(CEL_RESERVED_WORDS);
      // A module's own names are the third way a binding can be
      // unreadable: `Billing.f(x)` under a binding named `Billing`
      // resolves to the module's function, never to the binding. Not a
      // SHADOWED variable — there is no variable — so it says what it
      // actually collides with.
      const bindingModuleNames = door.moduleNames(identity);

      for (const name of Object.keys(declared)) {
        const shadows = inScope.has(name);
        const namesModule = !shadows && bindingModuleNames.has(name);
        if (shadows || namesModule || keywords.has(name)) {
          report({
            severity: DiagnosticSeverity.Error,
            code: "BINDING_NAME_RESERVED",
            source: SOURCE,
            message: shadows
              ? `${messageLead(m, bindingsName)}binding '${name}' shadows a variable already in scope here (${[...inScope].sort().join(", ")}). Rename the binding — a scope variable always wins, so this one would never be read.`
              : namesModule
                ? `${messageLead(m, bindingsName)}binding '${name}' names a module here (an imports: alias, Self, or this module's own name), so a call written '${name}.f(…)' resolves to that module's function. Rename the binding.`
                : `${messageLead(m, bindingsName)}binding '${name}' is a CEL keyword, so no expression can read it as a reference. Rename the binding.`,
            data: {
              resource: resourceRef,
              filePath: bindingsFile,
              path: `${celBindingSites.field}.${name}`,
            },
          });
          continue;
        }
        // A binding is read by bare name, so it lives in the same
        // identifier space as a resource or step name and breaks the
        // same way. The keyword tier is unreachable here — the check
        // above owns it, and can also say what is being shadowed.
        const violation = checkName(name, "value", "binding name");
        if (!violation) continue;
        report({
          severity: violation.severity,
          code: violation.code,
          source: SOURCE,
          message: `${messageLead(m, bindingsName)}${violation.message}`,
          data: {
            resource: resourceRef,
            filePath: bindingsFile,
            path: `${celBindingSites.field}.${name}`,
          },
        });
      }
    }
  }
  return out;
}

/** Why `name`, as a module with the import table `scope` writes it, names no
 *  evaluation environment — or undefined. */
function environmentRefusal(name: string, scope: AliasResolver, defs: DefinitionLookup): string | undefined {
  const dot = name.indexOf(".");
  if (dot <= 0) return `an environment is named '<Alias>.<Name>', or 'Self.<Name>' for one this module declares`;
  const alias = name.slice(0, dot);
  const suffix = name.slice(dot + 1);
  const module = scope.moduleForAlias(alias);
  if (module === undefined) return `'${alias}' is no import of this module`;
  const canonical = scope.resolveEnvironment(name);
  if (canonical !== undefined) {
    return defs.environment(canonical) ? undefined : `module '${printedModuleName(module)}' declares no 'Telo.CelEnvironment' named '${suffix}'`;
  }
  const exported = scope.environmentsThrough(alias);
  return (
    `module '${printedModuleName(module)}' exports no environment of that name` +
    ` (${exported.length > 0 ? `it exports ${exported.map((each) => `'${each}'`).join(", ")}` : "it exports none"}; a library exports one through 'exports.resources')`
  );
}

/** An accessor field holding a `!path`, by keys in its declaration, with
 *  the schemas its kind declares there when `withSlots` asks for them. */
interface AccessorChainField {
  readonly keys: readonly (string | number)[];
  readonly slots: readonly Record<string, any>[];
}

/** The declaration as the instance at `anchor` shows it: as its driver holds
 *  it for the whole group, else the way to the anchor and what each object on
 *  it holds beside it. */
function shownAt(
  identity: DeclarationIdentity,
  anchor: readonly (string | number)[],
  value: unknown,
  door: RelationDoor,
): ShownDeclaration {
  if (door.shown) return door.shown();
  const holder = anchorHolder(identity, anchor, value) as Record<string, any>;
  for (const { at, members } of door.enclosing()) {
    const object = at.length === 0 ? holder : (valueAtKeys(holder, at) as Record<string, any> | undefined);
    if (!object || Array.isArray(object)) continue;
    for (const [key, member] of Object.entries(members)) if (!(key in object)) object[key] = member;
  }
  return new ShownDeclaration(holder);
}

/** Every accessor field of a declaration, and of each template-body entry it
 *  declares, that holds a `!path` — with its slots, each read across a named
 *  shape by `namedShape`, when that is given. */
function accessorChainFieldsOf(
  holder: Record<string, unknown>,
  identity: DeclarationIdentity,
  scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule" | "rootModules">,
  namedShape?: ExternalSchemaResolver,
): AccessorChainField[] {
  const { defs, aliases, aliasesByModule, rootModules } = scope;
  if (typeof identity.kind !== "string" || !isEntryIdentity(identity, rootModules)) return [];
  const out: AccessorChainField[] = [];
  const collect = (
    manifest: Record<string, unknown>,
    sites: CelEvalSites | undefined,
    schema: () => Record<string, any> | undefined,
    prefix: readonly (string | number)[],
  ): void => {
    if (!sites) return;
    const fields = accessorFields(manifest, sites).filter((field) => isPathSentinel(field.value));
    if (fields.length === 0) return;
    const declared = namedShape ? schema() : undefined;
    const slots = declared ? collectCelValueSlots(manifest, declared, "", namedShape!) : [];
    for (const field of fields) {
      out.push({
        keys: [...prefix, ...field.keys],
        slots: slots.filter((slot) => slot.path === field.path).map((slot) => slot.schema),
      });
    }
  };
  const definition = namedDeclarationDefinition(identity, scope);
  collect(holder, slotRuleSites(identity, scope), () => definition && validationSchemaOfDefinition(definition, scope), []);
  for (const body of templateBodies(holder as unknown as ResourceManifest, defs, aliases, { aliasesByModule, rootModules: rootModules as Set<string> })) {
    const entry = body.definition as ResourceDefinition | undefined;
    collect(
      body.manifest as unknown as Record<string, unknown>,
      definitionEvalSites(entry, scope),
      () => defs.effectiveSchemaOf(entry) as Record<string, any> | undefined,
      parseKeys(body.prefix),
    );
  }
  return out;
}

/**
 * An accessor chain whose declared source may be a string of a format its
 * field does not take. A site typed by several referrers is judged under each
 * typing; a misfit only some of them make names those referrers.
 */
function accessorFormatChecks(
  instance: RelationInstance,
  { identity, value, door }: RelationRuleInput,
  namedShape: ExternalSchemaResolver,
): RelationFinding[] {
  const leaf = instance.anchor;
  const shown = shownAt(identity, leaf, value, door);
  const path = pathText(leaf);
  const field = shown
    .of("accessorFields", () => placedSites(accessorChainFieldsOf(shown.manifest, identity, door, namedShape), (each) => pathText(each.keys)))
    .at(path);
  if (!field || field.slots.length === 0) return [];
  const facts = door.facts(leaf);
  const variants = facts?.variants;
  const typings = Math.max(1, variants?.length ?? 0);
  const found = new Map<string, { labels: Set<string>; count: number }>();
  for (let typing = 0; typing < typings; typing++) {
    const produced = variants ? variants[typing]?.produced : facts?.produced;
    if (!produced) continue;
    const reason = field.slots.map((slot) => accessorFormatMisfit(slot, produced, namedShape)).find((r) => r !== undefined);
    if (!reason) continue;
    let entry = found.get(reason);
    if (!entry) found.set(reason, (entry = { labels: new Set(), count: 0 }));
    entry.count++;
    const label = variants?.[typing]?.label;
    if (label) entry.labels.add(label);
  }
  const chain = (isTaggedSentinel(value) ? value.source : facts?.source ?? "").trim();
  return [...found].map(([reason, entry]) => {
    const under = entry.count < typings && entry.labels.size > 0 ? ` (as ${[...entry.labels].join(", ")} references it)` : "";
    return relationFindingAt(identity, "CEL_TYPE_ERROR", `'${path}': '${chain}' ${reason}.${under}`, path, false, path);
  });
}

/** Where a declaration's slots are found: its own fields, a template's
 *  top-level `inputs:`, and the argument maps of its calls. */
type SlotFitPhase = "own" | "template" | "calls";

/** What a leaf does not fit, with the phase whose slot it is. */
interface SlotFit {
  readonly phase: SlotFitPhase;
  readonly finding: RelationFinding;
}

/** The reader of one slot-fit phase: an instance per `!cel` leaf its phase
 *  may hold a slot for, judged by {@link slotFitAt} and reported only when the
 *  finding is its phase's. */
function slotFitReader(phase: SlotFitPhase): RelationReader {
  return {
    instances: (region, scope) => {
      const { identity } = region;
      if (typeof identity.kind !== "string") return [];
      if (phase === "own" && scope.declared(identity).status !== "ok") return [];
      if (phase === "template" && identity.kind !== "Telo.Definition") return [];
      if (phase === "calls" && typeof identity.metadata.name !== "string") return [];
      // A template body is the body census's, its entries declarations of
      // their own kinds; the definition's own schema holds them open.
      const leaves = celLeavesOf(region.holder, region.at, slotRuleSites(identity, scope)).filter(
        (keys) =>
          identity.kind !== "Telo.Definition" ||
          (phase === "template"
            ? keys[0] === "inputs" || keys[0] === OBSERVED_MAPPING_FIELD
            : !TEMPLATE_BODY_FIELDS.includes(String(keys[0]))),
      );
      return uniqueAnchors(leaves, region);
    },
    reads: (instance, region, scope) => {
      // A leaf's phases read alike.
      const known = readOnce(scope.readings, region.holder as object, "slotFitReads", () => new Map<string, ReturnType<typeof slotFitReads>>());
      const at = pathText(instance.anchor);
      const holder = region.holder as Record<string, any>;
      const reads =
        known.get(at) ??
        slotFitReads(region.identity, instance.anchor, holder, scope, {
          stepItems: (effective) => regionStepItems(region, effective),
          argumentSites: () => readOnce(scope.readings, holder, "argumentSites", () => shownArgumentSites(holder, scope)),
        });
      known.set(at, reads);
      return {
        places: reads.places,
        scopes: true,
        facts: true,
        enclosing: true,
        narrowed: true,
        targets: reads.targets,
        ...(reads.dependent ? { dependent: reads.dependent } : {}),
      };
    },
    judge: (instance, input) => {
      const { door } = input;
      // The phases of one leaf share one judgement of it.
      const known = readOnce(door.readings, door.subject(), "slotFits", () => new Map<string, { readonly found: SlotFit | undefined }>());
      const at = pathText(instance.anchor);
      const ofPhase = (found: SlotFit | undefined) => (found && found.phase === phase ? [found.finding] : []);
      const judged = known.get(at);
      if (judged) return ofPhase(judged.found);
      return mapJudgement(slotFitAt(instance, input), (found) => {
        known.set(at, { found });
        return ofPhase(found);
      });
    },
  };
}

/** Every `!cel` or `!path` leaf of `holder` at or beneath `at`, and every
 *  `!interpolate` where `sites` delegate it — a string its evaluator computes. */
function celLeavesOf(
  holder: unknown,
  at: readonly (string | number)[],
  sites: CelEvalSites | undefined,
): (string | number)[][] {
  const out: (string | number)[][] = [];
  const visit = (value: unknown, keys: (string | number)[]): void => {
    if (isTaggedSentinel(value)) {
      const judged =
        value.engine === CEL_ENGINE ||
        value.engine === PATH_ENGINE ||
        (value.engine === interpolateEngine.name && sites !== undefined && celEvalModeAt(sites, pathText(keys)) === "delegated");
      if (judged && isAtOrAbove(at, keys)) out.push(keys);
      return;
    }
    if (value === null || typeof value !== "object" || isCompiledValue(value)) return;
    if (keys.length < at.length) {
      const key = at[keys.length]!;
      const child = (value as Record<string | number, unknown>)[key as string];
      if (child !== undefined) visit(child, [...keys, key]);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => visit(item, [...keys, i]));
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, [...keys, key]);
  };
  visit(holder, []);
  return out;
}

/** What a declaration's configuration is validated against: its kind's author
 *  schema, `kind` and `metadata` admitted where it is closed. */
function validationSchemaOfDefinition(definition: ResourceDefinition, scope: Pick<RelationReaderScope, "defs" | "aliases">): Record<string, any> {
  return validationSchemaOf(authorSchemaOf(definition, scope));
}

/**
 * What the expression at `leaf` reads beside it to be held to its slots: the
 * declaration whole for an import or a resource running a child application
 * (whose slots its own documents type); the field a callable's declared
 * result is read from; each location an `x-telo-value-schema-from` slot
 * holding it is typed by — its first member, and what the pointer reads past
 * the references there; the step or the reference slot whose argument map
 * holds it, with its target's input contract; and a template's dispatch, with
 * the dispatched entry's input contract. Read off `holder`, which holds the
 * way to the leaf and what each object on the way holds beside it. It runs for
 * every leaf of a holder, so it walks the way to the leaf alone.
 */
function slotFitReads(
  identity: DeclarationIdentity,
  leaf: readonly (string | number)[],
  holder: Record<string, any>,
  scope: ContractScopes,
  {
    namedShape = (ref) => scope.defs.schemaForId(ref),
    stepItems = (effective) => stepItemPlaces(holder, effective),
    argumentSites = () => shownArgumentSites(holder, scope),
  }: {
    namedShape?: ExternalSchemaResolver;
    /** The step items of `holder`, of the kind `effective` is the schema of. */
    stepItems?: (effective: Record<string, any>) => ArgumentPlaces<StepItemPlace>;
    /** The reference sites of `holder`, one a region shows shallow included:
     *  it is still where its value is read. */
    argumentSites?: () => ArgumentPlaces<ReachSite>;
  },
): {
  places: (readonly (string | number)[])[];
  targets: RelationTarget[];
  dependent?: DependentRead;
  /** Whether the argument map of a call holds the leaf, or may. */
  inCall: boolean;
} {
  const definition = namedDeclarationDefinition(identity, scope);
  const author = definition ? authorSchemaOf(definition, scope) : undefined;
  if (identity.kind === "Telo.Import" || (author && readApplicationSourceSlot(author))) {
    return { places: [[]], targets: [], inCall: true };
  }
  let inCall = false;
  const places = new Map<string, readonly (string | number)[]>();
  const add = (keys: readonly (string | number)[]) => places.set(pathText(keys), keys);
  const targets: RelationTarget[] = [];
  if (author) {
    const schema = validationSchemaOfDefinition(definition!, scope);
    // A field whose value IS a callable's result reads the result it declares.
    for (const slot of celValueSlotsAt(leaf, holder, schema, "", namedShape)) {
      const returns = slot.schema[RETURNS_FROM_ANNOTATION];
      if (typeof returns === "string" && returns.length > 0) add(returns.split("/"));
    }
    for (const { scope: at, from } of valueSchemaSlots(schema)) {
      if (!scopeHolds(holder, at, leaf)) continue;
      for (const location of Array.isArray(from) ? from : [from]) {
        const field = typeof location === "string" ? location : (location as { from?: unknown } | undefined)?.from;
        const keys = fieldPlace([], field)?.filter((key): key is string | number => typeof key === "string" || typeof key === "number");
        if (!keys || keys.length === 0) continue;
        // What the one reporter of the annotation reads: its first member, and
        // the rest of the pointer past every reference on the way.
        const first = keys.slice(0, 1);
        add(first);
        const pointer = (field as string).startsWith("/") ? (field as string) : `/${field as string}`;
        targets.push({ at: first, hop: "named", reads: pointerReads([pointer]), transitive: true });
      }
    }
  }
  const effective = scope.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
  if (effective) {
    for (const { item, keys: itemKeys } of stepItems(effective)(leaf)) {
      inCall = true;
      add(itemKeys);
      const target = dispatchTarget(item.value[item.invokeField], [...itemKeys, item.invokeField], "inputType", scope);
      if (target) targets.push(target);
    }
  }
  for (const site of argumentSites()(leaf)) {
    inCall = true;
    add(site.keys);
    const target = dispatchTarget(valueAtKeys(holder, site.keys), site.keys, "inputType", scope);
    if (target) targets.push(target);
  }
  if (identity.kind === "Telo.Definition" && leaf[0] === "inputs") {
    for (const keys of TEMPLATE_TARGET_READS.inputs!) add(keys);
    return { places: [...places.values()], targets, dependent: templateDispatchRead(identity, scope), inCall };
  }
  // A definition's `observed:` is held to its `status:`, folded along `extends`.
  if (identity.kind === "Telo.Definition" && leaf[0] === OBSERVED_MAPPING_FIELD) {
    add(["status"]);
    add(["extends"]);
  }
  return { places: [...places.values()], targets, inCall };
}

/** A step item with where it is written, as keys. */
interface StepItemPlace {
  readonly item: StepItem;
  readonly keys: (string | number)[];
}

/** The places whose argument map holds a leaf, in the order they were listed. */
type ArgumentPlaces<P> = (leaf: readonly (string | number)[]) => readonly P[];

const keyBeneath = (at: string, key: string | number): string => at + JSON.stringify(String(key));

/** `places` found by the leaf their argument map holds: a leaf is looked up at
 *  each key on the way to it, never searched for among them all. */
function argumentPlaces<P>(places: readonly P[], argumentMapOf: (place: P) => readonly (string | number)[] | undefined): ArgumentPlaces<P> {
  const byMap = new Map<string, number[]>();
  places.forEach((place, index) => {
    const keys = argumentMapOf(place);
    if (!keys) return;
    const at = keys.reduce(keyBeneath, "");
    const held = byMap.get(at);
    if (held) held.push(index);
    else byMap.set(at, [index]);
  });
  if (byMap.size === 0) return () => [];
  return (leaf) => {
    const found: number[] = [];
    let at = "";
    found.push(...(byMap.get(at) ?? []));
    for (const key of leaf) found.push(...(byMap.get((at = keyBeneath(at, key))) ?? []));
    return found.sort((a, b) => a - b).map((index) => places[index]!);
  };
}

const stepItemPlaces = (holder: Record<string, any>, effective: Record<string, any>): ArgumentPlaces<StepItemPlace> =>
  argumentPlaces(
    stepItemsOf(holder, effective).map((item) => ({ item, keys: parseKeys(item.path) })),
    ({ item, keys }) => [...keys, item.inputsField],
  );

const shownArgumentSites = (holder: Record<string, any>, { defs, aliases, aliasesByModule }: ContractScopes): ArgumentPlaces<ReachSite> =>
  argumentPlaces(defs.shownReferenceSites(holder as ResourceManifest, aliases, aliasesByModule), (site) => {
    const inputs = slotInputsPath(site);
    return inputs === undefined ? undefined : parseKeys(inputs);
  });

/** The step items of each region's holder, read once for every anchor the
 *  region holds. */
const stepItemsByRegion = new WeakMap<RelationRegion, { effective: Record<string, any>; items: ArgumentPlaces<StepItemPlace> }>();

function regionStepItems(region: RelationRegion, effective: Record<string, any>): ArgumentPlaces<StepItemPlace> {
  let known = stepItemsByRegion.get(region);
  if (known?.effective !== effective) {
    known = { effective, items: stepItemPlaces(region.holder as Record<string, any>, effective) };
    stepItemsByRegion.set(region, known);
  }
  return known.items;
}

/** `value` at `keys` of `root`, the containers on the way made where absent. */
function setAtKeys(root: Record<string, any>, keys: readonly (string | number)[], value: unknown): void {
  let holder: Record<string | number, any> = root;
  keys.forEach((key, depth) => {
    if (depth === keys.length - 1) {
      holder[key as string] = value;
      return;
    }
    let next = holder[key as string];
    if (next === null || typeof next !== "object" || Object.keys(next).length === 0) {
      next = typeof keys[depth + 1] === "number" ? [] : {};
      holder[key as string] = next;
    }
    holder = next;
  });
}

/**
 * Every slot the expression at the instance's anchor flows into, judged once:
 * a path that is both an own-field slot and a call-site slot (a whole-map
 * `inputs: !cel`) is held to both declarations and reported once — the
 * call-site judgement when it fails, the own-field one only when it passes. A
 * leaf several conjuncts declare is a slot per declaration, reported for the
 * first it does not fit. Judged under each referrer typing the expression was
 * typed under; a misfit only some of them make names those referrers.
 */
function slotFitAt(
  instance: RelationInstance,
  input: RelationRuleInput,
): Judgement<SlotFit | undefined> {
  // A named shape a slot is read across is a read its stage declares.
  return asking((ask) => withConditions((conditions) => slotFitWith(instance, input, conditions, ask.shape)));
}

/** {@link slotFitAt}, a conditional modifier default's `if` judged by
 *  `conditions` and a named shape read by `namedShape`. The arguments of each
 *  call it holds are compared with their target's contract as a call-site
 *  check compares them. */
function slotFitWith(
  instance: RelationInstance,
  { identity, value, door }: RelationRuleInput,
  conditions: ConditionJudge,
  namedShape: ExternalSchemaResolver,
): Judgement<SlotFit | undefined> {
  const { defs, aliases, aliasesByModule } = door;
  const rootModules = door.rootModules as Set<string>;
  const leaf = instance.anchor;
  const leafPath = pathText(leaf);
  // The way to the leaf, what each object on it holds beside it, and what the
  // leaf's slots read.
  let shown = shownAt(identity, leaf, value, door);
  const readBefore = door.readings?.of(door.subject(), "slotFitReads", () => new Map<string, ReturnType<typeof slotFitReads>>()).get(leafPath);
  const { places, inCall } = readBefore ?? slotFitReads(identity, leaf, shown.manifest, door, { namedShape });
  const read = places.map((keys) => ({ keys, value: door.place(keys) }));
  if (!door.shown && read.length > 0) {
    // Its sites, read above, are remembered by the object they were read over.
    let m = { ...shown.manifest };
    for (const { keys, value } of read) {
      if (keys.length === 0) m = value as Record<string, any>;
      else setAtKeys(m, keys, value);
    }
    shown = new ShownDeclaration(m);
  }
  const manifest = shown.manifest as ResourceManifest;
  const name = identity.metadata.name as string;
  const resource = { kind: identity.kind, name };
  const filePath = identity.metadata.source as string | undefined;
  const slots: (JoinSlot & { phase: SlotFitPhase })[] = [];
  let narrowed: ReadonlySet<string> = new Set();
  // A call site reached by two enumerations (a boot target's inline step is a
  // step and a reference slot) contributes each argument leaf once.
  const callSiteSlots = new Map<string, JoinSlot & { phase: SlotFitPhase }>();
  const joinCallSite = (phase: SlotFitPhase, site: CallSiteArguments, label = { kind: identity.kind, name: name ?? "" }) => {
    const enumerated = new Set(callSiteSlots.keys());
    for (const slot of celValueSlotsAt(leaf, site.values, site.schema, site.path, namedShape)) {
      if (enumerated.has(slot.path)) continue;
      const joined = { manifest, resource: label, filePath, ...slot, callTarget: site.targetLabel, phase };
      if (!callSiteSlots.has(slot.path)) callSiteSlots.set(slot.path, joined);
      slots.push(joined);
    }
  };

  // Its own fields: what its kind's schema, an import's need and input
  // entries, a child application's inputs and `x-telo-value-schema-from`
  // locations declare.
  const declared = door.declared(identity);
  if (declared.status === "ok") {
    const { definition, ownModule, entryScoped } = declared;
    const schema = validationSchemaOfDefinition(definition, door);
    if (Object.keys(schema).length > 0) {
      const own = (at: unknown, slotSchema: Record<string, any>, path = "") => {
        for (const slot of celValueSlotsAt(leaf, at, slotSchema, path, namedShape)) {
          slots.push({ manifest, resource, filePath, ...slot, phase: "own" });
        }
      };
      own(manifest, schema);
      // An import's field-by-field need supply is typed by the TARGET's need
      // type, which the import's own schema cannot know.
      const needSlots = shown.of("needSlots", () =>
        importNeedsSlotSchema(
          manifest,
          (module, kind) => declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(kind),
          (kind) => defs.resolve(kind),
        ),
      );
      if (needSlots) own(manifest, needSlots);
      // An import's `variables:` / `secrets:` are typed by the library's
      // declared entries.
      const inputSlots = shown.of("inputSlots", () =>
        !ownModule || rootModules.has(ownModule) ? door.importInputsSchema(manifest) : undefined,
      );
      if (inputSlots) own(manifest, inputSlots);
      // A child application's inputs are typed by what the child declares.
      const childSlots = shown.of("childSlots", () => (entryScoped ? door.applicationInputsSchema(manifest, schema) : undefined));
      if (childSlots) own(manifest, childSlots);
      // A whole-value chain to an input the configuration decides is held to
      // its slot as that literal, so its site is not judged here.
      narrowed = shown.of(
        "narrowed",
        () => withNarrowedLiterals(manifest as Record<string, unknown>, door.narrowing?.(ownModule, importPathOf(manifest))?.chains).paths,
      );
      // An `x-telo-value-schema-from` slot's expressions, each held to the
      // type its location reaches.
      const valueSites = shown.of("valueSites", () => {
        const valueSchemaHost = valueSchemaHostOf(
          analyzerContractScope(defs, aliases, { aliasesByModule, rootModules, libraries: door.libraries }, door.requests, conditions),
        );
        return argumentPlaces(valueSchemaSites(manifest, schema, { types: door.requests, valueSchemaHost }), (site) => parseKeys(site.path));
      });
      for (const site of valueSites(leaf)) own(site.value, site.schema, site.path);
    }
  }

  // A template's top-level `inputs:` against its dispatch target's contract.
  if (identity.kind === "Telo.Definition") {
    const templateInputs = shown.of("templateInputs", () =>
      templateCallSite(manifest, {
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        types: door.requests,
        conditions,
        resolveTarget: () => undefined,
      }),
    );
    if (templateInputs?.contract) {
      joinCallSite("template", {
        path: templateInputs.path,
        values: templateInputs.values,
        schema: templateInputs.contract.schema,
        targetLabel: (templateInputs.invoke.name ?? templateInputs.invoke.kind) as string,
      });
    }
  }

  // A template's `observed:` against the observed state it publishes.
  if (identity.kind === "Telo.Definition" && leaf[0] === OBSERVED_MAPPING_FIELD) {
    const scope = declaringModuleScope(identity.metadata.module as string | undefined, aliases, {
      aliasesByModule: aliasesByModule as Map<string, AliasResolver>,
      rootModules,
    });
    const resolveDef: DefResolver = (kind) => defs.resolve(scope.resolveKind(kind) ?? kind) ?? defs.resolve(kind);
    const status = effectiveStatusSchema(manifest as unknown as ResourceDefinition, resolveDef);
    const observed = (manifest as Record<string, unknown>)[OBSERVED_MAPPING_FIELD];
    if (status) {
      for (const slot of celValueSlotsAt(leaf, observed, status, OBSERVED_MAPPING_FIELD, namedShape)) {
        slots.push({ manifest, resource, filePath, ...slot, phase: "template" });
      }
    }
  }

  // The argument maps of its calls: a reference slot's `inputs:` and a step's.
  // The calls themselves are judged by their own groups.
  if (typeof name === "string" && inCall) {
    const ctx = doorCallContext(door, leaf, conditions);
    const caller = identityManifest(identity) as Record<string, any>;
    const argumentMapsOf = (call: CallSite): CallSiteArguments[] => {
      const argumentMaps: CallSiteArguments[] = [];
      checkCallSite(call, caller, door.requests, defs, aliases, doorScopes(door), conditions, undefined, argumentMaps);
      return argumentMaps;
    };
    const calls = shown.of("calls", () => {
      const effective = defs.effectiveSchemaOf(namedDeclarationDefinition(identity, door)) as Record<string, any> | undefined;
      return {
        slots: argumentPlaces(defs.referenceSites(manifest, aliases, aliasesByModule), (site) => {
          const inputs = slotInputsPath(site);
          return inputs === undefined ? undefined : parseKeys(inputs);
        }),
        steps: effective ? stepItemPlaces(manifest, effective) : () => [],
        maps: new Map<object, CallSiteArguments[]>(),
      };
    });
    const mapsAt = (place: object, callOf: () => CallSite | undefined): readonly CallSiteArguments[] => {
      let known = calls.maps.get(place);
      if (!known) {
        const call = callOf();
        calls.maps.set(place, (known = call ? argumentMapsOf(call) : []));
      }
      return known;
    };
    const argumentMaps = [
      ...calls.slots(leaf).flatMap((site) =>
        mapsAt(site, () => {
          const inputs = slotInputsPath(site)!;
          const invoke = site.data;
          const values = valueAtKeys(manifest, parseKeys(inputs));
          if (!invoke || typeof invoke !== "object" || Array.isArray(invoke)) return undefined;
          if (!values || typeof values !== "object" || Array.isArray(values)) return undefined;
          return callSiteAt("slot", inputs, values as Record<string, any>, invoke as Record<string, any>, caller, ctx);
        }),
      ),
      ...calls.steps(leaf).flatMap((step) => mapsAt(step, () => stepCallSiteOf(step.item, caller, ctx))),
    ];
    for (const site of argumentMaps) joinCallSite("calls", site);
  }
  return slotFitVerdict(instance, identity, value, door, slots, narrowed, callSiteSlots, namedShape);
}

/** The first slot the expression at the instance's anchor does not fit. */
function slotFitVerdict(
  instance: RelationInstance,
  identity: DeclarationIdentity,
  value: unknown,
  door: RelationDoor,
  slots: readonly (JoinSlot & { phase: SlotFitPhase })[],
  narrowed: ReadonlySet<string>,
  callSiteSlots: ReadonlyMap<string, JoinSlot & { phase: SlotFitPhase }>,
  namedShape: ExternalSchemaResolver,
): Judgement<SlotFit | undefined> {
  const leaf = instance.anchor;
  const leafPath = pathText(leaf);
  const facts = door.facts(leaf);
  const judgeSlot = (slot: JoinSlot): Judgement<AnalysisDiagnostic | undefined> => {
    const expression = facts?.source ?? "";
    const variants = facts?.variants;
    if (!variants) {
      return judgeSlotWith(
        slot,
        {
          type: facts?.type,
          ...(facts?.checkedType ? { checkedType: facts.checkedType } : {}),
          literal: facts?.literal,
          produced: facts?.produced,
          origins: facts?.origins as readonly SlotOrigin[] | undefined,
        },
        expression,
        namedShape,
      );
    }
    return mapJudgement(
      joinJudgements(variants.map((each) => judgeSlotWith(slot, each as CelSiteFacts, expression, namedShape))),
      (found) => {
        const verdicts = variants.map((each, index) => ({ label: each.label, verdict: found[index] }));
        const misfits = verdicts.filter((v) => v.verdict !== undefined);
        if (misfits.length === 0) return undefined;
        const first = misfits[0]!.verdict!;
        if (misfits.length === verdicts.length && misfits.every((v) => v.verdict!.message === first.message)) return first;
        const labels = misfits.map((v) => v.label).filter((l): l is string => l !== undefined);
        return labels.length === 0 ? first : { ...first, message: `${first.message} (as ${labels.join(", ")} references it)` };
      },
    );
  };
  const evalSites = slotRuleSites(identity, door);
  const delegated = evalSites !== undefined && celEvalModeAt(evalSites, leafPath) === "delegated";
  const callSiteVerdicts = new Map<JoinSlot, AnalysisDiagnostic | undefined>();
  const callSiteVerdict = (slot: JoinSlot): Judgement<AnalysisDiagnostic | undefined> =>
    callSiteVerdicts.has(slot)
      ? callSiteVerdicts.get(slot)
      : mapJudgement(judgeSlot(slot), (verdict) => {
          callSiteVerdicts.set(slot, verdict);
          return verdict;
        });
  // Each slot in turn; the first the expression does not fit is the finding.
  const from = (index: number): Judgement<SlotFit | undefined> => {
    const unmarked = slots[index];
    if (!unmarked) return undefined;
    const slot =
      delegated && unmarked.callTarget === undefined ? { ...unmarked, delegated: true as const } : unmarked;
    if (narrowed.has(slot.path)) return from(index + 1);
    // An `!interpolate` is text whatever its holes hold, and its type is the
    // placeholder's to judge: here, that a computed string has no format.
    if (isTaggedSentinel(value) && value.engine === interpolateEngine.name) {
      const reason = computedFormatMisfit(slot.schema, namedShape);
      if (reason === undefined) return from(index + 1);
      const finding = relationFindingAt(
        identity,
        "CEL_TYPE_ERROR",
        `CEL at '${slot.path}': the text ${reason}.`,
        slot.path,
        false,
        slot.path,
      );
      return { phase: slot.phase, finding };
    }
    if (slot.callTarget !== undefined) {
      return mapJudgement(callSiteVerdict(slot), (verdict) =>
        verdict ? { phase: slot.phase, finding: { diagnostic: verdict, judgedAt: slot.path } } : from(index + 1),
      );
    }
    const twin = callSiteSlots.get(slot.path);
    return mapJudgement(twin ? callSiteVerdict(twin) : undefined, (twinVerdict) => {
      if (twinVerdict) return from(index + 1);
      return mapJudgement(judgeSlot(slot), (verdict) =>
        verdict ? { phase: slot.phase, finding: { diagnostic: verdict, judgedAt: slot.path } } : from(index + 1),
      );
    });
  };
  return from(0);
}

/** Which definition a declaration's own checks read, in `world`. */
function declaredDefinitionOfWorld(world: OwnCheckWorld, m: ResourceManifest): DeclaredDefinition {
  return declaredDefinitionOf(m, world.declaredScope);
}

/** Whether a declaration is written in the entry's own modules, as a module
 *  call's owner is told. */
function isOwnedByEntry(manifest: ResourceManifest, rootModules: ReadonlySet<string>): boolean {
  const key = declaringModuleKey(manifest);
  return key === ROOT_MODULE_KEY || rootModules.has(key);
}

/** An own-check finding without the group and origin its key routed it by. */
function withoutOwnTags(d: AnalysisDiagnostic): AnalysisDiagnostic {
  const data = d.data as { ownGroup?: string; ownOrigin?: string; ownForm?: FormSite } | undefined;
  if (data?.ownGroup === undefined) throw new Error("internal: an own-check finding names no group.");
  const { ownGroup, ownOrigin, ownForm, ...rest } = data;
  const without = { ...d, data: rest as DiagnosticData };
  return ownForm ? refusalOf(without, ownForm) : without;
}

/** Whether `m` is one of the entry's own modules' declarations. */
function isEntryDeclaration(m: ResourceManifest, rootModules: ReadonlySet<string>): boolean {
  return isEntryOwned(m, rootModules);
}

/** One inline declaration extraction left in place at a reference slot: its
 *  kind, whether it can be instantiated, and its config, recursively. */
function nestedInlineChecks(instance: RelationInstance, { identity, value, door }: RelationRuleInput): Judgement<RelationFinding[]> {
  const declared = door.declared(identity);
  if (declared.status !== "ok" || !door.defs.effectiveSchemaOf(declared.definition)) return [];
  const { scopeResolver } = declared;
  const { defs, aliases } = door;
  // An inline kind resolves in the parent resource's scope: directly, through
  // the owning module's aliases, then through the root's — read with the
  // schema its instances are written against.
  const definitionOf = (kind: string) => {
    const direct = defs.resolve(kind);
    if (direct) return direct;
    const viaScope = scopeResolver?.resolveKind(kind);
    if (viaScope) {
      const scoped = defs.resolve(viaScope);
      if (scoped) return scoped;
    }
    const viaRoot = aliases.resolveKind(kind);
    return viaRoot ? defs.resolve(viaRoot) : undefined;
  };
  const lookup = (kind: string) => {
    const definition = definitionOf(kind);
    return (
      definition && {
        kind: definition.kind,
        metadata: definition.metadata,
        schema: defs.effectiveSchemaOf(definition) as Record<string, any> | undefined,
      }
    );
  };
  return mapJudgement(
    validateNestedInline(
      value as Record<string, any>,
      pathText(instance.anchor),
      {
        resource: { kind: identity.kind, name: identity.metadata.name as string },
        filePath: identity.metadata.source as string | undefined,
        scope: scopeResolver ?? aliases,
        unlabelled: isJudgedDeclaration(identity),
      },
      lookup,
      door.requests,
      (canonical) => userFacingImplementationsOf(canonical, scopeResolver ?? aliases, defs),
    ),
    (found) => found.map((diagnostic) => ({ diagnostic, judgedAt: (diagnostic.data as { path?: string }).path ?? "" })),
  );
}

/** The browser entries of the module that declared `m` — its module doc's
 *  `exports.browser`. A declaration with no module stamp is the entry's. */
function browserEntriesIn(
  types: DeclarationRequests,
  m: ResourceManifest,
  rootModules: ReadonlySet<string>,
): readonly BrowserEntry[] {
  const module = (m.metadata as { module?: string } | undefined)?.module;
  const doc = types
    .moduleDocuments()
    .find((candidate) =>
      module === undefined ? rootModules.has(moduleIdentityOfDocument(candidate)!) : moduleIdentityOfDocument(candidate) === module,
    );
  return doc ? readBrowserEntries(doc).entries : [];
}


/** A forward view an analysis holds, with the consumer its findings are
 *  reported at — and, where the analysis does not hold that consumer (a view
 *  held as a region of the union), the consumer's own origin. */
interface ViewOrigin {
  readonly view: ResourceManifest;
  readonly root: ResourceManifest;
  readonly rootOrigin?: string;
}

/** Whether an origin {@link originsOf} gives is a forward view's. */
function isViewOrigin(origin: string): boolean {
  return (JSON.parse(origin) as unknown[])[0] === "view";
}

/** The written place each of `manifests` is reported at — its root's, through
 *  the placement of the world judging it — the identity a key's findings
 *  carry. A forward view, whose root names nothing written, is known by its
 *  consumer's origin and the body entries leading to it; any other manifest
 *  whose root no finding could name, by its own identity. */
/**
 * How the unions a schema key of `site` validates are decided: the union at
 * the site's root reading each carved site by its contribution, each union
 * site above it by the outcome it selected (a final key) or for what the site
 * contributes to each branch (a contribution key). Every place is found in
 * each manifest of the key's region by its union path at the witness: the
 * declaration's own manifest at its root, a declaration extraction drew out of
 * it beneath the place it was written at.
 */
function unionPlanOf(
  setup: KeySetup,
  site: OwnSite,
  witness: World,
  request: OwnUnionRequest,
  region: { readonly manifests: readonly ResourceManifest[] },
): { plan: UnionPlan; outcomes: Record<string, UnionOutcome>; contributions: Record<string, CarveSummary> } {
  const projected = (keys: readonly (string | number)[]) => {
    const place = placeByUnionKeys(setup.union, site.declaration, keys, witness);
    return place.present ? place.at : undefined;
  };
  const siteAt = projected(site.unionKeys);
  const ancestors = request.ancestors.map((ancestor) => ({ ...ancestor, at: projected(ancestor.unionKeys) }));
  const identity = (m: unknown) => {
    const value = m as { kind?: unknown; metadata?: { name?: unknown } } | null;
    return JSON.stringify([value?.kind, value?.metadata?.name]);
  };
  // Where each manifest of the region stands in the declaration's own.
  const bases = new Map<string, readonly (string | number)[]>();
  const byIdentity = new Map(region.manifests.map((m) => [identity(m), m]));
  const baseOf = (m: ResourceManifest, seen: Set<ResourceManifest>): readonly (string | number)[] | undefined => {
    const id = identity(m);
    if (bases.has(id)) return bases.get(id);
    if (m === region.manifests[0]) {
      bases.set(id, []);
      return [];
    }
    const origin = (m.metadata as { xTeloOrigin?: { parentKind?: unknown; parentName?: unknown; keysFromParent?: (string | number)[]; pathFromParent?: string } } | undefined)
      ?.xTeloOrigin;
    if (!origin || seen.has(m)) return undefined;
    const parent = byIdentity.get(JSON.stringify([origin.parentKind, origin.parentName]));
    const parentBase = parent ? baseOf(parent, new Set(seen).add(m)) : undefined;
    const keys = origin.keysFromParent ?? (typeof origin.pathFromParent === "string" ? parseKeys(origin.pathFromParent) : undefined);
    if (!parentBase || !keys) return undefined;
    const base = [...parentBase, ...keys];
    bases.set(id, base);
    return base;
  };
  const pointerOf = (keys: readonly (string | number)[]) =>
    keys.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
  const placesMemo = new WeakMap<object, UnionPlaces | null>();
  const outcomes: Record<string, UnionOutcome> = {};
  const contributions: Record<string, CarveSummary> = {};
  const settle = <T>(table: Record<string, T>, key: string, value: T, what: string) => {
    if (key in table && JSON.stringify(table[key]) !== JSON.stringify(value)) {
      throw new Error(`internal: the ${what} ${key} of own-check site ${site.id} was judged two ways in one key.`);
    }
    table[key] = value;
  };
  const plan: UnionPlan = {
    carveOf: carveOfStandIn,
    placesIn(root) {
      if (root === null || typeof root !== "object") return undefined;
      const known = placesMemo.get(root);
      if (known !== undefined) return known ?? undefined;
      const manifest = byIdentity.get(identity(root));
      const base = manifest ? baseOf(manifest, new Set()) : undefined;
      const within = (keys: readonly (string | number)[] | undefined) =>
        base && keys && keys.length >= base.length && base.every((key, i) => String(key) === String(keys[i]))
          ? pointerOf(keys.slice(base.length))
          : undefined;
      const places = new Map<string, { site: string; forced?: ReadonlyMap<string, UnionOutcome> }>();
      const rootPlace = within(siteAt);
      if (site.union && rootPlace !== undefined) places.set(rootPlace, { site: site.id });
      for (const ancestor of ancestors) {
        const at = within(ancestor.at);
        if (at === undefined) continue;
        places.set(at, { site: ancestor.site, ...(ancestor.outcomes ? { forced: new Map(Object.entries(ancestor.outcomes)) } : {}) });
      }
      const found = places.size === 0 ? null : { ...(rootPlace !== undefined ? { region: rootPlace } : {}), places };
      placesMemo.set(root, found);
      return found ?? undefined;
    },
    summary: (carve, slot) => request.root?.get(carve)?.[slot],
    recordOutcome: (signature, outcome) => settle(outcomes, signature, outcome, "union"),
    recordContribution: (slot, summary) => settle(contributions, slot, summary, "contribution to"),
  };
  return { plan, outcomes, contributions };
}

function originsOf(
  manifests: readonly ResourceManifest[],
  placed: (found: AnalysisDiagnostic[]) => AnalysisDiagnostic[],
  views: readonly ViewOrigin[] = [],
): Map<ResourceManifest, string> {
  const probed = [...new Set([...manifests, ...views.filter((v) => v.rootOrigin === undefined).map((v) => v.root)])];
  const probes: AnalysisDiagnostic[] = probed.map((m, i) => ({
    severity: DiagnosticSeverity.Hint,
    code: `${PLACEMENT_PROBE}:${i}`,
    source: SOURCE,
    message: "",
    data: {
      resource: { kind: m.kind, name: m.metadata?.name as string },
      filePath: (m.metadata as { source?: string } | undefined)?.source,
      path: "",
    },
  }));
  const out = new Map<ResourceManifest, string>();
  for (const at of placed(probes)) {
    const m = probed[Number(String(at.code).slice(PLACEMENT_PROBE.length + 1))]!;
    const data = at.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown };
    out.set(m, JSON.stringify([data.resource?.kind, data.resource?.name, data.filePath, data.path]));
  }
  for (const { view, root, rootOrigin } of views) {
    if (out.has(view)) continue;
    out.set(view, JSON.stringify(["view", rootOrigin ?? out.get(root) ?? null, viewChainOf(view, root)]));
  }
  for (const m of manifests) {
    if (!out.has(m)) {
      out.set(m, JSON.stringify(["unplaced", m.kind, m.metadata?.name, (m.metadata as { source?: unknown }).source]));
    }
  }
  return new Map(manifests.map((m) => [m, out.get(m)!]));
}

/** One mapping from a rule declaration issue to a diagnostic — shared by the
 *  declaration check and the later check of the functions a condition calls, so
 *  a repair is carried by both. */
function ruleIssueDiagnostic(issue: ResourceRuleIssue | ReferrerRuleIssue): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: issue.code,
    source: SOURCE,
    message: issue.message,
    data: {
      resource: { kind: issue.manifest.kind, name: issue.manifest.metadata?.name as string },
      filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
      path: issue.path,
      ...(issue.fix ? { fix: issue.fix } : {}),
    },
  };
}

/**
 * Collect every field annotated with `x-telo-error-context` anywhere in a
 * definition schema (resolving local `$ref`s into `$defs`, cycle-safe), mapping
 * the annotated field name to its declared error-shape schema. The field name
 * is matched against CEL paths so the context applies at any nesting depth under
 * that field — e.g. `error` inside a `catch:` nested inside another `try:`. No
 * specific field name (or `Telo.Sequence`) is hardcoded; any composer that tags
 * its error-bearing branch fields opts in the same way.
 */
/** A pure-CEL leaf and the schema of the field it sits in. */
export interface CelValueSlot {
  readonly path: string;
  readonly schema: Record<string, any>;
}

/** Recursively walk `data`+`schema` together, collecting every pure CEL leaf
 *  with the schema of the field holding it.
 *
 *  Type *checking* is deliberately not done here. It belongs to the templating
 *  engine, which owns the expression's syntax and now runs it once against the
 *  environment typed for that path; checking again here would mean two verdicts
 *  from two environments about one expression — which is exactly how an opaque
 *  "no matching overload" used to survive next to the diagnostic that explained
 *  it. What this walk supplies is the half the engine cannot know: the declared
 *  type of the slot the value flows into. The comparison happens once both are
 *  in hand (`judgeSlot`, the join after the CEL walk). A reference is followed
 *  on the way down — a document-local one against the root of the document the
 *  walk is in, a named shape through `external`, which makes that shape the
 *  document — and each slot's schema is returned as the shape it names, read
 *  against that same root (`referenced-shape.ts`). A member or item is read
 *  from every `allOf` conjunct that declares it, so a leaf several declare is
 *  returned once per declaration and must fit each. A leaf whose schema recurses
 *  in place is no slot: the schema is refused where it is declared, and nothing
 *  is held to it. */
function collectCelValueSlots(
  data: unknown,
  schema: Record<string, any>,
  path: string,
  external: ExternalSchemaResolver,
): CelValueSlot[] {
  return heldSlots(declaredCelSlots(data, schema, path, schema, external), external);
}

/** {@link collectCelValueSlots} for the leaf at the keys `leaf` of the
 *  declaration holding `data` at `path`: the way to it walked, nothing beside
 *  it. */
function celValueSlotsAt(
  leaf: readonly (string | number)[],
  data: unknown,
  schema: Record<string, any>,
  path: string,
  external: ExternalSchemaResolver,
): CelValueSlot[] {
  const at = parseKeys(path);
  if (!isAtOrAbove(at, leaf)) return [];
  const leafPath = pathText(leaf);
  const declared = declaredCelSlots(data, schema, path, schema, external, undefined, leaf.slice(at.length));
  return heldSlots(declared.filter((slot) => slot.path === leafPath), external);
}

const heldSlots = (slots: readonly DeclaredCelSlot[], external: ExternalSchemaResolver): CelValueSlot[] =>
  slots
    .filter((slot) => !slot.root || !reachesInPlaceCycle(slot.schema, slot.root, external))
    .map((slot) => ({
      path: slot.path,
      schema: namedSlotShape(slot, external),
    }));

/** A pure-CEL leaf with the schema node declared for it, as written, and the
 *  root of the document that node sits in. With no root the schema is already
 *  the shape it names. */
interface DeclaredCelSlot extends CelValueSlot {
  readonly root?: Record<string, any>;
}

const namedSlotShape = (slot: DeclaredCelSlot, external: ExternalSchemaResolver) =>
  slot.root ? shapeNamedBy(slot.schema, slot.root, external) : slot.schema;

/** A schema node with the root of the document it sits in. */
interface DeclaringNode {
  readonly schema: Record<string, any>;
  readonly root: Record<string, any>;
}

/** The node and every `allOf` conjunct beneath it, each read as the shape it
 *  names in the document that declares it. A value satisfies all of them, so
 *  what any one declares for a member holds for that member. */
function conjunctsOf(
  node: DeclaringNode,
  external: ExternalSchemaResolver,
  seen = new Set<object>(),
): DeclaringNode[] {
  if (seen.has(node.schema)) return [];
  seen.add(node.schema);
  const out = [node];
  for (const member of Array.isArray(node.schema.allOf) ? node.schema.allOf : []) {
    if (member === null || typeof member !== "object" || Array.isArray(member)) continue;
    out.push(...conjunctsOf(resolveRefIn(member, node.root, external), external, seen));
  }
  return out;
}

const isSchemaNode = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `openUnions` holds the unions entered at this same value: one met again there
 *  — a schema recursing in place, refused where it is declared — adds nothing.
 *  Given `toward`, only the member on the way to the leaf at those keys of
 *  `data` is entered. */
function declaredCelSlots(
  data: unknown,
  raw: Record<string, any>,
  path: string,
  base: Record<string, any>,
  external: ExternalSchemaResolver,
  openUnions: ReadonlySet<unknown> = new Set(),
  toward?: readonly (string | number)[],
): DeclaredCelSlot[] {
  const slots: DeclaredCelSlot[] = [];

  // A tag whose produced type is fixed (`!interpolate`, `!literal`, an embed)
  // is checked against the slot through its placeholder; only a `!cel` value's
  // type — and a `!path`'s — is the expression's own. An `!interpolate`'s slot is
  // listed for the one judged as a computed string, in a delegated field.
  if (isTaggedSentinel(data)) {
    if ((data.engine === CEL_ENGINE || data.engine === PATH_ENGINE || data.engine === interpolateEngine.name) && raw) slots.push({ path, schema: raw, root: base });
    return slots;
  }
  const { schema, root } = resolveRefIn(raw, base, external);

  // A union has no `items` / `properties` of its own: continue through the ONE
  // branch the value was written against — the selection the placeholder walk
  // and the kernel's pre-validation strip make. Where several branches fit, no
  // branch is guessed: each leaf is held to the union of what every fitting
  // branch declares at its path, so it is refused only when none accepts it.
  if (data !== null && typeof data === "object") {
    const fits = fittingUnionBranches(schema, data, root, external);
    if (fits && fits.length > 1) {
      const union: unknown = schema.oneOf ?? schema.anyOf;
      if (openUnions.has(union)) return slots;
      const open = new Set(openUnions).add(union);
      const byPath = new Map<string, DeclaredCelSlot[]>();
      for (const branch of fits) {
        for (const slot of declaredCelSlots(data, branch, path, root, external, open, toward)) {
          const held = byPath.get(slot.path) ?? [];
          if (!held.some((other) => other.schema === slot.schema)) held.push(slot);
          byPath.set(slot.path, held);
        }
      }
      for (const [slotPath, held] of byPath) {
        if (held.length === 1) {
          slots.push(held[0]!);
          continue;
        }
        // Each alternative is read in its own document before they are joined.
        slots.push({
          path: slotPath,
          schema: { anyOf: held.map((slot) => namedSlotShape(slot, external)) },
        });
      }
      return slots;
    }
  }
  const selected = selectUnionBranch(schema, data, root, external);
  const resolved = selected === schema ? { schema, root } : resolveRefIn(selected, root, external);
  // A structural shape's members are slots typed as the written value decides them —
  // a member argument applying where a sibling member is present or absent.
  const shape =
    data !== null && typeof data === "object" && !Array.isArray(data)
      ? structuralShapeSchema(resolved.schema, data)
      : undefined;
  const entered = shape ? { schema: shape, root: resolved.root } : resolved;
  const conjuncts = conjunctsOf(entered, external);
  const onward = toward?.slice(1);
  // What each conjunct declares for one child; where none declares it, the
  // `undeclared` reading, in the document that reading was written in.
  const childSlots = (
    child: unknown,
    childPath: string,
    declaredBy: (conjunct: DeclaringNode) => readonly unknown[],
    undeclared: DeclaringNode,
  ): DeclaredCelSlot[] => {
    const declaring = conjuncts.flatMap((conjunct) =>
      declaredBy(conjunct)
        .filter(isSchemaNode)
        .map((schema) => ({ schema, root: conjunct.root })),
    );
    if (declaring.length === 0) {
      return declaredCelSlots(child, undeclared.schema, childPath, undeclared.root, external, undefined, onward);
    }
    return declaring.flatMap((node) => declaredCelSlots(child, node.schema, childPath, node.root, external, undefined, onward));
  };

  if (Array.isArray(data)) {
    for (const i of toward ? toward.slice(0, 1).map(Number) : data.keys()) {
      slots.push(
        ...childSlots(data[i], `${path}[${i}]`, (conjunct) => [conjunct.schema.items], {
          schema: {},
          root: entered.root,
        }),
      );
    }
  } else if (data !== null && typeof data === "object") {
    const entries = toward
      ? toward.slice(0, 1).flatMap((key) => (Object.hasOwn(data, key) ? [[String(key), (data as Record<string, unknown>)[key]] as const] : []))
      : Object.entries(data as Record<string, unknown>);
    // An object of a value type's members: each member is a slot of its own, typed
    // by the member's schema with the slot's argument laid over it.
    const members = membersSlotOf(entered.schema);
    if (members) {
      const schemas = memberSlotSchemas(members);
      for (const [k, v] of entries) {
        if (!schemas[k]) continue;
        slots.push(...declaredCelSlots(v, schemas[k]!, appendConcreteKey(path, k), schemas[k]!, external, undefined, onward));
      }
      return slots;
    }
    // A member is held to its own property and every pattern its name matches; one
    // neither declares is a map value, typed by the first conjunct that says what
    // one is and read in that conjunct's own document.
    const mapConjunct = conjuncts.find((conjunct) =>
      isSchemaNode(conjunct.schema.additionalProperties),
    );
    const mapValue: DeclaringNode = mapConjunct
      ? { schema: mapConjunct.schema.additionalProperties, root: mapConjunct.root }
      : { schema: {}, root: entered.root };
    for (const [k, v] of entries) {
      slots.push(
        ...childSlots(
          v,
          appendConcreteKey(path, k),
          (conjunct) => [
            (conjunct.schema.properties as Record<string, unknown> | undefined)?.[k],
            ...Object.entries(isSchemaNode(conjunct.schema.patternProperties) ? conjunct.schema.patternProperties : {})
              .filter(([source]) => schemaPatternRefusal(source, "u") === undefined && schemaPattern(source, "u").test(k))
              .map(([, schema]) => schema),
          ],
          mapValue,
        ),
      );
    }
  }

  return slots;
}

export interface StaticAnalyzerOptions {
  celHandlers?: CelHandlers;
}

/**
 * Where a finding about a template definition as written is in its body, from
 * the entry it is at — by its name, or its `resources:` item under none — or in
 * its `base:` mapping, by union keys: each option of a choice it passes left
 * out, as a forward view's places are. Undefined anywhere else.
 */
function writtenBodyPlace(definition: ResourceManifest, path: string): string | undefined {
  const keys = parseConcretePath(path);
  const { resources: entries, base } = definition as { resources?: unknown; base?: unknown };
  const mapped = keys?.[0] === "base" && !Array.isArray(entries);
  if (!keys || (!mapped && (keys[0] !== "resources" || typeof keys[1] !== "number" || !Array.isArray(entries)))) return undefined;
  let node: unknown = mapped ? base : (entries as unknown[])[keys[1] as number];
  let at = mapped ? 1 : 2;
  let entry: string | undefined = mapped ? "base" : undefined;
  const inner: (string | number)[] = [];
  for (;;) {
    if (entry === undefined && inner.length === 0) {
      const name = (node as { metadata?: { name?: unknown } } | undefined)?.metadata?.name;
      if (typeof name === "string") entry = name;
    }
    const tag = expansionTagLabel(node);
    if (tag === "!if" && (keys[at] === "then" || keys[at] === "else")) {
      node = (node as Record<string, unknown>)[keys[at]!];
      at++;
      continue;
    }
    if (tag === "!switch" && keys[at] === "cases" && typeof keys[at + 1] === "string") {
      node = ((node as { cases?: Record<string, unknown> }).cases ?? {})[keys[at + 1] as string];
      at += 2;
      continue;
    }
    if (tag === "!switch" && keys[at] === "default") {
      node = (node as Record<string, unknown>).default;
      at++;
      continue;
    }
    if (tag !== undefined || at >= keys.length) break;
    const key = keys[at]!;
    inner.push(key);
    node = node !== null && typeof node === "object" ? (node as Record<string | number, unknown>)[key] : undefined;
    at++;
  }
  return at < keys.length ? undefined : joinConcretePath(entry ?? pathText(keys.slice(0, 2)), pathText(inner));
}

/**
 * The covers of what a template definition's own check makes at its body
 * entries, of every family: a finding a forward view's body place yields at a
 * consumer — same code, same place in the entry — holds only where the
 * definition's own finding does not, its condition composed through the view's
 * binding. Keyed per entry of each written definition.
 */
function definitionBodyCovers(
  findings: readonly { readonly diagnostic: AnalysisDiagnostic; readonly condition: Condition }[],
  definitions: readonly ResourceManifest[],
  space: ConditionSpace,
): RefusalCover[] {
  const written = new Map<string, ResourceManifest>();
  for (const definition of definitions) {
    if (definition.kind !== "Telo.Definition") continue;
    const meta = definition.metadata as { name?: unknown; source?: unknown } | undefined;
    written.set(coverKey("Telo.Definition", meta?.name, meta?.source), definition);
  }
  const held = new Map<string, { writtenBy: { name: unknown; source: unknown }; place: string; code: string; condition: Condition }>();
  for (const { diagnostic, condition } of findings) {
    // A rule verdict's carrier is no finding: what it decides covers by itself.
    if (condition === FALSE || diagnostic.code === RESOURCE_RULE_REPORT) continue;
    const data = diagnostic.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown } | undefined;
    if (data?.resource?.kind !== "Telo.Definition" || typeof data.path !== "string") continue;
    const definition = written.get(coverKey("Telo.Definition", data.resource.name, data.filePath));
    const place = definition && writtenBodyPlace(definition, data.path);
    if (place === undefined) continue;
    const key = JSON.stringify([data.resource.name, data.filePath, place, String(diagnostic.code)]);
    const known = held.get(key);
    if (known) known.condition = space.or(known.condition, condition);
    else {
      held.set(key, {
        writtenBy: { name: data.resource.name, source: data.filePath },
        place,
        code: String(diagnostic.code),
        condition,
      });
    }
  }
  return [...held.values()].map(({ writtenBy, place, code, condition }) => {
    const byView = new Map<ViewBinding | undefined, Condition>();
    return {
      declarations: [bodyEntryCoverKey({ writtenBy, place })],
      covers: (d: AnalysisDiagnostic) => {
        const written = provenanceOf(d)?.bodyEntry?.found;
        if (!written || String(d.code) !== code) return FALSE;
        let where = byView.get(written.binding);
        if (where === undefined) byView.set(written.binding, (where = composedThrough(condition, written.binding, space)));
        return where;
      },
    };
  });
}

/** The space of an analysis holding no choice. */
const NO_CHOICE_SPACE = new ConditionSpace([]);

/** What the plain driver's run refuses covers, where the run holds. */
interface RunRefusals {
  covers(holds: { readonly condition: Condition }): RefusalCover[];
}

function runRefusals(
  refused: readonly { readonly holder: ResourceManifest; readonly path: string }[],
  own: readonly AnalysisDiagnostic[],
): RunRefusals {
  const exempt = new Set(own.map(diagnosticIdentity));
  return { covers: (holds) => expansionCovers(refused, holds, (d) => exempt.has(diagnosticIdentity(d))) };
}

/** A kind document's findings against the schema of its built-in entry. */
function validateScopedKindDocument(defs: DefinitionRegistry, aliases: AliasResolver, member: ResourceManifest, kind: KindDocumentKind): SchemaValidationOutcome {
  const definition = defs.resolve(kind);
  if (!definition) throw new Error(`the built-in kind '${kind}' is not registered`);
  const schema = validationSchemaOfDefinition(definition, { defs, aliases });
  const standIns: StandIns = new Map();
  return defs.validateResourceConfig(
    substituteDecodedCelFields(member, schema, undefined, {
      standIns,
      external: (ref) => defs.schemaForId(ref),
    }),
    schema,
    standIns,
  );
}

export class StaticAnalyzer {
  private readonly celEnv: CelEnvironment;
  /** The host handlers this analyzer's CEL environment was built with. */
  readonly celHandlers: CelHandlers | undefined;

  constructor(options: StaticAnalyzerOptions = {}) {
    this.celHandlers = options.celHandlers;
    this.celEnv = buildCelEnvironment(options.celHandlers);
  }

  /**
   * Run static analysis over a flattened manifest list.
   *
   * **Contract**: every non-system manifest (anything outside `Telo.Definition`,
   * `Telo.Abstract`) must carry `metadata.source` (non-empty string) and
   * `metadata.sourceLine` (number). The dedup that backs
   * `DUPLICATE_RESOURCE_NAME` reads those fields to tell a pipeline echo
   * apart from a genuine collision, and downstream diagnostic positioning
   * depends on them too. Real callers stamp positions already (the `Loader`,
   * `flattenForAnalyzer`, telo studio's `emitDocsFor`, the VSCode
   * extension). Programmatic callers — tests, ad-hoc scripts — should pass
   * their inputs through `withSyntheticPositions(...)` before calling
   * `analyze()`. A missing position throws a clear error rather than
   * silently producing wrong diagnostics.
   */
  analyze(
    manifests: ResourceManifest[],
    options?: AnalysisOptions,
    registry?: AnalysisRegistry,
    zoneExportCache?: ZoneExportCache,
  ): AnalysisDiagnostic[] {
    const registration = registerDefinitions(manifests, registry ?? new AnalysisRegistry(), options?.moduleDocuments);
    return this.analyzeRegistered(manifests, options, registration, zoneExportCache);
  }

  /**
   * {@link analyze} over a set whose declaration plane `registration` already
   * registered — the graph entry point's form, where registration runs before
   * flatten. Registers nothing.
   */
  analyzeRegistered(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache?: ZoneExportCache,
  ): AnalysisDiagnostic[] {
    return this.withinAnalysis(manifests, options, registration, () => {
      const found = this.analyzeFindings(manifests, options, registration, zoneExportCache);
      return this.order.sort([...found, ...unreportedReferenceFindings(this.unresolvedReferences, found)]);
    });
  }

  /** `body`, run as the analysis of `manifests`: its findings' order, its
   *  unresolved references and the scopes its kinds are spelled in. */
  private withinAnalysis<T>(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    body: () => T,
  ): T {
    assertManifestPositions(manifests);
    for (const manifest of manifests) recordDocumentPlaces(manifest);
    const outer = this.order;
    const outerUnresolved = this.unresolvedReferences;
    this.order = new FindingOrder(manifests, options?.positions);
    this.unresolvedReferences = [];
    const registered = registration.registry._context();
    const scopes = {
      aliases: registered.aliases!,
      aliasesByModule: registered.aliasesByModule!,
      rootModules: registration.rootModules as Set<string>,
      moduleNameOf: (identity: string) => registration.registry.moduleNameOf(identity),
      upgradeClauseAt: (file: string) => registration.registry.upgradeClauseAt(file),
    };
    try {
      return withKindScopes(scopes, body);
    } finally {
      this.order = outer;
      this.unresolvedReferences = outerUnresolved;
    }
  }

  /**
   * Judges `document` as one more declaration of the module instance
   * `placement` names, inside the analysis of `load`: every check that applies
   * to it, and every relation it takes part in, against the registration the
   * load's analysis read. References at its reference slots arrive resolved
   * and bound, as a host's crossing resolved them; a document that writes no
   * name is given one no finding shows. Every validator it compiles for a
   * schema the registry does not hold is dropped when it returns.
   *
   * `untrusted` judges a document a person outside the application wrote (a
   * stored declaration): its CEL reads only its kind's own bindings and `clock`
   * and calls no module function, and its texts are written in the root
   * Application's `lang:`.
   *
   * `standIns` fills each slot it names with a target known only by kind and
   * contract (`target-stand-in.ts`), whatever the document holds there: the
   * slot is judged against it as against a declaration of that kind holding
   * that contract, and a message names it as the target.
   *
   * A rule not checked to its end is an error at the document, its code in the
   * finding's `rule`: one that failed is `…_RULE_INVALID`, one that spent its
   * budget — or all of them theirs — `PREPARED_LIMIT_EXCEEDED`. One skipped
   * over an expression is judged by {@link judgeEvaluatedRules}.
   */
  judgeDeclaration(
    load: JudgedLoad,
    document: ResourceManifest,
    placement: DeclarationPlacement,
    judgement?: DeclarationJudgement,
  ): DeclarationFinding[] {
    return this.judgedFindings(load, document, placement, judgement)!;
  }

  /**
   * The findings of {@link judgeDeclaration} once `document` was evaluated:
   * `found`, with the verdict of every rule it skipped judged on the values the
   * document's creation gave its expressions. Call it with what
   * `judgeDeclaration` was called with, when that found no error and the
   * document was evaluated, and refuse the document on an error it answers.
   *
   * `evaluated` is the document as its creation evaluated it, inline
   * declarations in place; its text records are read as their texts. An
   * expression still in it (one evaluated per call) and a stand-in have no
   * value, so a rule reading one stays skipped. `found` itself is answered
   * where no rule was skipped, or no expression got a value.
   */
  judgeEvaluatedRules(
    load: JudgedLoad,
    document: ResourceManifest,
    placement: DeclarationPlacement,
    judgement: DeclarationJudgement | undefined,
    found: readonly DeclarationFinding[],
    evaluated: ResourceManifest,
  ): readonly DeclarationFinding[] {
    const ruleOf = (finding: DeclarationFinding) => (finding.diagnostic.data as { rule?: string } | undefined)?.rule;
    const rules = new Set(
      found.flatMap((finding) =>
        finding.code === "RESOURCE_RULE_SKIPPED" || finding.code === "REFERRER_RULE_SKIPPED" ? (ruleOf(finding) ?? []) : [],
      ),
    );
    if (rules.size === 0) return found;
    const judged = this.judgedFindings(load, document, placement, judgement, { evaluated, rules });
    if (!judged) return found;
    const settled = (finding: DeclarationFinding): boolean => rules.has(ruleOf(finding) ?? "");
    return [...found.filter((finding) => !settled(finding)), ...judged.filter(settled)];
  }

  /** One judgement of `document` — with `settled`, by those rules alone and on
   *  its evaluated values, undefined where no expression of it got one. */
  private judgedFindings(
    load: JudgedLoad,
    document: ResourceManifest,
    placement: DeclarationPlacement,
    judgement: DeclarationJudgement | undefined,
    settled?: { readonly evaluated: ResourceManifest; readonly rules: ReadonlySet<string> },
  ): DeclarationFinding[] | undefined {
    const { judged, generated, standIns } = judgedCopy(load, document, placement, judgement?.standIns);
    if (settled) {
      const defs = load.registration.registry._context().definitions!;
      const sitesOf = (kind: string) => governedCelEvalSites(defs.resolve(kind), defs, defs.shapeLookup);
      if (placeEvaluatedValues(judged, settled.evaluated, sitesOf) === 0) return undefined;
    }
    const population = judgementPopulation(load, judged);
    if (judgement?.peer) for (const m of population.manifests) if (population.peer(m)) judgement.peer(m);
    const manifests = [...population.manifests, ...standIns, judged, ...population.standIns];
    const registration: DefinitionRegistration = load.registration.rootModules.has(placement.module)
      ? load.registration
      : { ...load.registration, rootModules: new Set([...load.registration.rootModules, placement.module]) };
    const options: AnalysisOptions = {
      moduleDocuments: load.moduleDocuments,
      ...(load.applicationSources ? { applicationSources: load.applicationSources } : {}),
    };
    const derivations = this.loadDerivations(load, options, registration, placement);
    return withJudgementValidators(() => {
      assertManifestPositions(manifests);
      recordDocumentPlaces(judged);
      const order = new FindingOrder(manifests, undefined);
      const outer = this.order;
      const outerUnresolved = this.unresolvedReferences;
      const outerPeer = this.judgedPeer;
      this.order = order;
      this.unresolvedReferences = [];
      this.judgedPeer = population.peer;
      try {
        const reading = {
          untrusted: judgement?.untrusted === true,
          lang: moduleLangOf(load.manifests.find((m) => m.kind === "Telo.Application")),
          peer: population.peer,
          ruleCost: judgement?.ruleCost ?? new JudgementRuleCost(),
          ...(settled ? { onlyRules: settled.rules } : {}),
        };
        const found = withJudgementReading(reading, () =>
          this.choiceFreeFindings(manifests, manifests, options, registration, undefined, derivations),
        );
        const findings = order.sort([...found, ...unreportedReferenceFindings(this.unresolvedReferences, found)]);
        return judgementFindings(findings, generated, standIns.map((m) => m.metadata!.name as string));
      } finally {
        this.order = outer;
        this.unresolvedReferences = outerUnresolved;
        this.judgedPeer = outerPeer;
      }
    });
  }

  private readonly derivationsByLoad = new DerivationsByLoad();
  /** Each registry's documents a run registered the named shapes of. */
  private readonly shapesRegistered = new WeakMap<AnalysisRegistry, WeakSet<ResourceManifest>>();

  /** What every judgement within `load` derives from it alone. */
  private loadDerivations(
    load: JudgedLoad,
    options: AnalysisOptions,
    registration: DefinitionRegistration,
    placement: DeclarationPlacement,
  ): LoadDerivations {
    const ctx = registration.registry._context();
    const { definitions: defs, aliases, aliasesByModule } = { definitions: ctx.definitions!, aliases: ctx.aliases!, aliasesByModule: ctx.aliasesByModule! };
    const rootModules = new Set(registration.rootModules);
    const library = load.registration.rootModules.has(placement.module) ? undefined : placement.module;
    return this.derivationsByLoad.of(load.manifests, library, defs.generation, () => {
      // Every named shape the load declares, registered as a run over its set does.
      const covered = this.shapesRegistered.get(registration.registry);
      if (!covered || !load.manifests.every((m) => covered.has(m))) {
        this.withinAnalysis(load.manifests, options, registration, () =>
          this.analyzeConfiguration(load.manifests, { ...options, skipValidation: true }, registration),
        );
      }
      return {
        libraryShapes: once(() => libraryNamedShapes(options, defs, aliases, aliasesByModule, rootModules)),
        zoneSeeds: once(() => requirementSeeds(load.moduleDocuments, defs, aliases, aliasesByModule, undefined)),
        applicationTexts: once(() =>
          applicationTexts({
            manifests: assembleAnalyzedSet(load.manifests, defs, aliases, aliasesByModule).allManifests as ResourceManifest[],
            rootModules,
            resolveDef: moduleScopedDefResolver<ResourceDefinition>(defs, aliases, { aliasesByModule, rootModules }),
            kinds: defs,
            moduleDocuments: load.moduleDocuments,
            moduleCallNames: moduleCallNamesByModule(load.manifests),
            schemaForId: (id) => defs.schemaForId(id),
            accepts: (fragment, value) => defs.validateResourceConfig(value, TEXT_FRAGMENT_SCHEMAS[fragment]),
          }),
        ),
      };
    });
  }

  /** The findings of one run over a set no choice varies, finished; with
   *  `judging`, a declaration judgement's over what its load derives once. */
  private choiceFreeFindings(
    manifests: ResourceManifest[],
    declarations: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache: ZoneExportCache | undefined,
    judging: LoadDerivations | undefined,
  ): AnalysisDiagnostic[] {
    const run = this.analyzeConfiguration(manifests, options, registration, zoneExportCache, judging);
    if (run.loadReads) this.readsByRegistration.set(registration, run.loadReads);
    return finishFindings(
      run.diagnostics.map((diagnostic) => ({ diagnostic, condition: TRUE })),
      {
        space: NO_CHOICE_SPACE,
        universe: TRUE,
        dimensions: [],
        unmerged: true,
        settling: () => {
          throw new Error("internal: a choice-free analysis settles its rule verdicts as its run reads them.");
        },
        ...(run.ruleReports ? { runSettling: run.ruleReports } : {}),
        covers: [
          ...run.refusals.flatMap((refusals) => refusals.covers({ condition: TRUE })),
          ...bodyEntryCovers(),
          ...definitionBodyCovers(
            [...run.diagnostics, ...(run.dependencyDefinitionFindings ?? [])].map((diagnostic) => ({ diagnostic, condition: TRUE })),
            declarations,
            NO_CHOICE_SPACE,
          ),
        ],
      },
    );
  }

  /** The unresolved references the running analysis's CEL registrations met. */
  private unresolvedReferences: UnresolvedSchemaReference[] = [];

  /** The order the running analysis reports in, which its selections read. */
  private order: FindingOrder = new FindingOrder([], undefined);

  /** In a declaration judgement, the declarations whose rules' sets the judged
   *  one may join. */
  private judgedPeer: ((m: ResourceManifest) => boolean) | undefined;

  private analyzeFindings(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache?: ZoneExportCache,
  ): AnalysisDiagnostic[] {
    const within = options?.within ?? {};
    // Every `!if` / `!switch` outside a template body: the configurations they
    // read, and the branch each takes in each. Every check runs once over
    // all of them, and each finding is labelled with the configurations it holds in.
    const documents = manifests.filter(isExpansionSentinel);
    const declarations = documents.length > 0 ? manifests.filter((m) => !isExpansionSentinel(m)) : manifests;
    const written = inAnalysisStage("choices", () => readChoices(declarations, documents));
    const templated = declarations.some(holdsTemplateConstructs);
    const dependencyTemplates = (options?.moduleDocuments ?? []).some((d) => d.manifests.some(holdsTemplateConstructs));
    if (
      written.sites.length === 0 &&
      !templated &&
      !dependencyTemplates &&
      !manifests.some(holdsTemplateConstructs)
    ) {
      restrictConfigurations([], within, NO_CHOICE_SPACE);
      return this.choiceFreeFindings(manifests, declarations, options, registration, zoneExportCache, undefined);
    }
    const read = inAnalysisStage("choices", () => this.readConfigurations(manifests, options, registration, written));
    const { choices } = read;
    const scopeRegistry = read.registry;
    const scope = scopeRegistry._context();
    // A dependency's definition is expanded too, so its body is typed with its
    // bindings in scope, and what is found in it is its own module's to report.
    const entryModules = new Set(
      declarations.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m) as string),
    );
    const isOwnDefinition = (m: ResourceManifest) => isEntryOwned(m, entryModules);
    // The definitions the analysis reads: the entry's own and each
    // dependency's it reaches. Ownership decides only what is reported.
    const { reached, templates, space } = inAnalysisStage("definitions", () => {
      const reached = reachedDefinitionsOf(manifests, scopeRegistry, options?.moduleDocuments);
      // Every template definition's body, read once with no consumer.
      const templates = readTemplatesOf(declarations, scopeRegistry, choices, reached);
      const space = analysisSpace(choices.dimensions, templates);
      // Each body read once, over its definition's dimensions of that space:
      // every way of deciding it a key reads is its projection.
      templates?.lift(space);
      return { reached, templates, space };
    });
    // The configurations `within` keeps, as a condition, labelled among
    // themselves. The union holds every configuration's expansion whatever
    // `within` keeps, so a branch no configuration takes is read at its own
    // baseline. The configurations kept are the care set of every key some
    // configuration holds: what they do not vary its door holds fixed, and its
    // condition holds only among them.
    const restricted = restrictConfigurations(choices.dimensions, within, space);
    const universe = restricted.condition;
    /** The first configuration kept, a lifted pass's base world. */
    const firstConfiguration = space.firstAssignment(universe) as Assignment;
    // Every CEL site, judged once per key: a context judges a site in a
    // configuration its key's condition holds in.
    const moduleNames = moduleCallNamesByModule(manifests);
    /** The definition a declaration's kind names, read in the module `within`
     *  was written in. */
    const definitionOf = (declaration: Record<string, any>, within: ResourceManifest): ResourceDefinition | undefined => {
      const ctx = scopeRegistry._context();
      const kind = declaration.kind;
      if (typeof kind !== "string") return undefined;
      const metadata = (declaration.metadata as Record<string, unknown> | undefined) ?? within.metadata;
      return definitionInScope(ctx.definitions!, kind, metadata, ctx.aliases!, ctx.aliasesByModule ?? new Map()) as
        | ResourceDefinition
        | undefined;
    };
    const registeredDefinition: DefResolver = (kind) => {
      const ctx = scopeRegistry._context();
      return ctx.definitions!.resolve(ctx.aliases!.resolveKind(kind) ?? kind) ?? ctx.definitions!.resolve(kind);
    };
    const scopedDefinitions = moduleScopedDefResolver<ResourceDefinition>(
      scopeRegistry._context().definitions!,
      scopeRegistry._context().aliases,
      {
        aliasesByModule: scopeRegistry._context().aliasesByModule ?? new Map(),
        rootModules: entryModules,
        libraries: libraryDeclarations(options?.moduleDocuments ?? []),
      },
    );
    // The union of every configuration's expansion, and name resolution over
    // it, each built once.
    const conditioned = options?.skipValidation
      ? undefined
      : inAnalysisStage("union", () =>
          this.configurationUnion(manifests, choices, read.refused, scopeRegistry, space, templates, options?.moduleDocuments),
        );
    const union = conditioned?.union;
    const viewEvaluated = conditioned?.views;
    const liftedConsumers = conditioned?.consumers;
    if (union) {
      assertInvariantKindDocuments(union);
      reportAnalysisReading({ union, universe });
    }
    // The named shapes no configuration varies are the shared registry's; the
    // others are withheld — a key reaches one only through its door.
    const scopeDefs = scopeRegistry._context().definitions!;
    const isNamedShape = (m: ResourceManifest): boolean => kindRole(definitionOf(m, m), (k) => scopeDefs.resolve(k)) === "Telo.Type";
    // A warm boot (`skipValidation`) judges nothing, but promotes the same
    // shapes a cold one does: classified over the union all the same.
    const shapeUnion =
      union ??
      (options?.skipValidation
        ? expandUnion(manifests, space, choices.branchConditions(space), (sentinel) => read.refused.has(sentinel), true, choices.unreachable)
        : undefined);
    // The one reader of the named shapes over every configuration.
    const shapeReader = shapeUnion
      ? inAnalysisStage("namedShapes", () => {
          const ctx = scopeRegistry._context();
          const scope = { defs: scopeDefs, aliases: ctx.aliases!, aliasesByModule: ctx.aliasesByModule ?? new Map(), rootModules: entryModules };
          return new NamedShapeReader({
            space,
            universe,
            declarations: shapeUnion.declarations
              .filter((declaration) => isNamedShape(declaration.manifest))
              .map((declaration) => ({
                manifest: declaration.manifest,
                condition: declaration.condition,
                project: (read) => {
                  const projected = shapeUnion.projectBy(declaration.manifest, read);
                  return projected.present ? (projected.value as ResourceManifest) : undefined;
                },
              })),
            scope,
            libraries: libraryNamedShapes(options, scopeDefs, scope.aliases, scope.aliasesByModule, scope.rootModules),
            declarationsAt: (read) =>
              shapeUnion.declarations.flatMap((declaration) => {
                if (!read.holds(declaration.condition)) return [];
                const projected = shapeUnion.projectBy(declaration.manifest, read);
                return projected.present ? [projected.value as ResourceManifest] : [];
              }),
          });
        })
      : undefined;
    /** Whether some configuration varies the named shape at `id`: the reader
     *  holds more than one class of it, or none somewhere. */
    const shapeVaries = (id: string): boolean => shapeReader !== undefined && shapeReader.varies(id);
    const variantShapes = inAnalysisStage("namedShapes", () => {
      const varying = shapeReader ? shapeReader.declaredIds().filter(shapeVaries) : [];
      // The shared registry holds each shape no configuration kept varies, as
      // the reader's one class of it.
      for (const id of shapeReader?.declaredIds() ?? []) {
        if (shapeVaries(id)) continue;
        const held = shapeReader!.classes(id)[0];
        if (held) scopeDefs.registerNamedTypeSchema(id, held.schema);
      }
      scopeDefs.withholdShapes(varying);
      return varying;
    });
    /** A named shape some configuration varies, as `witness` holds it: the
     *  reader's class there; in a branch no configuration takes, its
     *  declaration with the branch forced, canonical in its module, its parents
     *  folded as the registry folds them. */
    // Keyed by what the witness holds, never by its object: every key carries
    // a witness of its own, and most hold one of a few configurations.
    const witnessShapes = new Map<string, (module: string, name: string) => Record<string, any> | undefined>();
    const sentinelIds = new WeakMap<object, number>();
    let nextSentinelId = 0;
    const witnessKey = (witness: World): string => {
      const forced = [...(witness.forcing ?? [])].map(([sentinel, branch]) => {
        let id = sentinelIds.get(sentinel as object);
        if (id === undefined) sentinelIds.set(sentinel as object, (id = nextSentinelId++));
        return `${id}=${JSON.stringify(branch)}`;
      });
      return `${assignmentKey(witness.assignment)}|${forced.join(",")}`;
    };
    const shapeAtWitness = (ref: string, witness: World): Record<string, any> | undefined => {
      if (!witness.forcing || witness.forcing.size === 0) {
        return shapeReader!.classAt(ref, {
          holds: (held) => union!.space.holds(held, witness.assignment),
          taken: () => {
            throw new Error("internal: a named shape's class is read by its condition alone.");
          },
        })?.schema as Record<string, any> | undefined;
      }
      const key = witnessKey(witness);
      let folded = witnessShapes.get(key);
      if (!folded) {
        const ctx = scopeRegistry._context();
        const scope = {
          defs: scopeDefs,
          aliases: ctx.aliases!,
          aliasesByModule: ctx.aliasesByModule ?? new Map(),
          rootModules: entryModules,
        };
        const present: ResourceManifest[] = [];
        for (const declaration of union!.declarations) {
          const m = declaration.manifest;
          if (!isNamedShape(m)) continue;
          if (!takenAt(union!.space, declaration.condition, declaration.path, witness.assignment, witness.forcing)) continue;
          present.push(union!.project(m, witness.assignment, witness.forcing).value as ResourceManifest);
        }
        folded = configuredNamedShapes(
          present,
          scope,
          libraryNamedShapes(options, scopeDefs, scope.aliases, scope.aliasesByModule, scope.rootModules),
          () =>
            union!.declarations.flatMap((declaration) =>
              takenAt(union!.space, declaration.condition, declaration.path, witness.assignment, witness.forcing)
                ? [union!.project(declaration.manifest, witness.assignment, witness.forcing).value as ResourceManifest]
                : [],
            ),
        );
        witnessShapes.set(key, folded);
      }
      const named = parseCanonicalTypeSchemaId(ref)!;
      return folded(named.moduleName, named.typeName);
    };
    /** The declarations `witness` holds, as named requests. */
    const witnessRequests = new Map<string, DeclarationRequests>();
    const requestsAtWitness = (witness: World): DeclarationRequests => {
      const key = witnessKey(witness);
      let requests = witnessRequests.get(key);
      if (!requests) {
        const held = union!.declarations
          .filter((declaration) => takenAt(union!.space, declaration.condition, declaration.path, witness.assignment, witness.forcing))
          .map((declaration) => union!.project(declaration.manifest, witness.assignment, witness.forcing).value as ResourceManifest);
        witnessRequests.set(key, (requests = listRequests(held, { derivedShapes: scopeDefs.derivedShapeLookup })));
      }
      return requests;
    };
    /** A named shape some configuration varies, with every option of each
     *  declaration's choices kept — what a reader finding relation sites walks. */
    let everyOptionShapes: ReturnType<typeof configuredNamedShapes> | undefined;
    const censusShape = (ref: string): Record<string, any> | undefined => {
      if (!everyOptionShapes) {
        const ctx = scopeRegistry._context();
        const scope = {
          defs: scopeDefs,
          aliases: ctx.aliases!,
          aliasesByModule: ctx.aliasesByModule ?? new Map(),
          rootModules: entryModules,
        };
        const every = union!.declarations.map((declaration) => ({
          shape: isNamedShape(declaration.manifest),
          manifest: everyOptionOf(declaration.manifest) as ResourceManifest,
        }));
        everyOptionShapes = configuredNamedShapes(
          every.filter((each) => each.shape).map((each) => each.manifest),
          scope,
          libraryNamedShapes(options, scopeDefs, scope.aliases, scope.aliasesByModule, scope.rootModules),
          () => every.map((each) => each.manifest),
        );
      }
      const named = parseCanonicalTypeSchemaId(ref)!;
      return everyOptionShapes(named.moduleName, named.typeName);
    };
    try {
      const keySetup: KeySetup | undefined = union
        ? inAnalysisStage("keyParts", () =>
            this.keySetup(
              manifests,
              options,
              scopeRegistry,
              read.expansion,
              templates,
              union,
              choices,
              shapeReader!,
              variantShapes,
              censusShape,
              universe,
              reached,
            ),
          )
        : undefined;
      const { bodyUnits, liftedBodies } = inAnalysisStage("templateBodies", () => ({
        bodyUnits: new Map((templates?.definitions ?? []).map((d) => [d, templateBodyUnits(d, templates!, space)])),
        liftedBodies: bodyBlindDefinitions(declarations, templates, reached),
      }));
      const solution = !union
        ? undefined
        : inAnalysisStage("celSiteSolve", () => solveCelSites({
            union,
            names: keySetup!.names,
            universe,
            choices,
            moduleNamesOf: (m) => moduleCallNamesOf(moduleNames, m),
            callClass: (caller, qualified, wit) =>
              keySetup!.functions.callClassAt(caller, qualified, {
                holds: (held) => space.holds(held, wit.assignment),
                taken: () => {
                  throw new Error("internal: a call's class is read by its condition alone.");
                },
              }),
            scopeFieldsOf: (holder) => {
              const ctx = scopeRegistry._context();
              return scopeFieldsOf(ctx.definitions!, holder, ctx.aliases!, ctx.aliasesByModule ?? new Map());
            },
            environmentContextOf: (environment) => scopeRegistry._context().definitions!.environment(environment)?.context,
            schemaOf: (declaration, within) =>
              scopeRegistry._context().definitions!.effectiveSchemaOf(definitionOf(declaration, within)) as
                | Record<string, any>
                | undefined,
            definitionOf: (declaration, within) =>
              definitionOf(declaration, within) as unknown as Record<string, any> | undefined,
            projectionDeclarerOf: (definition) =>
              scopeRegistry._context().definitions!.effectiveKindOf(definition as ResourceDefinition | undefined)
                ?.projectionDeclarer as Record<string, any> | undefined,
            shapeOf: (ref, witness) =>
              parseCanonicalTypeSchemaId(ref) && shapeVaries(ref)
                ? shapeAtWitness(ref, witness)
                : (scopeDefs.schemaForId(ref) as Record<string, any> | undefined),
            shapeNameOf: (ref) => parseCanonicalTypeSchemaId(ref)?.typeName ?? parseTeloTypeRef(ref)?.typeName,
            ...(shapeReader ? { namedShapes: shapeReader } : {}),
            shapeInstanceOf: (id, within) => {
              const ctx = scopeRegistry._context();
              return shapeInstanceOf(id, within, ctx.definitions!, ctx.aliases!, ctx.aliasesByModule ?? new Map());
            },
            isNamedShape,
            scopeAt: (declaration, unionKeys, witness) => keySetup!.parts.scopeSiteAt(declaration, unionKeys, witness),
            moduleForAlias: (alias, within) =>
              moduleAliasScope(within.metadata, scopeRegistry._context().aliases!, scopeRegistry._context().aliasesByModule ?? new Map())
                .moduleForAlias(alias),
            kindContractOf: (declaration, within, direction) =>
              effectiveContractField(definitionOf(declaration, within), registeredDefinition, direction),
            mayReportObservedState: (kind, within) => {
              const definition = definitionOf({ kind }, within);
              if (!definition) return false;
              const reports = analyzedKind(scopedDefinitions, scopeRegistry._context().definitions!, kind, within.metadata?.module as string | undefined);
              if (reports.status || reports.reading) return true;
              // A template body may stand up a resource that reports.
              return [definition, ...ancestorChain(definition, registeredDefinition)].some((d) =>
                TEMPLATE_BODY_FIELDS.some((field) => (d as unknown as Record<string, unknown>)[field] !== undefined),
              );
            },
            evaluatedBeforeForward: viewEvaluated!,
            reportsObservedState: (present, witness) => this.reportsObservedStateAt(keySetup!, present, witness),
            bodySites: templateBodySites(
              keySetup!.kindsAndImports.map((d) => d.manifest).filter((m) => m.kind === "Telo.Definition" && reached.has(m)),
              templates,
              space,
              this.bodySitePlaces(keySetup!, universe),
              universe,
            ),
            bodyUnits,
            judgeKey: (request) => this.judgeKey(keySetup!, request),
            judgeEmptyKey: (request) => this.judgeEmptyKey(keySetup!, request),
            judgeSharedKey: (request) => this.judgeSharedKey(keySetup!, request),
            releaseRegions: (declaration) => keySetup!.parts.releaseRegions(declaration),
            ownSchemas: {
              rootOf: (value, within) => {
                const definition = definitionOf(value, within);
                return definition ? (scopeDefs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
              },
              invariantShape: (ref) =>
                parseCanonicalTypeSchemaId(ref) && !shapeVaries(ref)
                  ? (scopeDefs.schemaForId(ref) as Record<string, any> | undefined)
                  : undefined,
              relatesRoot: (declaration) => {
                const manifest = declaration.manifest;
                if (manifest.kind === "Telo.Import") return true;
                // A named shape's `anyOf` branches are checked against each other.
                if (namedShapeScope(manifest, { defs: scopeDefs, aliases: scope.aliases!, aliasesByModule: scope.aliasesByModule ?? new Map(), rootModules: entryModules } as OwnCheckWorld)) return true;
                const definition = definitionOf(manifest as unknown as Record<string, any>, manifest);
                const schema = definition ? scopeDefs.effectiveSchemaOf(definition) : undefined;
                // A callable's signature relates its entries to each other.
                return (
                  (schema !== undefined && readApplicationSourceSlot(schema as Record<string, any>) !== undefined) ||
                  (definition !== undefined && isCallableKind(definition, registeredDefinition))
                );
              },
              nestedPlacesOf: (declaration) => keySetup!.referrers.nestedPlacesOf(declaration),
            },
            referrers: keySetup!.referrers,
            judgeOwnKey: (request) => this.judgeOwnKey(keySetup!, request),
            judgeEmptyOwnKey: (request) => this.judgeEmptyOwnKey(keySetup!, request),
            readsBeyondPresence: (request) => readsBeyondPresence(keySetup!, request),
            relationGroups: RELATION_GROUPS,
            uncarvedGroups: UNCARVED_GROUPS,
            relationAnchors: (group, declaration, unionKeys, witness) => {
              // Where nothing varies a declaration's root region is its part.
              const part =
                unionKeys.length === 0 && !space.varies && !keySetup!.views.has(declaration)
                  ? { manifests: keySetup!.parts.partAt(declaration, witness).manifests, at: [] }
                  : keySetup!.parts.regionAt(declaration, unionKeys, witness);
              return withCensusShapes(keySetup!, () =>
                reachAt(keySetup!, witness, () =>
                  instancesIn(readerOf(group), part.manifests, part.at, keyReaderScope(keySetup!))
                    .map((each) => each.anchor)
                    .filter((anchor) => !inUnreadBody(keySetup!, declaration, anchor)),
                ),
              );
            },
            slotCutsAt: (declaration, witness) => slotCutsAt(keySetup!, declaration, witness),
            holdsCutPoint: (declaration) => keySetup!.parts.holdsCutPoint(declaration),
            bodyAnchorsAt: (group, declaration, witness) =>
              liftedBodyInstances(keySetup!, group, declaration, witness).anchors,
            writtenBodyKeysAt: (declaration, keys, witness) =>
              writtenBodyKeys(
                keySetup!.parts.regionsAt(declaration, [[]], witness).manifests[0]!,
                keySetup!.parts.bodyOf(declaration.manifest, witness),
                keys,
              ),
            relationReads: (group, declaration, unionKeys, witness, carved, whole) => {
              const label = `${declaration.manifest.kind}/${declaration.manifest.metadata?.name}`;
              const instance = (): ReturnType<typeof instancesIn>[number] => {
                if (inLiftedBody(keySetup!, declaration, unionKeys)) return liftedBodyInstance(keySetup!, group, declaration, unionKeys, witness, label).found;
                if (whole) return instanceInWhole(keySetup!, group, declaration, unionKeys, witness, label);
                const part = keySetup!.parts.regionsAt(declaration, [unionKeys], witness, carved);
                return withCensusShapes(keySetup!, () => reachAt(keySetup!, witness, () => instanceAtRoot(group, part, label, keyReaderScope(keySetup!))));
              };
              const found = instance();
              return withCensusShapes(keySetup!, () => reachAt(keySetup!, witness, () => {
                const reads = readerOf(group).reads(found.instance, found.region, keyReaderScope(keySetup!));
                const at = (keys: readonly (string | number)[]) => writtenPlaceIn(found, keys);
                const shifted = (found: DependentReads): DependentReads => ({
                  places: found.places.map(at),
                  ...(found.targets ? { targets: found.targets.map((target) => ({ ...target, at: at(target.at) })) } : {}),
                  ...(found.dependent ? { dependent: shiftedRead(found.dependent) } : {}),
                });
                const shiftedRead = (dependent: DependentRead): DependentRead => (place) => shifted(dependent((keys) => place(at(keys))));
                return {
                  ...reads,
                  ...shifted(reads),
                  ...(reads.referrers ? { referrers: reads.referrers.map((read) => ({ ...read, at: at(read.at) })) } : {}),
                };
              }));
            },
            judgeRelationKey: (request) => this.judgeRelationKey(keySetup!, request),
            judgeEmptyRelationKey: (request) => this.judgeEmptyRelationKey(keySetup!, request),
            judgeSharedRelationKey: (request) => this.judgeSharedRelationKey(keySetup!, request),
            judgeRelationSubVerdict: (request) => this.judgeRelationSubVerdict(keySetup!, request),
            judgeRelationPairSubVerdict: (request) => this.judgeRelationPairSubVerdict(keySetup!, request),
          }));
      // The passes that carry conditions, each run once over the union.
      const libraryReferences = new Map<ModuleDocuments, LibraryReferences>();
      let callGraphOfTables: ConditionedCallGraph | undefined;
      // What the consumers' expansion refuses, which covers what else is found there.
      let consumerPass: ReturnType<typeof consumerExpansionPass> | undefined;
      /** What the bodies some declaration runs need of what an import binds openly. */
      let neededReads: readonly NeededRead[] = [];
      let throwsRead: ThrowsReading | undefined;
      const passTables: Record<UnionPassName, PassTable> | undefined = solution
        ? (() => {
            const { defs, aliases, aliasesByModule, rootModules, names, parts } = keySetup!;
            reportConditionedPass("duplicateNames");
            reportConditionedPass("unusedDeclarations");
            reportConditionedPass("sinkAttachment");
            reportConditionedPass("observedStateDeclarations");
            reportConditionedPass("markReach");
            reportConditionedPass("scopedDuplicates");
            reportConditionedPass("scopedSinks");
            reportConditionedPass("cycles");
            reportConditionedPass("rethrowPlacement");
            reportConditionedPass("zoneRequirements");
            reportConditionedPass("zoneViolations");
            reportConditionedPass("durableRegions");
            reportConditionedPass("throwsCoverage");
            reportConditionedPass("resourceInputs");
            reportConditionedPass("optionalInputReferences");
            reportConditionedPass("templateBody");
            reportConditionedPass("needTable");
            reportConditionedPass("texts");
            reportConditionedPass("moduleDocuments");
            reportConditionedPass("kindDocuments");
            reportConditionedPass("scopedKindDocuments");
            reportConditionedPass("expansion");
            reportConditionedPass("importHostPaths");
            reportConditionedPass("moduleCallNames");
            reportConditionedPass("exports");
            reportConditionedPass("callableData");
            reportConditionedPass("scopedCoReferrers");
            reportConditionedPass("unreachedCoReferrers");
            reportConditionedPass("dynamicSelectors");
            reportConditionedPass("observedStateNeverRun");
            reportConditionedPass("targetDuplicates");
            reportConditionedPass("consumerExpansion");
            reportConditionedPass("portBinds");
            reportConditionedPass("portListeners");
            const moduleScopes = { aliasesByModule, rootModules: new Set(rootModules) };
            // One world for every pass's base: where nothing varies, the empty
            // key's, so each declaration's part is read once for all.
            const baseWorld = solution.emptyWitness ?? World.key(firstConfiguration);
            // Where a root module's optional need or resource input is proven present.
            const presentResource = (name: string): Condition =>
              space.some(
                choices.dimensions
                  .filter((d) => (d.input === "needs" && d.needPath?.length === 1 && d.needPath[0] === name) || (d.input === "resources" && d.name === name))
                  .map((d) => space.literal(d.key, d.values.filter((v) => v !== ABSENT && v !== null && v !== undefined))),
              );
            const callGraph = (callGraphOfTables = inAnalysisStage("callGraph", () => conditionedCallGraph({
              union: union!,
              names,
              defs,
              aliases,
              aliasesByModule,
              scopeFieldsOf: (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
              withShapes: (build) => withCensusShapes(keySetup!, build),
              ...(keySetup!.varying ? { varying: keySetup!.varying, holdsCutPoint: (declaration) => keySetup!.parts.holdsCutPoint(declaration) } : {}),
              libraries: options?.moduleDocuments,
              scopedImports: () =>
                (keySetup!.scopedImportIndex ??= scopedImportIndex(
                  union!.declarations,
                  (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                  space,
                )),
            })));
            const resolveMarkDef: DefResolver = importerDefResolver(defs, aliases);
            const unionManifests = union!.declarations.map((d) => d.manifest);
            const regionTables = inAnalysisStage("zoneRegions", () => zoneRegionFindings({
              // A read reaching a time-varying value, as the site judgement typed each
              // expression, class by class of the configurations.
              ...(solution
                ? {
                    timeVaryingAt: (declaration, keys, witness) => {
                      const read = solution.factsAt({ declaration, unionKeys: keys }, witness);
                      return read && { timeVarying: read.facts.some((facts) => facts.timeVarying === true), condition: read.condition };
                    },
                  }
                : {}),
              graph: callGraph,
              dispatchGraph: withConditionedTemplateDispatchEdges(callGraph, union!),
              factsAt: (at, witness) => solution.factsAt(at, witness),
              bodyWriterOf: (view) => {
                const upstream = view.upstream.manifest;
                const definition = definitionResolver(defs, aliases, aliasesByModule)(
                  upstream.kind,
                  upstream.metadata?.module as string | undefined,
                  // A view further out is spelled by its entry's canonical kind.
                  (union!.views as readonly object[]).includes(view.upstream) ? "registered" : undefined,
                );
                const resolve = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, { aliasesByModule, rootModules });
                return definition ? (templateRunnerOf(definition, resolve) as unknown as ResourceManifest | undefined) : undefined;
              },
              declarations: listRequests(unionManifests, { derivedShapes: defs.derivedShapeLookup }),
              external: (ref) => scopeDefs.schemaForId(ref) as Record<string, any> | undefined,
              union: union!,
              defs,
              aliases,
              aliasesByModule,
              rootModules,
              universe,
              moduleCallNames: moduleCallNamesByModule(unionManifests),
              flagsIn: (read) => {
                const functions = keySetup!.functions.at(read);
                return (caller, qualified) => functions.ofCall(caller, qualified);
              },
              deadBranches: choices.unreachable,
            }));
            const kindDocuments = inAnalysisStage("kindDocumentsRead", () =>
              kindDocumentsOf(union!, (d) => (liftedBodies?.has(d.holder) ? withoutTemplateBody(d.holder) : d.manifest)),
            );
            // Every construct the expansion reader refuses is refused as written, the
            // same in every configuration.
            const writtenReading = inAnalysisStage("writtenExpansion", () =>
              readExpansionSites(
                liftedBodies ? declarations.map((m) => (liftedBodies.has(m) ? withoutTemplateBody(m) : m)) : declarations,
                documents,
                defs,
                aliases,
                aliasesByModule,
              ),
            );
            // Every bind endpoint, stamped import input and fed `ports:` entry of the
            // entry's own modules, read by both port passes.
            const portInputs = {
              union: union!,
              graph: callGraph,
              reader: bindReaderOver(defs, aliases, aliasesByModule, new Set(rootModules)),
              rootModules: new Set(rootModules),
              scopedImports: (keySetup!.scopedImportIndex ??= scopedImportIndex(
                union!.declarations,
                (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                space,
              )),
              deadBranches: choices.unreachable,
            };
            // The co-referrer candidates, read once for both passes.
            const coReferrers = coReferrerPasses({
              graph: callGraph,
              defs,
              aliases,
              aliasesByModule,
              rootModules,
              union: union!,
              deadBranches: choices.unreachable,
            });
            // The one start walk of the root module, over the union and at each witness.
            const application = union!.declarations.find(
              (d) =>
                (d.manifest.kind === "Telo.Application" || d.manifest.kind === "Telo.Library") &&
                rootModules.has(moduleIdentityOfDocument(d.manifest)!),
            );
            const bootGraphs = inAnalysisStage("bootGraph", () => {
              const exported = importedExportDeclarations(listRequests(unionManifests), aliases);
              return liftedBootGraphs({
                union: union!,
                graph: withConditionedBodyDispatchEdges(callGraph, union!),
                names,
                application,
                moduleDocuments: options?.moduleDocuments,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                declarationOf: (alias, name) => exported.get(`${alias}.${name}`),
              });
            });
            const boot = application ? { application, graphs: bootGraphs } : undefined;
            return {
              importHostPaths: inAnalysisStage("pass:importHostPaths", () => importHostPathFindings({
                union: union!,
                universe,
                rootModules,
                facts: (at, witness) => solution!.factsAt(at, witness),
                scopedImports: (keySetup!.scopedImportIndex ??= scopedImportIndex(
                  union!.declarations,
                  (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                  space,
                )),
                deadBranches: choices.unreachable,
              })),
              moduleCallNames: inAnalysisStage("pass:moduleCallNames", () => moduleCallNamePass({
                union: union!,
                graph: callGraph,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                shapes: shapeReader!,
                order: this.order,
                deadBranches: choices.unreachable,
              })),
              portBinds: inAnalysisStage("pass:portBinds", () => portBindPass(portInputs)),
              portListeners: inAnalysisStage("pass:portListeners", () => portListenerPass(portInputs)),
              exports: inAnalysisStage("pass:exports", () => exportPass({
                union: union!,
                defs,
                aliases,
                rootModules,
                deadBranches: choices.unreachable,
              })),
              callableData: inAnalysisStage("pass:callableData", () => callableDataPass({
                union: union!,
                graph: callGraph,
                names,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                libraries: keySetup!.libraries,
                moduleDocuments: options?.moduleDocuments ?? [],
                ...(liftedBodies ? { liftedBodies } : {}),
                lifted: { parts, base: baseWorld, bodyUnits },
                universe,
                withShapes: (read) => withCensusShapes(keySetup!, read),
                ...(keySetup!.varying ? { varying: keySetup!.varying } : {}),
                ...(viewEvaluated ? { evaluatedBefore: viewEvaluated } : {}),
                deadBranches: choices.unreachable,
              })),
              scopedCoReferrers: inAnalysisStage("pass:scopedCoReferrers", () => coReferrers.scoped()),
              unreachedCoReferrers: inAnalysisStage("pass:unreachedCoReferrers", () => coReferrers.unreached()),
              dynamicSelectors: inAnalysisStage("pass:dynamicSelectors", () => dynamicSelectorPass({
                union: union!,
                graph: callGraph,
                rootModules,
                deadBranches: choices.unreachable,
              })),
              observedStateNeverRun: inAnalysisStage("pass:observedStateNeverRun", () => {
                return neverRunPass({
                  union: union!,
                  graph: callGraph,
                  universe,
                  candidates: (solution?.emissions() ?? []).filter((each) => candidateOf(each.diagnostic) !== undefined),
                  bodyCandidates: (solution?.bodyKeys ?? []).flatMap(({ site, keys }) =>
                    keys.flatMap((key) =>
                      key.verdict.diagnostics
                        .filter((diagnostic) => candidateOf(diagnostic) !== undefined)
                        .map((diagnostic) => ({
                          definition: site.holder,
                          diagnostic,
                          condition: key.condition,
                          ...(key.bodyDead ? { bodyDead: key.bodyDead } : {}),
                        })),
                    ),
                  ),
                  boot: bootGraphs,
                  deadBranches: choices.unreachable,
                });
              }),
              targetDuplicates: inAnalysisStage("pass:targetDuplicates", () =>
                targetDuplicatePass({
                  union: union!,
                  boot,
                  isEntryTarget: (m) =>
                    typeof m.kind === "string" &&
                    rootModules.has((m.metadata as { module?: string } | undefined)?.module ?? String(application?.manifest.metadata?.name ?? "")) &&
                    moduleAliasScope(m.metadata, aliases, aliasesByModule).resolveKind(m.kind) === "Telo.Target",
                  deadBranches: choices.unreachable,
                }),
              ),
              consumerExpansion: inAnalysisStage("pass:consumerExpansion", () => {
                const consumers = liftedConsumers!;
                const entries = heldEntryImports(
                  union!,
                  new Set(rootModules),
                  (keySetup!.scopedImportIndex ??= scopedImportIndex(
                    union!.declarations,
                    (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                    space,
                  )),
                );
                if (choices.readsOpenBinding([])) neededReads = consumers.openReads(entries).needed;
                const nested = [...consumers.nested.values()].map((n) => n.declaration);
                consumerPass = consumerExpansionPass({
                  union: union!,
                  graph: callGraph,
                  registry: defs,
                  aliases,
                  aliasesByModule,
                  lifted: consumers.lifted,
                  nested: consumers.nested,
                  deadBranches: choices.unreachable,
                  // At a branch no configuration takes, the consumers taken
                  // at its witness, each holding read there.
                  expandAt: (branch) =>
                    consumers.expandIn(
                      (holding) => takenAt(space, holding.condition, holding.path, branch.baseline, branch.forcing),
                      new Set(
                        [...union!.declarations, ...nested]
                          .filter((d) => takenAt(space, d.condition, d.path, branch.baseline, branch.forcing))
                          .map((d) => d.manifest),
                      ),
                    ),
                  libraries: consumers.libraries(entries),
                });
                return consumerPass.table;
              }),
              expansion: fixedPassTable(writtenReading.diagnostics.map((diagnostic) => ({ diagnostic, condition: TRUE }))),
              kindDocuments: inAnalysisStage("pass:kindDocuments", () => kindDocumentFindings(
                kindDocuments,
                {
                  defs,
                  aliases,
                  aliasesByModule,
                  rootModules,
                  shapes: shapeReader!,
                  reach: importReach(declarations, rootModules),
                  moduleDocuments: options?.moduleDocuments ?? [],
                },
                // The registration's findings in the kind documents, which no
                // configuration varies: judged once, as written.
                this.kindRegistrationFindings(declarations, options, registration),
              )),
              moduleDocuments: inAnalysisStage("pass:moduleDocuments", () => moduleDocumentFindings({
                union: union!,
                rootModules,
                defs,
                aliases,
                aliasesByModule,
                kindDocuments,
                moduleDocuments: options?.moduleDocuments ?? [],
                shapes: shapeReader!,
                hostVersions: options?.hostVersions,
                deadBranches: choices.unreachable,
                duplicateAliases: [...registration.duplicateAliases, ...(registration.reexportDuplicates ?? [])],
                nativePaths: registration.nativePathFindings ?? [],
                reach: importReach(declarations, rootModules),
                validateScopedKind: (member, kind) => validateScopedKindDocument(defs, aliases, member, kind),
              })),
              zoneViolations: regionTables.violations,
              durableRegions: regionTables.durable,
              observedStateDeclarations: inAnalysisStage("pass:observedStateDeclarations", () => observedStateDeclarationFindings(manifests)),
              duplicateNames: inAnalysisStage("pass:duplicateNames", () => duplicateNameFindings(union!, this.order)),
              unusedDeclarations: inAnalysisStage("pass:unusedDeclarations", () => unusedDeclarationFindings(manifests)),
              sinkAttachment: inAnalysisStage("pass:sinkAttachment", () => sinkAttachmentFindings(union!, names, defs, aliases, aliasesByModule, rootModules)),
              markReach: inAnalysisStage("pass:markReach", () => markReachFindings({
                union: union!,
                parts,
                names,
                universe,
                rootModules,
                bodyUnits,
                kindRoleOf: (m) =>
                  typeof m.kind === "string"
                    ? kindRole(definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule), resolveMarkDef)
                    : undefined,
                isNamedShape,
                deadBranches: choices.unreachable,
              })),
              cycles: inAnalysisStage("pass:cycles", () => cycleFindings({
                graph: callGraph,
                union: union!,
                names,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                universe,
                withShapes: (read) => withCensusShapes(keySetup!, read),
                deadBranches: choices.unreachable,
              })),
              zoneRequirements: inAnalysisStage("pass:zoneRequirements", () => zoneRequirementFindings({
                graph: withConditionedTemplateDispatchEdges(callGraph, union!),
                shownAs: conditionedViewShownAs(union!),
                union: union!,
                names,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                moduleDocuments: options?.moduleDocuments,
                cache: zoneExportCache,
                deadBranches: choices.unreachable,
              })),
              throwsCoverage: inAnalysisStage("pass:throwsCoverage", () => (throwsRead = throwsReading({
                graph: callGraph,
                union: union!,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                env: this.celEnv,
                libraries: new Map((options?.moduleDocuments ?? []).map((doc) => [doc.module, doc.manifests])),
                deadBranches: choices.unreachable,
                sites: keySetup!.throwsSites,
                ...varyingShapesOf(keySetup!),
                ...(solution?.emptyWitness ? { ladder: () => this.emptyKeyLadder(keySetup!, solution.emptyWitness!) } : {}),
              })).table),
              resourceInputs: inAnalysisStage("pass:resourceInputs", () => mergedPassTables(resourceInputFindings({
                union: union!,
                names,
                parts,
                defs,
                aliases,
                rootModules,
                acceptsKind: (supplied, required, isDeclaration) => kindSatisfies(supplied, required, defs, isDeclaration),
                documents: options?.moduleDocuments ?? [],
                base: baseWorld,
                universe,
              }), this.suppliedInputs({
                union: () => union!,
                manifests: declarations,
                registry: registration.registry,
                rootModules,
                libraries: keySetup!.libraries,
                documents: options?.moduleDocuments ?? [],
                universe,
                scopedImports: () => (keySetup!.scopedImportIndex ??= scopedImportIndex(
                  union!.declarations,
                  (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                  space,
                )),
                ...varyingShapesOf(keySetup!),
                throwersOf: (reference, held) => conditionedThrowers(callGraph, names, aliases, aliasesByModule, throwsRead!, reference, held),
              }))),
              optionalInputReferences: inAnalysisStage("pass:optionalInputReferences", () => optionalInputReferenceFindings({
                graph: callGraph,
                union: union!,
                rootModules,
                present: presentResource,
                omitted: space
                  .atoms(
                    union!.declarations
                    .filter((d) => d.condition !== FALSE && !d.unreachable)
                    .filter((d) => d.manifest.kind === "Telo.Import" || isForwardedDeclaration(d.manifest))
                      // An import's inputs are read once per class of their options.
                      .flatMap((d) =>
                        d.manifest.kind === "Telo.Import"
                          ? importInputClasses(union!, space.and(d.condition, universe), d.manifest).map((c) => c.condition)
                          : [d.condition],
                      ),
                  )
                  .map((atom) => space.and(atom, universe))
                  .filter((atom) => atom !== FALSE)
                  .flatMap((atom) => {
                  // A dependency's references read the imports and the forwarded
                  // documents, which vary where a library's own choice or an
                  // import's inputs do.
                  const assignment = space.firstAssignment(atom) as Assignment;
                  const held = union!.declarations
                    .filter((d) => takenAt(space, d.condition, d.path, assignment))
                    .map((d) => union!.project(d.manifest, assignment).value as ResourceManifest);
                  return this.omittedInputFindings(
                    held,
                    rootModules,
                    registration.registry,
                    options?.moduleDocuments ?? [],
                    space,
                    libraryReferences,
                  ).map((finding) => ({ held: space.and(atom, finding.held), render: finding.render }));
                }),
                deadBranches: choices.unreachable,
              })),
              templateBody: inAnalysisStage("pass:templateBody", () => templateBodyFindings({
                union: union!,
                parts,
                base: baseWorld,
                universe,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                reads: reached.has,
                isOwn: isOwnDefinition,
                bodyUnits,
                writtenEntries: (definition) => writtenBodyEntryNames(templates!.readingOf(definition), { defs, aliases, aliasesByModule }),
                keep: (d) => !holdsRepresentativeKey(d),
              })),
              needTable: inAnalysisStage("pass:needTable", () => needTableFindings({
                union: union!,
                scopedImports: (keySetup!.scopedImportIndex ??= scopedImportIndex(
                  union!.declarations,
                  (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                  space,
                )),
                graph: callGraph,
                parts,
                base: baseWorld,
                universe,
                bodyUnits,
                rootModules,
                scope: {
                  resolveKind: (module, kind) =>
                    declaringModuleScope(module, aliases, moduleScopes).resolveKind(kind),
                  needType: (kind) => needTypeOf(defs.resolve(kind)),
                  isKind: (kind) => defs.resolve(kind) !== undefined,
                  referenceSites: (manifest) => defs.referenceSites(manifest, aliases, aliasesByModule),
                  applicationNeedsFeed: (kind) => {
                    const definition = defs.resolve(kind);
                    return definition ? readApplicationSourceSlot(defs.effectiveSchemaOf(definition))?.feeds.needs : undefined;
                  },
                  runsApplication: (kind) => {
                    const definition = defs.resolve(kind);
                    return definition ? readApplicationSourceSlot(defs.effectiveSchemaOf(definition)) !== undefined : false;
                  },
                },
                libraries: options?.moduleDocuments ?? [],
                presentNeed: presentResource,
                deadBranches: choices.unreachable,
              })),
              texts: inAnalysisStage("pass:texts", () => textFindings({
                union: union!,
                parts,
                names,
                universe,
                bodyUnits,
                base: baseWorld,
                rootModules,
                resolveDef: moduleScopedDefResolver<ResourceDefinition>(defs, aliases, { aliasesByModule, rootModules }),
                kinds: defs,
                moduleCallNames: moduleNames,
                schemaForId: (id, witness) =>
                  (parseCanonicalTypeSchemaId(id) && shapeVaries(id) ? shapeAtWitness(id, witness) : scopeDefs.schemaForId(id)) as
                    | Record<string, any>
                    | undefined,
                accepts: (fragment, value) => defs.validateResourceConfig(value, TEXT_FRAGMENT_SCHEMAS[fragment]),
                libraries: options?.moduleDocuments ?? [],
                facts: (at, witness) => solution!.factsAt(at, witness),
                valueKindOf: (facts) =>
                  facts.checkedType !== undefined && facts.checkedType.kind !== "dyn"
                    ? celTypeValueKind(facts.checkedType)
                    : facts.produced
                      ? schemaValueKind(facts.produced)
                      : undefined,
                bodyWriterOf: (view) => {
                  const upstream = view.upstream.manifest;
                  const definition = definitionInScope<ResourceDefinition>(defs, upstream.kind, upstream.metadata, aliases, aliasesByModule);
                  const resolve = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, { aliasesByModule, rootModules });
                  return definition ? (templateRunnerOf(definition, resolve) as unknown as ResourceManifest | undefined) : undefined;
                },
                deadBranches: choices.unreachable,
                scopeSourceAt: (manifest, path, segments, witness) =>
                  scopePathSchema(manifest, path, segments, {
                    definitionOf: (m) =>
                      definitionInScope<ResourceDefinition>(defs, m.kind, m.metadata, aliases, aliasesByModule),
                    defs,
                    aliases,
                    aliasesByModule,
                    declarations: requestsAtWitness(witness),
                    referenceHost: valueSchemaHostOf(
                      analyzerContractScope(defs, aliases, { aliasesByModule, rootModules }, requestsAtWitness(witness), judgeWithoutShapes),
                    ),
                  }),
              })),
              rethrowPlacement: inAnalysisStage("pass:rethrowPlacement", () => rethrowFindings(
                callGraph,
                rethrowPlacement(defs, aliases, rootModules, { aliasesByModule, rootModules, libraries: keySetup!.libraries }),
                choices.unreachable,
              )),
              ...((members) => ({ scopedDuplicates: members.duplicates, scopedSinks: members.sinks, scopedKindDocuments: members.kindDocuments }))(
                inAnalysisStage("pass:scopedDuplicates", () => scopeMemberFindings({
                  union: union!,
                  parts,
                  universe,
                  rootModules,
                  defs,
                  aliases,
                  aliasesByModule,
                  scopeFieldsOf: (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                  validateKindDocument: (member, kind) => validateScopedKindDocument(defs, aliases, member, kind),
                  nestedOf: (declaration) =>
                    nestedPlacesOf(union!, declaration, (projected, witness) => parts.nestedAt(projected, witness)),
                  deadBranches: choices.unreachable,
                  order: this.order,
                })),
              ),
            };
          })()
        : undefined;
      // The rules no instance exercised, each where it holds.
      let ruleReach: ReturnType<typeof importReach> | undefined;
      const absence = solution
        ? inAnalysisStage("ruleAbsence", () =>
            ruleAbsenceOf(keySetup!, solution, universe, this.order, (ruleReach ??= importReach(manifests, entryModules))),
          )
        : undefined;
      if (absence) reportConditionedPass("ruleAbsence");
      // Every finding, placed where it is written, with where it holds, and
      // what the consumers' expansion refuses.
      const placedFindings: PlacedFinding[] = [];
      const consumerCovers: RefusalCover[] = [];
      const ruleReportsOf = () =>
        new RuleReports((module) => (ruleReach ??= importReach(manifests, entryModules)).of(module), this.order);
      const liveReports = ruleReportsOf();
      const deadReports = new Map<object, RuleReports>();
      /** The world of the run of each branch no configuration takes, and where
       *  its findings may stand. */
      const deadWorlds = new Map<UnreachableBranch, NonNullable<PlacedFinding["dead"]>>();
      const deadWorldOf = (unreachable: UnreachableBranch): NonNullable<PlacedFinding["dead"]> => {
        let world = deadWorlds.get(unreachable);
        if (!world) {
          const holder = unreachable.site.holder;
          const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
          world = {
            world: unreachable,
            place: { holder: { kind: holder.kind ?? expansionTagLabel(holder), name: meta?.name, source: meta?.source }, at: choicePathOf(unreachable.keys) },
          };
          deadWorlds.set(unreachable, world);
        }
        return world;
      };
      const deadWorldOfBranch = (sentinel: object, branch: string) => {
        const unreachable = choices.unreachable.find((u) => u.site.sentinel === sentinel && u.branch === branch);
        if (!unreachable) throw new Error(`internal: a key judged in the branch '${branch}' no configuration takes, which no run of the choice reading reads.`);
        return deadWorldOf(unreachable);
      };
      /**
       * A kind spelled through an alias some of the module's scoped imports carry
       * where they are present: each import's wording where it is the first one
       * present in written order, the finding as judged where none is — in a
       * branch no configuration takes, as its forcing decides.
       */
      const scopedImportParts = (
        diagnostic: AnalysisDiagnostic,
        condition: Condition,
        unreachable: UnreachableBranch | undefined,
      ): { diagnostic: AnalysisDiagnostic; condition: Condition }[] => {
        const { scopedImportOf: of, ...data } = diagnostic.data as { scopedImportOf?: { module: string; alias: string; kind: string } };
        if (!of) return [{ diagnostic, condition }];
        const entries = keySetup?.scopedImportIndex?.get(of.module)?.get(of.alias);
        if (!entries) throw new Error(`internal: a finding names the scoped imports aliased '${of.alias}', which no index holds.`);
        const generic = { ...diagnostic, data: data as DiagnosticData };
        const { suggestedKind, fix, ...placed } = data as { suggestedKind?: unknown; fix?: unknown };
        const worded = (place: ScopedImportPlace) => ({
          ...diagnostic,
          message: scopedImportKindMessage(of.kind, place),
          data: placed as DiagnosticData,
        });
        if (unreachable) {
          const present = entries.find((entry) =>
            takenAt(space, entry.holding.condition, entry.holding.path, unreachable.baseline, unreachable.forcing),
          );
          return [{ diagnostic: present ? worded(present.place) : generic, condition }];
        }
        const out: { diagnostic: AnalysisDiagnostic; condition: Condition }[] = [];
        let earlier: Condition = FALSE;
        for (const entry of entries) {
          const part = space.and(condition, space.and(entry.holding.condition, space.not(earlier)));
          earlier = space.or(earlier, entry.holding.condition);
          if (part !== FALSE) out.push({ diagnostic: worded(entry.place), condition: part });
        }
        const rest = space.and(condition, space.not(earlier));
        if (rest !== FALSE) out.push({ diagnostic: generic, condition: rest });
        return out;
      };
      /** What the keys judged, each where it holds: a live key's now, a dead
       *  branch's after the choice and definition findings. */
      /** What a key judged of a dependency's template definition: the cover's alone. */
      const dependencyDefinitionFindings: { diagnostic: AnalysisDiagnostic; condition: Condition }[] = [];
      const keyFindings = (live: boolean): void => {
        for (const each of solution?.emissions() ?? []) {
          if ((each.dead === undefined) !== live) continue;
          // A status read's candidate is the `observedStateNeverRun` pass's.
          if (candidateOf(each.diagnostic)) continue;
          if (definitionCoverOnly(each.diagnostic)) {
            if (live) {
              const condition = space.and(each.condition, universe);
              if (condition !== FALSE) dependencyDefinitionFindings.push({ diagnostic: each.diagnostic, condition });
            }
            continue;
          }
          // Outside the configurations `within` keeps, a key's finding holds nowhere.
          const emission = each.dead ? each : { ...each, condition: space.and(each.condition, universe) };
          if (!emission.dead && emission.condition === FALSE) continue;
          const dead = emission.dead ? { dead: deadWorldOfBranch(emission.dead.sentinel, emission.dead.branch) } : {};
          if (emission.family === "own") {
            const moved = isViewOrigin(emission.origin!) ? { moved: true as const } : {};
            const unreachable = emission.dead
              ? choices.unreachable.find((u) => u.site.sentinel === emission.dead!.sentinel && u.branch === emission.dead!.branch)
              : undefined;
            for (const part of scopedImportParts(withoutOwnTags(emission.diagnostic), emission.condition, unreachable)) {
              placedFindings.push({ diagnostic: part.diagnostic, condition: part.condition, ...dead, ...moved });
            }
            continue;
          }
          placedFindings.push({
            diagnostic: emission.diagnostic,
            condition: emission.condition,
            ...dead,
            ...(emission.family === "relation" ? { settles: true as const } : {}),
            ...(emission.moved ? { moved: true as const } : {}),
          });
        }
      };
      inAnalysisStage("keyFindings", () => keyFindings(true));
      for (const found of absence?.findings() ?? []) {
        const condition = space.and(found.condition, universe);
        if (condition !== FALSE) placedFindings.push({ diagnostic: stampedIn("ruleAbsence", found.diagnostic), condition });
      }
      // What each pass found, placed in the union world where it is written:
      // over the configurations, and in each branch no configuration takes.
      if (passTables) inAnalysisStage("passFindings", () => {
        const world = unionWorld(
          union!,
          callGraphOfTables!,
          formPlaces(union!.declarations.map((d) => d.manifest)),
          gateRefusals(union!.declarations.map((d) => d.manifest)),
        );
        const unreachableOf = new Map<object, UnreachableBranch>(choices.unreachable.map((u) => [u, u]));
        const consumerOwn: AnalysisDiagnostic[] = [];
        for (const pass of Object.keys(passTables) as UnionPassName[]) {
          for (const found of placedPassFindings(passTables[pass], world, universe)) {
            if (pass === "consumerExpansion") consumerOwn.push(found.diagnostic);
            // What the expansion reader refuses is refused as written: no configuration's
            // choice-free expansion holds the construct, so no plain analysis judges it.
            const [diagnostic] = pass === "expansion" ? [found.diagnostic] : inFamily(pass, [found.diagnostic]);
            if ("condition" in found) {
              placedFindings.push({ diagnostic: diagnostic!, condition: found.condition });
              continue;
            }
            const unreachable = unreachableOf.get(found.branch);
            if (!unreachable) throw new Error(`internal: the pass '${pass}' found something in a branch no choice reading names unreachable.`);
            placedFindings.push({ diagnostic: diagnostic!, condition: FALSE, dead: deadWorldOf(unreachable) });
          }
          // What a key placed is written already.
          for (const found of passTables[pass].written?.found ?? []) {
            const condition = space.and(found.held, universe);
            if (condition !== FALSE) placedFindings.push({ diagnostic: stampedIn(pass, found.diagnostic), condition });
          }
          for (const found of passTables[pass].written?.dead ?? []) {
            placedFindings.push({ diagnostic: stampedIn(pass, found.diagnostic), condition: FALSE, dead: deadWorldOfBranch(found.branch.sentinel, found.branch.branch) });
          }
        }
        // A value a consumer's expansion refuses: what else is found there is
        // its consequence, where the refusal holds — the refusal itself exempt.
        if (consumerPass) {
          const own = new Set(consumerOwn.map(diagnosticIdentity));
          const exempt = (d: AnalysisDiagnostic) => own.has(diagnosticIdentity(d));
          consumerCovers.push(...expansionCovers(consumerPass.refused, { condition: TRUE }, exempt));
          for (const [branch, refused] of consumerPass.deadRefused) {
            consumerCovers.push(...expansionCovers(refused, { condition: FALSE, world: branch }, exempt));
          }
        }
      });
      // A scoped import named like an import of its module, read off the scoped
      // imports as written: where each is present, and in each branch no
      // configuration takes as its forcing decides.
      if (keySetup && solution) inAnalysisStage("scopedImportCollisions", () => {
        reportConditionedPass("scopedImportCollisions");
        const { defs, aliases, aliasesByModule, rootModules } = keySetup;
        const fieldsOf = (holder: ResourceManifest) => scopeFieldsOf(defs, holder, aliases, aliasesByModule);
        const index = (keySetup.scopedImportIndex ??= scopedImportIndex(union!.declarations, fieldsOf, space));
        const imports = union!.declarations.filter((d) => d.condition !== FALSE && !d.unreachable).map((d) => d.manifest);
        const collisions = scopedImportAliasCollisions(index, moduleImportAliases(imports), new Set(rootModules));
        for (const found of collisions) {
          const condition = space.and(found.holding.condition, universe);
          if (condition !== FALSE) placedFindings.push({ diagnostic: stampedIn("scopedImportKinds", found.diagnostic), condition });
        }
        for (const unreachable of choices.unreachable) {
          reportPassBranch("scopedImportCollisions", unreachable);
          for (const found of collisions) {
            if (!takenAt(space, found.holding.condition, found.holding.path, unreachable.baseline, unreachable.forcing)) continue;
            placedFindings.push({ diagnostic: stampedIn("scopedImportKinds", found.diagnostic), condition: FALSE, dead: deadWorldOf(unreachable) });
          }
        }
      });
      // Every finding inside a lifted template body is judged outside every
      // run: grouped by what it says, labelled by where it holds, and emitted
      // once, after the choice diagnostics.
      type BodyFinding = {
        identity: string;
        diagnostic: AnalysisDiagnostic;
        definition: ResourceManifest;
        family: number;
        /** A dependency's: it feeds the template-definitions cover alone. */
        own: boolean;
        live?: Condition;
        dead?: { readonly sentinel: object; readonly branch: string };
      };
      const bodyFindings: BodyFinding[] = [];
      const bodyFindingOf = (family: number, definition: ResourceManifest, diagnostic: AnalysisDiagnostic, extra = ""): BodyFinding => {
        const data = diagnostic.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown } | undefined;
        const identity = JSON.stringify([family, extra, diagnostic.code, data?.resource?.kind, data?.resource?.name, data?.filePath, data?.path, diagnostic.message]);
        let found = bodyFindings.find((f) => f.identity === identity);
        if (!found) bodyFindings.push((found = { identity, diagnostic, definition, family, own: isOwnDefinition(definition) }));
        return found;
      };
      const heldBy = (
        found: BodyFinding,
        key: { readonly condition: Condition; readonly bodyDead?: { readonly sentinel: object; readonly branch: string } },
      ): void => {
        if (key.bodyDead) found.dead ??= key.bodyDead;
        else found.live = space.or(found.live ?? FALSE, key.condition);
      };
      const labelledBodyFindings: AnalysisDiagnostic[] = [];
      // What a lifted body's own check finds, where each finding holds.
      const definitionFindings: { diagnostic: AnalysisDiagnostic; condition: Condition }[] = [...dependencyDefinitionFindings];
      inAnalysisStage("bodyFindings", () => {
        // What a lifted body's expansion reader refuses.
        for (const diagnostic of templates?.expansion.diagnostics ?? []) {
          const definition = definitionFindingOf(diagnostic, templates!);
          if (definition) bodyFindingOf(0, definition, diagnostic).live = TRUE;
        }
        for (const { unit, keys } of solution && templates ? solution.bodyOwnKeys : []) {
          for (const key of keys) {
            for (const found of key.verdict.diagnostics) {
              const { ownOrigin, ownGroup } = found.data as { ownOrigin?: string; ownGroup?: OwnGroup };
              if (ownOrigin === undefined || ownGroup === undefined) {
                throw new Error("internal: a template body unit's own-check finding names no declaration or no group.");
              }
              heldBy(bodyFindingOf(1, unit.definition, withoutOwnTags(found), `${ownOrigin}\0${ownGroup}`), key);
            }
          }
        }
        for (const { site, keys } of solution ? solution.bodyKeys : []) {
          for (const key of keys) {
            for (const diagnostic of key.verdict.diagnostics) {
              // A status read's candidate is the never-run pass's to decide.
              if (!candidateOf(diagnostic)) heldBy(bodyFindingOf(2, site.holder, diagnostic, site.id), key);
            }
          }
        }
        // A referrer rule's verdicts among a body's entries settle together, per
        // definition: where each holds, and in each branch no value takes.
        const settlesInBody = (d: AnalysisDiagnostic) =>
          d.code === RESOURCE_RULE_REPORT || typeof (d.data as Record<string, unknown> | undefined)?.[RULE_CLAIM] === "string";
        const liveBodyVerdicts = new Map<ResourceManifest, { diagnostic: AnalysisDiagnostic; condition: Condition }[]>();
        for (const { definition, keys } of solution && templates ? solution.bodyRelationKeys : []) {
          for (const key of keys) {
            const dead = key.bodyDead ? { bodyDead: key.bodyDead } : {};
            const parts = key.parts ?? key.verdict.diagnostics.map((diagnostic) => ({ diagnostic, condition: key.condition }));
            for (const part of parts) {
              if (!settlesInBody(part.diagnostic)) heldBy(bodyFindingOf(3, definition, part.diagnostic), { condition: part.condition, ...dead });
            }
            const verdicts = parts.filter((part) => settlesInBody(part.diagnostic));
            if (verdicts.length === 0) continue;
            if (key.bodyDead) {
              for (const diagnostic of settleBodyVerdicts(verdicts.map((part) => part.diagnostic), this.order)) {
                heldBy(bodyFindingOf(3, definition, diagnostic), { condition: key.condition, ...dead });
              }
              continue;
            }
            liveBodyVerdicts.set(definition, [...(liveBodyVerdicts.get(definition) ?? []), ...verdicts]);
          }
        }
        for (const [definition, verdicts] of liveBodyVerdicts) {
          for (const settled of settleConditionedBodyVerdicts(verdicts, space, this.order)) {
            heldBy(bodyFindingOf(3, definition, settled.diagnostic), { condition: settled.condition });
          }
        }
        for (const pass of passTables ? (Object.keys(passTables) as UnionPassName[]) : []) {
          for (const finding of passTables![pass].body ?? []) {
            const found = bodyFindingOf(4, finding.definition, stampedIn(pass, finding.diagnostic), pass);
            if (finding.dead) found.dead ??= finding.dead;
            else found.live = space.or(found.live ?? FALSE, finding.live!);
          }
        }
        for (const found of bodyFindings) {
          if (found.live) definitionFindings.push({ diagnostic: found.diagnostic, condition: found.live });
          if (!found.own) continue;
          reportBodyFinding({ diagnostic: found.diagnostic, definition: found.definition, ...(found.live ? { live: found.live } : {}), space });
          const readsDefinition =
            found.live !== undefined ||
            (templates!.readingOf(found.definition).unreachable.find((u) => u.sentinel === found.dead!.sentinel && u.branch === found.dead!.branch)
              ?.readsDefinition ??
              true);
          const labelled = labelBodyFinding(found.diagnostic, space, universe, restricted.dimensions, found.live, readsDefinition);
          if (labelled) labelledBodyFindings.push(labelled);
        }
      });
      // What each dependency definition reached holds of its reference forms,
      // read as written: the pass tables judge the rest of its own check.
      if (!options?.skipValidation) inAnalysisStage("dependencyDefinitions", () => {
        const ctx = scopeRegistry._context();
        for (const diagnostic of dependencyDefinitionPasses(
          declarations,
          { defs: ctx.definitions!, aliases: ctx.aliases!, aliasesByModule: ctx.aliasesByModule ?? new Map() },
          reached,
          false,
        )) {
          definitionFindings.push({ diagnostic, condition: universe });
        }
      });
      /** Where the declaration holding a written schema node is taken: the
       *  one whose position in its document encloses the node most closely. */
      const writtenWhere = (place: WrittenSchemaPlace): Condition => {
        if (!union) return TRUE;
        let held: Condition = FALSE;
        let depth = -1;
        for (const declaration of union.declarations) {
          if (declaration.holder !== place.manifest) continue;
          const at = declaration.at;
          if (at.length < depth || at.length > place.keys.length || at.some((key, i) => place.keys[i] !== key)) continue;
          if (at.length > depth) {
            depth = at.length;
            held = FALSE;
          }
          held = space.or(held, declaration.condition);
        }
        return depth < 0 ? TRUE : held;
      };
      /** Where some declaration a written document holds is taken. */
      const heldWhere = (holder: ResourceManifest): Condition => {
        if (!union) return TRUE;
        let held: Condition = FALSE;
        let found = false;
        for (const declaration of union.declarations) {
          if (declaration.holder !== holder) continue;
          found = true;
          held = space.or(held, declaration.condition);
        }
        return found ? held : TRUE;
      };
      const finishing = {
        space,
        universe,
        dimensions: restricted.dimensions,
        settling: (world: object | undefined) => {
          if (world === undefined) return liveReports;
          let reports = deadReports.get(world);
          if (!reports) deadReports.set(world, (reports = ruleReportsOf()));
          return reports;
        },
      };
      if (options?.skipValidation) {
        return [
          ...finishFindings(placedFindings, { ...finishing, covers: [...consumerCovers, ...bodyEntryCovers()] }),
          ...labelledBodyFindings,
        ];
      }
      // A stamp written on a nested declaration is refused as written, in every
      // configuration `within` keeps.
      if (keySetup) {
        const { defs, aliases, aliasesByModule, rootModules } = keySetup;
        for (const diagnostic of nestedStampFindings(
          [...declarations, ...documents],
          options?.moduleDocuments ?? [],
          rootModules,
          importReach(declarations, rootModules),
          { defs, aliases, aliasesByModule },
        )) {
          placedFindings.push({ diagnostic, condition: universe });
        }
      }
      for (const found of choices.diagnostics) {
        // Outside the configurations `within` keeps a finding holds nowhere.
        const condition = found.configurations
          ? space.and(space.some(found.configurations.map((block) => space.cube(block))), universe)
          : universe;
        if (found.configurations && condition === FALSE) continue;
        placedFindings.push({ diagnostic: found.diagnostic, condition });
      }
      for (const { open, condition } of neededReads) {
        const diagnostic = choices.bindingRefusal(open);
        const held = space.and(universe, condition);
        if (diagnostic && held !== FALSE) placedFindings.push({ diagnostic, condition: held });
      }
      // Labelled already: held wherever the merge reads it.
      const labelled = new Set(labelledBodyFindings);
      for (const diagnostic of labelledBodyFindings) placedFindings.push({ diagnostic, condition: universe });
      if (templates) {
        for (const diagnostic of templates.diagnostics) {
          const data = diagnostic.data as { resource?: { name?: unknown }; filePath?: unknown } | undefined;
          const definition = templates.definitions.find(
            (d) => d.metadata?.name === data?.resource?.name && (d.metadata as { source?: unknown }).source === data?.filePath,
          );
          if (!definition) continue;
          if (isOwnDefinition(definition)) placedFindings.push({ diagnostic, condition: universe });
          else definitionFindings.push({ diagnostic, condition: universe });
        }
      }
      // What the keys judged inside each branch no configuration takes, whatever
      // `within` keeps.
      inAnalysisStage("keyFindings", () => keyFindings(false));
      // Each schema node the keys' environments could not read, once, labelled
      // by where it is written: the declaration whose branch holds it.
      if (keySetup) {
        for (const found of unjudgedSchemaFindings(
          keySetup.typedEnvironments.environments(),
          entryModules,
          this.unresolvedReferences,
        )) {
          placedFindings.push({ diagnostic: found.diagnostic, condition: space.and(universe, writtenWhere(found.place)) });
        }
      }
      const everywhere = { condition: TRUE, world: "every" as const };
      const standIns = choices.standIns(space);
      // A stand-in's own refusal is the choice reading's.
      const choiceRefusals = new Set(choices.diagnostics.map((found) => diagnosticIdentity(found.diagnostic)));
      const ownRefusal = (d: AnalysisDiagnostic) => choiceRefusals.has(diagnosticIdentity(d));
      const standInCovers = [
        ...expansionCovers(standIns, { condition: TRUE }, ownRefusal),
        // In a branch no configuration takes, its baseline's, a forced choice by its branch.
        ...choices.unreachable.flatMap((unreachable) =>
          expansionCovers(
            standIns.filter((standIn) =>
              unreachable.forcing.has(standIn.sentinel)
                ? unreachable.forcing.get(standIn.sentinel) === STAND_IN
                : space.holds(standIn.condition, unreachable.baseline),
            ),
            { condition: FALSE, world: unreachable },
            ownRefusal,
          ),
        ),
      ];
      const writtenRefusals = new Set((read.expansion?.diagnostics ?? []).map(diagnosticIdentity));
      const merged = finishFindings(placedFindings, {
        ...finishing,
        covers: [
          ...consumerCovers,
          // What a construct the expansion reader refuses holds is its refusal's,
          // where the declaration holding it is taken.
          ...expansionCovers(
            (read.expansion?.refused ?? []).map((refused) => ({ ...refused, condition: heldWhere(refused.holder) })),
            everywhere,
            (d) => writtenRefusals.has(diagnosticIdentity(d)),
          ),
          // What a branch refused as an invalid case holds is the refusal's.
          ...expansionCovers(choices.refusedBranches, everywhere, (d) => d.code === "BRANCH_CASE_INVALID"),
          // What a stand-in's place holds is judged once its choice is decided.
          ...standInCovers,
          // What a template definition's refused construct holds is its refusal's.
          ...(templates
            ? expansionCovers(templates.refused, everywhere, (d) =>
                templates.diagnostics.some((t) => t.code === d.code && sameDataPath(t, d)),
              )
            : []),
          // What a construct of a template body the expansion reader refuses holds is its refusal's.
          ...(templates
            ? expansionCovers(templates.expansion.refused, everywhere, (d) =>
                templates.expansion.diagnostics.some((t) => t.code === d.code && sameDataPath(t, d)),
              )
            : []),
          // What a forward view's body wrote is its definition's.
          ...bodyEntryCovers(),
          ...definitionBodyCovers(
            [
              ...definitionFindings,
              ...placedFindings.filter((found) => !found.dead && !labelled.has(found.diagnostic)),
            ],
            declarations,
            space,
          ),
        ],
      });
      absence?.checkSettled(liveReports.exercised, universe);
      return merged;
    } finally {
      scopeDefs.releaseWithheldShapes();
    }
  }

  /**
   * The configurations `manifests` can start in, as the analysis reads them:
   * the dimensions of the whole space and the union of every configuration's
   * expansion over it with each element's presence condition — the one
   * `analyze` reads, whatever `within` keeps — beside one configuration's
   * expansion, as it is written and as the union projects to it.
   */
  configurationsOf(
    manifests: ResourceManifest[],
    options?: AnalysisOptions,
    registry?: AnalysisRegistry,
  ): {
    readonly dimensions: readonly Dimension[];
    readonly union: ConditionedExpansion;
    /** The template definitions the union's bodies are read from. */
    readonly templates: TemplateDefinitions | undefined;
    /** The branches no configuration takes, each with a configuration reaching
     *  its choice. */
    readonly unreachable: readonly UnreachableBranch[];
    /** What the union projects to at `assignment` with `forcing`'s choices
     *  taking the branch it names: {@link expansionOf}, each declaration named
     *  inline drawn out of the one it is written in. */
    expansionAt(assignment: Assignment, forcing?: Decisions): Omit<ChoiceExpansion, "placesOf">;
    /** The expansion of `assignment` with `forcing`'s choices taking the branch
     *  it names, and how its positions move back to where they are written. */
    expansionOf(assignment: Assignment, forcing?: Decisions): ChoiceExpansion;
    /** The forward views the one view builder makes over {@link expansionAt},
     *  each projected there: its content and its place map. */
    viewsAt(assignment: Assignment, forcing?: Decisions): readonly { readonly view: ConditionedView; readonly projected: Projected }[];
  } {
    assertManifestPositions(manifests);
    const documents = manifests.filter(isExpansionSentinel);
    const declarations = documents.length > 0 ? manifests.filter((m) => !isExpansionSentinel(m)) : manifests;
    const { choices, refused, registry: scopeRegistry } = this.readConfigurations(
      manifests,
      options,
      registerDefinitions(manifests, registry ?? new AnalysisRegistry(), options?.moduleDocuments),
      readChoices(declarations, documents),
    );
    const skip = (sentinel: ExpansionSentinel) => refused.has(sentinel);
    const templates = readTemplatesOf(declarations, scopeRegistry, choices, reachedDefinitionsOf(manifests, scopeRegistry, options?.moduleDocuments));
    const space = analysisSpace(choices.dimensions, templates);
    templates?.lift(space);
    const { union } = this.configurationUnion(manifests, choices, refused, scopeRegistry, space, templates, options?.moduleDocuments);
    // The set the union expands, co-referrer stand-ins included.
    manifests = withCoReferrerStandIns(manifests, scopeRegistry, options?.moduleDocuments);
    const expansionOf = (assignment: Assignment, forcing?: Decisions): ChoiceExpansion => {
      const decisions = new Map(choices.decide(assignment));
      for (const [sentinel, branch] of forcing ?? []) decisions.set(sentinel, branch);
      return expandChoices(manifests, decisions, skip, true);
    };
    const expansionAt = (assignment: Assignment, forcing?: Decisions) =>
      withNamedInlinesDrawnOut(expansionOf(assignment, forcing), namedInlineScopeOf(scopeRegistry));
    return {
      dimensions: choices.dimensions,
      templates,
      union,
      unreachable: choices.unreachable,
      expansionAt,
      expansionOf,
      viewsAt: (assignment, forcing) => {
        // The same builder over the configuration's own expansion: a union of
        // no choice, every value it decides read in this configuration.
        const one = expandUnion(expansionAt(assignment, forcing).manifests, new ConditionSpace([]), new Map());
        this.holdForwardViews(
          one,
          scopeRegistry,
          {
            valueOutcomes: (holder, source) => [{ ...choices.valueIn(holder, source, assignment), condition: TRUE }],
            readOutcomes: (runner, read) => {
              const decided = choices.readValueIn(runner, read, assignment);
              return decided && [{ ...decided, condition: TRUE }];
            },
          },
          this.runNestedConsumers(one, scopeRegistry),
          options?.moduleDocuments,
          choices,
        );
        return one.views.map((view) => ({ view, projected: one.project(view.manifest, {}) }));
      },
    };
  }

  /**
   * The union of every configuration's expansion over the whole space, each
   * element under its condition there, and its forward views held beside it:
   * what an analysis reads whatever `within` keeps.
   */
  private configurationUnion(
    manifests: ResourceManifest[],
    choices: ChoiceReading,
    refused: ReadonlySet<unknown>,
    registry: AnalysisRegistry,
    space: ConditionSpace,
    templates: TemplateDefinitions | undefined,
    libraries: AnalysisOptions["moduleDocuments"],
  ): { union: ConditionedExpansion; views: ViewEvaluation; consumers: LiftedConsumers } {
    const union = expandUnion(
      withCoReferrerStandIns(manifests, registry, libraries),
      space,
      choices.branchConditions(space),
      (sentinel) => refused.has(sentinel),
      true,
      choices.unreachable,
    );
    this.announceUnionShapes(union, registry, libraries);
    drawOutNamedInlines(union, namedInlineScopeOf(registry));
    for (const definition of templates?.definitions ?? []) union.addBody(templates!.readingOf(definition));
    const nested = this.liftedNestedConsumers(union, registry);
    const held = this.holdForwardViews(
      union,
      registry,
      {
        valueOutcomes: (holder, source) => choices.partialOutcomes(holder, source, space),
        readOutcomes: (runner, read) => choices.readOutcomes(runner, read, space),
      },
      nested.map((n) => n.declaration),
      libraries,
      choices,
    );
    return {
      union,
      views: held.evaluated,
      consumers: {
        lifted: held.consumers,
        nested: new Map(nested.map((n) => [n.declaration.manifest, n])),
        expandIn: held.expandIn,
        libraries: held.libraries,
        openReads: held.openReads,
      },
    };
  }

  /**
   * The named shapes `union` declares, announced before what stands at a slot
   * one of them declares is enumerated, as a run announces its own; one a choice
   * varies with every option of it, and only until it is classed
   * (`withholdShapes`).
   */
  private announceUnionShapes(union: ConditionedExpansion, registry: AnalysisRegistry, libraries: AnalysisOptions["moduleDocuments"]): void {
    const ctx = registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const manifests = union.declarations.map((d) => d.manifest);
    const rootModules = new Set(manifests.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m) as string));
    const declared = namedShapesAmong(manifests, defs, aliases, aliasesByModule).map((m) => everyOptionOf(m) as ResourceManifest);
    const shapeOf = viewShapeLookup({ defs, aliases, aliasesByModule, rootModules }, () => declared, { moduleDocuments: libraries });
    for (const m of declared) {
      const module = (m.metadata as { module?: unknown } | undefined)?.module;
      if (isReExportedCopy(m) || typeof module !== "string" || typeof m.metadata?.name !== "string") continue;
      if (!m.schema || typeof m.schema !== "object") continue;
      const id = canonicalTypeSchemaId(module, m.metadata.name);
      const schema = shapeOf(id);
      if (schema) defs.announceNamedShape(id, schema);
    }
  }

  /**
   * Every consumer a configuration's run analyses beneath one of its own
   * declarations (`one`, a union of no choice) — inline at any depth, or a
   * scope member — as the run enumerates them: each held at its keys in the
   * declaration holding it, under the name the run gives it.
   */
  private runNestedConsumers(one: ConditionedExpansion, registry: AnalysisRegistry): ConditionedDeclaration[] {
    const ctx = registry._context();
    const found = nestedDeclarationsOf(
      one.declarations.map((d) => d.manifest),
      ctx.definitions!,
      ctx.aliases!,
      ctx.aliasesByModule ?? new Map<string, AliasResolver>(),
    );
    const out: ConditionedDeclaration[] = [];
    for (const { top, keys, name, scope } of found) {
      const declaration = one.declarations[top]!;
      let value: unknown = declaration.manifest;
      for (const key of keys) value = (value as Record<string | number, unknown> | undefined)?.[key];
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const manifest = nestedConsumerManifest(value as Record<string, unknown>, declaration.manifest, name);
      declareInScope(manifest, scope);
      one.hold(manifest as unknown as object, keys);
      out.push({ condition: TRUE, manifest, holder: declaration.holder, at: keys, path: [], declaredIn: declaration });
    }
    return out;
  }

  /**
   * Every consumer a configuration's run analyses beneath a declaration of the
   * union, lifted: each object of a templated kind written there (at any depth,
   * in every option) that the run of a witness taking it analyses as a
   * declaration of its own — held at where it is written, under the
   * declaration's holding AND the options on the way to it, and the name that
   * run gives it.
   */
  private liftedNestedConsumers(
    union: ConditionedExpansion,
    registry: AnalysisRegistry,
    /** Each read in the options on the way to it, rather than at a witness of
     *  its condition: for a union whose every option holds. */
    alongItsOptions = false,
  ): NestedConsumer[] {
    const ctx = registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const rootModules = new Set(
      union.declarations.filter((d) => isModuleKind(d.manifest.kind)).map((d) => moduleIdentityOfDocument(d.manifest) as string),
    );
    const { space } = union;
    type RunNamed = { readonly name: string; readonly scope: ScopeSite | undefined };
    const runs = new Map<ConditionedDeclaration, Map<string, ReadonlyMap<string, RunNamed>>>();
    const sentinelIds = new Map<object, number>();
    const sentinelId = (sentinel: object): number => {
      let id = sentinelIds.get(sentinel);
      if (id === undefined) sentinelIds.set(sentinel, (id = sentinelIds.size));
      return id;
    };
    /** The nested declarations the run at a witness analyses in `declaration`,
     *  by where each is written: its name, and the scope it is declared in. */
    const runAt = (declaration: ConditionedDeclaration, assignment: Assignment, forcing?: Forcing): ReadonlyMap<string, RunNamed> => {
      let byWitness = runs.get(declaration);
      if (!byWitness) runs.set(declaration, (byWitness = new Map()));
      const key = `${assignmentKey(assignment)}\0${[...(forcing ?? [])].map(([sentinel, branch]) => `${sentinelId(sentinel)}=${String(branch)}`).join(",")}`;
      let found = byWitness.get(key);
      if (!found) {
        const projected = union.project(declaration.manifest, assignment, forcing);
        found = new Map(
          nestedDeclarationsOf([projected.value as ResourceManifest], defs, aliases, aliasesByModule).map((n) => [
            pathText(parseKeys(relocatePath(pathText(n.keys), projected.places.mappings))),
            { name: n.name, scope: n.scope },
          ]),
        );
        byWitness.set(key, found);
      }
      return found;
    };
    const out: NestedConsumer[] = [];
    for (const candidate of nestedCandidatesOf(union, defs, aliases, { aliasesByModule, rootModules })) {
      const { declaration, holding, dead } = candidate;
      const forcing = dead?.forcing ?? (alongItsOptions ? forcingAlong(holding.path) : undefined);
      const assignment = dead ? dead.baseline : space.firstAssignment(holding.condition);
      if (!assignment || (forcing && !takenAt(space, holding.condition, holding.path, assignment, forcing))) continue;
      const named = runAt(declaration, assignment, forcing).get(pathText(candidate.written));
      if (named === undefined) continue;
      const manifest = nestedConsumerManifest(candidate.value, declaration.manifest, named.name);
      declareInScope(manifest, named.scope);
      union.hold(manifest as unknown as object, candidate.written);
      out.push({
        declaration: {
          condition: holding.condition,
          manifest,
          holder: declaration.holder,
          at: candidate.written,
          path: holding.path,
          declaredIn: declaration,
          ...(holding.condition === FALSE ? { unreachable: true as const } : {}),
        },
        unionKeys: candidate.unionKeys,
      });
    }
    return out;
  }

  /**
   * The consumers of `union`'s declarations expanded lifted, and what reads
   * them: a value a choice decides read in each of its options, a value chained
   * to a dimension in each value `valueOutcomes` gives it, a reference in each
   * declaration it names where it names it; and each imported library's own
   * consumers, through the import reaching its instance.
   */
  private liftedConsumerReaders(
    union: ConditionedExpansion,
    registry: AnalysisRegistry,
    values: ConfigurationValues,
    /** The consumers written beneath its declarations, each held in it. */
    nested: readonly ConditionedDeclaration[],
    /** The imported libraries' documents. */
    libraries: AnalysisOptions["moduleDocuments"],
    /** How a library instance's own choices are decided; undefined before the
     *  configurations are known, every option of each then standing. */
    choices: ChoiceReading | undefined,
  ): {
    shapes: NamedShapeLookup;
    targetsOf: (
      value: unknown,
      holder: ResourceManifest,
      within: ScopeSite | undefined,
    ) => readonly { declaration: ResourceManifest | undefined; holding: Holding; module?: string }[] | undefined;
    expandLifted: LiftedConsumers["expandIn"];
    expandLibraries: LiftedConsumers["libraries"];
    openReads: LiftedConsumers["openReads"];
    documentsAt: (module: string, path: readonly string[]) => { readonly manifests: readonly ResourceManifest[] } | undefined;
  } {
    const ctx = registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const { space } = union;
    const manifests = union.declarations.map((d) => d.manifest);
    const rootModules = new Set(
      manifests.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m) as string),
    );
    const shapes = viewShapeLookup(
      { defs, aliases, aliasesByModule, rootModules },
      () => namedShapesAmong(union.declarations.map((d) => everyOptionOf(d.manifest) as ResourceManifest), defs, aliases, aliasesByModule),
      { moduleDocuments: libraries },
    );
    const names = new ConditionedNameIndex(union);
    const declared = new Map(union.declarations.map((d) => [d.manifest as object, d] as const));
    const nestedDeclared = new Map(nested.map((d) => [d.manifest as object, d] as const));
    const moduleOfManifest = (m: ResourceManifest): string | undefined => {
      const module = (m.metadata as { module?: unknown } | undefined)?.module;
      return typeof module === "string" ? module : undefined;
    };
    /** Every declaration `value` names, read in `holder`, each where. */
    const targetsOf = (value: unknown, holder: ResourceManifest, within: ScopeSite | undefined) => {
      const target = refSentinelTarget(value);
      if (!target) return undefined;
      const scope = moduleAliasScope(holder.metadata, aliases, aliasesByModule);
      const module = target.alias === undefined || target.alias === "Self" ? undefined : scope?.moduleForAlias(target.alias);
      if (target.alias !== undefined && target.alias !== "Self" && module === undefined) {
        return [{ declaration: undefined, holding: EVERYWHERE }];
      }
      const outcomes =
        module === undefined
          ? names.locate("local", target.name, moduleOfManifest(holder), within)
          : names.inModule("exported", target.name, module, importPathThrough(holder, target.alias!));
      return outcomes.map(({ outcome, condition }) => {
        const declaration = declarationOf(outcome);
        const path = (declaration && declared.get(declaration)?.path) ?? [];
        if (outcome.status === "unresolved" || !outcome.address.scope) return { declaration, holding: { condition, path } };
        // A scope member as written: declared in its scope, by its holder's
        // module, so what it references resolves there too.
        declareInScope(outcome.declaration, outcome.address.scope);
        return { declaration, holding: { condition, path }, module: outcome.address.module };
      });
    };
    const steps = new WeakMap<object, Map<string, object>>();
    const syntheticStep = (holder: ResourceManifest, source: string): object => {
      let bySource = steps.get(holder);
      if (!bySource) steps.set(holder, (bySource = new Map()));
      let step = bySource.get(source);
      if (!step) bySource.set(source, (step = {}));
      return step;
    };
    /** Every value what `text` names in `holder` takes, each where it holds. */
    const lifted = (holder: ResourceManifest, text: string, outcomes: ReturnType<ConfigurationValues["readOutcomes"]>) => {
      if (!outcomes) return undefined;
      // Decided by a dimension: a step of its own, so a forced witness
      // reads it by its condition.
      const sentinel = syntheticStep(holder, text) as ChoiceStep["sentinel"];
      return outcomes.map(({ condition, ...found }, i): ReadValue & { holding: Holding } => ({
        ...found,
        holding: condition === TRUE ? EVERYWHERE : { condition, path: [{ sentinel, branch: String(i), taken: condition }] },
      }));
    };
    const liftedValues: Pick<ConsumerLift, "valueOutcomes" | "readOutcomes"> = {
      valueOutcomes: (holder, source) => lifted(holder, source, values.valueOutcomes(holder, source)),
      readOutcomes: (runner, read) => lifted(runner, `read ${JSON.stringify(read)}`, values.readOutcomes(runner, read)),
    };
    /** What a reference the entry's own declaration holds names. */
    const entryTargets: ConsumerLift["declarationsAt"] = (value, at) =>
      targetsOf(value, at.holder, declaringScopeOf(at.holder))?.map((t) => ({
        declaration: t.declaration,
        module: t.declaration ? moduleOfManifest(t.declaration) : undefined,
        holding: t.holding,
      }));
    /** The consumers expanded over every configuration at once — where
     *  `holds` says, at a branch no configuration takes, only there. */
    const expandLifted = (holds?: (holding: Holding) => boolean, only?: ReadonlySet<ResourceManifest>) => readTemplateConsumers({
      manifests: [...manifests, ...nested.map((d) => d.manifest)],
      // Lifted, a reference is read through the conditioned name index alone.
      names: namesResolution([]),
      registry: defs,
      shapes,
      aliases,
      aliasesByModule,
      rootModules,
      decidedValue: () => undefined,
      decidedRead: () => undefined,
      ...(only ? { only } : {}),
      lift: {
        space,
        ...(holds ? { holds } : {}),
        presence: (consumer) => (declared.get(consumer) ?? nestedDeclared.get(consumer))?.condition ?? TRUE,
        declarationsAt: entryTargets,
        ...liftedValues,
        emitted: (value, instance, forwards, self) =>
          self
            ? selfForwardMarker(value, self)
            : forwards === undefined
              ? value
              : { __templateForward: { holder: forwards[0]?.holder as ResourceManifest, keys: [], outcomes: forwards } },
        writtenAt: (consumer) => union.placeOf(consumer).at,
      },
    });
    /** The documents of one library instance, each stamped with it, and what a
     *  name written in them reaches. */
    const stamped = new Map<string, { readonly manifests: readonly ResourceManifest[]; readonly names: NameResolution } | undefined>();
    const documentsAt = (module: string, path: readonly string[]) => {
      const key = `${module}\0${path.join("/")}`;
      if (!stamped.has(key)) {
        const written = (libraries ?? []).find((d) => d.module === module)?.manifests.map(
          (m) => ({ ...m, metadata: { ...m.metadata, importPath: path } }) as unknown as ResourceManifest,
        );
        stamped.set(key, written && { manifests: written, names: namesResolution(written) });
      }
      return stamped.get(key);
    };
    type Supplied = readonly { readonly declaration: ResourceManifest; readonly holding: Holding }[];
    const supplied = new Map<string, Supplied>();
    // A resource input names what its importer supplied: each declaration of
    // the analysed modules of that name, where it holds.
    const resourceInputs = resourceInputBinding<Supplied>(
      manifests,
      {
        inModule: (name, module, importPath) => {
          if (!rootModules.has(module) || importPath !== undefined) return undefined;
          const key = `${module}\0${name}`;
          let found = supplied.get(key);
          if (!found) {
            found = names.locate("local", name, module, undefined).flatMap(({ outcome, condition }) => {
              const declaration = declarationOf(outcome);
              return declaration ? [{ declaration, holding: { condition, path: declared.get(declaration)?.path ?? [] } }] : [];
            });
            supplied.set(key, found);
          }
          return found.length > 0 ? found : undefined;
        },
      },
      aliases,
      aliasesByModule,
    );
    /** What a reference a library instance's document holds names. */
    const libraryTargets: ConsumerLift["declarationsAt"] = (value, at) => {
      const reference = isResolvedReference(value) ? value : refSentinelTarget(value);
      if (!reference) return undefined;
      const module = moduleOfManifest(at.holder);
      if (reference.alias === undefined || reference.alias === "Self") {
        const bound = resourceInputs.bound(reference.name, module, importPathOf(at.holder));
        if (bound !== NOT_AN_INPUT) {
          return bound
            ? bound.map(({ declaration, holding }) => ({ declaration, module: moduleOfManifest(declaration), borrowed: true as const, holding }))
            : [{ declaration: undefined, module: undefined, undecided: true as const, holding: EVERYWHERE }];
        }
      }
      const own = documentsAt(module!, importPathOf(at.holder) ?? []);
      if (!own) return [{ declaration: undefined, module: undefined, holding: EVERYWHERE }];
      const scope = moduleAliasScope(at.holder.metadata, aliases, aliasesByModule);
      const declaration = declarationOf(
        resolveReferenceOutcome(own.names, reference, module, (alias) => scope?.moduleForAlias(alias), undefined, at.holder),
      );
      return [{ declaration, module: declaration ? moduleOfManifest(declaration) : undefined, holding: EVERYWHERE }];
    };
    /**
     * Each imported library's own declarations of another library's templated
     * kind, expanded over the entry's configurations: a value chained to the
     * library's input is read through the import's binding — a literal a fact,
     * a bare chain the importer's dimension, anything else open, which the
     * configuration reading refuses once at the binding. Each instance is
     * expanded through its own import's binding, and what it refuses is
     * written at the first present of the entry's imports it is loaded through.
     */
    const expandLibraries = (entries: readonly HeldEntryImport[]): LibraryExpansion[] => {
      const documentsOf = libraries ?? [];
      if (!documentsOf.some((d) => d.manifests.some(holdsTemplateConstructs))) return [];
      const instances = reachedInstances(manifests, rootModules, entries);
      const out: LibraryExpansion[] = [];
      for (const documents of documentsOf) {
        if (rootModules.has(documents.module)) continue;
        for (const instance of instances) {
          if (instance.module !== documents.module) continue;
          const at = documentsAt(documents.module, instance.path)!;
          const expanded = readTemplateConsumers({
            manifests: at.manifests,
            names: at.names,
            registry: defs,
            shapes,
            aliases,
            aliasesByModule,
            rootModules,
            consumerModules: new Set([documents.module]),
            decidedValue: () => undefined,
            decidedRead: () => undefined,
            lift: {
              space,
              declarationsAt: libraryTargets,
              ...liftedValues,
              emitted: (value) => value,
              writtenAt: () => [],
            },
          });
          const reaches = instance.entries.map(({ anchor, holding }) => ({
            holding,
            anchored: (code: string, text: string, holder: ResourceManifest, keys: readonly (string | number)[]) => {
              const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
              const written: AnalysisDiagnostic = {
                severity: DiagnosticSeverity.Error,
                code,
                source: "telo-analyzer",
                message: `${reportLead(holder)}${text}`,
                data: {
                  resource: { kind: holder.kind, name: meta?.name },
                  ...(typeof meta?.source === "string" ? { filePath: meta.source } : {}),
                  path: pathText(keys),
                },
              };
              // A holder the reporting analysis checks itself has no written place of its own to cover.
              const own = rootModules.has(moduleOfManifest(holder) ?? "");
              return importAnchoredDiagnostic(code, documents.module, anchor, written.message, own ? null : writtenPlaceOf(written));
            },
          }));
          out.push({ expanded, reaches });
        }
      }
      return out;
    };
    /** What the bodies the entry's declarations and each library instance's run
     *  need of what the imports bind openly. */
    const openReads = (entries: readonly HeldEntryImport[]) => {
      const documents: RunningDeclaration[] = [];
      const undecided = new Map<ExpansionSentinel, readonly { readonly open: readonly OpenRead[]; readonly condition: Condition }[]>();
      for (const instance of reachedInstances(manifests, rootModules, entries)) {
        const own = (documentsAt(instance.module, instance.path)?.manifests ?? []).filter(
          (m) => isExpansionSentinel(m) || !(isModuleKind(m.kind) || isKindDocumentOrImport(m) || isInjectedDeclaration(m)),
        );
        const present = instance.entries.reduce<Condition>((held, { holding }) => space.or(held, holding.condition), FALSE);
        const decided = choices?.decisionsIn(own, space);
        for (const [sentinel, open] of decided?.undecided ?? []) undecided.set(sentinel, open);
        // Where nothing decides a choice each of its options may stand.
        const standing = new Map(
          ownChoicesOf(own).map(({ sentinel, tag }) => {
            const open = decided?.undecided.get(sentinel)?.reduce<Condition>((held, { condition }) => space.or(held, condition), FALSE) ?? (decided ? FALSE : TRUE);
            const taken = decided?.branches.get(sentinel);
            const branches = [...branchesOf({ sentinel, tag }).map(([branch]) => branch), null];
            return [sentinel, new Map(branches.map((branch) => [branch, space.or(taken?.get(branch) ?? FALSE, open)]))] as const;
          }),
        );
        for (const { manifest, condition, path } of expandUnion(own, space, standing).declarations) {
          documents.push({ manifest, holding: { condition: space.and(present, condition), path } });
        }
      }
      // What a module document itself declares inline: a boot step's target, a sink.
      for (const { manifest: m, condition, path } of union.declarations) {
        if (!isModuleKind(m.kind)) continue;
        const inline = Object.fromEntries(Object.entries(m).filter(([key]) => !NAMES_KINDS_ALONE.has(key)));
        const manifest = { ...inline, metadata: { module: moduleIdentityOfDocument(m) } } as unknown as ResourceManifest;
        documents.push({ manifest, holding: { condition, path } });
      }
      const isRoot = (m: ResourceManifest) => rootModules.has(moduleOfManifest(m) ?? "") || moduleOfManifest(m) === undefined;
      return openBodyReads({
        registry: defs,
        shapes,
        aliases,
        aliasesByModule,
        rootModules,
        running: [...union.declarations, ...nested]
          .filter(({ manifest: m }) => isRoot(m) && !(isModuleKind(m.kind) || isKindDocumentOrImport(m) || isInjectedDeclaration(m) || isForwardedDeclaration(m)))
          .map(({ manifest, condition, path }) => ({ manifest, holding: { condition, path } })),
        documents,
        lift: {
          space,
          declarationsAt: (value, at, consumer) => (isRoot(at.holder) ? entryTargets : libraryTargets)(value, at, consumer),
          ...liftedValues,
          undecidedAt: (sentinel) => undecided.get(sentinel) ?? [],
          ...(choices ? {} : { everyOption: true as const }),
        },
      });
    };
    return { shapes, targetsOf, expandLifted, expandLibraries, openReads, documentsAt };
  }

  /**
   * Every forward view of `union`'s declarations, held beside them: the one
   * view builder over every configuration at once, each consumer's body
   * expanded lifted — a value a choice decides read in each of its options, a
   * value chained to a dimension in each value `valueOutcomes` gives it, a
   * reference in each declaration it names where it names it.
   */
  private holdForwardViews(
    union: ConditionedExpansion,
    registry: AnalysisRegistry,
    values: ConfigurationValues,
    /** The consumers written beneath its declarations, each held in it. */
    nested: readonly ConditionedDeclaration[],
    /** The imported libraries' documents, whose named shapes a view reads. */
    libraries: AnalysisOptions["moduleDocuments"],
    choices: ChoiceReading,
  ): { evaluated: ViewEvaluation; consumers: TemplateConsumers } & Pick<LiftedConsumers, "expandIn" | "libraries" | "openReads"> {
    const ctx = registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const { space } = union;
    const manifests = union.declarations.map((d) => d.manifest);
    const rootModules = new Set(
      manifests.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m) as string),
    );
    const { shapes, targetsOf, expandLifted, expandLibraries, openReads } = this.liftedConsumerReaders(union, registry, values, nested, libraries, choices);
    const sites = new WeakMap<object, Map<string, Set<string>>>();
    const consumers = expandLifted();
    const built = buildForwardViews({
      union,
      consumers: [...union.declarations, ...nested],
      crossing: {
        isSite: (holder, keys, holding) => {
          const assignment = space.firstAssignment(holding.condition) ?? space.firstAssignment(TRUE) ?? {};
          let byWitness = sites.get(holder);
          if (!byWitness) sites.set(holder, (byWitness = new Map()));
          const key = assignmentKey(assignment);
          let found = byWitness.get(key);
          if (!found) {
            const projected = union.project(holder, assignment).value as ResourceManifest;
            const scope = moduleAliasScope(holder.metadata, aliases, aliasesByModule);
            found = new Set(
              defs
                .referenceSites(projected, scope, aliasesByModule)
                .filter((site) => site.refs.length > 0)
                .map((site) => site.path),
            );
            byWitness.set(key, found);
          }
          return found.has(formatPath(keys));
        },
        targets: (value, holder) => targetsOf(value, holder, declaringScopeOf(holder)),
        read: namedShapeReading(listRequests(manifests, { derivedShapes: defs.derivedShapeLookup })),
      },
      registry: defs,
      shapes,
      aliases,
      scopes: { aliasesByModule, rootModules },
      bodyOf: (consumer, runner, standing) => consumerBody(consumers.expansionOf(consumer, runner, standing)),
      bindingOf: consumers.bindingOf,
      taken: new Set(
        [...manifests, ...nested.map((d) => d.manifest)].flatMap((m) => (typeof m.metadata?.name === "string" ? [m.metadata.name] : [])),
      ),
    });
    const held = new Map<ResourceManifest, ConditionedDeclaration>(
      [...union.declarations, ...nested].map((d) => [d.manifest, d]),
    );
    // Where each object a declaration of the union holds stands in it, by union
    // keys: a scope member a crossing is held by is read in its holder there.
    const writtenIn = new Map<ConditionedDeclaration, WeakMap<object, readonly (string | number)[]>>();
    const unionKeysOf = (holder: ConditionedDeclaration, member: object): readonly (string | number)[] | undefined => {
      let known = writtenIn.get(holder);
      if (!known) {
        const found = new WeakMap<object, readonly (string | number)[]>();
        const visit = (value: unknown, keys: readonly (string | number)[]): void => {
          if (isAlternatives(value)) {
            for (const option of value.options) if (option.present) visit(option.value, keys);
            return;
          }
          if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
          if (!found.has(value)) found.set(value, keys);
          if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...keys, i]));
          else for (const [key, field] of Object.entries(value)) visit(field, [...keys, key]);
        };
        visit(holder.manifest, []);
        writtenIn.set(holder, (known = found));
      }
      return known.get(member);
    };
    /** A crossing held by a scope member, as a crossing of the declaration of
     *  the union holding the member: the member's place, then the path. */
    const heldCrossing = (crossing: BuiltView["crossed"][number]): ViewCrossing => {
      const holder = held.get(crossing.holder);
      if (holder) return { holder, at: crossing.at, rest: crossing.rest };
      for (const declaration of union.declarations) {
        const keys = unionKeysOf(declaration, crossing.holder);
        if (keys) return { holder: declaration, at: [...keys, ...crossing.at], rest: crossing.rest };
      }
      throw new Error(
        `internal: a forward crosses a reference held by ${crossing.holder.kind}/${crossing.holder.metadata?.name}, which no declaration of the union holds.`,
      );
    };
    const linksOf = new Map<ConditionedView, BuiltView>();
    for (const view of built.views) {
      const conditioned: ConditionedView = {
        condition: view.holding.condition,
        path: view.holding.path,
        manifest: view.manifest,
        holder: view.root.holder,
        at: view.root.at,
        consumer: view.root,
        upstream: held.get(view.upstream) ?? view.root,
        entryKind: view.entryKind,
        entryName: view.entryName,
        crossed: view.crossed.map(heldCrossing),
        links: view.links,
        body: view.body,
        dispatches: view.dispatches,
        ...(view.invoked ? { invoked: true as const } : {}),
        ...(view.call ? { call: view.call } : {}),
        ...(view.root.unreachable ? { unreachable: true as const } : {}),
      };
      held.set(view.manifest, conditioned);
      linksOf.set(conditioned, view);
      union.addView(conditioned);
    }
    // A view's place holds a value its upstream evaluated before forwarding it
    // where the upstream's kind marks the path it came from compile-eval — at
    // any template further out.
    const evaluatedBefore = (view: ConditionedView, place: ViewPlace): boolean => {
      const { unionKeys, moved, condition } = place;
      const path = formatPath(unionKeys);
      // A place with no written place in the consumer's world — an expression
      // the body wrote — is typed by the definition's own check.
      if (!moved && view.body?.noPlace.has(path)) return true;
      const links = linksWhere(view.links, (holding) => condition === FALSE || space.and(holding.condition, condition) !== FALSE);
      const link = links.find((l) => l.at === path || path.startsWith(`${l.at}.`) || path.startsWith(`${l.at}[`));
      if (!link) return false;
      const upstreamPath = link.from + path.slice(link.at.length);
      if (celEvalModeAt(built.sites.get(view.upstream.manifest) ?? NO_CEL_EVAL_SITES, upstreamPath) === "compile") return true;
      const outer = view.upstream as ConditionedView;
      return linksOf.has(outer) && evaluatedBefore(outer, { ...place, unionKeys: parseKeys(upstreamPath) });
    };
    return { evaluated: evaluatedBefore, consumers, expandIn: expandLifted, libraries: expandLibraries, openReads };
  }

  /** What the analysis over every configuration reads first: the set's
   *  choices, read in the scope its registration fills with what each
   *  consumer's values give a template body's choices, and the constructs the
   *  expansion reader refuses as written. */
  private readConfigurations(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    written: ChoiceReading,
  ): { choices: ChoiceReading; registry: AnalysisRegistry; refused: ReadonlySet<unknown>; expansion: ExpansionReading } {
    const documents = manifests.filter(isExpansionSentinel);
    const declarations = documents.length > 0 ? manifests.filter((m) => !isExpansionSentinel(m)) : manifests;
    const registry = registration.registry;
    const ctx = registry._context();
    // Where every expansion construct stands, read over the documents as
    // written: no configuration moves one.
    const expansion = readExpansionSites(declarations, documents, ctx.definitions!, ctx.aliases!, ctx.aliasesByModule ?? new Map());
    const refused = refusedSentinels(expansion);
    const { consumerReads, bodyReads, ownChoiceReads, openReads } = this.expansionReadsOf(manifests, written, refused, registry, options?.moduleDocuments);
    // A body's choices read the module's inputs and needs in the scope too.
    if (written.sites.length === 0 && consumerReads.length === 0 && bodyReads.length === 0 && bodyChoiceSources(declarations).length === 0) {
      return { choices: written, registry, refused, expansion };
    }
    const scope = choiceScopeOf(manifests, registry, [], registeredNeedTable(manifests, registry, options?.moduleDocuments), options?.moduleDocuments);
    const reading = (reads: readonly WrittenExpression[]) => readChoices(declarations, documents, scope, reads, refused, bodyReads);
    let choices = reading(consumerReads);
    // Where an import binds a value openly, which bodies need it is read through
    // every body some declaration runs, over what each decision on the way reads.
    if (choices.readsOpenBinding(ownChoiceReads)) choices = reading([...consumerReads, ...ownChoiceReads, ...openReads()]);
    return { choices, registry, refused, expansion };
  }

  /**
   * Every expression a template body's choice reads in a consumer's own
   * values, the entry's and each imported library's — read off the documents
   * as written with every option of every choice kept, through the binding a
   * body decision reads a consumer through: a value a choice of the consumer
   * decides in each of its options, a consumer some choice declares wherever
   * it is written — and every body choice of an imported library, in each
   * instance of it. What the reads amount to is the choice reading's to say.
   */
  private expansionReadsOf(
    manifests: ResourceManifest[],
    written: ChoiceReading,
    refused: ReadonlySet<unknown>,
    registry: AnalysisRegistry,
    libraries: AnalysisOptions["moduleDocuments"],
  ): {
    readonly consumerReads: readonly WrittenExpression[];
    readonly bodyReads: readonly WrittenExpression[];
    /** What the choices of each library instance's own declarations read. */
    readonly ownChoiceReads: readonly WrittenExpression[];
    /** What the decisions of every body some declaration runs, at any depth,
     *  read of declarations no body wrote. */
    openReads(): readonly WrittenExpression[];
  } {
    const templated = manifests.some(holdsTemplateConstructs);
    const dependencyTemplated = (libraries ?? []).some((d) => d.manifests.some(holdsTemplateConstructs));
    if (!templated && !dependencyTemplated) return { consumerReads: [], bodyReads: [], ownChoiceReads: [], openReads: () => [] };
    // Every option of every choice, each holding everywhere.
    const everyOption = new Map<ExpansionSentinel, ReadonlyMap<string | null, Condition>>(
      written.sites.map((site) => [site.sentinel, new Map(branchesOf(site).map(([branch]) => [branch, TRUE]))]),
    );
    const may = expandUnion(
      withCoReferrerStandIns(manifests, registry, libraries),
      NO_CHOICE_SPACE,
      everyOption,
      (sentinel) => refused.has(sentinel),
      true,
    );
    drawOutNamedInlines(may, namedInlineScopeOf(registry));
    const nested = this.liftedNestedConsumers(may, registry, true);
    const readers = this.liftedConsumerReaders(may, registry, UNDECIDED_VALUES, nested.map((n) => n.declaration), libraries, undefined);
    const reads = templated ? [...readers.expandLifted().reads] : [];
    const bodyReads: WrittenExpression[] = [];
    const ownChoiceReads: WrittenExpression[] = [];
    let entries: readonly HeldEntryImport[] = [];
    if (dependencyTemplated) {
      const ctx = registry._context();
      const rootModules = new Set(
        may.declarations.filter((d) => isModuleKind(d.manifest.kind)).map((d) => moduleIdentityOfDocument(d.manifest) as string),
      );
      const scoped = scopedImportIndex(
        may.declarations,
        (holder) => scopeFieldsOf(ctx.definitions!, holder, ctx.aliases!, ctx.aliasesByModule ?? new Map()),
        NO_CHOICE_SPACE,
      );
      entries = heldEntryImports(may, rootModules, scoped);
      for (const { expanded } of readers.expandLibraries(entries)) reads.push(...expanded.reads);
      const choosing = new Map((libraries ?? []).map((d) => [d.module, bodyChoiceSources(d.manifests)]));
      const instances = reachedInstances(may.declarations.map((d) => d.manifest), rootModules, entries);
      for (const { module, path } of instances) {
        for (const { holder, source } of choosing.get(module) ?? []) {
          bodyReads.push({ holder: { ...holder, metadata: { ...holder.metadata, importPath: [...path] } } as ResourceManifest, source });
        }
        ownChoiceReads.push(...ownChoiceSources(readers.documentsAt(module, path)?.manifests ?? []));
      }
    }
    return { consumerReads: reads, bodyReads, ownChoiceReads, openReads: () => readers.openReads(entries).reads };
  }

  /** What every key's environment reads, built once per analysis. */
  private keySetup(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registry: AnalysisRegistry,
    expansion: ExpansionReading | undefined,
    templates: TemplateDefinitions | undefined,
    union: ConditionedExpansion,
    choices: ChoiceReading,
    namedShapes: NamedShapeReader,
    variantShapes: readonly string[],
    censusShape: (id: string) => Record<string, any> | undefined,
    /** The configurations kept: the care of every key some configuration holds. */
    universe: Condition,
    reached: ReachedDefinitions,
  ): KeySetup {
    const ctx = registry._context();
    const declarations = manifests.filter((m) => !isExpansionSentinel(m));
    const rootModules = new Set<string>();
    for (const m of declarations) {
      if (isModuleKind(m.kind) && moduleIdentityOfDocument(m)) rootModules.add(moduleIdentityOfDocument(m)!);
    }
    const names = new ConditionedNameIndex(union);
    // A declaration holding a cut point varies with the classes deciding it.
    const cuts = (declaration: ConditionedDeclaration) => parts.holdsCutPoint(declaration);
    let kept: DoorCare | undefined;
    let whole: DoorCare | undefined;
    let standIns: ReadonlyMap<string, Record<string, any>> | undefined;
    const careAt = (witness: World): DoorCare => {
      if (witness.forcing) return (whole ??= doorCare(union, undefined, cuts));
      if (!union.space.holds(universe, witness.assignment)) {
        throw new Error(`internal: a key is read at ${assignmentKey(witness.assignment)}, which no configuration kept is, with no branch forced.`);
      }
      return (kept ??= doorCare(union, universe, cuts));
    };
    const byName = new Map<string, ConditionedDeclaration[]>();
    const moduleDocuments: ConditionedDeclaration[] = [];
    const kindsAndImports: ConditionedDeclaration[] = [];
    for (const declaration of union.declarations) {
      const name = declaration.manifest.metadata?.name;
      if (typeof name === "string") byName.set(name, [...(byName.get(name) ?? []), declaration]);
      if (isModuleKind(declaration.manifest.kind)) moduleDocuments.push(declaration);
      if (isKindDocumentOrImport(declaration.manifest)) kindsAndImports.push(declaration);
    }
    const libraryManifests = new Map<string, ResourceManifest[]>();
    for (const doc of options?.moduleDocuments ?? []) libraryManifests.set(doc.module, doc.manifests);
    let moduleBases: readonly ResourceManifest[] | undefined;
    const typedEnvironments = new TypedEnvironments();
    const globalsOverlays = new ModuleGlobalsOverlays();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map();
    // A varying named shape is read by a reach through its classes alone —
    // every instance's, for a library imported more than once: a reach is
    // memoised per declaration and kind, not per instance of the shape's module.
    const varying: VaryingShapeClasses<Condition> | undefined =
      variantShapes.length === 0
        ? undefined
        : {
            classesOf: (id) => (namedShapes.varies(id) ? namedShapes.classes(id) : undefined),
            always: TRUE,
            and: (a, b) => union.space.and(a, b),
            or: (a, b) => union.space.or(a, b),
            isNever: (condition) => condition === FALSE,
          };
    const parts = new KeyParts({
      union,
      names,
      careAt,
      defs,
      aliases,
      aliasesByModule,
      templates,
      scopeFieldsOf: (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
      varying,
    });
    return {
      manifests,
      options,
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      libraries: libraryDeclarations(options?.moduleDocuments ?? []),
      moduleCallNames: moduleCallNamesByModule(manifests),
      templates,
      expansion,
      templated: manifests.some(holdsTemplateConstructs),
      reached,
      union,
      views: new Set(union.views),
      viewsByUpstream: viewsByUpstreamOf(union.views),
      names,
      careAt,
      moduleDocumentsVary: union.declarations.some(
        (d) =>
          isModuleKind(d.manifest.kind) &&
          Object.entries(d.manifest).some(([key, field]) => key !== "targets" && holdsChoice(field)),
      ),
      choices,
      namedShapes,
      shapeStandIns: () => (standIns ??= namedShapes.standIns([])),
      censusShape,
      varying,
      parts,
      referrers: new UnionReferrers(union, (declaration) => {
        const started = observingKeyCosts() ? performance.now() : undefined;
        // Read through the conditioned reach: a slot a varying named shape
        // declares holds its declaration only where it is a slot.
        const places = nestedPlacesOf(union, declaration, (projected, witness) => parts.nestedAt(projected, witness));
        if (started !== undefined) {
          reportKeyCost({ kind: "nested-places", enumerations: places.enumerations, milliseconds: performance.now() - started });
        }
        return places;
      }),
      byName,
      moduleDocuments,
      moduleBases: (witness) => {
        moduleBases ??= moduleDocuments
          .filter((declaration) => parts.presentAt(declaration, witness))
          .map((declaration) => {
            const base = { ...(parts.partAt(declaration, witness).manifests[0] as Record<string, unknown>) };
            delete base.targets;
            typedEnvironments.identify(base);
            return base as unknown as ResourceManifest;
          });
        return moduleBases;
      },
      globalsOverlays,
      needReadings: needReadingsOf(defs, aliases, {
        aliasesByModule,
        rootModules,
        libraries: libraryDeclarations(options?.moduleDocuments ?? []),
      }),
      inputAgreement: new DecidedInputAgreement(globalsOverlays, choices),
      kindsAndImports,
      writtenRefusals: new Set(expansion?.diagnostics ?? []),
      libraryManifests,
      typedEnvironments,
      siteContexts: new SiteContexts(),
      throwsSites: createThrowsSites(defs, aliases, aliasesByModule, rootModules, (value) => parts.writtenOf(value)),
      // Every key reads the one index of the union's callables, each by class.
      functions: new ModuleFunctionIndex(
        {
          space: union.space,
          // Over the whole space: a branch no configuration kept takes is still
          // read, at a witness outside the configurations kept.
          universe: TRUE,
          declarations: [...union.declarations, ...union.views].map((declaration) => ({
            manifest: declaration.manifest,
            condition: declaration.condition,
            project: (read) => {
              const projected = union.projectBy(declaration.manifest, read);
              return projected.present ? (projected.value as ResourceManifest) : undefined;
            },
          })),
          normalize: (projected) => withCanonicalSignature(projected, aliases, aliasesByModule),
        },
        { defs, aliases, aliasesByModule, rootModules, moduleCallNames: moduleCallNamesByModule(manifests) },
      ),
      importersByModule: importersByModuleOf(
        union.declarations.map((d) => d.manifest),
        rootModules,
      ),
      variantShapes,
    };
  }

  /**
   * The declarations of `selection` present at the door's witness — with every
   * declaration no configuration varies whose part is not the same at every
   * witness, and, read `whole`, every module document — each normalized as a configuration's
   * analysis normalizes it (`key-parts.ts`): a template definition's body as
   * the witness decides it — in `variant`, for a pass still reading one —
   * inline declarations extracted, references stamped with what they resolve
   * to at the witness, scope members collected. Beneath them stands the
   * shared layer. A declaration reached by name
   * (`byName`) is held as the regions read in it, found by its name. For the
   * declarations of `group` (the site's own and what is drawn out of it), the
   * consumer expansions and the forward views.
   */
  private normalizeKey(...args: Parameters<StaticAnalyzer["normalizeKeyIn"]>): KeyNormalization {
    return withKeyOpen(() => this.normalizeKeyIn(...args));
  }

  private normalizeKeyIn(
    setup: KeySetup,
    scope: DoorScope,
    selection: Iterable<ConditionedDeclaration>,
    views: "group" | "none",
    /** Regions normalized on their own a judgement reads, placed with the rest. */
    regions: readonly RegionPart[] = [],
    /** The region of `regions` the site's own checks run over, in place of its
     *  declaration. */
    ownRegion?: RegionPart,
    /** The declarations the key reaches by name only as some of their regions,
     *  by those regions' union paths: each one some configuration it is judged
     *  for varies is held as those regions, normalized on their own and found
     *  by name — never whole. */
    byName: ReadonlyMap<ConditionedDeclaration, readonly (readonly (string | number)[])[]> = new Map(),
    /** The declarations of `selection` held whole by name, and the readers
     *  holding each so. */
    wholeByName: ReadonlyMap<ConditionedDeclaration, ReadonlySet<WholeNameReader>> = new Map(),
  ): KeyNormalization {
    const { defs, aliases, aliasesByModule, rootModules, options, parts: cache } = setup;
    const { witness } = scope;
    const shared = cache.sharedLayer(witness);
    if (observingKeyCosts()) {
      const varying = [...setup.union.declarations, ...setup.union.views].filter(
        (declaration) => cache.presentAt(declaration, witness) && !scope.care.invariant.has(declaration),
      );
      reportKeyCost({ kind: "varying", live: !witness.forcing, declarations: varying.length });
    }
    const selected = new Set<ConditionedDeclaration>();
    for (const each of [selection, shared.dependent]) {
      for (const declaration of each) if (cache.presentAt(declaration, witness)) selected.add(declaration);
    }
    // A template definition the shared layer holds at its first values, whose
    // body the witness decides otherwise, is the key's own.
    for (const declaration of cache.touchedDefinitions(witness)) {
      if (shared.templated.has(declaration) && cache.presentAt(declaration, witness)) selected.add(declaration);
    }
    if (ownRegion && !regions.includes(ownRegion)) {
      throw new Error(`internal: the region of own-check site ${scope.site} is not among the regions its key normalizes.`);
    }
    // A declaration no configuration of the care varies is the shared layer's,
    // or held whole beside it.
    const byNameParts: RegionPart[] = [];
    let byNameExtent = 0;
    for (const [declaration, roots] of byName) {
      if (selected.has(declaration) || !cache.presentAt(declaration, witness)) continue;
      // Listed among the key's own declarations — what `resources` publishes —
      // as the shared layer's own part.
      if (scope.care.invariant.has(declaration)) {
        selected.add(declaration);
        continue;
      }
      byNameParts.push(cache.regionsAt(declaration, roots, witness));
      if (observingKeyCosts()) byNameExtent += cache.extentAt(declaration, roots, witness);
    }
    const held = byNameParts.length === 0 ? regions : [...regions, ...byNameParts];
    if (scope.own && !selected.has(scope.own)) {
      throw new Error(`internal: the declaration of CEL site ${scope.site} is absent where its key is read.`);
    }
    const parts = [...selected].map((declaration) => cache.partAt(declaration, witness));
    const hidden = new Set<ResourceManifest>();
    for (const part of parts) {
      const held = shared.templated.get(part.declaration);
      if (held && held !== part) for (const m of held.manifests) hidden.add(m);
    }
    const own = partManifests(parts);
    const ownTemplates = templateVariantsOf(parts);
    const templateVariants: TemplateVariantsView = {
      get: (key) => ownTemplates.get(key) ?? shared.templateVariants.get(key),
      get size() {
        return ownTemplates.size + shared.templateVariants.size;
      },
      values: () => [...ownTemplates.values(), ...shared.templateVariants.values()],
    };
    const scopeMembers = new ScopeMembers(
      [...parts, ...held].flatMap((part) => [...part.members, ...part.kindMembers]),
    );
    const ownPart = scope.own ? parts.find((part) => part.declaration === scope.own) : undefined;
    // The site's own declaration, what extraction drew out of it, and its scope
    // members, at any depth.
    const group = new Set<ResourceManifest>(
      scope.together
        ? parts.filter((part) => scope.together!.has(part.declaration)).flatMap((part) => part.manifests)
        : (ownRegion?.manifests ?? ownPart?.manifests ?? []),
    );
    const groupManifests: ResourceManifest[] = ownRegion ? [...ownRegion.manifests] : own.filter((m) => group.has(m));
    const layered = (list: readonly ResourceManifest[]): DoorLayers => ({
      own: list,
      names: new ScopedNameResolver(list, MANIFEST_READING, { resolver: shared.names, order: analysisOrder, hidden }),
      shared,
      hidden,
    });
    // What extraction drew out of a region, and its scope members, are read by
    // name — the members in the scope declaring them — where its declaration is
    // not held whole; a declaration reached by name is found by its own name
    // too, as the regions held of it — the site's own, where a reference it
    // reads, or one of a declaration referencing it, resolves to it, as the
    // site's region.
    const namesItself = ({ declaration }: RegionPart): boolean => {
      const name = declaration.manifest.metadata?.name;
      if (declaration !== scope.region || typeof name !== "string" || byName.has(declaration)) return false;
      return scope.coverage.outcomes.has(name) || scope.coverage.referrers.has(referredIdentity(name, []));
    };
    const regionMembers = [
      ...regions
        .filter((region) => !selected.has(region.declaration))
        .flatMap((region) => region.manifests.filter((m) => m !== region.projection.value || namesItself(region))),
      ...byNameParts.flatMap((part) => part.manifests),
    ];
    const before = layered(regionMembers.length === 0 ? own : [...own, ...regionMembers].sort(analysisOrder));
    const over = views === "group" ? [...groupManifests] : [];
    const viewShapes = viewShapeLookup(
      { defs, aliases, aliasesByModule, rootModules: new Set(rootModules) },
      () => namedShapesAmong(over, defs, aliases, aliasesByModule),
      options,
    );
    const consumers =
      setup.templated && over.length > 0
        ? readTemplateConsumers({
            manifests: over as unknown as ResourceManifest[],
            names: doorResolution(before, scope),
            registry: defs,
            shapes: viewShapes,
            aliases,
            aliasesByModule,
            rootModules,
            decidedValue: valueInAt(setup.choices, scope.witness),
            decidedRead: readValueInAt(setup.choices, scope.witness),
          })
        : undefined;
    const forwardViews =
      views === "none"
        ? undefined
        : buildTemplateForwardViews(
            over,
            doorResolution(before, scope),
            listRequests(over as unknown as ResourceManifest[], { derivedShapes: defs.derivedShapeLookup }),
            defs,
            aliases,
            { aliasesByModule, rootModules },
            (consumer, runner, standing) => consumerBody(consumers?.expansionOf(consumer, runner, standing)),
            consumers?.bindingOf,
            viewShapes,
          );
    const allManifests = [...own];
    const moduleDocuments = setup.moduleBases(witness);
    if (forwardViews && forwardViews.analyzed.length > 0) {
      resolveSchemaTypeRefs(forwardViews.analyzed, aliases, aliasesByModule, defs);
      rankForwardViews(forwardViews.analyzed);
      allManifests.push(...forwardViews.analyzed);
      groupManifests.push(...forwardViews.analyzed);
      for (const view of forwardViews.analyzed) group.add(view);
    }
    const layers = forwardViews && forwardViews.analyzed.length > 0 ? layered(allManifests) : before;

    // A part normalized whole moves its declaration's positions where a region
    // of the same declaration would. A forward view's region is placed by its
    // projection's place map, at its consumer, once every other move is made.
    const orderOf = (region: { readonly declaration: ConditionedDeclaration }): number =>
      viewOrder(setup.union.views).get(region.declaration as ConditionedView)!;
    const viewRegions = [...held, ...parts].filter((region) => setup.views.has(region.declaration)).sort((a, b) => orderOf(a) - orderOf(b));
    const layout = new Map<ResourceManifest, readonly number[]>();
    for (const region of viewRegions) {
      const order = orderOf(region);
      region.manifests.forEach((m, i) => layout.set(m, i === 0 ? [0, order] : [1, order, i - 1]));
    }
    const relocate = relocatorOf(
      [...held, ...parts].filter((region) => !setup.views.has(region.declaration)).map((region) => region.projection),
    );
    const viewEntries = viewRegions.map((region) => {
      const view = region.declaration as ConditionedView;
      const consumer = view.consumer.manifest;
      // A consumer written inside a declaration is reported where it is
      // written there: its places are that declaration's holder's, and its own
      // root is where it stands in it.
      const within = view.consumer.declaredIn;
      const reportedAs = within
        ? (setup.union.placeOf(within.manifest).resource ?? {
            kind: within.manifest.kind,
            name: within.manifest.metadata?.name as string,
          })
        : setup.union.placeOf(consumer).resource;
      const consumerPlaces = cache.placesAt(consumer, witness);
      const rootPlaces = within
        ? { ...consumerPlaces, mappings: [{ from: [], to: view.consumer.at }, ...consumerPlaces.mappings] }
        : consumerPlaces;
      const reported = reportedAs ?? { kind: consumer.kind, name: consumer.metadata?.name as string };
      return {
        manifests: region.manifests,
        entryKind: view.entryKind,
        entryName: view.entryName,
        root: consumer,
        ...(reportedAs ? { reportedAs } : {}),
        places: cache.placesAt(view.manifest, witness),
        rootPlaces,
        ...(view.body ? { body: view.body } : {}),
        // Where the consumer's root is written, as a run places its own.
        rootOrigin: JSON.stringify([
          reported.kind,
          reported.name,
          (consumer.metadata as { source?: unknown } | undefined)?.source,
          relocatePath("", rootPlaces.mappings),
        ]),
      };
    });
    const regionViews = viewEntries.length === 0 ? undefined : placedViews(viewEntries);
    const viewOrigins: ViewOrigin[] = [
      ...(forwardViews?.consumers() ?? []).map(([view, root]) => ({ view, root })),
      ...viewEntries.map((entry) => ({ view: entry.manifests[0]!, root: entry.root, rootOrigin: entry.rootOrigin })),
    ];
    const topLevel = [...held.flatMap((region) => region.manifests), ...allManifests].filter((m) => !isScopeMemberDeclaration(m));
    const placementStages = {
      scopeMembers,
      origins: syntheticOrigins(topLevel),
      forms: formPlaces(topLevel),
      bodies: { variants: templateVariants.values(), written: setup.writtenRefusals },
      // A message quoting its place is rendered from where it now stands.
      expansion: relocate,
    };
    // A finding about a forward view moves on to where its consumer wrote it.
    const placement = new Placement({
      ...placementStages,
      ...(forwardViews ? { views: forwardViews } : {}),
      ...(regionViews ? { writtenViews: regionViews } : {}),
    });
    const inViews = new Placement(placementStages);
    // A part the shared layer holds for a declaration the key reads is
    // normalized once for every key, never for this one.
    const byNameNodes = byNameParts.reduce((n, part) => n + part.nodes, 0);
    const sharedParts = observingKeyCosts() ? new Set<object>(shared.parts) : new Set<object>();
    const nodes = observingKeyCosts()
      ? parts.reduce(
          (n, part) => (sharedParts.has(part) && part.declaration !== scope.own ? n : n + countNodes(part.projection.value)),
          0,
        ) +
        regions.reduce((n, region) => n + region.nodes, 0) +
        byNameNodes
      : 0;
    // A declaration held whole by name for a reader other than a named
    // shape's, normalized for this key.
    const heldWhole: string[] = [];
    if (observingKeyCosts()) {
      for (const part of parts) {
        const readers = wholeByName.get(part.declaration);
        if (!readers || part.declaration === scope.own || sharedParts.has(part)) continue;
        const defects = [...readers].filter((reader) => reader !== "shape");
        if (defects.length > 0 || readers.size === 0) {
          heldWhole.push(`${defects.join("+") || "unlabelled"}:${String(part.declaration.manifest.metadata?.name)}`);
        }
      }
    }
    const forwards = keyDoorForwards(setup, witness, scope.site, [...regions, ...held, ...parts], shared.parts, forwardViews);
    return {
      allManifests,
      layers,
      forwards,
      scopeMembers,
      templateVariants,
      consumers,
      forwardViews,
      viewManifests: viewRegions.flatMap((region) => region.manifests),
      layout,
      group,
      groupManifests,
      raw: ownRegion?.raw ?? ownPart?.raw,
      placed: (found) => placement.place(found),
      inViews: (found) => inViews.place(found),
      views: viewOrigins,
      nodes,
      byName: { nodes: byNameNodes, extent: byNameExtent },
      wholeByName: heldWhole,
      moduleDocuments,
    };
  }

  /** Each CEL expression of `manifests`' site: the written place a finding
   *  about it is reported at. A kind's example has a site and no expression. */
  private siteIdsOf(
    manifests: readonly ResourceManifest[],
    placed: (found: AnalysisDiagnostic[]) => AnalysisDiagnostic[],
  ): {
    siteOf(m: ResourceManifest, path: string): string | undefined;
    expressionsOf(site: string): readonly { engine: string; source: string }[];
    /** The manifests holding the site's expressions. */
    holdersOf(site: string): ReadonlySet<ResourceManifest>;
  } {
    const probes: AnalysisDiagnostic[] = [];
    const probed: { m: ResourceManifest; path: string; engine: string; source: string }[] = [];
    for (const m of manifests) {
      const meta = m.metadata as { name?: unknown; source?: unknown } | undefined;
      walkOwnCelExpressions(m, "", (source, path, engine) => {
        const probe: AnalysisDiagnostic = {
          severity: DiagnosticSeverity.Hint,
          code: `${PLACEMENT_PROBE}:${probed.length}`,
          source: SOURCE,
          message: "",
          data: { resource: { kind: m.kind, name: meta?.name as string }, filePath: meta?.source as string | undefined, path },
        };
        probes.push(foundAt(probe, m));
        probed.push({ m, path, engine, source });
      });
    }
    const ids = new Map<ResourceManifest, Map<string, string>>();
    const expressions = new Map<string, { engine: string; source: string }[]>();
    const holders = new Map<string, Set<ResourceManifest>>();
    for (const at of placed(probes)) {
      const { m, path, engine, source } = probed[Number(String(at.code).slice(PLACEMENT_PROBE.length + 1))]!;
      const site = placedSiteName(at);
      if (site === undefined) continue;
      let byPath = ids.get(m);
      if (!byPath) ids.set(m, (byPath = new Map()));
      byPath.set(path, site);
      if (!isKindExample(m, path)) expressions.set(site, [...(expressions.get(site) ?? []), { engine, source }]);
      holders.set(site, (holders.get(site) ?? new Set()).add(m));
    }
    return {
      siteOf: (m, path) => ids.get(m)?.get(path),
      expressionsOf: (site) => expressions.get(site) ?? [],
      holdersOf: (site) => holders.get(site) ?? new Set(),
    };
  }

  /** Whether any of `present` — every declaration and view that may report
   *  observed state, at the witness — reports it once normalized. The views are
   *  the union's, held as parts; none is built here. */
  private reportsObservedStateAt(
    setup: KeySetup,
    present: readonly ConditionedDeclaration[],
    witness: World,
  ): boolean {
    const presentSet = new Set(present);
    const names = new Set(present.map((d) => d.manifest.metadata?.name).filter((n): n is string => typeof n === "string"));
    const scope: DoorScope = {
      site: "(whether any declaration reports observed state)",
      union: setup.union,
      names: setup.names,
      witness,
      coverage: { names, wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
      care: setup.careAt(witness),
    };
    const normalized = this.normalizeKey(setup, scope, [...presentSet, ...setup.kindsAndImports], "none");
    const requests = doorRequests(normalized.layers, scope, () => [], setup.moduleDocumentsVary, normalized.moduleDocuments, viewsOf(normalized), setup.defs.derivedShapeLookup, keyDerivedShapes(setup));
    const moduleScopes = { aliasesByModule: setup.aliasesByModule, rootModules: setup.rootModules, libraries: setup.libraries };
    return [...observedDeclarations(requests, setup.defs, setup.aliases, moduleScopes)].some(
      (d) => d.resource.status || d.resource.reading,
    );
  }

  /** Where the analysis reports each expression of a template body, the body
   *  decided at an assignment of its definition's own dimensions: its
   *  definition normalized there, at the first configuration kept, and each
   *  expression's place in the body so decided placed as a key's door places
   *  it. */
  private bodySitePlaces(setup: KeySetup, universe: Condition): BodySitePlaces {
    const first = setup.union.space.firstAssignment(universe);
    return (definition, assignment, forcing) => {
      const out = new Map<object, string>();
      if (!first) return out;
      const witness: World = World.key({ ...first, ...assignment }, undefined, forcing);
      const scope: DoorScope = {
        site: "(the sites of a template body)",
        union: setup.union,
        names: setup.names,
        witness,
        coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
        care: setup.careAt(witness),
      };
      const normalized = this.normalizeKey(setup, scope, setup.kindsAndImports, "none");
      const expanded = normalized.templateVariants.get(templateKeyOf(definition))?.variant.expansion.definition ?? definition;
      const { siteOf } = this.siteIdsOf([expanded], normalized.placed);
      const visit = (value: unknown, keys: (string | number)[]): void => {
        if (value === null || typeof value !== "object") return;
        if (isTaggedSentinel(value)) {
          const site = siteOf(expanded, pathText(keys));
          if (site !== undefined && isBodySiteId(site) && !out.has(value)) out.set(value, site);
          return;
        }
        if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...keys, i]));
        else for (const [key, field] of Object.entries(value)) visit(field, [...keys, key]);
      };
      for (const field of TEMPLATE_BODY_FIELDS) visit((expanded as Record<string, unknown>)[field], [field]);
      return out;
    };
  }

  /**
   * One key of a CEL site judged in its own environment: the declarations its
   * classes cover, the site's own, and the ones no configuration varies, at
   * the key's witness, read through the door (`key-door.ts`) — never a
   * configuration's analysis.
   */
  private judgeKey(setup: KeySetup, request: KeyRequest): CelSiteVerdict {
    reportAnalysisRun("door");
    const started = observingKeyCosts() ? performance.now() : undefined;
    try {
      return reachAt(setup, request.witness, () =>
        judgedBeyond(setup, "cel", request.site, request.coverage, (coverage, beyond) =>
          this.judgeKeyIn(setup, { ...request, coverage, ...(request.region && beyond.has(request.declaration) ? { region: wholeRegionOf(request.region) } : {}) }),
        ),
      );
    } finally {
      if (started !== undefined) reportKeyCost({ kind: "door", family: "cel", site: request.site, milliseconds: performance.now() - started });
    }
  }

  private judgeKeyIn(setup: KeySetup, request: KeyRequest): CelSiteVerdict {
    const { union, defs, aliases, aliasesByModule, rootModules, moduleCallNames } = setup;
    const { coverage, witness } = request;
    // A key is judged on its site's region (`CelRegion`), read at this witness:
    // its read producers carved, each stand-in carrying its producer's fact.
    // Without one the declaration is held whole.
    const region = request.region ? request.region(witness) : undefined;
    const carvedFacts = new Map(region?.carved.map((carve) => [JSON.stringify(carve.keys), carve.fact]));
    const part = region
      ? setup.parts.regionsAt(
          request.declaration,
          region.roots,
          witness,
          region.carved.map((carve) => carve.keys),
          (keys) => carvedResult(carvedFacts.get(JSON.stringify(keys))!),
        )
      : undefined;
    const scope: DoorScope = {
      site: request.site,
      union,
      names: setup.names,
      witness,
      coverage,
      care: setup.careAt(witness),
      ...(part ? { region: request.declaration } : { own: request.declaration }),
    };
    const selection = keySelection(setup, request.declaration, coverage);
    const normalized = this.normalizeKey(
      setup,
      scope,
      // The site's own declaration only where a class covers it by name.
      part ? selection.declarations.slice(1) : selection.declarations,
      // A region's site is judged where the union holds it: a forwarded value
      // as a site of the view holding it, never through a view built here.
      part || setup.views.has(request.declaration) ? "none" : "group",
      part ? [part] : [],
      part,
      selection.byName,
      selection.wholeByName,
    );
    if (observingKeyCosts()) {
      reportDoorNodes("cel", request.site, normalized);
      reportKeyCost({ kind: "cel", site: request.site, nodes: normalized.nodes });
    }
    const { scopeMembers, forwardViews } = normalized;
    const groupManifests = [...normalized.groupManifests];
    // A scoped import of the group is no analysed member, yet its
    // `variables:` / `secrets:` are sites of its holder's.
    const celManifests = [...groupManifests, ...scopedImportsHeldBy(scopeMembers.all, groupManifests)];

    const { siteOf, expressionsOf, holdersOf } = this.siteIdsOf(celManifests, normalized.placed);
    const stepNames = region?.stepNames;
    const siteHolders = holdersOf(request.site);
    // The steps the site reads: a step it cannot reach is typed open, its
    // target never asked for. The inputs it reads: what its classes narrow.
    const { stepsRead, inputsRead } = rootsReadBy(expressionsOf(request.site));
    const { celJudge, split, splitInputs: splitInputsOf, readShapes } = this.celKeyEnvironment(setup, scope, normalized, {
      groupManifests,
      inputsRead,
      mayHold: this.bodyEntriesFor(setup, request.site, request.declaration, inputsRead),
      ...(stepsRead ? { stepsRead } : {}),
      ...(stepNames ? { stepNamesAt: (m: ResourceManifest) => (siteHolders.has(m) ? stepNames : undefined) } : {}),
      observed: coverage.observed,
      declaration: request.declaration.manifest,
    });

    const found: AnalysisDiagnostic[] = [];
    const facts: CelOccurrenceFacts[] = [];
    const expressions: { engine: string; source: string; module: ResourceManifest }[] = [];
    visitManifest(
      celManifests,
      defs,
      {
        onResourceEnter: (e) => celJudge.enterResource(e.source, e.definition as unknown as ResourceDefinition | undefined),
        onCel: (e) => {
          const m = e.source as unknown as ResourceManifest;
          if (forwardViews?.defersCel(e.source, e.path) || e.engineName === REF_ENGINE) return;
          if (siteOf(m, e.path) !== request.site) return;
          found.push(...eachFoundAt(m, (at) => celJudge.judge(e, "site", at, { site: request.site, key: request.key })));
          // Where the run meets this occurrence: the manifest it stands in.
          facts.push({ layout: normalized.layout.get(m) ?? [], ...celJudge.factsAt(m, e.path, e.expr) });
          if (!isKindExample(m, e.path)) expressions.push({ engine: e.engineName, source: e.expr, module: m });
        },
      },
      { aliases, aliasesByModule, rootModules, shapes: readShapes },
    );
    if (facts.length === 0) {
      throw new Error(`internal: the CEL site ${request.site} is missing from its key's environment.`);
    }
    this.refuseUncoveredReads(setup, scope, expressions);
    const splitOn = split.discriminating();
    const splitInputs = splitInputsOf();
    return {
      ...celVerdictOf(found, normalized.placed),
      facts,
      ...(splitOn.length > 0 ? { split: splitOn } : {}),
      ...(splitInputs.length > 0 ? { splitInputs } : {}),
    };
  }

  /** What a body site's `resources` record lists of `declaration`'s body: the
   *  body as written — every entry some way of deciding it declares — but an
   *  entry the site reads, which is there exactly where its key's class says. */
  private bodyEntriesFor(
    setup: KeySetup,
    site: string,
    { manifest }: ConditionedDeclaration,
    inputsRead: ReturnType<typeof rootsReadBy>["inputsRead"],
  ): (definition: ResourceManifest) => ReadonlyMap<string, string | undefined> | undefined {
    const holder = isBodySiteId(site) && setup.templates?.definitions.includes(manifest) ? manifest : undefined;
    return (definition) => {
      if (!holder || templateKeyOf(definition) !== templateKeyOf(holder) || inputsRead.whole.has("resources")) return undefined;
      const may = new Map<string, string | undefined>(mayBodyEntries(setup.templates!.readingOf(holder), setup));
      for (const read of inputsRead.entries) if (read.startsWith("resources.") && may.has(read.slice(10))) may.set(read.slice(10), undefined);
      return may;
    };
  }

  /** A read the key does not cover is a refusal, whatever the verdict: a call
   *  to a function, or a read of a declared `resources` entry — a member or
   *  the whole value — whose content no class of the key holds. */
  private refuseUncoveredReads(
    setup: KeySetup,
    scope: DoorScope,
    expressions: readonly { engine: string; source: string; module: ResourceManifest }[],
  ): void {
    for (const { engine, source, module } of expressions) {
      const names = moduleCallNamesOf(setup.moduleCallNames, module);
      for (const expression of readSourcesOf(engine, source)) {
        const parsed = parseCelSource(expression, names);
        if (!parsed) continue;
        for (const call of qualifiedCallsOf(parsed.root)) {
          const callee = call.slice(call.indexOf(".") + 1);
          if (!answersName(scope, callee)) throw new DoorRefusal(scope.site, `for the function '${call}'`, setup.names.declarationsNamed(callee));
        }
        for (const chain of extractAccessChains(parsed.root)) {
          if (chain[0] !== "resources") continue;
          const read = chain[1] === undefined || chain[1] === INDEX_SEGMENT ? [...setup.names.names()] : [chain[1]];
          for (const name of read) {
            if (setup.names.declarationsNamed(name).length === 0 || holdsContentOf(scope, name)) continue;
            throw new DoorRefusal(scope.site, `for the content of 'resources.${name}'`, setup.names.declarationsNamed(name));
          }
        }
      }
    }
  }

  /**
   * The sites of one declaration, of one template body or of one consumer's
   * forward views, whose keys hold in the same configurations, judged in one environment over what those keys
   * cover together: every class there is the same throughout, so each site's verdict
   * is what its own environment gives. None where some read is covered by none
   * of them, or splits: each site is then judged alone.
   */
  private judgeSharedKey(setup: KeySetup, request: SharedKeyRequest): ReadonlyMap<string, CelSiteVerdict> | undefined {
    reportAnalysisRun("door");
    try {
      return reachAt(setup, request.witness, () => this.judgeSharedKeyIn(setup, request));
    } catch (error) {
      if (error instanceof DoorRefusal) return undefined;
      throw error;
    }
  }

  private judgeSharedKeyIn(setup: KeySetup, request: SharedKeyRequest): ReadonlyMap<string, CelSiteVerdict> | undefined {
    const { defs, aliases, aliasesByModule, rootModules } = setup;
    const { declaration, witness, coverage } = request;
    const scope: DoorScope = {
      site: request.sites[0]!,
      union: setup.union,
      names: setup.names,
      witness,
      coverage,
      care: setup.careAt(witness),
      ...(request.views ? { together: request.views } : { own: declaration }),
    };
    const selection = keySelection(setup, declaration, coverage);
    const declarations = request.views ? [...request.views, ...selection.declarations.slice(1)] : selection.declarations;
    // A body's site is judged as its own key judges it.
    const views = isBodySiteId(scope.site) ? "group" : "none";
    const normalized = this.normalizeKey(setup, scope, declarations, views, [], undefined, selection.byName, selection.wholeByName);
    if (observingKeyCosts()) {
      reportSharedDoorNodes("cel", request.sites, normalized);
      reportKeyCost({ kind: "cel", site: scope.site, nodes: normalized.nodes });
    }
    const groupManifests = [...normalized.groupManifests];
    const celManifests = [...groupManifests, ...scopedImportsHeldBy(normalized.scopeMembers.all, groupManifests)];
    const { siteOf, expressionsOf } = this.siteIdsOf(celManifests, normalized.placed);
    const { stepsRead, inputsRead } = rootsReadBy(request.sites.flatMap(expressionsOf));
    const { celJudge, split, splitInputs: splitInputsOf, readShapes } = this.celKeyEnvironment(setup, scope, normalized, {
      groupManifests,
      inputsRead,
      mayHold: this.bodyEntriesFor(setup, scope.site, declaration, inputsRead),
      ...(stepsRead ? { stepsRead } : {}),
      observed: coverage.observed,
      declaration: declaration.manifest,
    });
    const judged = new Map<string, { found: AnalysisDiagnostic[]; facts: CelOccurrenceFacts[] }>(
      request.sites.map((site) => [site, { found: [], facts: [] }]),
    );
    const expressions: { engine: string; source: string; module: ResourceManifest }[] = [];
    visitManifest(
      celManifests,
      defs,
      {
        onResourceEnter: (e) => celJudge.enterResource(e.source, e.definition as unknown as ResourceDefinition | undefined),
        onCel: (e) => {
          const m = e.source as unknown as ResourceManifest;
          if (normalized.forwardViews?.defersCel(e.source, e.path) || e.engineName === REF_ENGINE) return;
          const site = siteOf(m, e.path);
          const held = site === undefined ? undefined : judged.get(site);
          if (!held) return;
          held.found.push(...eachFoundAt(m, (at) => celJudge.judge(e, "site", at, { site: site!, key: request.key })));
          held.facts.push({ layout: normalized.layout.get(m) ?? [], ...celJudge.factsAt(m, e.path, e.expr) });
          if (!isKindExample(m, e.path)) expressions.push({ engine: e.engineName, source: e.expr, module: m });
        },
      },
      { aliases, aliasesByModule, rootModules, shapes: readShapes },
    );
    this.refuseUncoveredReads(setup, scope, expressions);
    if (split.discriminating().length > 0 || splitInputsOf().length > 0) return undefined;
    const out = new Map<string, CelSiteVerdict>();
    for (const [site, { found, facts }] of judged) {
      if (facts.length === 0) throw new Error(`internal: the CEL site ${site} is missing from the environment its declaration's sites share.`);
      out.set(site, { ...celVerdictOf(found, normalized.placed), facts });
    }
    return out;
  }

  /**
   * The empty key: in a space where nothing varies, the CEL sites of `sites`
   * judged in one environment — every declaration whole at the witness, over
   * the shared layer — as a check with no choice judges them; each site's
   * verdict by its id.
   */
  private judgeEmptyKey(setup: KeySetup, request: EmptyKeyRequest): ReadonlyMap<string, CelSiteVerdict> {
    reportAnalysisRun("door");
    return reachAt(setup, request.witness, () => this.judgeEmptyKeyIn(setup, request));
  }

  private judgeEmptyKeyIn(setup: KeySetup, request: EmptyKeyRequest): ReadonlyMap<string, CelSiteVerdict> {
    const { defs, aliases, aliasesByModule, rootModules } = setup;
    const { witness } = request;
    const scope: DoorScope = {
      site: EMPTY_KEY_SITE,
      union: setup.union,
      names: setup.names,
      witness,
      coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
      care: setup.careAt(witness),
    };
    // Every declaration and forward view, as a check with no choice holds
    // them; a view's sites hold keys of their own.
    const normalized = this.normalizeKey(setup, scope, [...setup.union.declarations, ...setup.union.views], "none");
    const isView = viewsOf(normalized);
    const declared = normalized.allManifests.filter((m) => !isView(m));
    const celManifests = [...declared, ...scopedImportsHeldBy(normalized.scopeMembers.all, declared)];
    const { siteOf } = this.siteIdsOf(celManifests, normalized.placed);
    const { celJudge, split, readShapes } = this.celKeyEnvironment(setup, scope, normalized, {
      groupManifests: celManifests,
      mayHold: () => undefined,
      observed: request.observed,
    });
    const judged = new Map<string, { found: AnalysisDiagnostic[]; facts: CelOccurrenceFacts[] }>(
      request.sites.map((site) => [site.id, { found: [], facts: [] }]),
    );
    visitManifest(
      celManifests,
      defs,
      {
        onResourceEnter: (e) => celJudge.enterResource(e.source, e.definition as unknown as ResourceDefinition | undefined),
        onCel: (e) => {
          const m = e.source as unknown as ResourceManifest;
          if (e.engineName === REF_ENGINE) return;
          const site = siteOf(m, e.path);
          const held = site === undefined ? undefined : judged.get(site);
          if (!held) return;
          held.found.push(...eachFoundAt(m, (found) => celJudge.judge(e, "site", found, { site: site!, key: EMPTY_KEY_SITE })));
          held.facts.push({ layout: normalized.layout.get(m) ?? [], ...celJudge.factsAt(m, e.path, e.expr) });
        },
      },
      { aliases, aliasesByModule, rootModules, shapes: readShapes },
    );
    if (split.discriminating().length > 0) {
      throw new Error("internal: the empty key's verdict splits on a named shape, which no configuration varies.");
    }
    const out = new Map<string, CelSiteVerdict>();
    for (const [site, { found, facts }] of judged) {
      if (facts.length === 0) throw new Error(`internal: the CEL site ${site} is missing from the empty key's environment.`);
      // Each site holds one key, the empty one, normalizing nothing of its own.
      if (observingKeyCosts()) reportKeyCost({ kind: "cel", site, nodes: 0 });
      out.set(site, { ...celVerdictOf(found, normalized.placed), facts });
    }
    return out;
  }

  /**
   * The environment a CEL key is judged in: what its door's declarations hold
   * at the witness, the judge reading them, and what its verdict splits on.
   * `key.declaration` is the declaration whose site the key judges — absent
   * for the empty key, whose environment no named shape or input varies.
   */
  private celKeyEnvironment(
    setup: KeySetup,
    scope: DoorScope,
    normalized: KeyNormalization,
    key: {
      readonly groupManifests: readonly ResourceManifest[];
      /** The inputs the key's expressions read; absent, every input read. */
      readonly inputsRead?: InputReads;
      readonly mayHold: (definition: ResourceManifest) => ReadonlyMap<string, string | undefined> | undefined;
      readonly stepsRead?: Set<string>;
      readonly stepNamesAt?: (m: ResourceManifest) => readonly string[] | undefined;
      readonly observed: boolean | undefined;
      readonly declaration?: ResourceManifest;
    },
  ): {
    celJudge: CelJudge;
    split: BoundarySplit;
    /** The dimensions the verdict holds only at the witness's values of. */
    splitInputs: () => readonly string[];
    readShapes: NamedShapeLookup;
  } {
    const { union, defs, aliases, aliasesByModule, rootModules, libraries, moduleCallNames, options } = setup;
    const { witness } = scope;
    const { scopeMembers, templateVariants, forwardViews } = normalized;
    const moduleScopes = { aliasesByModule, rootModules, libraries };
    const requests = doorRequests(
      normalized.layers,
      scope,
      doorReferrers(defs, { aliases, aliasesByModule }),
      setup.moduleDocumentsVary,
      normalized.moduleDocuments,
      viewsOf(normalized),
      defs.derivedShapeLookup,
      keyDerivedShapes(setup),
      normalized.forwards,
    );
    const textLanguages = new TextLanguageScope(requests, rootModules, options?.moduleDocuments ?? []);
    const observed = [...observedDeclarations(requests, defs, aliases, moduleScopes, options?.applicationSources)];
    const observedState = new Map(observed.map((d) => [d.key, d.resource]));
    const observedIds = new Map(observed.map((d) => [d.key, d.id]));
    const observedNames = observedStateNames(observed);
    const scopedResources = scopedResourcesOf(observed, (m) => celScopeHolderOf(m, defs, aliases, aliasesByModule));
    const bodyResources = bodyResourcesFor(
      defs,
      aliases,
      moduleScopes,
      (definition) => templateVariants.get(templateKeyOf(definition))?.variant.expansion.families,
      key.mayHold,
    );
    const scopedMemberNames = new Set(scopeMembers.all.map((member) => member.address.member));
    const bodySites = new Map<ResourceManifest, Array<{ prefix: string; sites: CelEvalSites; handsOn: boolean }>>();
    const bodyReadingAt = (
      host: ResourceManifest,
      path: string,
    ): { sites: CelEvalSites; handsOn: boolean; localPath: string } | undefined => {
      if (host.kind !== "Telo.Definition") return undefined;
      let bodies = bodySites.get(host);
      if (!bodies) {
        bodies = templateBodies(host, defs, aliases, moduleScopes).map((body) => ({
          prefix: body.prefix,
          sites: kindCelEvalSites(body.definition, defs, readShapes),
          handsOn: !deliversToController(body.definition, moduleScopedDefResolver<ResourceDefinition>(defs, aliases, moduleScopes)),
        }));
        bodySites.set(host, bodies);
      }
      const body = bodies.find((b) => path.startsWith(`${b.prefix}.`));
      return body && { sites: body.sites, handsOn: body.handsOn, localPath: path.slice(body.prefix.length + 1) };
    };
    const holderScopes = new Map<ResourceManifest, readonly DeclaredScope[]>();
    const scopeOfPath = (holder: ResourceManifest, path: string): ScopeSite | undefined => {
      const address = addressOf(holder);
      if (!address) return undefined;
      let scopes = holderScopes.get(holder);
      if (!scopes) {
        scopes = declaredScopes(defs.referenceSites(holder, aliases, aliasesByModule));
        holderScopes.set(holder, scopes);
      }
      return scopeSiteAtPath(address, scopes, path);
    };
    const scopeMemberClause = (m: ResourceManifest, path: string, message: string): string => {
      const name = /^'resources\.([A-Za-z_][A-Za-z0-9_]*)' is not defined/.exec(message)?.[1];
      if (name === undefined) return "";
      const located = (isForwardedDeclaration(m) ? observedNames.forwarded : observedNames.local).locate(
        name,
        m.metadata?.module as string | undefined,
        scopeOfPath(m, path),
      );
      const declaredScope = located?.address.scope ? located.declaration.resource.scope : undefined;
      if (declaredScope) {
        return (
          ` — '${name}' is declared in the '${declaredScope.field}' scope of ${printWrittenKind(declaredScope.kind, kindScopeOf(m))}/${declaredScope.name ?? "(unnamed)"}; ` +
          "a scope member is in `resources` only where that scope's run evaluates the field " +
          "(its regions, outside compile-eval fields)."
        );
      }
      const outside = outOfReachNames(m).get(name);
      return outside ? ` — ${outOfReachSentence(name, outside, m)}` : "";
    };
    /** Whether any declaration reports observed state: the key's class, or a
     *  refusal where the key holds none. */
    const reportsObservedState = (): boolean => {
      if (key.observed === undefined) {
        throw new DoorRefusal(scope.site, "whether any declaration reports observed state");
      }
      return key.observed;
    };
    const witnessRead = shapeClassesAt(setup, witness);
    const instanceOf = (id: string) => {
      if (!key.declaration) throw new Error(`internal: the environment of ${scope.site} reads the named shape ${id}, which some configuration varies, with no declaration to read it in.`);
      return shapeInstanceOf(id, key.declaration, defs, aliases, aliasesByModule);
    };
    /** A named shape the key holds, as its witness's declarations hold it. */
    const heldShape = (id: string, named: { moduleName: string; typeName: string }): Record<string, any> | undefined => {
      // The instance the key's declaration reads the shape in, where its module
      // is imported more than once and the declaration names one.
      const instance = JSON.stringify(instanceOf(id));
      const declarations = requests.names
        .declarationsOf(named.typeName)
        .filter((m) => (m.metadata as { module?: unknown }).module === named.moduleName && !!(m as Record<string, any>).schema);
      const declared =
        declarations.find((m) => {
          const path = importPathOf(m);
          return path === undefined || JSON.stringify(path) === instance;
        }) ?? declarations[0];
      return declared
        ? resolveTypeFieldToSchema(
            { schema: writtenShapeSchema((declared as Record<string, any>).schema), extends: (declared as Record<string, any>).extends },
            requests,
            declared as Record<string, any>,
          )
        : undefined;
    };
    // A named shape no configuration varies is the shared registry's — the
    // only ones it holds. One the key holds is read as its class holds it; any
    // other is a boundary, read as the witness takes it, and the verdict is
    // split on it where what it read differs between its classes.
    const split = new BoundarySplit(setup.namedShapes, instanceOf, (id) => {
      const named = parseCanonicalTypeSchemaId(id);
      return !!named && setup.namedShapes.varies(id) && !holdsWhole(scope, named.typeName);
    });
    // A module input the key reads is typed as the witness decides it and
    // keyed by its declared type: the verdict is split on the dimensions
    // deciding each input whose reading differs between their values.
    const inputSplit = key.declaration
      ? new DecidedInputSplit(
          setup.inputAgreement,
          (document, pointer) => setup.globalsOverlays.inputAt(document, pointer),
          (key.declaration.metadata as { module?: string } | undefined)?.module,
          importPathOf(key.declaration),
          witness.assignment,
        )
      : undefined;
    const shapeAnswer = (id: string, onBoundary?: (id: string) => void): Record<string, any> | undefined => {
      const named = parseCanonicalTypeSchemaId(id);
      if (!named || !setup.namedShapes.varies(id)) return defs.shapeLookup(id) as Record<string, any> | undefined;
      if (holdsWhole(scope, named.typeName)) return heldShape(id, named);
      onBoundary?.(id);
      return setup.namedShapes.classIn(instanceOf(id), id, witnessRead)?.schema;
    };
    /** A varying named shape, as the key answers it. */
    const varyingShapeAnswer = (id: string): Record<string, any> | undefined =>
      setup.namedShapes.varies(id) ? shapeAnswer(id) : undefined;
    // What the analyzer reads to place and judge the site; a boundary it
    // reads is read whole.
    const shapes: NamedShapeLookup = (id) => shapeAnswer(id, (boundary) => split.readWhole(boundary));
    // What the engine reads its bindings through, and what places a site: a
    // boundary's nodes are judged by what the check read of them.
    const readShapes: NamedShapeLookup = (id) => shapeAnswer(id);
    // The union's one function index: each callee's class — which the key
    // holds up front — selected where the witness holds, its signature inlined
    // through the key's own shape lookup. A namespace lists the names the key
    // answers.
    const moduleFunctions = setup.functions.at(witnessRead, { lookup: shapes, offers: (name) => answersName(scope, name) });
    const callableFlags = moduleFunctions.flags;
    const analysisOnlyDocs: ReadonlySet<ResourceManifest> = new Set([...(forwardViews?.analyzed ?? []), ...normalized.viewManifests]);
    const kernelGlobals = buildKernelGlobalsIndex(
      requests,
      observedState,
      moduleFunctions,
      analysisOnlyDocs,
      scopedResources,
      key.inputsRead ? narrowingOfReads(narrowingAt(setup.choices, witness), key.inputsRead) : narrowingAt(setup.choices, witness),
      bodyResources,
      setup.globalsOverlays,
      setup.needReadings,
    );
    const moduleManifest =
      requests.moduleDocuments().find((mm) => mm.kind === "Telo.Application") ??
      requests.moduleDocuments().find((mm) => mm.kind === "Telo.Library");
    const libraryManifests = setup.libraryManifests as Map<string, ResourceManifest[]>;
    let catchLadderMemo: CatchLadder | undefined;
    const contractShapes = contractShapesFor(setup, witnessRead, (id) => {
      if (!holdsWhole(scope, parseCanonicalTypeSchemaId(id)!.typeName)) split.readWhole(id);
    });
    const buildCatchLadder = (): CatchLadder =>
      new CatchLadder(requests, defs, aliases, this.celEnv, aliasesByModule, new Set(rootModules), libraryManifests, setup.throwsSites, contractShapes);
    const catchLadder = (): CatchLadder =>
      (catchLadderMemo ??= scope.site === EMPTY_KEY_SITE ? (setup.emptyKeyLadder ??= buildCatchLadder()) : buildCatchLadder());
    // Whether a site lies inside a catch entry of its own declaration: read off
    // the site reading for a declaration of the key's group, and through a
    // ladder over the group for a member found inside a holder of it.
    const group = new Set(key.groupManifests);
    const rootModuleSet = new Set(rootModules);
    const holdsOwnCatchEntry = (m: ResourceManifest, path: string): boolean =>
      group.has(m)
        ? holdsOwnCatchEntryAt(m, path, setup.throwsSites, defs, aliases, aliasesByModule, rootModuleSet)
        : ownCatchLists().holdsCatchEntryAt(m, path);
    let ownCatchListsMemo: CatchLadder | undefined;
    const ownCatchLists = (): CatchLadder =>
      (ownCatchListsMemo ??= new CatchLadder(
        listRequests(key.groupManifests),
        defs,
        aliases,
        this.celEnv,
        aliasesByModule,
        new Set(rootModules),
        libraryManifests,
        setup.throwsSites,
      ));
    let observedStateContextMemo: Record<string, any> | null | undefined;
    const nested = setup.templated ? nestedBodiesAt(setup, witness, readShapes) : undefined;
    const celScope = new CelScopeResolver({
      celEnv: this.celEnv,
      defs,
      aliases,
      scopes: moduleScopes,
      declarations: requests,
      shapes: readShapes,
      kernelGlobals,
      moduleManifest,
      get observedStateContext() {
        observedStateContextMemo ??= reportsObservedState()
          ? {
              type: "object",
              additionalProperties: true,
              properties: { resources: buildObservedStateResourcesSchema(observedState, true) },
            }
          : null;
        return observedStateContextMemo;
      },
      moduleCallNames,
      moduleFunctions,
      callableFlags,
      definitionOf: (m) =>
        definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule) as ResourceDefinition | undefined,
      // A site's own catch lists say whether it is inside a catch entry; only
      // there does the ladder read what the entry's list encloses.
      caughtDataAt: (m, path) =>
        holdsOwnCatchEntry(m, path) ? catchLadder().caughtDataAt(m, path) : undefined,
      loopBindingsAt: (m, path) => {
        const found = templateVariants.get(templateKeyOf(m));
        return found ? loopBindingsAtPath(found.variant, m as { resources?: unknown }, path) : undefined;
      },
      ...(key.stepsRead ? { stepsRead: key.stepsRead } : {}),
      ...(key.stepNamesAt ? { stepNamesAt: key.stepNamesAt } : {}),
      typedEnvironments: setup.typedEnvironments,
      siteContexts: setup.siteContexts,
      varyingShapeAnswer,
      ...(nested ? { bodyAs: nested.bodyAs } : {}),
    });
    const celJudge = new CelJudge({
      celScope,
      defs,
      aliases,
      rootModules,
      shapes,
      kernelGlobals,
      moduleCallNames,
      moduleFunctions,
      observedState,
      observedNames,
      scopedResources,
      bodyResources,
      scopedMemberNames,
      get reportsObservedState() {
        return reportsObservedState();
      },
      observedIds,
      ...(forwardViews ? { forwardViews } : {}),
      textLanguages,
      bodyEvalModeAt: (host, path) => {
        const body = bodyReadingAt(host, path);
        return body ? celEvalModeAt(body.sites, body.localPath) : undefined;
      },
      bodyHandsOn: (host, path) => bodyReadingAt(host, path)?.handsOn === true,
      scopeMemberClause,
      // One object per definition across keys: the registry compiles a schema
      // once per object.
      validationSchemaFor: (definition) => validationSchemaOfDefinition(definition, { defs, aliases }),
      onSchemaDependencies: (dependencies) => {
        split.read(dependencies);
        inputSplit?.read(dependencies);
      },
    });
    return { celJudge, split, splitInputs: () => [...new Set([...(inputSplit?.dimensions() ?? []), ...(nested?.read ?? [])])], readShapes };
  }

  /**
   * One key of a relation site judged in its own environment: the rule of its
   * group over its one instance — the anchor's region normalized on its own at
   * the witness, the declaration's identity, and a door answering by name what
   * the key's classes cover and by place the read places it declares, each a
   * region normalized on its own. No part of the declaration is normalized
   * whole.
   */
  private judgeRelationKey(setup: KeySetup, request: RelationKeyRequest): RelationVerdict {
    reportAnalysisRun("own");
    const started = observingKeyCosts() ? performance.now() : undefined;
    try {
      return reachAt(setup, request.witness, () =>
        judgedBeyond(setup, "relation", request.site.id, request.coverage, (coverage, beyond) =>
          this.judgeRelationKeyIn(setup, { ...request, coverage }, beyond.has(request.site.declaration)),
        ),
      );
    } finally {
      if (started !== undefined) {
        reportKeyCost({ kind: "door", family: "relation", site: request.site.id, milliseconds: performance.now() - started });
      }
    }
  }

  /** With `whole`, the site's declaration is held whole: its door answers any
   *  place of it, declared by the reader or not. */
  private judgeRelationKeyIn(setup: KeySetup, request: RelationKeyRequest, whole: boolean): RelationVerdict {
    const { site, witness, coverage, reads } = request;
    const roots = whole ? [...request.roots, []] : request.roots;
    const carved = whole ? [] : request.carved;
    const { defs, aliases, aliasesByModule, rootModules, libraries } = setup;
    const reader = readerOf(site.group);
    if (isRelationStage(site.group)) reportRelationStage(site.group);
    // The anchor, its read places and the steps it reads, normalized together.
    const readRoots: (readonly (string | number)[])[] = [];
    for (const keys of reads.places) {
      const at = placeByProjectedKeys(setup.union, site.declaration, keys, witness);
      if (at.present) readRoots.push(at.unionKeys);
    }
    // An anchor in a lifted template body is judged in its definition whole,
    // the body as the witness decides it.
    const lifted = inLiftedBody(setup, site.declaration, site.unionKeys)
      ? liftedBodyInstance(setup, site.group, site.declaration, site.unionKeys, witness, site.id)
      : undefined;
    const part =
      lifted?.part ?? setup.parts.regionsAt(site.declaration, [site.unionKeys, ...readRoots, ...roots], witness, carved);
    if (observingKeyCosts()) reportKeyCost({ kind: "relation", site: site.id, nodes: countNodes(part.projection.value) });
    const readerScope = keyReaderScope(setup);
    const found = lifted?.found ?? withCensusShapes(setup, () => instanceAtRoot(site.group, part, site.id, readerScope));
    const scope: DoorScope = {
      site: site.id,
      union: setup.union,
      names: setup.names,
      witness,
      coverage,
      care: setup.careAt(witness),
      region: site.declaration,
    };
    // The site's own declaration only where a class covers it by name. A
    // view's reference to a sibling entry is aimed at that sibling's view for
    // the same consumer, which its door holds beside it.
    const selection = keySelection(setup, site.declaration, coverage);
    const siblings = setup.views.has(site.declaration)
      ? siblingViewsRead(setup, [site.declaration as ConditionedView], coverage).filter((view) => view !== site.declaration)
      : [];
    const normalized = this.normalizeKey(
      setup,
      scope,
      [...selection.declarations.slice(1), ...siblings],
      "none",
      [part],
      undefined,
      selection.byName,
      selection.wholeByName,
    );
    reportDoorNodes("relation", site.id, normalized);
    const requests = doorRequests(
      normalized.layers,
      scope,
      doorReferrers(defs, { aliases, aliasesByModule }),
      setup.moduleDocumentsVary,
      normalized.moduleDocuments,
      viewsOf(normalized),
      defs.derivedShapeLookup,
      keyDerivedShapes(setup),
      normalized.forwards,
    );
    const door = this.relationDoorOf(
      setup,
      site,
      witness,
      requests,
      found,
      { manifests: part.manifests, placed: normalized.placed, celFactsAt: request.celFactsAt },
      whole ? undefined : reads,
    );
    const value = valueAtKeys(found.manifest, found.instance.anchor);
    // Each comparison's carves, by its ordinal: the summary each answers at
    // its data position.
    const carves = newCarveContext(undefined);
    const tables = new Map<number, Map<string, Map<string, SchemaCarveSummary>>>();
    for (const [ordinal, reads] of request.carves ?? []) {
      const table = new Map<string, Map<string, SchemaCarveSummary>>();
      tables.set(ordinal, table);
      for (const read of reads) {
        const carve = `${read.id}${read.pointer}`;
        let places = table.get(carve);
        if (!places) table.set(carve, (places = new Map()));
        places.set(keysPointer(read.at), read.summary);
      }
    }
    let leaves: readonly BoundaryLeaf[] = [];
    // What the reader declares is judged in the same layer it is read in, each
    // value comparison up to its boundaries: the varying shapes the key does
    // not hold.
    const judge = (held: ReadonlySet<string>) => {
      const boundary = boundaryPlanJudge({
        registry: defs,
        stops: (id) => setup.namedShapes.varies(id) && !held.has(id),
        stopsText: JSON.stringify([...held].sort()),
        carves,
        tables,
        ...(request.fills ? { fills: request.fills } : {}),
        ...(request.resolved ? { resolved: request.resolved } : {}),
      });
      const out = resolveJudgement(
        reader.judge(found.instance, { identity: found.region.identity, anchor: found.instance.anchor, value, door }),
        boundary.judge,
        defs,
      );
      leaves = boundary.leaves;
      return out;
    };
    // A named shape some configuration varies is read in a layer of this
    // judgement's own: the class the key holds of each shape its classes
    // cover, and every other one as its stand-in — a carve's answering its
    // summary.
    const findings =
      setup.variantShapes.length === 0
        ? judge(new Set())
        : withShapeLayer(defs, (id) => !setup.namedShapes.varies(id), () =>
            judge(registerKeyShapeClasses(setup, scope, site.declaration.manifest, witness, carves, [...(request.carves?.values() ?? [])].flat())),
          );
    return { diagnostics: normalized.placed(findings.map((each) => each.diagnostic)), leaves };
  }

  /**
   * The empty key of relation sites: in a space where nothing varies, each
   * site's instance judged in its declaration whole, through one environment
   * holding every declaration — as a check with no choice judges it; each
   * site's verdict by its id, but a site a comparison leaves something to
   * phrase beneath, which its own key phrases.
   */
  /** The catch ladder of the one configuration, at the empty key's witness:
   *  the one its CEL scope rule built, or one built over the same door. */
  private emptyKeyLadder(setup: KeySetup, witness: World): CatchLadder {
    return (setup.emptyKeyLadder ??= reachAt(setup, witness, () => {
      const { defs, aliases, aliasesByModule, rootModules } = setup;
      const scope: DoorScope = {
        site: EMPTY_KEY_SITE,
        union: setup.union,
        names: setup.names,
        witness,
        coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
        care: setup.careAt(witness),
      };
      const normalized = this.normalizeKey(setup, scope, setup.union.declarations, "none");
      const requests = doorRequests(
        normalized.layers,
        scope,
        doorReferrers(defs, { aliases, aliasesByModule }),
        setup.moduleDocumentsVary,
        normalized.moduleDocuments,
        viewsOf(normalized),
        defs.derivedShapeLookup,
        keyDerivedShapes(setup),
        normalized.forwards,
      );
      const contractShapes = contractShapesFor(setup, shapeClassesAt(setup, witness), (id) => {
        throw new Error(`internal: the empty key reads the named shape ${id}, which some configuration varies.`);
      });
      return new CatchLadder(requests, defs, aliases, this.celEnv, aliasesByModule, new Set(rootModules), setup.libraryManifests as Map<string, ResourceManifest[]>, setup.throwsSites, contractShapes);
    }));
  }

  private judgeEmptyRelationKey(setup: KeySetup, request: EmptyRelationKeyRequest): ReadonlyMap<string, readonly AnalysisDiagnostic[]> {
    reportAnalysisRun("own");
    return reachAt(setup, request.witness, () => this.judgeEmptyRelationKeyIn(setup, request));
  }

  private judgeEmptyRelationKeyIn(setup: KeySetup, request: EmptyRelationKeyRequest): ReadonlyMap<string, readonly AnalysisDiagnostic[]> {
    const { defs, aliases, aliasesByModule } = setup;
    const { witness } = request;
    const scope: DoorScope = {
      site: EMPTY_KEY_SITE,
      union: setup.union,
      names: setup.names,
      witness,
      coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
      care: setup.careAt(witness),
    };
    const normalized = this.normalizeKey(setup, scope, [...setup.union.declarations, ...setup.union.views], "none");
    const requests = doorRequests(
      normalized.layers,
      scope,
      doorReferrers(defs, { aliases, aliasesByModule }),
      setup.moduleDocumentsVary,
      normalized.moduleDocuments,
      viewsOf(normalized),
      defs.derivedShapeLookup,
      keyDerivedShapes(setup),
      normalized.forwards,
    );
    const byDeclaration = new Map<ConditionedDeclaration, RelationSite[]>();
    for (const site of request.sites) byDeclaration.set(site.declaration, [...(byDeclaration.get(site.declaration) ?? []), site]);
    const out = new Map<string, readonly AnalysisDiagnostic[]>();
    for (const [declaration, sites] of byDeclaration) {
      const part = setup.parts.partAt(declaration, witness);
      const held = {
        manifests: part.manifests,
        placed: normalized.placed,
        celFactsAt: (id: string) => request.celFactsAt(id, declaration),
      };
      for (const site of sites) {
        const instance = instanceInWhole(setup, site.group, site.declaration, site.unionKeys, witness, site.id);
        const found = this.judgedInWhole(setup, site, instance, witness, requests, held, undefined);
        if (found) out.set(site.id, normalized.placed(found));
      }
    }
    return out;
  }

  /** What the instance `found` of `site` finds, judged in its declaration whole; none
   *  where a comparison leaves something to phrase beneath it, which keeps the
   *  site's own key. With `reads`, only what its reader declares is read. */
  private judgedInWhole(
    setup: KeySetup,
    site: RelationSite,
    found: ReturnType<typeof instancesIn>[number],
    witness: World,
    requests: DeclarationRequests,
    held: Parameters<StaticAnalyzer["relationDoorOf"]>[5],
    reads: RelationReads | undefined,
  ): AnalysisDiagnostic[] | undefined {
    const { defs } = setup;
    if (isRelationStage(site.group)) reportRelationStage(site.group);
    const door = this.relationDoorOf(setup, site, witness, requests, found, held, reads);
    const boundary = boundaryPlanJudge({ registry: defs, stops: () => false, stopsText: "[]", carves: newCarveContext(undefined), tables: new Map() });
    const findings = resolveJudgement(
      readerOf(site.group).judge(found.instance, {
        identity: found.region.identity,
        anchor: found.instance.anchor,
        value: valueAtKeys(found.manifest, found.instance.anchor),
        door,
      }),
      boundary.judge,
      defs,
    );
    if (!boundary.leaves.every(quietLeaf)) return undefined;
    if (observingKeyCosts()) reportKeyCost({ kind: "relation", site: site.id, nodes: 0 });
    return findings.map((each) => each.diagnostic);
  }

  /**
   * The relation sites of one declaration, of one template body or of one
   * consumer's forward views, whose keys hold in the same configurations, each
   * judged in its declaration whole over what those keys cover together
   * ({@link judgeSharedKey}); each site's verdict by its id, but one reading
   * what none of them covers, or keeping its own key.
   */
  private judgeSharedRelationKey(setup: KeySetup, request: SharedRelationKeyRequest): ReadonlyMap<string, readonly AnalysisDiagnostic[]> {
    reportAnalysisRun("own");
    // A site in a body normalization reads whole is judged in that body's own part.
    const inBody = (site: RelationSite) => !setup.views.has(site.declaration) && inLiftedBody(setup, site.declaration, site.unionKeys);
    const parts = [request.sites.filter(({ site }) => inBody(site)), request.sites.filter(({ site }) => !inBody(site))];
    return reachAt(
      setup,
      request.witness,
      () => new Map(parts.flatMap((sites, i) => (sites.length === 0 ? [] : [...this.judgeSharedRelationKeyIn(setup, { ...request, sites }, i === 0)]))),
    );
  }

  private judgeSharedRelationKeyIn(setup: KeySetup, request: SharedRelationKeyRequest, inBody: boolean): ReadonlyMap<string, readonly AnalysisDiagnostic[]> {
    const { defs, aliases, aliasesByModule } = setup;
    const { witness, coverage } = request;
    const { declaration } = request.sites[0]!.site;
    const views = setup.views.has(declaration) ? [...new Set(request.sites.map(({ site }) => site.declaration as ConditionedView))] : undefined;
    // A lifted body's sites are judged in the definition as the witness decides it.
    const body = inBody ? setup.parts.regionsAt(declaration, [[]], witness) : undefined;
    const scope: DoorScope = {
      site: request.sites[0]!.site.id,
      union: setup.union,
      names: setup.names,
      witness,
      coverage,
      care: setup.careAt(witness),
      ...(views
        ? { together: new Set(views) }
        : body
          ? { region: declaration }
          : { own: declaration }),
    };
    const selection = keySelection(setup, declaration, coverage);
    const covered = selection.declarations.slice(1);
    const normalized = this.normalizeKey(
      setup,
      scope,
      views ? [...covered, ...siblingViewsRead(setup, views, coverage)] : body ? covered : selection.declarations,
      "none",
      body ? [body] : [],
      undefined,
      selection.byName,
      selection.wholeByName,
    );
    reportSharedDoorNodes("relation", request.sites.map(({ site }) => site.id), normalized);
    const requests = doorRequests(
      normalized.layers,
      scope,
      doorReferrers(defs, { aliases, aliasesByModule }),
      setup.moduleDocumentsVary,
      normalized.moduleDocuments,
      viewsOf(normalized),
      defs.derivedShapeLookup,
      keyDerivedShapes(setup),
      normalized.forwards,
    );
    const heldOf = new Map<ConditionedDeclaration, Parameters<StaticAnalyzer["relationDoorOf"]>[5]>();
    const out = new Map<string, readonly AnalysisDiagnostic[]>();
    for (const { site, reads } of request.sites) {
      let held = heldOf.get(site.declaration);
      if (!held) {
        const { manifests } = body ?? setup.parts.partAt(site.declaration, witness);
        held = { manifests, placed: normalized.placed, celFactsAt: (id) => request.celFactsAt(id, site.declaration) };
        heldOf.set(site.declaration, held);
      }
      try {
        const instance = body
          ? liftedBodyInstance(setup, site.group, site.declaration, site.unionKeys, witness, site.id).found
          : instanceInWhole(setup, site.group, site.declaration, site.unionKeys, witness, site.id);
        const found = this.judgedInWhole(setup, site, instance, witness, requests, held, reads);
        if (found) out.set(site.id, normalized.placed(found));
      } catch (error) {
        if (!(error instanceof DoorRefusal)) throw error;
      }
    }
    return out;
  }

  /**
   * The door a relation instance is judged through: what its environment's
   * requests answer, and the places, facts and steps of the manifests holding
   * it. With `reads`, only what its reader declares, a request beyond it naming
   * the site's declaration, which answers it held whole; without, everything —
   * the empty key's, or a key's holding that declaration whole.
   */
  private relationDoorOf(
    setup: KeySetup,
    site: RelationSite,
    witness: World,
    requests: DeclarationRequests,
    found: ReturnType<typeof instancesIn>[number],
    held: {
      readonly manifests: readonly ResourceManifest[];
      readonly placed: (found: AnalysisDiagnostic[]) => AnalysisDiagnostic[];
      readonly celFactsAt: (site: string) => readonly CelOccurrenceFacts[] | undefined;
    },
    reads: RelationReads | undefined,
  ): RelationDoor {
    const { defs, aliases, aliasesByModule, rootModules, libraries } = setup;
    const readerScope = keyReaderScope(setup);
    const declared = reads && new Set(reads.places.map((keys) => pathText(keys)));
    let positions = heldPositions.get(held);
    if (!positions) heldPositions.set(held, (positions = positionsOf(held.manifests)));
    const holding = (keys: readonly (string | number)[]) => manifestHolding(positions, [...found.position, ...keys]);
    const writtenAt = (keys: readonly (string | number)[]) => writtenPlaceIn(found, keys);
    const undeclared = (request: string): never => {
      throw new DoorRefusal(site.id, `${request}, which its reader does not declare`, [site.declaration]);
    };
    // What the expressions of the part were typed as, by their keys at the witness.
    const factsOfPart = (): CelFactMaps => {
      const known = heldFactMaps.get(held);
      if (known) return known;
      const maps = emptyCelFactMaps();
      const { siteOf } = this.siteIdsOf(held.manifests, held.placed);
      const occurrences = new Map<string, number>();
      visitManifest(
        [...held.manifests],
        defs,
        {
          onCel: (e) => {
            if (e.engineName === REF_ENGINE) return;
            const m = e.source as unknown as ResourceManifest;
            const id = siteOf(m, e.path);
            if (id === undefined) return;
            // Several expressions of one written place (a value forwarded across
            // a reference is written at itself) share a site: this part holds
            // some of them, so each is told apart by its own text, the nth
            // alike among them in the order the part meets them.
            const alike = `${id}\0${e.expr}`;
            const occurrence = occurrences.get(alike) ?? 0;
            occurrences.set(alike, occurrence + 1);
            replayCelFacts(maps, m, e.path, held.celFactsAt(id)?.filter((facts) => facts.source === e.expr)[occurrence]);
          },
        },
        { aliases, aliasesByModule, rootModules: new Set(rootModules), shapes: defs.shapeLookup },
      );
      heldFactMaps.set(held, maps);
      return maps;
    };
    const read = (keys: readonly (string | number)[]) =>
      !reads ||
      isAtOrAbove(found.instance.anchor, keys) ||
      reads.places.some((place) => isAtOrAbove(place, writtenAt(keys)));
    // The union's one function index: each callee's class — which the key
    // holds up front — selected where the witness holds.
    const callables = setup.functions.at({
      holds: (held) => setup.union.space.holds(held, witness.assignment),
      taken: () => {
        throw new Error("internal: a callable's class is read by its condition alone.");
      },
    });
    const door: RelationDoor = {
      defs,
      aliases,
      aliasesByModule,
      rootModules: new Set(rootModules),
      libraries,
      requests,
      declared: readerScope.declared,
      moduleNames: (identity) =>
        moduleCallNamesOf(setup.moduleCallNames, { kind: identity.kind, metadata: identity.metadata } as ResourceManifest),
      moduleCallNames: setup.moduleCallNames,
      moduleLoaded: (module) => loadedModulesOfUnion(setup.union).has(module),
      resolveTarget: (reference, keys) => {
        if (reads && !reads.scopes) undeclared(`for what the reference at '${pathText(writtenAt(keys))}' names`);
        return callSiteContext(
          found.manifest as Record<string, any>,
          requests,
          defs,
          aliases,
          { aliasesByModule, rootModules: new Set(rootModules), libraries },
          NO_CONDITIONS,
        ).resolveTarget(reference, pathText(keys));
      },
      resolveFrom: (holder, reference, path) => {
        if (reads && !reads.scopes) undeclared(`for what the reference at '${path}' names`);
        return callSiteContext(holder, requests, defs, aliases, { aliasesByModule, rootModules: new Set(rootModules), libraries }, NO_CONDITIONS).resolveTarget(
          reference,
          path,
        );
      },
      place: (keys) => {
        const written = pathText(writtenAt(keys));
        if (declared && !declared.has(written)) undeclared(`for the place '${written}'`);
        const at = holding(keys);
        return at ? valueAtKeys(at.manifest, at.keys) : undefined;
      },
      subject: () => found.manifest,
      callables,
      functions: (caller) => callables.dispatchFor(caller),
      enclosing: () => {
        if (reads && !reads.enclosing) undeclared("for what encloses its anchor");
        return enclosingOf(found.manifest, found.instance.anchor);
      },
      narrowing: narrowingAt(setup.choices, witness),
      importInputsSchema: (importDoc) =>
        importInputsJoinSchema(importDoc, setup.options?.moduleDocuments ?? [], aliasesByModule),
      applicationInputsSchema: (resource, authorSchema) =>
        applicationInputsSlotSchema(resource, authorSchema, setup.options?.applicationSources ?? {}, (kind) =>
          needTypeOf(defs.resolve(kind)),
        ),
      declaringFile: (resource) => declaringFileOf(resource, (name) => requests.names.inModule(name, (resource.metadata as { module?: string }).module)),
      childApplication: (file, source) => childApplicationOf(setup.options?.applicationSources ?? {}, file, source),
      facts: (keys) => {
        if ((reads && !reads.facts) || !read(keys)) undeclared(`for what the expression at '${pathText(writtenAt(keys))}' was typed as`);
        const at = holding(keys);
        return at ? relationFactsIn(factsOfPart(), at.manifest, pathText(at.keys)) : undefined;
      },
      steps: () => {
        if (reads && !reads.steps) undeclared("for the step results");
        const effective = defs.effectiveSchemaOf(
          definitionInScope(defs, found.manifest.kind, found.manifest.metadata, aliases, aliasesByModule),
        ) as Record<string, any> | undefined;
        return effective
          ? buildStepContextSchema(found.manifest as Record<string, any>, effective, requests, defs, aliases, { aliasesByModule, rootModules: new Set(rootModules), libraries }, reads?.steps ? new Set(reads.steps) : undefined)
          : undefined;
      },
    };
    return door;
  }

  /**
   * One sub-verdict beneath a relation key's boundary: the value at `at`, as
   * its holder prepared everything above, judged against class `index` of the
   * shape the boundary names, every other varying shape read as its stand-in
   * and each carve it reads as its summary.
   */
  private judgeRelationSubVerdict(setup: KeySetup, request: RelationSubVerdictRequest): RelationSubVerdict {
    reportAnalysisRun("own");
    const started = observingKeyCosts() && !request.discover ? performance.now() : undefined;
    try {
      return this.judgeRelationSubVerdictIn(setup, request);
    } finally {
      if (started !== undefined) {
        reportKeyCost({
          kind: "sub-verdict",
          family: "relation",
          shape: request.shape,
          index: request.index,
          at: pathText(request.at),
          milliseconds: performance.now() - started,
          key: request.key,
          textParts: request.textParts,
        });
      }
    }
  }

  /**
   * One sub-verdict of a relation key's schema comparison: a pair it deferred,
   * its named sides read as the classes `held` names at the witness, every
   * other varying shape a boundary again. None where a named side is absent.
   */
  private judgeRelationPairSubVerdict(setup: KeySetup, request: RelationPairSubVerdictRequest): CompatJudgement | undefined {
    reportAnalysisRun("own");
    const started = observingKeyCosts() ? performance.now() : undefined;
    try {
      return reachAt(setup, request.witness, () => {
        const scope: DoorScope = {
          site: request.site.id,
          union: setup.union,
          names: setup.names,
          witness: request.witness,
          coverage: request.coverage,
          care: setup.careAt(request.witness),
        };
        return withShapeLayer(setup.defs, (id) => !setup.namedShapes.varies(id), () => {
          registerKeyShapeClasses(setup, scope, request.site.declaration.manifest, request.witness, newCarveContext(undefined), [], {
            held: request.held,
          });
          const stops = (id: string) => setup.namedShapes.varies(id) && !request.held.includes(id);
          return judgePairSubVerdict(setup.defs, request.pair, request.reading, stops, JSON.stringify([...request.held].sort()));
        });
      });
    } finally {
      if (started !== undefined) {
        reportKeyCost({
          kind: "sub-verdict",
          family: "relation",
          shape: request.held.join(" "),
          index: request.indices.reduce((sum, index) => sum * 31 + index, 0),
          at: request.pair.path,
          milliseconds: performance.now() - started,
          key: request.key,
          textParts: 0,
        });
      }
    }
  }

  private judgeRelationSubVerdictIn(setup: KeySetup, request: RelationSubVerdictRequest): RelationSubVerdict {
    const { defs } = setup;
    return reachAt(setup, request.witness, () => {
      const scope: DoorScope = {
        site: request.site.id,
        union: setup.union,
        names: setup.names,
        witness: request.witness,
        coverage: request.coverage,
        care: setup.careAt(request.witness),
      };
      const carves = newCarveContext(keysPointer(request.at));
      const judged = withShapeLayer(defs, (id) => !setup.namedShapes.varies(id), () => {
        registerKeyShapeClasses(setup, scope, request.site.declaration.manifest, request.witness, carves, request.carves, {
          held: [request.shape],
        });
        const stops = (id: string) => setup.namedShapes.varies(id) && id !== request.shape;
        return withCarveContext(carves, () =>
          judgeSubVerdictValue(defs, request.value, request.at, request.ref, request.preparation, stops, request.discover === true, request.fills),
        );
      });
      if (judged.verdict?.verdict === "uncompiled") {
        throw new Error(`internal: a sub-verdict beneath relation site ${request.site.id} judges a schema that does not compile.`);
      }
      return {
        prepared: judged.prepared,
        boundaries: judged.boundaries,
        fill: judged.fill,
        ...(judged.entry ? { entry: judged.entry } : {}),
        unfinished: judged.verdict?.verdict === "unfinished",
        passed: [...carves.passed],
        textReads: carves.textReads,
        ...(carves.focus?.summary ? { summary: carves.focus.summary } : {}),
      };
    });
  }

  /**
   * One key of a declaration's own-check site judged in its own environment —
   * a schema site's region (`KeyParts.regionsAt`: its cut sub-sites carved,
   * the places it reads beyond it whole), the declaration itself where that
   * region is all of it, and what the key's classes cover at its witness, read
   * through the door (`key-door.ts`) — keeping what the site's region holds.
   */
  private judgeOwnKey(setup: KeySetup, request: OwnKeyRequest): OwnVerdict {
    reportAnalysisRun("own");
    const started = observingKeyCosts() && !request.focus?.discover ? performance.now() : undefined;
    try {
      return reachAt(setup, request.witness, () =>
        judgedBeyond(setup, "own", request.site.id, request.coverage, (coverage, beyond) =>
          this.judgeOwnKeyIn(setup, { ...request, coverage, ...(beyond.has(request.site.declaration) ? { reads: [...request.reads, []] } : {}) }),
        ),
      );
    } finally {
      if (started !== undefined) {
        const milliseconds = performance.now() - started;
        const { focus } = request;
        if (focus) {
          // Counted as a relation's is (`judgeRelationSubVerdict`): one entry each.
          reportKeyCost({
            kind: "sub-verdict",
            family: "own",
            shape: focus.shape,
            index: focus.index,
            at: pathText(focus.at),
            milliseconds,
            key: request.key,
            textParts: focus.textParts ?? 0,
          });
        } else {
          const family = request.site.family === "schema" ? "schema" : "relation";
          reportKeyCost({ kind: "door", family, site: request.site.id, milliseconds });
        }
      }
    }
  }

  /**
   * The empty key of own checks: in a space where nothing varies, each
   * declaration of `request` judged whole through one environment holding
   * every declaration — as a check with no choice judges it — each finding
   * carrying the site of the declaration holding it.
   */
  private judgeEmptyOwnKey(setup: KeySetup, request: EmptyOwnKeyRequest): ReadonlyMap<ConditionedDeclaration, OwnVerdict> {
    reportAnalysisRun("own");
    return reachAt(setup, request.witness, () => this.judgeEmptyOwnKeyIn(setup, request));
  }

  private judgeEmptyOwnKeyIn(setup: KeySetup, request: EmptyOwnKeyRequest): ReadonlyMap<ConditionedDeclaration, OwnVerdict> {
    const { defs, aliases, aliasesByModule, rootModules, libraries } = setup;
    const { witness } = request;
    if (setup.variantShapes.length > 0) throw new Error("internal: the empty key is judged where a named shape varies.");
    const holdsHere = (condition: Condition) => setup.union.space.holds(condition, witness.assignment);
    const scope: DoorScope = {
      site: EMPTY_KEY_SITE,
      union: setup.union,
      names: setup.names,
      witness,
      coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: new Set(), presence: false },
      care: setup.careAt(witness),
    };
    const normalized = this.normalizeKey(setup, scope, setup.union.declarations, "none");
    const requests = doorRequests(
      normalized.layers,
      scope,
      doorReferrers(defs, { aliases, aliasesByModule }),
      setup.moduleDocumentsVary,
      normalized.moduleDocuments,
      viewsOf(normalized),
      defs.derivedShapeLookup,
      keyDerivedShapes(setup),
      normalized.forwards,
    );
    const moduleScopes = { aliasesByModule, rootModules: new Set(rootModules), libraries };
    const analysisOnly: ReadonlySet<ResourceManifest> = new Set(normalized.viewManifests);
    const declaredScope: DeclaredDefinitionScope = {
      defs,
      aliases,
      aliasesByModule,
      rootModules: moduleScopes.rootModules,
      importersByModule: setup.importersByModule,
      analysisOnly: (m) => analysisOnly.has(m),
    };
    const fieldsOf = (holder: ResourceManifest) => scopeFieldsOf(defs, holder, aliases, aliasesByModule);
    const shared = {
      defs,
      aliases,
      aliasesByModule,
      rootModules: moduleScopes.rootModules,
      libraries,
      moduleCallNames: setup.moduleCallNames,
      celFacts: emptyCelFactMaps(),
      moduleDocuments: setup.options?.moduleDocuments ?? [],
      applicationSources: setup.options?.applicationSources ?? {},
      declaredScope,
      validationSchemaFor: (definition: ResourceDefinition) => validationSchemaOfDefinition(definition, { defs, aliases }),
      projectionScope: projectionScopeOf(
        requests,
        moduleScopedDefResolver<Record<string, any>>(defs, aliases, moduleScopes),
        judgeWithoutShapes,
        projectionModules(defs, aliases, moduleScopes),
      ),
      narrowing: narrowingAt(setup.choices, witness),
      validator: {
        validate: (data: unknown, target: Parameters<typeof defs.validateResourceConfig>[1], standIns?: Parameters<typeof defs.validateResourceConfig>[2], ownValues?: Parameters<typeof defs.validateResourceConfig>[3]) =>
          defs.validateResourceConfig(data, target, standIns, ownValues),
        external: (ref: string) => defs.schemaForId(ref),
      },
      valueSchemaHost: valueSchemaHostOf(analyzerContractScope(defs, aliases, moduleScopes, requests, judgeWithoutShapes)),
      types: requests,
      libraryModules: new Set((setup.options?.moduleDocuments ?? []).map((library) => library.module)),
      moduleFiles: (module: string | undefined) => filesOfModule(setup.manifests, module),
    };
    let identifierPassReported = false;
    const out = new Map<ConditionedDeclaration, OwnVerdict>();
    for (const { declaration, sites } of request.declarations) {
      const part = setup.parts.partAt(declaration, witness);
      const group = part.manifests;
      const scopedImports = scopedImportsHeldBy(normalized.scopeMembers.all, group);
      const carves = newCarveContext(undefined);
      const world: OwnCheckWorld = {
        ...shared,
        scopedImportNamed: (m) => {
          const dot = m.kind.indexOf(".");
          if (dot <= 0) return undefined;
          const module = (m.metadata as { module?: string } | undefined)?.module ?? "";
          const alias = m.kind.slice(0, dot);
          // The scope members of the declaration, as the witness takes them.
          const own = scopedImportIndex(group.map((manifest) => ({ manifest, condition: TRUE, path: [] })), fieldsOf, undefined)
            .get(module)?.get(alias)?.[0];
          if (own) return { place: own.place };
          return (setup.scopedImportIndex ??= scopedImportIndex(setup.union.declarations, fieldsOf, setup.union.space)).get(module)?.get(alias)
            ? { module, alias }
            : undefined;
        },
        rawOf: (m) => (m === group[0] ? part.raw : undefined),
        creation: () => ({ discover: false, filling: (prepare) => prepare(), prepared: () => {} }),
        groupOf: (m) => (m === group[0] ? group : undefined),
        identifierNames: (m) => {
          if (!identifierPassReported) {
            reportIdentifierPass();
            identifierPassReported = true;
          }
          const steps = declarationStepsIn(m, group, defs, { aliases, aliasesByModule });
          return declarationNameFindings(m, defs, aliases, moduleScopes.rootModules, steps, moduleScopes).map(asOwnFinding);
        },
      };
      const raw = withCarveContext(carves, () => {
        const found: { m: ResourceManifest; group: OwnGroup; finding: OwnFinding }[] = [];
        for (const m of group) {
          const declared = declaredDefinitionOf(m, declaredScope);
          for (const [name, checks] of OWN_GROUPS) for (const finding of checks(world, m, declared)) found.push({ m, group: name, finding });
        }
        for (const m of scopedImports) for (const finding of importInputFindings(world, m)) found.push({ m, group: "importInputs", finding });
        return found;
      });
      const origins = originsOf([...group, ...scopedImports], normalized.placed, normalized.views);
      const probes = raw.flatMap(({ m, finding }, i) => ownFindingProbes(m, finding, i));
      const siteOf = new Map<number, string | undefined>();
      const identity = JSON.stringify(JSON.parse(sites[0]!.id).slice(0, 3));
      for (const at of normalized.placed(probes)) {
        const i = Number(String(at.code).slice(PLACEMENT_PROBE.length + 1));
        if (siteOf.get(i) !== undefined) continue;
        const data = at.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown };
        const keys = parseKeys(String(data.path ?? ""));
        const holder = JSON.stringify([data.resource?.kind, data.resource?.name, data.filePath]);
        const holding = holder === identity ? (ownSiteHolding(sites, keys, holdsHere) ?? identitySiteOf(sites, keys, declaration.at)) : undefined;
        siteOf.set(i, holding?.id);
      }
      const found: AnalysisDiagnostic[] = [];
      raw.forEach(({ m, group: checkGroup, finding }, i) => {
        if (!siteOf.has(i)) return;
        const owner = siteOf.get(i);
        if (owner === undefined) {
          throw new Error(
            `internal: an own-check finding of the empty key (${finding.diagnostic.code} at '${finding.judgedAt}') lies in no site of its declaration.`,
          );
        }
        const tagged: AnalysisDiagnostic = {
          ...finding.diagnostic,
          data: { ...(finding.diagnostic.data as Record<string, unknown>), ownSite: owner, ownOrigin: origins.get(m), ownGroup: checkGroup },
        };
        const refused = (finding.diagnostic.data as { ownForm?: FormSite } | undefined)?.ownForm;
        found.push(refused ? refusalOf(tagged, refused) : tagged);
      });
      if (observingKeyCosts()) for (const site of sites) reportKeyCost({ kind: "schema", site: site.id, nodes: 0 });
      out.set(declaration, { diagnostics: normalized.placed(found), origins: [...origins.values()] });
    }
    return out;
  }

  private judgeOwnKeyIn(setup: KeySetup, request: OwnKeyRequest): OwnVerdict {
    const { site, witness, coverage, focus } = request;
    const { defs, aliases, aliasesByModule, rootModules, libraries } = setup;
    // A schema key is judged on its site's region — its cut sub-sites carved,
    // with the places it reads beyond it — wherever that is less than the
    // declaration; the reference side holds it whole.
    // A place read beyond the region is held whole: no carve holding it or
    // inside it applies.
    const roots = new Map<string, readonly (string | number)[]>();
    for (const keys of request.reads) {
      const at = placeByProjectedKeys(setup.union, site.declaration, keys, witness);
      if (at.present) roots.set(JSON.stringify(at.unionKeys), at.unionKeys);
    }
    const holdsHere = (condition: Condition) => setup.union.space.holds(condition, witness.assignment);
    // A sub-verdict's door is its read-set: the value at its position, the way
    // to it an address only, each place its read-set carves standing as its
    // marker, and the places it reads beside it.
    const door = !site.unit && !site.units ? focus?.door : undefined;
    const carved = (door ? door.carved : carvedWhere(site, holdsHere).map((text) => JSON.parse(text) as (string | number)[])).filter(
      (keys) => ![...roots.values()].some((root) => isAtOrAbove(root, keys) || isAtOrAbove(keys, root)),
    );
    // A lifted template body's sites are judged on the definition whole, its
    // body as the witness decides it.
    const regional = door !== undefined || (!site.unit && !site.units && (site.unionKeys.length > 0 || carved.length > 0));
    // A site cut at a choice whose option at the witness holds nothing judges
    // nothing there.
    if (regional && !placeByUnionKeys(setup.union, site.declaration, site.unionKeys, witness).present) {
      if (observingKeyCosts()) reportKeyCost({ kind: "schema", site: site.id, nodes: 0 });
      return { diagnostics: [], origins: [] };
    }
    const unions = regional ? request.union : undefined;
    const region = door
      ? setup.parts.regionsAt(site.declaration, [...(door.root ? [door.root] : []), ...roots.values()], witness, carved, undefined, true)
      : regional
        ? setup.parts.regionsAt(
            site.declaration,
            [site.unionKeys, ...roots.values()],
            witness,
            carved,
            unions ? carveStandIn : undefined,
          )
        : undefined;
    const scope: DoorScope = {
      site: site.id,
      union: setup.union,
      names: setup.names,
      witness,
      coverage,
      care: setup.careAt(witness),
      ...(region ? { region: site.declaration } : { own: site.declaration }),
    };
    const selection = keySelection(setup, site.declaration, coverage);
    const normalized = this.normalizeKey(
      setup,
      scope,
      // The site's own declaration only where a class covers it by name.
      region ? selection.declarations.slice(1) : selection.declarations,
      // A view's schema checks are its own sites': a schema key's door builds
      // none.
      "none",
      region ? [region] : [],
      region,
      selection.byName,
      selection.wholeByName,
    );
    const counted = !focus?.discover;
    if (counted) reportDoorNodes("schema", site.id, normalized, focus && pathText(focus.at));
    if (observingKeyCosts() && counted) {
      reportKeyCost({
        kind: request.union?.mode === "contribution" ? "schema-contribution" : "schema",
        site: site.id,
        nodes: normalized.nodes,
      });
    }
    const group = [...normalized.groupManifests];
    const scopedImports = scopedImportsHeldBy(normalized.scopeMembers.all, group);
    const requests = doorRequests(
      normalized.layers,
      scope,
      doorReferrers(defs, { aliases, aliasesByModule }),
      setup.moduleDocumentsVary,
      normalized.moduleDocuments,
      viewsOf(normalized),
      defs.derivedShapeLookup,
      keyDerivedShapes(setup),
      normalized.forwards,
    );
    const moduleScopes = { aliasesByModule, rootModules: new Set(rootModules), libraries };
    const celFacts = emptyCelFactMaps();
    const analysisOnly: ReadonlySet<ResourceManifest> = new Set(normalized.viewManifests);
    const declaredScope: DeclaredDefinitionScope = {
      defs,
      aliases,
      aliasesByModule,
      rootModules: moduleScopes.rootModules,
      importersByModule: setup.importersByModule,
      analysisOnly: (m) => analysisOnly.has(m),
    };
    const world: OwnCheckWorld = {
      defs,
      aliases,
      aliasesByModule,
      rootModules: moduleScopes.rootModules,
      libraries,
      moduleCallNames: setup.moduleCallNames,
      celFacts,
      moduleDocuments: setup.options?.moduleDocuments ?? [],
      applicationSources: setup.options?.applicationSources ?? {},
      declaredScope,
      validationSchemaFor: (definition) => validationSchemaOfDefinition(definition, { defs, aliases }),
      projectionScope: projectionScopeOf(
        requests,
        moduleScopedDefResolver<Record<string, any>>(defs, aliases, moduleScopes),
        judgeWithoutShapes,
        projectionModules(defs, aliases, moduleScopes),
      ),
      narrowing: narrowingAt(setup.choices, witness),
      validator: {
        validate: (data, target, standIns, ownValues) => defs.validateResourceConfig(data, target, standIns, ownValues),
        external: (ref) => defs.schemaForId(ref),
      },
      valueSchemaHost: valueSchemaHostOf(analyzerContractScope(defs, aliases, moduleScopes, requests, judgeWithoutShapes)),
      types: requests,
      scopedImportNamed: (m) => {
        const dot = m.kind.indexOf(".");
        if (dot <= 0) return undefined;
        const module = (m.metadata as { module?: string } | undefined)?.module ?? "";
        const alias = m.kind.slice(0, dot);
        const fieldsOf = (holder: ResourceManifest) => scopeFieldsOf(defs, holder, aliases, aliasesByModule);
        // The scope members of the key's own region, as the witness takes them.
        const own = scopedImportIndex(group.map((manifest) => ({ manifest, condition: TRUE, path: [] })), fieldsOf, undefined)
          .get(module)?.get(alias)?.[0];
        if (own) return { place: own.place };
        // Those every declaration of the union writes, each where it is present.
        const entries = (setup.scopedImportIndex ??= scopedImportIndex(setup.union.declarations, fieldsOf, setup.union.space))
          .get(module)?.get(alias);
        if (!entries) return undefined;
        // A template body's key reads only one present in every configuration.
        if (site.unit || site.units) {
          const everywhere = entries.find((entry) => isEverywhere(entry.holding));
          return everywhere && { place: everywhere.place };
        }
        return { module, alias };
      },
      // A forward view is the consumer's entry as resolved, never as written.
      libraryModules: new Set((setup.options?.moduleDocuments ?? []).map((library) => library.module)),
      moduleFiles: (module: string | undefined) => filesOfModule(setup.manifests, module),
      rawOf: (m) => (m === group[0] && !setup.views.has(site.declaration) ? normalized.raw : undefined),
      creation: (m) => creation(m),
      groupOf: (m) => (m === group[0] ? group : undefined),
      identifierNames: (m) => {
        // Step names from the references of the key's own declarations, the
        // only step recursion: no graph is built.
        if (!identifierPassReported) {
          reportIdentifierPass();
          identifierPassReported = true;
        }
        const steps = declarationStepsIn(m, group, defs, { aliases, aliasesByModule });
        return declarationNameFindings(m, defs, aliases, moduleScopes.rootModules, steps, moduleScopes).map(asOwnFinding);
      },
    };
    let identifierPassReported = false;
    // The boundaries the site's declaration's filling walk reached, and a
    // sub-verdict's fill at its position.
    const reached: OwnReached[] = [];
    let subFill: BoundaryFill | undefined;
    let wholeFill: BoundaryFill = [];
    const creation = (m: ResourceManifest): OwnCreation => {
      const own = m === group[0];
      return {
        ...(own && focus?.prefill && focus.prefill.length > 0
          ? { prefill: { at: focus.at, fill: focus.prefill, ...(door && !door.root ? { way: true } : {}) } }
          : {}),
        discover: focus?.discover === true,
        filling: (prepare) => {
          carves.fills.clear();
          if (own) for (const [carve, places] of request.fills ?? []) carves.fills.set(carve, new Map(places));
          carves.reached.clear();
          return prepare();
        },
        prepared: (schema, handed, filled) => {
          if (!own) return;
          for (const [carve, places] of carves.reached) {
            for (const [at, prefill] of places) {
              const reading = fillReadingAt(schema, schema, (id) => defs.schemaForId(id), placeSegments(at), carve);
              reached.push({ carve, at, prefill, reading });
            }
          }
          wholeFill = fillBetween(handed, filled);
          if (focus) {
            const at = keysPointer(focus.at);
            subFill = fillBetween(valueAtPointer(handed, at), valueAtPointer(filled, at));
          }
        },
      };
    };
    const judge = (): { m: ResourceManifest; group: OwnGroup; finding: OwnFinding }[] => {
      const out: { m: ResourceManifest; group: OwnGroup; finding: OwnFinding }[] = [];
      // A sub-verdict judges the schema group of the site's own declaration
      // alone, at and beneath its position.
      if (focus) {
        const m = group[0];
        if (!m) return out;
        for (const finding of ownSchemaChecks({ ...world, focus }, m, declaredDefinitionOf(m, declaredScope))) {
          if (isAtOrAbove(focus.at, parseKeys(finding.judgedAt))) out.push({ m, group: "schema", finding });
        }
        return out;
      }
      for (const m of group) {
        const declared = declaredDefinitionOf(m, declaredScope);
        for (const [name, checks] of OWN_GROUPS) {
          for (const finding of checks(world, m, declared)) out.push({ m, group: name, finding });
        }
      }
      // A scoped import of the group: its supplied literals, as an `imports:`
      // entry's are.
      for (const m of scopedImports) {
        for (const finding of importInputFindings(world, m)) out.push({ m, group: "importInputs", finding });
      }
      return out;
    };
    // The unions at and above the site, decided in parts.
    const plan = unions && region && !focus ? unionPlanOf(setup, site, witness, unions, region) : undefined;
    const carves = newCarveContext(focus ? keysPointer(focus.at) : undefined);
    const judged = () => withCarveContext(carves, () => (plan ? defs.withUnionPlan(plan.plan, judge) : judge()));
    // A named shape some configuration varies is read in a layer of this
    // judgement's own: the class the key holds of each shape it names
    // directly, read through the named-shape reader, and every other one — a
    // boundary — as its stand-in, which always holds and says nothing.
    const raw =
      setup.variantShapes.length === 0
        ? judged()
        : withShapeLayer(defs, (id) => !setup.namedShapes.varies(id), () => {
            registerKeyShapeClasses(setup, scope, site.declaration.manifest, witness, carves, request.carves ?? [], focus);
            return judged();
          });
    const contribution = unions?.mode === "contribution";
    const origins = originsOf([...group, ...scopedImports], normalized.placed, normalized.views);
    // Each finding belongs to the site whose region holds where its check
    // judged, as written — a view's, by its place in the view: a view's own
    // places are written nowhere, and its consumer's sites hold the places it
    // moves its findings to.
    const ownView = setup.views.has(site.declaration)
      ? normalized.views.find((v) => v.rootOrigin !== undefined && normalized.group.has(v.view))?.view
      : undefined;
    if (setup.views.has(site.declaration) && !ownView) {
      throw new Error(`internal: the door of own-check site ${site.id} holds no region of its forward view.`);
    }
    const viewMeta = ownView?.metadata as { name?: unknown; source?: unknown } | undefined;
    const viewIdentity = ownView && JSON.stringify([ownView.kind, viewMeta?.name, viewMeta?.source]);
    // A carved site its own choice leaves out here still has its stand-in at
    // its place in the view, so what is judged there is that site's.
    const viewRoots = ownView
      ? request.sites.flatMap((s) => {
          const at = placeByUnionKeys(setup.union, site.declaration, s.unionKeys, witness);
          return at.present || at.unionKeys.length === s.unionKeys.length ? [{ site: s, at: at.at }] : [];
        })
      : [];
    const holdingInView = (keys: readonly (string | number)[]): OwnSite | undefined => {
      let best: { site: OwnSite; at: readonly (string | number)[] } | undefined;
      for (const root of viewRoots) {
        if (!isAtOrAbove(root.at, keys)) continue;
        if (!best || root.at.length > best.at.length) best = root;
      }
      return best?.site;
    };
    const probes = raw.flatMap(({ m, finding }, i) => ownFindingProbes(m, finding, i));
    // A finding whose place no placement keeps (a view's own content) is
    // dropped where it is placed, and belongs to no site.
    const siteOf = new Map<number, string | undefined>();
    const identity = JSON.stringify(JSON.parse(site.id).slice(0, 3));
    for (const at of ownView ? normalized.inViews(probes) : normalized.placed(probes)) {
      const i = Number(String(at.code).slice(PLACEMENT_PROBE.length + 1));
      if (siteOf.get(i) !== undefined) continue;
      const data = at.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown };
      const keys = parseKeys(String(data.path ?? ""));
      const holder = JSON.stringify([data.resource?.kind, data.resource?.name, data.filePath]);
      const holding = ownView
        ? holder === viewIdentity
          ? holdingInView(keys)
          : undefined
        : holder === identity
          ? ownSiteHolding(request.sites, keys, holdsHere) ?? identitySiteOf(request.sites, keys, site.declaration.at)
          : undefined;
      siteOf.set(i, holding?.id);
    }
    const found: AnalysisDiagnostic[] = [];
    raw.forEach(({ m, group: checkGroup, finding }, i) => {
      if (!siteOf.has(i)) return;
      const owner = siteOf.get(i);
      if (owner === undefined) {
        throw new Error(
          `internal: an own-check finding judged for ${site.id} (${finding.diagnostic.code} at '${finding.judgedAt}') ` +
            "lies in no site of its declaration.",
        );
      }
      const tagged: AnalysisDiagnostic = {
        ...finding.diagnostic,
        data: {
          ...(finding.diagnostic.data as Record<string, unknown>),
          ownSite: owner,
          ownOrigin: origins.get(m),
          ownGroup: checkGroup,
        },
      };
      // A refused reference form is told by the diagnostic's identity.
      const refused = (finding.diagnostic.data as { ownForm?: FormSite } | undefined)?.ownForm;
      found.push(refused ? refusalOf(tagged, refused) : tagged);
    });
    const placed = normalized.placed(found);
    // A declaration judged whole keeps every site's findings, each by its site.
    if (request.whole) return { diagnostics: placed, origins: [...origins.values()], ...(wholeFill.length > 0 ? { filled: wholeFill } : {}) };
    const diagnostics = placed
      .filter((d) => (d.data as { ownSite?: string }).ownSite === site.id)
      .map((d) => {
        const data = { ...(d.data as Record<string, unknown>) };
        delete data.ownSite;
        return { ...d, data: data as DiagnosticData };
      });
    const unionVerdict = plan ? { unions: { outcomes: plan.outcomes, contributions: plan.contributions } } : {};
    const carveVerdict = {
      carves: { passed: [...carves.passed], textReads: carves.textReads, ...(carves.focus?.summary ? { summary: carves.focus.summary } : {}) },
    };
    const fillVerdict = {
      ...(reached.length > 0 ? { reached } : {}),
      ...(subFill ? { fill: subFill } : {}),
      ...(wholeFill.length > 0 ? { filled: wholeFill } : {}),
    };
    if (contribution) return { diagnostics: [], origins: [], ...unionVerdict, ...carveVerdict, ...fillVerdict };
    return {
      diagnostics,
      origins: [...origins.values()],
      ...unionVerdict,
      ...carveVerdict,
      ...fillVerdict,
    };
  }

  /**
   * What registering the kind documents finds in them — a definition's
   * role, its slot and zone annotations, its rule declarations, the
   * `x-telo-type` slots and schema derivations it writes — judged once: no
   * configuration varies a kind document, and these read the registration and
   * the kind documents alone, with the named shapes the registry holds.
   */
  private kindRegistrationFindings(
    manifests: readonly ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
  ): AnalysisDiagnostic[] {
    const diagnostics: AnalysisDiagnostic[] = [];
    const kindOut = (family: AnalysisFamily, ...found: AnalysisDiagnostic[]): void => {
      diagnostics.push(...inFamily(family, found));
    };
    for (const stage of KIND_LOOP_STAGES) reportDocumentStage(stage);
    const ctx = registration.registry._context();
    const aliases = ctx.aliases!;
    const defs = ctx.definitions!;
    const aliasesByModule = ctx.aliasesByModule!;
    const rootModules = new Set(registration.rootModules);
    const moduleCallNames = moduleCallNamesByModule(manifests as ResourceManifest[]);
    const reach = importReach(manifests as ResourceManifest[], rootModules);
    /** What a kind's role refuses — an `extends:` naming a roster entry no
     *  module kind may extend, a chain reaching no role — at the declaration for
     *  the entry's own modules and at the entry's `imports:` entry reaching a
     *  dependency's, since the kernel refuses either at registration. */
    const roleDiagnostic = (
      m: ResourceManifest,
      declaringModule: string | undefined,
      code: string,
      message: string,
      path: string,
    ): AnalysisDiagnostic => {
      const written: AnalysisDiagnostic = {
        severity: DiagnosticSeverity.Error,
        code,
        source: SOURCE,
        message: `${messageLead(m, m.metadata?.name)}${message}`,
        data: {
          resource: { kind: m.kind, name: m.metadata?.name as string },
          filePath: (m.metadata as { source?: string } | undefined)?.source,
          path,
        },
      };
      const via = declaringModule ? reach.of(declaringModule) : undefined;
      return declaringModule && via
        ? importAnchoredDiagnostic(code, declaringModule, via, written.message, writtenPlaceOf(written))
        : written;
    };
    const refConstraintIssues: RefConstraintIssue[] = [];
    const refSlotIssues: RefSlotIssue[] = [];
    const scopeSlotDiagnostics: AnalysisDiagnostic[] = [];
    const zoneSlotIssues: ZoneSlotIssue[] = [];
    const resourceRuleIssues: ResourceRuleIssue[] = [];
    const referrerRuleIssues: ReferrerRuleIssue[] = [];
    const valueTypeSlotIssues: ValueTypeSlotIssue[] = [];
    const projectionIssues: SchemaProjectionIssue[] = [];
    /** Definition docs of the entry's own modules that may declare rules. Their
     *  referrer-rule declarations are checked once every kind is registered,
     *  because a `peers:` pointer is checked against the REFERRER kind's schema
     *  and that kind may be declared later in the same file. */
    const ownRuleDeclarers = ownRuleDeclarersOf(registration);
    for (const registered of registration.definitions) {
      const { manifest: m, module: ownModule } = registered;
      // A refused role is reported for a dependency's definition too —
      // anchored at the `imports:` entry reaching it — since the manifest
      // importing it cannot start.
      if (registered.extendsRole) {
        kindOut("kindDocuments", roleDiagnostic(m, ownModule, registered.extendsRole.code, registered.extendsRole.message, "extends"));
      } else if (ownModule !== "Telo") {
        const kind = ownModule ? `${ownModule}.${String(m.metadata?.name)}` : String(m.metadata?.name);
        const end = defs.roleMissingEnd(kind);
        if (end !== undefined) {
          const parent = defs.resolve(kind)?.extends;
          const written = end === parent && typeof m.extends === "string" ? m.extends : undefined;
          const quoted = end === kind ? undefined : quoteKind(end, kindScopeOf(m), written);
          kindOut("kindDocuments", roleDiagnostic(m, ownModule, "KIND_ROLE_MISSING", kindRoleMissingMessage(quoted), ""));
        } else if (m.kind === "Telo.Definition" && (isEntryOwned(m, rootModules) || (ownModule !== undefined && reach.of(ownModule)))) {
          for (const problem of templateDispatchRoleProblems(m as unknown as Record<string, unknown>, defs.effectiveKind(kind)?.role)) {
            kindOut("kindDocuments", roleDiagnostic(m, ownModule, problem.code, problem.message, problem.path));
          }
        }
      }
      // The rest only for definitions the author can edit: a published
      // dependency's is not the consumer's to fix.
      if (!isEntryOwned(m, rootModules)) continue;
      refConstraintIssues.push(...registered.refConstraintIssues);
      refSlotIssues.push(...registered.refSlotIssues);
      scopeSlotDiagnostics.push(...registered.slotDiagnostics);
      zoneSlotIssues.push(...registered.zoneSlotIssues);
      zoneSlotIssues.push(
        ...zoneEnlistsHopIssues(
          m,
          defs.effectiveSchemaOf(defs.resolve(`${ownModule}.${String(m.metadata?.name)}`)) as Record<string, unknown> | undefined,
        ),
      );
    }
    // `x-telo-type` and a schema derivation, as a kind document writes them —
    // a named shape the schema references read as announced, ahead of Phase 2.6.
    const announcedShape = (id: string) => defs.namedShapeAt(id, undefined, undefined)?.schema;
    for (const m of manifests) {
      if (!isEntryOwned(m, rootModules) || !isKindDocument(m)) continue;
      valueTypeSlotIssues.push(...validateValueTypeSlots(m));
      projectionIssues.push(
        ...validateSchemaProjection(m, (document) => defs.effectiveSchemaOf(document as unknown as ResourceDefinition), announcedShape),
      );
    }

    /**
     * What a peer rule's `peers:` pointer names in the kind its `referrer:`
     * filters to.
     *
     * Liskov in BOTH directions, which is what the check has to be: the filter
     * is usually an abstract (`Acme.Schema`, so one rule serves every backend)
     * while the collection is declared by the backends that implement it, so a
     * pointer resolving on any candidate resolves the rule. Reported only when
     * NO candidate declares it, or when every candidate that does holds plain
     * data — the two shapes where the rule would see no declaration at all.
     */
    const peersTarget = analyzerPeersTarget(defs);
    const referrerSlot = analyzerReferrerSlot(defs);

    // Checked against the MERGED schema, so an `in:` pointer naming an
    // inherited field resolves — which is what lets a rule shared by every
    // backend be declared once on the abstract they extend.
    const kindSchemas = analyzerKindSchemas(defs);
    const ruleShapes = (ref: string, module: string | undefined) =>
      defs.namedShapeAt(ref, module, moduleAliasScope({ module }, aliases, aliasesByModule));
    const referrerDeclares = analyzerReferrerDeclares(defs, ruleShapes);
    // A merge-form child's rules join its ancestors', so a code it inherits is
    // one it may not declare again: the inherited rules, read off the
    // registered parent, whose `extends` is canonical.
    const inheritedRules = (declarer: ResourceManifest) => {
      const resource = new Map<string, string>();
      const referrer = new Map<string, string>();
      if (!(declarer as { extends?: unknown }).extends || (declarer as { base?: unknown }).base) {
        return { resource, referrer };
      }
      const module = (declarer.metadata as { module?: string } | undefined)?.module;
      const registered = module ? defs.resolve(`${module}.${declarer.metadata?.name as string}`) : undefined;
      const parent = registered ? resolveParent(registered, (k) => defs.resolve(k)) : undefined;
      if (!parent) return { resource, referrer };
      const kindOf = (d: ResourceDefinition) =>
        d.metadata?.module ? canonicalKindName(`${d.metadata.module}.${d.metadata.name}`) : d.metadata?.name;
      for (const { declarer: ancestor, rules } of declaredResourceRules(parent, (k) => defs.resolve(k))) {
        for (const rule of rules) resource.set(rule.code, kindOf(ancestor));
      }
      for (const { declarer: ancestor, rules } of declaredReferrerRules(parent, (k) => defs.resolve(k))) {
        for (const rule of rules) referrer.set(ruleIdentity(REFERRER_RULES_ANNOTATION, rule)!, kindOf(ancestor));
      }
      return { resource, referrer };
    };
    // A location may name a field an ancestor declares: judged over the
    // registry's effective schema, once it holds every definition. The
    // annotations a kind writes in its own fields are the kind document's;
    // those it reads through a named shape its contract names are judged with
    // the kind's annotations, per class of the shape.
    for (const declarer of ownRuleDeclarers) {
      const name = declarer.metadata?.name as string;
      const module = (declarer.metadata as { module?: string } | undefined)?.module;
      const registered = defs.resolve(module ? `${module}.${name}` : name) ?? (declarer as unknown as ResourceDefinition);
      for (const problem of valueSchemaFromProblems(
        declarer as Record<string, any>,
        defs.effectiveSchemaOf(registered) as Record<string, any> | undefined,
        undefined,
        slotKindResolverOf(
          (kind) => defs.resolve(kind) as Record<string, any> | undefined,
          (definition) => defs.effectiveSchemaOf(definition as ResourceDefinition) as Record<string, any> | undefined,
        ),
      )) {
        scopeSlotDiagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "VALUE_SCHEMA_FROM_INVALID",
          source: SOURCE,
          message: `${declarer.kind} ${problem.message}`,
          data: {
            resource: { kind: declarer.kind, name },
            filePath: (declarer.metadata as { source?: string } | undefined)?.source,
            path: problem.path,
          },
        });
      }
    }
    // A code raised into a catch list is read off the kind's effective
    // `throws.codes`, whose parent may be registered after the kind.
    for (const declarer of ownRuleDeclarers) {
      const name = declarer.metadata?.name as string;
      const module = (declarer.metadata as { module?: string } | undefined)?.module;
      const registered = defs.resolve(module ? `${module}.${name}` : name) ?? (declarer as unknown as ResourceDefinition);
      const declared = new Set(Object.keys(effectiveThrows(registered, (k) => defs.resolve(k))?.codes ?? {}));
      for (const problem of catchesForProblems(declarer as { metadata?: { name?: unknown }; schema?: unknown }, declared)) {
        scopeSlotDiagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "CATCHES_FOR_INVALID",
          source: SOURCE,
          message: problem.message,
          data: {
            resource: { kind: declarer.kind, name },
            filePath: (declarer.metadata as { source?: string } | undefined)?.source,
            path: problem.path,
          },
        });
      }
    }
    for (const declarer of ownRuleDeclarers) {
      resourceRuleIssues.push(
        ...validateResourceRuleDeclarations(
          declarer,
          ((defs.effectiveSchemaOf(declarer as any) ?? {}) as Record<string, any>),
          moduleCallNamesOf(moduleCallNames, declarer),
          kindSchemas,
          ruleShapes,
          inheritedRules(declarer).resource,
          (pointer) => {
            const module = (declarer.metadata as { module?: string } | undefined)?.module;
            const name = declarer.metadata?.name as string;
            const reach = defs.declaredReachOf({ kind: module ? `${module}.${name}` : name }, aliases);
            if (!reach) return "unknown";
            return reach.references.some((reference) => reference.path === pointerToPath(pointer)) ? "ok" : "absent";
          },
        ),
      );
    }

    // `observes` on a reference slot, judged once every kind is registered: the
    // slot's need type and the kind's role may be declared anywhere.
    // The slot on the kind's own schema; its holder on the merged one, as the
    // kernel judges it — a slot an abstract declares binds each implementation.
    const resolveDef = importerDefResolver(defs, aliases);
    for (const declarer of ownRuleDeclarers) {
      const module = (declarer.metadata as { module?: string } | undefined)?.module;
      const registered =
        (module ? defs.resolve(`${module}.${declarer.metadata?.name as string}`) : undefined) ??
        (declarer as unknown as ResourceDefinition);
      for (const problem of observesProblems(
        registered,
        (defs.withCanonicalKinds(declarer) as Record<string, unknown>).schema as Record<string, unknown> | undefined,
        defs.effectiveSchemaOf(declarer as any) as Record<string, unknown> | undefined,
        resolveDef,
      ).problems) {
        refSlotIssues.push({ ...problem, manifest: declarer });
      }
    }

    // What a referrer rule's `in:` and `resolveInputs:` are judged against: the
    // kind's effective schema and its input contract along `extends`.
    const referrerRuleSelfContext = (declarer: ResourceManifest) => {
      const module = (declarer.metadata as { module?: string } | undefined)?.module;
      const name = declarer.metadata?.name as string;
      const registered = defs.resolve(module ? `${module}.${name}` : name) ?? (declarer as unknown as ResourceDefinition);
      const declared = effectiveContractField(registered, importerDefResolver(defs, aliases), "inputType");
      const written = unwrapInputContract(declared);
      const inputType =
        declared === undefined || declared === null
          ? null
          : typeof written === "object" && written !== null && !Array.isArray(written)
            ? (written as Record<string, any>)
            : undefined;
      return {
        ...(inputType === undefined ? {} : { inputType }),
        inputsDeclare: (pointer: string) =>
          inputType ? rulePointerReaches(inputType, pointer, undefined, { module, shapes: ruleShapes }) : ("unknown" as const),
        selfCollection: (pointer: string) =>
          ruleCollectionProblem((defs.effectiveSchemaOf(declarer as any) ?? {}) as Record<string, any>, pointer, module, ruleShapes),
      };
    };
    for (const declarer of ownRuleDeclarers) {
      // A rule's `referrer:` names its kind canonical, as the copy the
      // registry holds reads; each issue stays at the written declarer.
      const declared = validateReferrerRuleDeclarations(defs.withCanonicalKinds(declarer), {
          peersTarget,
          referrerDeclares,
          referrerSlot,
          selfDeclares: (pointer) =>
            rulePointerReaches(
              ((defs.effectiveSchemaOf(declarer as any) ?? {}) as Record<string, any>),
              pointer,
              kindSchemas,
              { module: (declarer.metadata as { module?: string } | undefined)?.module, shapes: ruleShapes },
            ),
          moduleNames: moduleCallNamesOf(moduleCallNames, declarer),
          inherited: inheritedRules(declarer).referrer,
          ...referrerRuleSelfContext(declarer),
        });
      for (const issue of declared) referrerRuleIssues.push({ ...issue, manifest: declarer });
    }
    // A topology role outside the vocabulary, and a `matcher` nothing reads.
    // Judged once every kind is registered, since a trigger slot the kind
    // inherits makes a top-level matcher legal.
    for (const declarer of ownRuleDeclarers) {
      for (const problem of topologyRoleProblems(
        declarer as unknown as ResourceDefinition,
        defs.effectiveSchemaOf(declarer as any) as Record<string, any> | undefined,
      )) {
        kindOut("kindDocuments", {
          severity: DiagnosticSeverity.Warning,
          code: problem.code,
          source: SOURCE,
          message: `${declarer.kind} ${problem.message}`,
          data: {
            resource: { kind: declarer.kind, name: declarer.metadata?.name as string },
            filePath: (declarer.metadata as { source?: string } | undefined)?.source,
            path: problem.path,
          },
        });
      }
      // A caught-member mark nothing reads, and a catch list marking no code.
      for (const problem of caughtMemberProblems(declarer as Record<string, any>)) {
        kindOut("kindDocuments", {
          severity:
            problem.code === "SCHEMA_VIOLATION" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
          code: problem.code,
          source: SOURCE,
          message: `${declarer.kind} ${problem.message}`,
          data: {
            resource: { kind: declarer.kind, name: declarer.metadata?.name as string },
            filePath: (declarer.metadata as { source?: string } | undefined)?.source,
            path: problem.path,
          },
        });
      }
    }

    for (const issue of refConstraintIssues) {
      const found = refConstraintDiagnostic(issue, defs, options?.moduleDocuments ?? []);
      if (found) kindOut("kindDocuments", found);
    }
    // The x-telo-ref annotation's own validity — the strict half of the
    // accessor split; `readRefSlot` stays lenient so surfaces keep working
    // mid-migration, and this reports what leniency would silently absorb.
    for (const issue of refSlotIssues) kindOut("kindDocuments", refSlotIssueDiagnostic(issue));
    kindOut("kindDocuments", ...scopeSlotDiagnostics);
    for (const issue of valueTypeSlotIssues) kindOut("kindDocuments", valueTypeSlotDiagnostic(issue));
    for (const issue of [...resourceRuleIssues, ...referrerRuleIssues]) {
      kindOut("ruleAbsence", ruleIssueDiagnostic(issue));
    }
    for (const issue of projectionIssues) kindOut("kindDocuments", schemaProjectionDiagnostic(issue));
    // Same split for the two zone annotations. Unreadable ones fail in
    // OPPOSITE directions — a dropped requirement is silently unenforced, a
    // dropped provision invents failures — so neither can be left to leniency.
    for (const issue of zoneSlotIssues) {
      kindOut("kindDocuments", {
        severity: DiagnosticSeverity.Error,
        code: issue.code,
        source: SOURCE,
        message: issue.message,
        data: {
          resource: {
            kind: issue.manifest.kind,
            name: issue.manifest.metadata?.name as string,
          },
          filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
          path: issue.path,
        },
      });
    }
    return diagnostics;
  }

  /** What `recorder` holds of a run, with the references its declarations write. */
  private loadReadsOf(
    recorder: ReadRecorder,
    run: {
      readonly graph: ReturnType<typeof buildCallGraph>;
      readonly analyzed: readonly ResourceManifest[];
      readonly views?: TemplateForwardViews;
      readonly defs: DefinitionRegistry;
      readonly aliases: AliasResolver;
      readonly aliasesByModule: Map<string, AliasResolver>;
      readonly rootModules: Set<string>;
    },
  ): LoadReads {
    const { defs, aliases, aliasesByModule } = run;
    const names = manifestNames(run.analyzed);
    const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: string } | undefined)?.module;
    const resolveDef = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, { aliasesByModule, rootModules: run.rootModules });
    type Sites = ReturnType<DefinitionRegistry["referenceSites"]>;
    const sites = new Map<ResourceManifest, { readonly written: Sites; readonly received?: Sites }>();
    const sitesOf = (m: ResourceManifest) => {
      let known = sites.get(m);
      if (!known) {
        const written = defs.referenceSites(m, aliases, aliasesByModule);
        // A `base:` mapping hands what the resource holds to its parent's slots.
        const definition = resolveDef.in(m.kind, moduleOf(m));
        const parent = definition && configuredDefinition(definition, resolveDef);
        let received: Sites | undefined;
        if (parent?.mapped) {
          const { data } = controllerConfiguration(m, definition!, resolveDef, (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined);
          const { module, name } = parent.definition.metadata as { module?: string; name: string };
          received = defs.referenceSites({ ...(data as object), kind: `${module}.${name}`, metadata: m.metadata } as ResourceManifest, aliases, aliasesByModule);
        }
        known = { written, ...(received ? { received } : {}) };
        sites.set(m, known);
      }
      return known;
    };
    const bootLists = new Map<ResourceManifest, readonly string[]>();
    const bootListsOf = (m: ResourceManifest): readonly string[] => {
      let lists = bootLists.get(m);
      if (!lists) {
        const declared = defs.declaredReachOf(m, aliases, aliasesByModule)?.references ?? [];
        lists = declared.flatMap(({ fieldKeys, kinds, isArray }) =>
          isArray && fieldKeys.length === 2 && isStartSlot(kinds, (kind) => defs.effectiveKind(kind)?.role) ? [`${String(fieldKeys[0])}[`] : [],
        );
        bootLists.set(m, lists);
      }
      return lists;
    };
    return LoadReads.of(recorder, {
      graph: run.graph,
      analyzed: run.analyzed,
      bootsAt: (m, path) => bootListsOf(m).some((list) => path.startsWith(list)),
      onlyDispatchesAt: (m, path) => {
        const { written, received } = sitesOf(m);
        const site = written.find((each) => each.path === path);
        if (!site) return false;
        if (!received) return isDispatchOnlySite(site);
        const at = received.filter((each) => each.data === site.data);
        return at.length > 0 && at.every(isDispatchOnlySite);
      },
      ownerOf: (m) => {
        const consumer = run.views?.rootOf(m) ?? m;
        let holder = declaringScopeOf(consumer)?.holder;
        if (!holder) return consumer;
        while (holder.scope) holder = holder.scope.holder;
        return names.inModule(holder.member, holder.module, importPathOf(consumer)) ?? consumer;
      },
      importNamed: (m, alias) => {
        // A module document stands in the module it names, and carries no stamp of it.
        const module = isModuleKind(m.kind) ? moduleIdentityOfDocument(m) : moduleOf(m);
        const found = names.inModule(alias, module, importPathOf(m));
        return found?.kind === "Telo.Import" ? found : undefined;
      },
      shapes: defs.namedShapesHeld(),
    });
  }

  /** What the declarations of each load analysed here read of one another. */
  private readonly readsByRegistration = new WeakMap<DefinitionRegistration, LoadReads>();

  /**
   * What the declarations of `load` hold and read of one another. An analysis of
   * declarations no choice varies kept it. One over several configurations, one
   * that validated nothing (a load whose verdict was already stamped), and one
   * through a registry holding another load's named shapes read no single set of
   * declarations, so the ones `load` holds are analysed now: a read nobody made
   * is never answered as a read that found nothing.
   */
  readsOf(load: JudgedLoad): LoadReads {
    const kept = this.readsByRegistration.get(load.registration);
    if (kept) return kept;
    const registration = registerDefinitions(load.manifests, new AnalysisRegistry(), load.moduleDocuments);
    const options: AnalysisOptions = {
      moduleDocuments: load.moduleDocuments,
      ...(load.applicationSources ? { applicationSources: load.applicationSources } : {}),
    };
    const reads = this.withinAnalysis(load.manifests, options, registration, () =>
      this.analyzeConfiguration(load.manifests, options, registration).loadReads,
    );
    if (!reads) throw new Error("internal: an analysis of a load's declarations recorded none of what they read.");
    this.readsByRegistration.set(load.registration, reads);
    return reads;
  }

  /** One analysis pass over a set no choice varies: the plain driver's, and a
   *  declaration judgement's. */
  private analyzeConfiguration(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache?: ZoneExportCache,
    judging?: LoadDerivations,
  ): ConfigurationAnalysis {
    reportAnalysisRun("whole");
    const started = observingKeyCosts() ? performance.now() : undefined;
    // A declaration judged into a load reads for nobody the load runs, and a
    // run that validates nothing derives nothing.
    const recorder = judging || options?.skipValidation ? undefined : new ReadRecorder();
    try {
      return recordingReads(recorder, () => this.analyzeConfigurationIn(manifests, options, registration, zoneExportCache, judging, recorder));
    } finally {
      if (started !== undefined) reportKeyCost({ kind: "run", purpose: "whole", milliseconds: performance.now() - started });
    }
  }

  private analyzeConfigurationIn(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache: ZoneExportCache | undefined,
    /** Set for a declaration judgement, with what its load derives once: only the
     *  judged declaration and the relations it takes part in are judged, and no
     *  module or kind document. */
    judging: LoadDerivations | undefined,
    /** Where this run records what its declarations read of one another. */
    recorder?: ReadRecorder,
  ): ConfigurationAnalysis {
    const diagnostics: AnalysisDiagnostic[] = [];
    /** What a pass judging declarations one by one judges: the judged ones alone
     *  in a judgement. */
    const judgedOf = <T extends ResourceManifest>(list: T[]): T[] => (judging ? list.filter(isJudgedDeclaration) : list);
    const pushIn = (family: AnalysisFamily, ...found: AnalysisDiagnostic[]): void => {
      diagnostics.push(...inFamily(family, found));
    };
    // A whole document written behind an expansion tag declares nothing until it
    // is expanded, so no pass reads it as a declaration; the expansion reader
    // judges it.
    const written = manifests;
    const expansionDocuments = manifests.filter(isExpansionSentinel);
    if (expansionDocuments.length > 0) {
      manifests = manifests.filter((m) => !isExpansionSentinel(m));
    }
    let expansion: ExpansionReading | undefined;

    // The registration this root's runs all consume: the registry it added
    // the set's declaration plane to, the entry's modules and every library's
    // own declarations. Analysis reads it and registers nothing.
    const registry = registration.registry;
    const ctx = registry._context();
    const aliases = ctx.aliases!;
    const defs = ctx.definitions!;
    // The one validator for a value checked against a schema that may name a
    // registered shape: a module-level AJV holds none, so it compiles such a
    // schema nowhere and the value goes unchecked.
    const shapeAwareValidator: ShapeAwareValidator = {
      validate: (data, target, standIns, ownValues) => defs.validateResourceConfig(data, target, standIns, ownValues),
      external: (ref) => defs.schemaForId(ref),
    };

    const rootModules = new Set(registration.rootModules);
    const aliasesByModule = ctx.aliasesByModule!;
    // Every import in the set, by the module it loads: what tells a kind spelled
    // by the canonical name of a module some import loads from one nothing loads.
    const importersByModule = importersByModuleOf(manifests, rootModules);
    const libraries = registration.libraries;
    // An alias repeated in one module scope is the registration's, judged once.
    if (!options?.skipValidation && !judging) {
      reportDocumentStage("importAliases");
      pushIn("moduleDocuments", ...registration.duplicateAliases, ...(registration.reexportDuplicates ?? []), ...(registration.nativePathFindings ?? []));
    }

    // The names a CEL call's receiver may be, per declaring module: the module's
    // `imports:` keys, `Self`, its own `metadata.name` and `Telo`. Derived from
    // the manifests rather than from the alias tables so it is the SAME rule the
    // compile half applied over one file's documents — the two halves must agree
    // about what an expression says, and an alias table is built from RESOLVED
    // imports while compilation runs before any import resolves. Inline
    // extraction adds resources, never modules, so the raw set answers exactly
    // as the normalized one would.
    const moduleCallNames = moduleCallNamesByModule(manifests);

    // Register definitions from Telo.Definition AND Telo.Abstract resources.
    // Abstracts declare contracts that implementations target via `extends`. Until
    // they're registered, validateReferences
    // can't resolve x-telo-ref entries pointing at library-declared abstracts — so abstracts
    // must go through register() too, not just the kernel builtins in the constructor.
    //
    // Normalize alias-prefixed `extends` to canonical form using the declaring
    // scope's resolver, so `extendedBy` is keyed by canonical kind regardless of
    // alias choices.
    const shapeConstraintIssues: RefConstraintIssue[] = [];
    const shapeSlotIssues: RefSlotIssue[] = [];
    // One place a rule report becomes a diagnostic. The pass decided WHAT and
    // WHERE; this only carries it across to the diagnostic shape.
    const SEVERITY = RULE_SEVERITY;
    // An evaluation-time rule failure is ONE diagnostic per (declaring kind,
    // rule code) per analysis, anchored where the reader can act on it — the
    // `imports:` entry that brought the kind in, or the rule's own declaration
    // for a kind of the entry's own modules. Per site it produced one diagnostic
    // per resource the rule met, every one pointing at a line the reader does
    // not own and cannot fix.
    const ruleFailureLedger = new RuleFailureLedger();
    /** Each dependency's first-reaching entry import: the `imports:` line the
     *  reader can act on, for a refusal or a rule failure inside a dependency. */
    const reach = importReach(manifests as ResourceManifest[], rootModules);
    const ruleReports = new RuleReports((module) => reach.of(module), this.order);
    /**
     * One evaluation-time rule failure, re-anchored at the `imports:` entry that
     * brought the declaring kind in. For a kind of the entry's own modules — or
     * one no import names — the rule's own declaration is already the right
     * line, so `fallback` (the family's own adapter) carries it unchanged.
     */
    const ruleFailureDiagnostic = (
      report: ResourceRuleDiagnostic | ReferrerRuleDiagnostic,
      declaringModule: string | undefined,
      fallback: AnalysisDiagnostic,
    ): AnalysisDiagnostic => anchoredRuleFailure(reach, report, declaringModule, fallback);
    const projectionIssues: SchemaProjectionIssue[] = [];
    /** Definition docs of the entry's own modules that may declare rules. */
    const judgesKinds = !judging && !options?.skipValidation;
    const ownRuleDeclarers = judgesKinds ? ownRuleDeclarersOf(registration) : [];
    // Same for a referrer rule, where "never exercised" means nothing the
    // `referrer:` filter matches ever referenced a resource of the kind — which
    // is exactly what a typo in that filter looks like from the outside. Each
    // rule of the entry's own modules in declaration order, and those a
    // resource of its kind holds in this run.
    const referrerRuleTally = referrerRuleTallyOf(manifests as ResourceManifest[], rootModules, defs);
    const referrerRuleSubjects = new Map<string, { order: number; report: AnalysisDiagnostic }>();
    // `x-telo-type` is checked on EVERY manifest, not only on definition docs: a
    // schema fragment is written wherever a kind declares a schema-valued field,
    // so an inline `inputType:` on an ordinary resource carries one just as a
    // definition's `schema:` does. Same scoping as every other schema issue —
    // the entry's own modules, since a dependency is not the consumer's to fix.
    const valueTypeSlotIssues: ValueTypeSlotIssue[] = [];
    // Where every expansion construct stands, read once every kind is known. A
    // construct the reader refuses stays as written.
    expansion = readExpansionSites(manifests, expansionDocuments, defs, aliases, aliasesByModule);
    // A kind document's are the kind registration findings'.
    for (const m of manifests) {
      if (!isEntryOwned(m, rootModules) || !judgesKinds || isKindDocument(m)) continue;
      valueTypeSlotIssues.push(...validateValueTypeSlots(m as unknown as ResourceManifest));
      // A derivation is written wherever a schema is — an instance's own
      // contract or a named shape as much as a definition's.
      projectionIssues.push(
        ...validateSchemaProjection(m as unknown as ResourceManifest, (document) =>
          defs.effectiveSchemaOf(document as unknown as ResourceDefinition),
        ),
      );
    }

    /** A named shape: a resource whose kind's role is `Telo.Type`. A
     *  re-exported copy is none: the shape is its owner's declaration. */
    const namedShapeOf = (
      m: ResourceManifest,
    ): { ownModule: string; typeName: string; scope: AliasResolver } | undefined => {
      const ownModule = (m.metadata as { module?: string } | undefined)?.module;
      if (!ownModule || isReExportedCopy(m) || !m.metadata?.name || typeof m.schema !== "object" || m.schema === null) {
        return undefined;
      }
      const scope = declaringModuleScope(ownModule, aliases, { aliasesByModule, rootModules });
      const canonicalKind = scope.resolveKind(m.kind as string) ?? (m.kind as string);
      if (kindRole(defs.resolve(canonicalKind), (k) => defs.resolve(k)) !== "Telo.Type") return undefined;
      return { ownModule, typeName: m.metadata.name as string, scope };
    };

    const libraryShapes = judging ? judging.libraryShapes() : libraryNamedShapes(options, defs, aliases, aliasesByModule, rootModules);
    let plainShapes: NamedShapeReader | undefined;
    /** The named shapes of this one configuration, as the union's reader reads
     *  them: each declaration in every configuration, as written here. */
    const plainShapeReader = (set: readonly ResourceManifest[]): NamedShapeReader =>
      (plainShapes ??= new NamedShapeReader({
        space: NO_CHOICE_SPACE,
        universe: TRUE,
        declarations: set
          .filter((m) => namedShapeOf(m) !== undefined)
          .map((m) => ({ manifest: m, condition: TRUE, project: () => m })),
        scope: { defs, aliases, aliasesByModule, rootModules },
        libraries: libraryShapes,
      }));
    /** Every named shape `set` holds — in a judgement, whose load registered the
     *  others, the judged ones — with its `extends` parents folded, as the
     *  kernel registers it: a shape the set holds before a library's own. */
    const foldedShapesOf = (
      set: readonly ResourceManifest[],
      // Registration reads each shape with its nested shape references made
      // canonical in its own module, before folding mixes modules.
      canonical = false,
    ): Array<{ m: ResourceManifest; id: string; schema: Record<string, any> }> => {
      const shapes = set.flatMap((m) => {
        const shape = namedShapeOf(m);
        if (!shape) return [];
        const written = shapeSchemaWithCanonicalKinds(writtenShapeSchema(m.schema) as Record<string, any>, shape.scope);
        const schema = canonical
          ? canonicalShapeSchema(written, shape.ownModule, shape.scope)
          : written;
        return [{ m, shape, schema }];
      });
      const folded = foldedNamedShapes([
        ...shapes.map(({ m, shape, schema }) => ({
          module: shape.ownModule,
          name: shape.typeName,
          schema,
          extends: (m as { extends?: unknown }).extends,
        })),
        ...libraryShapes,
      ]);
      return shapes.filter(({ m }) => !judging || isJudgedDeclaration(m)).map(({ m, shape, schema }) => ({
        m,
        id: canonicalTypeSchemaId(shape.ownModule, shape.typeName),
        schema: folded(shape.ownModule, shape.typeName) ?? schema,
      }));
    };

    // A named shape is part of every kind schema that `$ref`s it, and the
    // reference reach follows it — so the shapes are announced to the reach
    // BEFORE the passes that read it (inline extraction, `!ref` resolution),
    // each read through its copy with the kinds its slots name canonical in the
    // declaring module's scope exactly as a definition's are, and their
    // `extends` parents folded, so a slot a parent declares is the child's.
    // Registration proper stays Phase 2.6, which takes each schema once those
    // passes resolved it. The documents are judged as written.
    if (judgesKinds) {
      for (const m of manifests) {
        const shape = namedShapeOf(m);
        if (!shape || !rootModules.has(shape.ownModule)) continue;
        shapeConstraintIssues.push(...refConstraintIssuesOf(m, shape.scope));
        shapeSlotIssues.push(...validateRefSlotDeclarations(m));
      }
    }
    for (const { id, schema } of foldedShapesOf(manifests as ResourceManifest[])) {
      defs.announceNamedShape(id, schema);
    }

    // Reference-form validation — enforce `!ref` as the only reference shape.
    // Runs on the RAW manifests, BEFORE inline extraction and sentinel
    // resolution, while an author-written `{kind, name}` is still
    // distinguishable from the resolver's own substitution (after Phase 2/2.5
    // they are the same object).
    if (!options?.skipValidation) {
      // Each reference form judged once per key of its declaration, and a
      // definition's body once with the kind documents, outside the runs.
      reportOwnStage("referenceForms");
      diagnostics.push(
        ...validateReferenceForms(judging ? manifests.filter(isJudgedDeclaration) : manifests, defs, aliases, aliasesByModule, {
          resolvedIn: judging ? isJudgedDeclaration : undefined,
        }),
      );
      diagnostics.push(...expansion.diagnostics);
      // A named shape's own declaration is its keys' to judge.
      for (const issue of shapeConstraintIssues) {
        const found = refConstraintDiagnostic(issue, defs, options?.moduleDocuments ?? []);
        if (found) diagnostics.push(found);
      }
      for (const issue of shapeSlotIssues) diagnostics.push(refSlotIssueDiagnostic(issue));
      // The same split for `x-telo-type`. Its reader returns a slot with no
      // entry for a name it does not know, which is what an unrecognized brand
      // used to do SILENTLY — the slot simply lost its identity.
      for (const issue of valueTypeSlotIssues) diagnostics.push(valueTypeSlotDiagnostic(issue));
      for (const issue of projectionIssues) diagnostics.push(schemaProjectionDiagnostic(issue));
      if (judgesKinds) diagnostics.push(...this.kindRegistrationFindings(manifests, options, registration));
    }

    // The `callsCoReferrers` fan-out is closed-world at the assembly root: each
    // imported library's co-referrers, holders and the paths reaching them join
    // the set as that library's code. A judgement's set holds those it reaches.
    const standIns = judging ? [] : coReferrerStandIns(manifests, options?.moduleDocuments ?? [], { defs, aliases, aliasesByModule });
    if (standIns.length > 0) manifests = [...manifests, ...standIns];

    // A stamp an author wrote on a nested declaration is refused as written, in
    // every option of every choice — a library's at the import reaching it —
    // judged once with the expansion's refusals, outside every run.
    if (!options?.skipValidation) {
      diagnostics.push(
        ...nestedStampFindings(judgedOf(written), judging ? [] : (options?.moduleDocuments ?? []), rootModules, reach, { defs, aliases, aliasesByModule }),
      );
    }

    // Phases 2 and 2.5 and the scope members: the set every later pass reads.
    const { allManifests, collectedMembers, scopeMembers } = assembleAnalyzedSet(manifests, defs, aliases, aliasesByModule);
    // A scoped import is no analysed member, yet its `variables:` /
    // `secrets:` are judged as an `imports:` entry's are: its CEL in the
    // import's environment, its inputs against its library's.
    const scopedImportMembers = scopedImportsHeldBy(scopeMembers.all, allManifests as unknown as ResourceManifest[]);
    // A scoped import named like an import of its module, and a name two scope
    // arrays of one holder share: judged once over the union, outside the runs.
    if (!judging) {
      reportConditionedPass("scopedImportCollisions");
      const declared = allManifests as unknown as ResourceManifest[];
      const written = scopedImportIndex(
        declared.map((manifest) => ({ manifest, condition: TRUE, path: [] })),
        (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
        undefined,
      );
      pushIn("scopedImportKinds", ...scopedImportAliasCollisions(written, moduleImportAliases(declared), rootModules).map((found) => found.diagnostic));
      pushIn("scopedDuplicates", ...declared.flatMap((holder) => scopeArrayNameCollisions(holder, rootModules)));
    }

    // Every consumer of a template body holding an expansion construct, with
    // that body as the consumer expands it in this configuration.
    const viewShapes = viewShapeLookup(
      { defs, aliases, aliasesByModule, rootModules },
      () => namedShapesAmong(allManifests, defs, aliases, aliasesByModule),
      options,
    );
    const consumers = written.some(holdsTemplateConstructs)
      ? readTemplateConsumers({
          manifests: allManifests as unknown as ResourceManifest[],
          names: namesResolution(allManifests as unknown as ResourceManifest[]),
          registry: defs,
          shapes: viewShapes,
          aliases,
          aliasesByModule,
          rootModules,
          decidedValue: () => undefined,
          decidedRead: () => undefined,
        })
      : undefined;
    // What each consumer's expansion refuses: over every configuration it is
    // the `consumerExpansion` pass, read once outside the runs, which expand
    // a consumer here only for the forward views built over it.
    reportConditionedPass("consumerExpansion");
    if (consumers) pushIn("consumerExpansion", ...consumers.diagnostics);
    // A dependency's own declarations of another library's templated kind: the
    // entry's check does not read them as written, yet the kernel expands each at
    // its `init()` all the same. Their choices are decided through the import
    // binding by the configuration in force (a literal is a fact, a chain to the
    // entry's dimensions is decided per configuration), and everything the
    // expansion refuses is reported at the entry's `imports:` entry reaching the
    // dependency. A value chained to an open binding is the configuration
    // reading's one refusal at that binding; what follows from it is dropped.
    const libraryDocuments = options?.moduleDocuments ?? [];
    if (
      !judging &&
      !options?.skipValidation &&
      libraryDocuments.some((d) => d.manifests.some(holdsTemplateConstructs))
    ) {
      // A resource input names what its importer supplied: read when that is a
      // declaration of the analysed modules, which this configuration decides,
      // as is every name such a declaration holds.
      const analysed = (allManifests as unknown as ResourceManifest[]).filter((m) => {
        const module = (m.metadata as { module?: unknown } | undefined)?.module;
        return typeof module === "string" && rootModules.has(module) && !isForwardedDeclaration(m);
      });
      const analysedNames = namesResolution(analysed);
      const resourceInputs = resourceInputBinding<ResourceManifest>(
        allManifests as unknown as ResourceManifest[],
        {
          inModule: (name, module, importPath) =>
            rootModules.has(module) && importPath === undefined
              ? declarationOf(resolveReferenceOutcome(analysedNames, { name }, module, () => undefined))
              : undefined,
        },
        aliases,
        aliasesByModule,
      );
      // Each instance of a library, through its own import's binding, at the
      // entry's import reaching it.
      const instances = reachedInstances(manifests as ResourceManifest[], rootModules, entryImports(manifests as ResourceManifest[], rootModules));
      for (const documents of libraryDocuments) {
        if (rootModules.has(documents.module)) continue;
        for (const instance of instances) {
          if (instance.module !== documents.module) continue;
          // Loaded through the first of its entry imports this configuration holds.
          const anchor = instance.entries[0]!.anchor;
          const instanceManifests = documents.manifests.map((m) => ({
            ...m,
            metadata: { ...m.metadata, importPath: instance.path },
          }) as unknown as ResourceManifest);
          // The analysed modules' declarations are read past, never expanded here.
          const readable = [...instanceManifests, ...analysed];
          const dependencyConsumers = readTemplateConsumers({
            manifests: readable,
            names: namesResolution(readable),
            registry: defs,
            shapes: viewShapes,
            aliases,
            aliasesByModule,
            rootModules,
            consumerModules: new Set([documents.module]),
            decidedValue: () => undefined,
            decidedRead: () => undefined,
            resourceInputs,
          });
          for (const d of dependencyConsumers.diagnostics) {
            if (dependencyConsumers.open.has(d)) continue;
            pushIn("consumerExpansion", importAnchoredDiagnostic(String(d.code), documents.module, anchor, d.message, writtenPlaceOf(d)));
          }
        }
      }
    }

    // What a template body forwards with a bare `self.<path>` is, at boot, a
    // field of a resource of the entry's kind. Each such consumer gets a view of
    // that resource, analyzed beside everything else; its place map reports
    // what is found in it at the consumer's own path.
    const forwardViews = options?.skipValidation
      ? undefined
      : buildTemplateForwardViews(
          allManifests,
          namesResolution(allManifests),
          listRequests(allManifests as unknown as ResourceManifest[], { derivedShapes: defs.derivedShapeLookup }),
          defs,
          aliases,
          { aliasesByModule, rootModules },
          (consumer, runner, standing) => consumerBody(consumers?.expansionOf(consumer, runner, standing)),
          consumers?.bindingOf,
          viewShapes,
        );
    if (forwardViews) allManifests.push(...forwardViews.analyzed);
    // A consumer holds what its kind's body stands for. A body holding a value
    // nothing here decides stands for something not read.
    for (const view of forwardViews?.analyzed ?? []) {
      const root = forwardViews!.rootOf(view)!;
      readingFor(root, String(view.metadata?.name), () => recordRead(undefined, "body", view));
    }
    for (const { holder } of consumers?.refused ?? []) recordUnread(holder);
    // A forward view, and what was extracted from one, exists for this analysis
    // alone: it is spelled by its entry's canonical kind and holds the consumer's
    // metadata, so no alias of the consumer need name its kind.
    const analysisOnlyDocs: ReadonlySet<ResourceManifest> = new Set(forwardViews?.analyzed ?? []);
    // Which definition each declaration's own checks read: one reader for this
    // run and for a key's environment.
    const declaredScope: DeclaredDefinitionScope = {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      importersByModule,
      analysisOnly: (m) => analysisOnlyDocs.has(m),
    };
    // Every request a builder reading other declarations makes, answered from
    // this configuration's whole set.
    const declarationRequests = listRequests(allManifests as unknown as ResourceManifest[], {
      referrersOf: (m) => referrerSlotsOf(getCallGraph(), m),
      analysisOnly: (m) => analysisOnlyDocs.has(m),
      derivedShapes: defs.derivedShapeLookup,
      forwardEntryOf: (m) => {
        const entry = forwardViews?.entryOf(m);
        return entry && forwardEntry(entry, entry.root, entryHolderIn(forwardViews!, entry.upstream), TAKES_EVERY, () => forwardViews!.isCalled(m));
      },
      forwardedFrom: (m, path) => forwardViews?.forwardedFrom(m, path),
    });
    // What every module call names — this configuration's one function index,
    // every condition TRUE, read by the call typing, the call diagnostics, the
    // `resources` scope (a function publishes no reading), rule conditions and
    // the slots holding a function.
    const moduleFunctions = new ModuleFunctionIndex(plainCallables(declarationRequests), {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      moduleCallNames,
    }).plain();
    // Which module wrote each manifest, and the language it writes its texts in.
    const textLanguages = new TextLanguageScope(
      declarationRequests,
      rootModules,
      options?.moduleDocuments ?? [],
    );

    // ONE typed reference graph per analysis. Both graph consumers in this
    // pass (the dynamic-selector check and run-reachability) read the same
    // build — constructing it per consumer is strictly more work than the
    // walks it replaced, and performance is a core goal. Lazy, so a
    // skipValidation pass with no observed state builds nothing.
    let callGraphMemo: ReturnType<typeof buildCallGraph> | undefined;
    const getCallGraph = () =>
      (callGraphMemo ??= buildCallGraph(allManifests as unknown as ResourceManifest[], defs, {
        aliases,
        aliasesByModule,
        libraries: options?.moduleDocuments,
      }));
    // The same graph, each templated declaration joined to the entry its body
    // dispatches: what a zone walk follows into a body.
    let dispatchGraphMemo: ReturnType<typeof buildCallGraph> | undefined;
    const dispatchGraph = () => (dispatchGraphMemo ??= withTemplateDispatchEdges(getCallGraph(), forwardViews));
    // What every zone pass resolves a kind through.
    const writtenByBody = bodyWritingOf(getCallGraph, forwardViews);
    const zoneKinds = () => definitionResolver(defs, aliases, aliasesByModule, writtenByBody);

    // A `use` case map's selector written in CEL is a hard diagnostic — a call
    // graph known only at runtime is not statically analyzable, and no fallback
    // is conservative for every consumer. Scoped to the entry's own modules:
    // a published dependency's manifest is not the consumer's to fix.
    // Over every configuration both are passes over the conditioned call graph
    // (`dynamicSelectors`, `scopedCoReferrers`), read once.
    if (!options?.skipValidation) {
      // The run's graph is read as the declarations stand here, with the named
      // shapes the run registers in place, whichever reader asks first.
      getCallGraph();
      reportConditionedPass("dynamicSelectors");
      for (const issue of validateDynamicSelectors(
        allManifests as unknown as ResourceManifest[],
        defs,
        aliases,
        aliasesByModule,
        getCallGraph(),
      )) {
        const ownModule = (issue.manifest.metadata as { module?: string } | undefined)?.module;
        if (ownModule && !rootModules.has(ownModule)) continue;
        pushIn("dynamicSelectors", refSlotIssueDiagnostic(issue));
      }

      // A co-referrer declared in a scope exists only while the scope runs, so
      // no dispatch through a `callsCoReferrers` slot can reach it.
      const coReferrerKindOf = (m: ResourceManifest): string | undefined => coReferrerKindIn(defs, aliases, aliasesByModule, m);
      reportConditionedPass("scopedCoReferrers");
      pushIn("scopedCoReferrers", ...coReferrerScopedDiagnostics(getCallGraph(), defs, rootModules, reach, coReferrerKindOf));
      // A co-referrer no dispatch reaches is never called; a library's is judged
      // by whoever imports it, so only under an Application root. Over every
      // configuration, the `unreachedCoReferrers` pass.
      reportConditionedPass("unreachedCoReferrers");
      if (allManifests.some((m) => m.kind === "Telo.Application")) {
        pushIn("unreachedCoReferrers", ...unreachedCoReferrerDiagnostics(getCallGraph(), defs, rootModules, coReferrerKindOf));
      }

      // Zone requirements — a projection over the same graph: propagate along
      // `call` edges, discharge at providing slots under correlation, fire at
      // terminating edges and boot. Imported libraries' export contracts are
      // derived over their full documents (options.moduleDocuments — the
      // flattened view no longer holds their internal dispatch chains), cached
      // per library in the host-lifetime `zoneExportCache`.
      reportConditionedPass("zoneRequirements");
      pushIn("zoneRequirements", 
        ...runZoneAnalysis({
          manifests: allManifests as unknown as ResourceManifest[],
          graph: dispatchGraph(),
          shownAs: templateViewShownAs(forwardViews),
          writtenByBody,
          defs,
          aliases,
          aliasesByModule,
          rootModules,
          moduleDocuments: options?.moduleDocuments,
          cache: zoneExportCache,
          ...(judging ? { seeds: judging.zoneSeeds() } : {}),
        }),
      );

      // A region must not contain a resource that declares it cannot honour what
      // the region promises — the downward walk over every zone attribute, into
      // each templated declaration's body. The durable rules walk the regions
      // once each function's flags are derived, and the repeat check once every
      // expression is typed, below.
      reportConditionedPass("zoneViolations");
      pushIn("zoneViolations", 
        ...validateZoneViolations({
          graph: dispatchGraph(),
          resolveDef: zoneKinds(),
          schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
          reportModules: rootModules,
        }),
      );
    }

    // Phase 2.6: register each named `Telo.Type` resource's schema under its
    // canonical module-scoped id (`telo://<module>/<name>`), validate
    // `telo://Self|Alias/Type` schema refs resolve to one, then rewrite those
    // refs to the canonical id so AJV resolves them at compile time. Register
    // and validate BEFORE the rewrite, while the authored authority is intact.
    // The schema registered is the shape's with its `extends` parents folded —
    // what the kernel registers, so a nested `$ref` to it reads the inherited
    // members too.
    const foldedShapes = foldedShapesOf(allManifests as unknown as ResourceManifest[], true);
    const duplicateSchemaIds = registerNamedShapeSchemas(defs, foldedShapes);
    // A registry an earlier load was analysed through answers each shape as that
    // load wrote it, so nothing read through one that changed is this load's.
    let readsStale = recorder !== undefined && foldedShapes.some(({ id, schema }) => !sameSchema(defs.shapeTaken(id), schema));
    // Judged with the declaration's names.
    if (!options?.skipValidation) diagnostics.push(...duplicateSchemaIds);
    // Declared runtime requirements, FIRST among the validators and suppressing
    // the rest for any module this runtime cannot read. A module that adopted
    // newer syntax also produces the vocabulary errors that syntax causes here —
    // an unknown `use` token, an object where a zone annotation expects a
    // pointer, an `additionalProperties` violation against a kernel-owned
    // schema — every one of which is true and blames the module's author for a
    // version skew. Reporting them beside the gate would bury the one message
    // that names the actual cause and the actual fix.
    // Keyed runs judge none: the union's pass does.
    const judgesDocuments = !judging;
    if (judgesDocuments) reportDocumentStage("requires");
    const requiresDiagnostics = judgesDocuments
      ? validateRequires(requiresGateInput(allManifests as unknown as ResourceManifest[], options?.moduleDocuments), {
          hostVersions: options?.hostVersions,
          entryModules: rootModules,
        })
      : [];
    const unreadableFiles = filesOfUnreadableModules(
      allManifests as unknown as ResourceManifest[],
      requiresDiagnostics,
    );
    pushIn("moduleDocuments", ...requiresDiagnostics);

    if (!options?.skipValidation) {
      // Each reference to a named shape, judged where it is written: here, or
      // once per key. Before the references are made
      // canonical, while the authored authority is intact.
      for (const m of judging ? allManifests.filter(isJudgedDeclaration) : allManifests) {
        reportRelationStage("namedShapeReferences");
        for (const { diagnostic } of directRelationFindings("namedShapeReferences", m as ResourceManifest, {
          defs,
          aliases,
          aliasesByModule,
          rootModules,
          libraries,
          validator: shapeAwareValidator,
          requests: declarationRequests,
          declaredScope,
          moduleCallNames,
          functions: moduleFunctions,
          moduleLoaded: (module) => loadedModulesOf(allManifests as ResourceManifest[]).has(module),
          celFacts: emptyCelFactMaps(),
          narrowing: undefined,
          moduleDocuments: options?.moduleDocuments ?? [],
          applicationSources: options?.applicationSources ?? {},
          namesIn: bodyReachNames(() => allManifests as ResourceManifest[]),
          readerScopes: new WeakMap(),
          readings: new DeclarationReadings(),
        })) {
          diagnostics.push(diagnostic);
        }
      }
      // §14.1 / §10.3: redaction paths and `on_full: block` are statically
      // detectable, so they fail `telo check` rather than only at boot.
      // What each import and each sink declares is judged beside the document;
      // the module document's own `logging:` is the union's pass.
      reportOwnStage("importAndSinkLogging");
      diagnostics.push(...validateImportAndSinkLogging(allManifests, defs, aliases, aliasesByModule));
      if (!judging) {
        reportDocumentStage("logging");
        pushIn("moduleDocuments", ...validateModuleDocumentLogging(allManifests));
        reportDocumentStage("metricViews");
        pushIn("moduleDocuments", ...validateMetricViews(allManifests as ResourceManifest[]));
      }
      reportConditionedPass("sinkAttachment");
      reportConditionedPass("scopedSinks");
      pushIn("sinkAttachment", 
        ...validateSinkAttachment(
          allManifests as unknown as ResourceManifest[],
          getCallGraph(),
          defs,
          aliases,
          aliasesByModule,
          rootModules,
          (m) => analysisOnlyDocs.has(m),
        ),
      );
      // Module-artifact surface: bundled-controller selector qualifiers and the
      // published `layers:` index. Every case is decidable from the manifest and
      // would otherwise fail on a consumer's machine — or, for a mistyped platform
      // axis, silently offer one platform's binary to every host.
      if (!judging) {
        reportDocumentStage("controllerSelectors");
        pushIn("kindDocuments", ...validateControllerSelectorDocuments(allManifests));
        reportDocumentStage("moduleArtifact");
        pushIn("moduleDocuments", ...validateModuleDocumentArtifact(allManifests));
      }
      // The module doc's `native:` block: each rule decides whether a platform's
      // file can ever match a host, or whether two layers would write one path.
      if (!judging) {
        reportDocumentStage("nativeEntries");
        pushIn("moduleDocuments", ...validateNativeEntries(allManifests, rootModules));
      }
      // The module doc's `sources:` block: where each staged file comes from.
      if (!judging) {
        reportDocumentStage("sourceEntries");
        pushIn("moduleDocuments", ...validateSourceEntries(allManifests, rootModules));
      }
      // The descriptive `metadata:` surface. Nothing in the kernel branches on
      // these fields, which is precisely why they need a check: a mistyped one
      // has no runtime failure mode that would ever surface it.
      if (!judging) {
        reportDocumentStage("kindMetadata");
        pushIn("kindDocuments", ...validateKindDocumentMetadata(allManifests, defs, aliases, rootModules));
        reportDocumentStage("moduleMetadata");
        pushIn("moduleDocuments", ...validateModuleDocumentMetadata(allManifests, defs, aliases));
      }
      // Every author-written name. Telo has no lexer, so a name's shape is
      // unchecked where it is declared and its consequences land at whichever
      // CEL site reads it — for a hyphen, sometimes as silent arithmetic. Takes
      // the call graph for step names rather than re-walking the step arrays.
      // A name's verdict reads the name and its kind's level alone, so in a run
      // whose sites are keyed each declaration's names are judged once per key
      // of its schema sites, outside the run.
      reportIdentifierPass();
      diagnostics.push(
        ...validateIdentifierNames(
          allManifests as unknown as ResourceManifest[],
          defs,
          aliases,
          rootModules,
          getCallGraph(),
          { aliasesByModule, rootModules, libraries },
        ),
      );
      // A `rethrow:` outside every catch: branch has no caught failure to re-raise.
      reportConditionedPass("rethrowPlacement");
      pushIn("rethrowPlacement", 
        ...validateRethrowPlacement(defs, aliases, rootModules, getCallGraph(), {
          aliasesByModule,
          rootModules,
          libraries,
        }),
      );
      // A file embed resolves at resource creation, so one written on a doc that
      // is never instantiated is read by nothing and would ship silently.
      reportOwnStage("includePlacement");
      diagnostics.push(...validateIncludePlacement(allManifests));
      // A relative host path is read only where the host supplies it, so one a
      // kind or a library writes as its own default names nothing fixed.
      if (!judging) {
        const written = allManifests as unknown as ResourceManifest[];
        const defaultScope = { aliases, aliasesByModule, rootModules };
        const shapes = plainShapeReader(written);
        const shapesAt = (read: typeof PLAIN_READER) => inputShapeLookup(shapes, read, defaultScope);
        reportDocumentStage("kindHostPathDefaults");
        for (const found of kindHostPathDefaultFindings(written, shapes, defaultScope, shapesAt)) {
          pushIn("kindDocuments", ...found.render(PLAIN_READER));
        }
        reportDocumentStage("hostPathDefaults");
        pushIn("moduleDocuments", ...validateLibraryHostPathDefaults(written, defaultScope, shapesAt(PLAIN_READER)));
      }
      // The command-line bindings the kernel parses argv against: a conflict
      // between two of them, or a secret on the command line.
      if (!judging) {
        reportDocumentStage("applicationArguments");
        pushIn("moduleDocuments", ...validateApplicationArguments(allManifests as unknown as ResourceManifest[], rootModules));
        reportDocumentStage("inputDefaults");
        pushIn(
          "moduleDocuments",
          ...inputDefaultFindings(
            allManifests as unknown as ResourceManifest[],
            plainShapeReader(allManifests as unknown as ResourceManifest[]),
            PLAIN_READER,
            { aliases, aliasesByModule, rootModules },
          ),
        );
        // An input entry recursing in place: refused where it is declared, a
        // dependency's at the import reaching it.
        reportDocumentStage("inputCycles");
        pushIn("moduleDocuments", ...moduleInputCycleDiagnostics(allManifests as unknown as ResourceManifest[], rootModules, reach));
        reportDocumentStage("libraryInputCycles");
        pushIn(
          "moduleDocuments",
          ...moduleInputCycleDiagnostics(loadedLibraryModuleDocuments(options?.moduleDocuments), rootModules, reach, true),
        );
      }
    }
    if (!options?.skipValidation) {
      // A `${{` left in a plain string: unmigrated, or no readable hole.
      reportOwnStage("untaggedInterpolation");
      reportDocumentStage("libraryUntagged");
      diagnostics.push(
        ...validateUntaggedInterpolation(
          allManifests as unknown as ResourceManifest[],
          rootModules,
          judging ? undefined : options?.moduleDocuments,
        ),
      );
    }
    // Over the analysis's own clone: the documents as written are never
    // rewritten, and the registry holds its own canonical copies.
    resolveSchemaTypeRefs(allManifests, aliases, aliasesByModule, defs);

    // A declaration of a `Telo.Type` kind whose schema root synthesizes is a
    // named shape: the shape that root computes, registered under its canonical
    // id as the kernel registers it, once the shapes it reads are canonical.
    const derivedScope = { defs, aliases, aliasesByModule, rootModules, ...(libraries ? { libraries } : {}) };
    const derivedSynthesis = derivedShapeSynthesis(derivedScope, listRequests(allManifests));
    for (const m of allManifests as unknown as ResourceManifest[]) {
      if ((judging && !isJudgedDeclaration(m)) || !isDerivedShapeCandidate(m, derivedScope)) continue;
      const ownModule = (m.metadata as { module: string }).module;
      const typeName = m.metadata!.name as string;
      const schema = derivedShapeOf(m as unknown as Record<string, any>, derivedSynthesis);
      if (!schema) continue;
      readingFor(m, "", () => recordRead(undefined, "shape", schema));
      const registered = defs.registerDerivedShape(canonicalTypeSchemaId(ownModule, typeName), schema);
      readsStale ||= recorder !== undefined && !sameSchema(defs.shapeTaken(canonicalTypeSchemaId(ownModule, typeName)), schema);
      if (!registered && !options?.skipValidation) {
        diagnostics.push(duplicateSchemaIdDiagnostic(m, ownModule, typeName));
      }
    }
    if (!judging) {
      const covered = this.shapesRegistered.get(registry) ?? new WeakSet();
      this.shapesRegistered.set(registry, covered);
      for (const m of written) covered.add(m);
    }

    // A text slot at or beneath an accessor field, a malformed text, browser-export,
    // application-source, path-params or co-referrer annotation: the kernel
    // refuses the kind when it registers it, so a dependency's is reported at the
    // `imports:` entry reaching it. Judged once, each named shape it reaches read
    // through the named-shape reader: here for a plain analysis, by the union's
    // `kindDocuments` pass otherwise.
    if (!options?.skipValidation && !judging) {
      reportDocumentStage("kindAnnotations");
      for (const found of kindAnnotationFindings(allManifests as unknown as ResourceManifest[], {
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        reach,
        shapes: plainShapeReader(allManifests as unknown as ResourceManifest[]),
        moduleDocuments: options?.moduleDocuments ?? [],
        writtenOf: writtenDocumentOf(written as unknown as ResourceManifest[]),
      })) {
        if (found.held !== FALSE) pushIn("kindDocuments", ...found.render(PLAIN_READER));
      }
    }
    // A throw code outside its ceiling, an unbridged contract, and a contract or
    // signature that cannot stand in for an abstract ancestor's: the kernel
    // refuses the kind when it registers it. Judged once, each named shape a
    // comparison reaches read through the named-shape reader: here for a plain
    // analysis, by the union's `kindDocuments` pass otherwise.
    if (!options?.skipValidation && !judging) {
      reportDocumentStage("kindContracts");
      // The kind documents as written, which a finding quotes; the shapes as
      // this configuration's analysis reads them.
      for (const found of kindContractFindings(written as unknown as ResourceManifest[], {
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        shapes: plainShapeReader(allManifests as unknown as ResourceManifest[]),
      })) {
        if (found.held !== FALSE) pushIn("kindDocuments", ...found.render(PLAIN_READER));
      }
    }

    // Trusted-input fast path: when the caller has already attested that
    // this exact manifest set passes analysis (e.g. via the kernel's
    // hash-stamped `.validated.json` cache), skip the validation walk.
    // Registration of identities / aliases / definitions and inline-resource
    // normalisation have already run above; that's all downstream
    // consumers (prepare, init loop) require.
    if (options?.skipValidation) {
      return {
        diagnostics: new Placement({ scopeMembers, refusals: unreadableModuleRefusals(unreadableFiles) }).place(diagnostics),
        refusals: [],
      };
    }

    // `x-telo-sensitive` and `x-telo-span-attribute` are read by ONE consumer —
    // the kernel, off a bound contract, following `$ref` — so both run the
    // kernel's own walk over every declared contract, once named shapes resolve.
    // A mark no contract reaches is inert; for a security control above all,
    // inert-and-silent is the failure worth reporting.
    const resolveMarkDef: DefResolver = importerDefResolver(defs, aliases);
    const kindRoleOf = (m: ResourceManifest): string | undefined =>
      typeof m.kind === "string"
        ? kindRole(
            definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule),
            resolveMarkDef,
          )
        : undefined;
    reportConditionedPass("markReach");
    for (const issue of [
      ...validateSensitiveSlots(judgedOf(allManifests as ResourceManifest[]), rootModules, kindRoleOf),
      ...validateSpanAttributes(judgedOf(allManifests as ResourceManifest[]), rootModules, kindRoleOf),
    ]) {
      pushIn("markReach", {
        severity: DiagnosticSeverity.Error,
        code: issue.code,
        source: SOURCE,
        message: issue.message,
        data: {
          resource: {
            kind: issue.manifest.kind,
            name: issue.manifest.metadata?.name as string,
          },
          filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
          path: issue.path,
        },
      });
    }

    // Fail loud on definition schemas AJV cannot compile, each reference to a
    // named shape judged as a pair: once for the kind documents.
    // A judged declaration's schemas are its kind's, but for a named shape's own.
    if ((!judging || judgedOf(allManifests as ResourceManifest[]).some((m) => namedShapeOf(m)))) {
      reportDocumentStage("schemaCompile");
      for (const found of schemaCompileFindings(
        allManifests as ResourceManifest[],
        plainShapeReader(allManifests as ResourceManifest[]),
        { defs, aliases, aliasesByModule, rootModules },
        options?.moduleDocuments ?? [],
      )) {
        if (found.held !== FALSE) pushIn("kindDocuments", ...found.render(PLAIN_READER));
      }
      // A schema recursing in place: refused at its declaration, and validated
      // against by nothing.
      reportDocumentStage("schemaInPlaceCycle");
      for (const found of schemaInPlaceCycleFindings(allManifests as ResourceManifest[], {
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        reach,
        shapes: plainShapeReader(allManifests as ResourceManifest[]),
        moduleDocuments: options?.moduleDocuments ?? [],
      })) {
        if (found.held !== FALSE) pushIn("kindDocuments", ...found.render(PLAIN_READER));
      }
    }

    // A library's own `variables` / `secrets` / `exports` blocks: judged once per
    // module document.
    if (!judging) {
      reportDocumentStage("libraryBlocks");
      pushIn("moduleDocuments", ...libraryBlockDiagnostics(allManifests as unknown as ResourceManifest[]));
      pushIn("moduleDocuments", ...applicationReexportDiagnostics(allManifests as unknown as ResourceManifest[]));
    }

    // What each resource reports while running (`status:`), and which resources
    // some slot can actually start. Both feed the observed-state checks below.
    // A RESOURCE's kind is written in the module that declares it and is never
    // canonicalized (unlike a definition's `extends`, normalized at registration
    // above), so an exported instance's `kind: Self.X` only resolves in its own
    // library's scope.
    const moduleScopes = { aliasesByModule, rootModules, libraries };

    const observed = [...observedDeclarations(declarationRequests, defs, aliases, moduleScopes, options?.applicationSources)];
    const observedState = new Map(observed.map((d) => [d.key, d.resource]));
    const observedIds = new Map(observed.map((d) => [d.key, d.id]));
    const observedNames = observedStateNames(observed);
    // The one `resources` record every `resources.<name>` reader reads: a
    // scope's members only where that scope's run evaluates the field.
    const scopedResources = scopedResourcesOf(observed, (m) =>
      celScopeHolderOf(m, defs, aliases, aliasesByModule),
    );
    // What a template body's own entries add to `resources` inside the body.
    const bodyResources = bodyResourcesFor(defs, aliases, moduleScopes);
    const scopedMemberNames = new Set(scopeMembers.all.map((member) => member.address.member));
    /** How the kind of a resource declared inline below `host` evaluates the
     *  field `path` crosses into — `undefined` when the path crosses none. */
    // What a path inside a template body's entry is to the entry's kind, by its
    // own sites, resolved in the defining module.
    const bodyEntrySites = new Map<ResourceManifest, Array<{ prefix: string; sites: CelEvalSites; handsOn: boolean }>>();
    const bodyReadingAt = (
      host: ResourceManifest,
      path: string,
    ): { sites: CelEvalSites; handsOn: boolean; localPath: string } | undefined => {
      if (host.kind !== "Telo.Definition") return undefined;
      let bodies = bodyEntrySites.get(host);
      if (!bodies) {
        bodies = templateBodies(host, defs, aliases, moduleScopes).map((body) => ({
          prefix: body.prefix,
          sites: kindCelEvalSites(body.definition, defs, defs.shapeLookup),
          handsOn: !deliversToController(body.definition, moduleScopedDefResolver<ResourceDefinition>(defs, aliases, moduleScopes)),
        }));
        bodyEntrySites.set(host, bodies);
      }
      const body = bodies.find((b) => path.startsWith(`${b.prefix}.`));
      return body && { sites: body.sites, handsOn: body.handsOn, localPath: path.slice(body.prefix.length + 1) };
    };
    const bodyHandsOn = (host: ResourceManifest, path: string) => bodyReadingAt(host, path)?.handsOn === true;
    /** The mode the NESTED kind evaluates a body entry's field in. */
    const bodyEvalModeAt = (host: ResourceManifest, path: string) => {
      const body = bodyReadingAt(host, path);
      return body ? celEvalModeAt(body.sites, body.localPath) : undefined;
    };
    /** The scope a name written at `path` on a declaration is read in. */
    const holderScopes = new Map<ResourceManifest, readonly DeclaredScope[]>();
    const scopeOfPath = (holder: ResourceManifest, path: string): ScopeSite | undefined => {
      const address = addressOf(holder);
      if (!address) return undefined;
      let scopes = holderScopes.get(holder);
      if (!scopes) {
        scopes = declaredScopes(defs.referenceSites(holder, aliases, aliasesByModule));
        holderScopes.set(holder, scopes);
      }
      return scopeSiteAtPath(address, scopes, path);
    };
    /**
     * What `CEL_UNKNOWN_FIELD` adds for a `resources.<name>` the record lacks at
     * `path` on `m` (an extraction as extracted, before its diagnostics unfold):
     * where a `!ref` written there would reach a scope member, where that member
     * is declared and where `resources` holds it; otherwise, where `m` is an
     * inline declaration created outside a scope declaring the name, why it is
     * out of reach.
     */
    const scopeMemberClause = (m: ResourceManifest, path: string, message: string): string => {
      const name = /^'resources\.([A-Za-z_][A-Za-z0-9_]*)' is not defined/.exec(message)?.[1];
      if (name === undefined) return "";
      const located = (isForwardedDeclaration(m) ? observedNames.forwarded : observedNames.local).locate(
        name,
        m.metadata?.module as string | undefined,
        scopeOfPath(m, path),
      );
      const scope = located?.address.scope ? located.declaration.resource.scope : undefined;
      if (scope) {
        return (
          ` — '${name}' is declared in the '${scope.field}' scope of ${printWrittenKind(scope.kind, kindScopeOf(m))}/${scope.name ?? "(unnamed)"}; ` +
          "a scope member is in `resources` only where that scope's run evaluates the field " +
          "(its regions, outside compile-eval fields)."
        );
      }
      const outside = outOfReachNames(m).get(name);
      return outside ? ` — ${outOfReachSentence(name, outside, m)}` : "";
    };
    const reportsObservedState = [...observedState.values()].some((r) => r.status || r.reading);
    // What the run starts, by declaration, and the start walk's
    // `TARGET_DUPLICATE` — over every configuration, the `observedStateNeverRun`
    // and `targetDuplicates` passes'. "Nothing starts this" is
    // DECLARATION-derived, and a library does not declare its injected inputs —
    // whether the application starts the instance it hands down is answerable
    // only where that instance is declared. Inside the library the question has
    // no answer, so an injected declaration is treated as started rather than
    // reported on a `targets:` list the author cannot write. The check still
    // runs at the injection site, against the real declaration.
    reportConditionedPass("observedStateNeverRun");
    let startedMemo: StartedDeclarations | undefined;
    const startedRead = (): StartedDeclarations =>
      (startedMemo ??= startedDeclarations({
        manifests: allManifests as unknown as ResourceManifest[],
        graph: withBodyDispatchEdges(getCallGraph(), forwardViews),
        analysisOnly: analysisOnlyDocs,
        moduleDocuments: options?.moduleDocuments,
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        declarationOf: (alias, name) => observedIds.get(`${alias}.${name}`),
      }));
    reportConditionedPass("targetDuplicates");
    pushIn("targetDuplicates", ...startedRead().duplicates);

    // Each function's determinism and host-backedness, derived over everything
    // it reaches — read by the durable rules, the compile-eval warning, rule
    // conditions and the slots holding a function.
    const callableFlags = moduleFunctions.flags;
    // Durable regions — the call graph walked DOWNWARD. Every rule here keys off
    // a zone attribute rather than off any kind, so a backend that ships its own
    // workflow kind is covered without the analyzer knowing it exists: going
    // native costs a module, not a change here.
    reportConditionedPass("durableRegions");
    pushIn("durableRegions", 
      ...validateDurableRegions({
        graph: getCallGraph(),
        resolveDef: zoneKinds(),
        schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
        reportModules: rootModules,
        moduleCallNames,
        moduleCallFlags: (caller, qualified) => callableFlags.ofCall(caller, qualified),
      }),
    );

    // Build typed kernel globals schema so x-telo-context chain validation
    // recognises variables, secrets, resources, env automatically
    const kernelGlobals = buildKernelGlobalsIndex(
      declarationRequests,
      observedState,
      moduleFunctions,
      analysisOnlyDocs,
      scopedResources,
      undefined,
      bodyResources,
      undefined,
      needReadingsOf(defs, aliases, moduleScopes),
    );
    // What an import hands a library's host-path input, read against the
    // importer's own declarations — the library resolves nothing it is given.
    reportConditionedPass("importHostPaths");
    pushIn(
      "importHostPaths",
      ...validateImportHostPaths(
        judgedOf([...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers]),
        rootModules,
        kernelGlobals,
      ),
    );
    // A bind endpoint's written address, held to the exposure of the port it binds,
    // and each root port no listen endpoint reaches — over every configuration,
    // the union's `portBinds` / `portListeners` passes.
    const bindReader = bindReaderOf(registry, rootModules);
    reportConditionedPass("portBinds");
    pushIn(
      "portBinds",
      ...validatePortBinds(
        [...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers],
        rootModules,
        bindReader,
        (m) => analysisOnlyDocs.has(m),
      ),
    );
    if (!options?.skipValidation) {
      reportConditionedPass("portListeners");
      pushIn(
        "portListeners",
        ...validatePortListeners(
          [...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers],
          rootModules,
          bindReader,
          (m) => analysisOnlyDocs.has(m),
        ),
      );
    }
    // Every literal an import supplies, held to the entry the library declares.
    reportOwnStage("importInputs");
    diagnostics.push(
      ...validateImportInputs(
        judgedOf([...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers]),
        rootModules,
        options?.moduleDocuments ?? [],
        defs,
        aliasesByModule,
      ),
    );

    // Fallback context for CEL in a slot with no `x-telo-context` annotation:
    // everything stays open except the typed `.status` nodes, so unknown-field
    // checking reaches observed state everywhere without newly rejecting any
    // read that passes today.
    const observedStateContext: Record<string, any> | null =
      reportsObservedState
        ? {
            type: "object",
            additionalProperties: true,
            properties: {
              resources: buildObservedStateResourcesSchema(observedState, true),
            },
          }
        : null;

    // The module doc (Application/Library) carries the Application-only `ports`
    // namespace; threaded into per-resource CEL typing so `!cel "ports.X"`
    // resolves its nominal brand cross-doc. A flattened set holds exactly one —
    // the entry's; see `buildKernelGlobalsSchema`.
    const moduleManifest =
      allManifests.find((mm) => mm.kind === "Telo.Application") ??
      allManifests.find((mm) => mm.kind === "Telo.Library");

    // What every CEL expression in this set is typed against. The rule lives in
    // `cel-scope.ts` so the IDE asks the same question the pass does — a
    // completion list is a claim that the name it offers will pass this check,
    // and two implementations of it could not be held in agreement.
    // Each imported library's full document set: a library's exported entry
    // point is forwarded into the flat set while the siblings it invokes are not,
    // so without them a throw union stops at the boundary.
    const libraryManifests = new Map<string, ResourceManifest[]>();
    for (const doc of options?.moduleDocuments ?? []) {
      libraryManifests.set(doc.module, doc.manifests);
    }
    // The catch ladder, built on first use: the CEL scope rule reads it to type
    // a catch entry's `data`-marked members from the codes the entry matches,
    // and the coverage pass derives its verdicts from the same one.
    let catchLadderMemo: CatchLadder | undefined;
    const catchLadder = (): CatchLadder =>
      (catchLadderMemo ??= new CatchLadder(
        declarationRequests,
        defs,
        aliases,
        this.celEnv,
        aliasesByModule,
        rootModules,
        libraryManifests,
      ));
    const celScope = new CelScopeResolver({
      celEnv: this.celEnv,
      defs,
      aliases,
      scopes: { aliasesByModule, rootModules, libraries },
      declarations: declarationRequests,
      shapes: defs.shapeLookup,
      kernelGlobals,
      moduleManifest,
      observedStateContext,
      moduleCallNames,
      moduleFunctions,
      callableFlags,
      definitionOf: (m) =>
        definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule) as ResourceDefinition | undefined,
      caughtDataAt: (m, path) => catchLadder().caughtDataAt(m, path),
    });
    // Every CEL site is judged over this world: what the configuration's whole
    // set contributes, built above, and the requests the scope rule answers.
    const celJudge = new CelJudge({
      celScope,
      defs,
      aliases,
      rootModules,
      shapes: defs.shapeLookup,
      kernelGlobals,
      moduleCallNames,
      moduleFunctions,
      observedState,
      observedNames,
      scopedResources,
      bodyResources,
      scopedMemberNames,
      reportsObservedState,
      observedIds,
      started: startedRead,
      ...(forwardViews ? { forwardViews } : {}),
      textLanguages,
      bodyEvalModeAt,
      bodyHandsOn,
      scopeMemberClause,
      validationSchemaFor: (definition) => validationSchemaFor(definition),
    });
    // What each expression was typed as, read by the checks joining a value to
    // its slot.
    const {
      typeByPath: celTypeByPath,
      checkedTypeByPath: celCheckedTypeByPath,
      sourceByPath: celSourceByPath,
      literalByPath: celLiteralByPath,
      sourceSchemaByPath: celSourceSchemaByPath,
      variantFacts: celVariantFacts,
    } = celJudge;

    /** The schema a resource of this kind is validated against: one object per
     *  registered effective schema, so the registry's compiled validator for it
     *  answers every run until a registration replaces the kind. */
    const validationSchemaFor = (def: ResourceDefinition): Record<string, any> =>
      validationSchemaOfDefinition(def, { defs, aliases });

    // One scope for the whole run: it closes over the manifest list and the
    // registry, neither of which changes per resource, and it is asked once per
    // schema-valued slot that carries a projection.
    const projectionDefs = moduleScopedDefResolver<Record<string, any>>(defs, aliases, {
      aliasesByModule,
      rootModules,
    });
    const resourceProjectionScope = projectionScopeOf(
      listRequests(allManifests, { derivedShapes: defs.derivedShapeLookup }),
      (kind, declaration) => projectionDefs(kind, declaration),
      judgeWithoutShapes,
      projectionModules(defs, aliases, { aliasesByModule, rootModules, libraries }),
    );
    // The host a contract's location is read through, so a configuration slot
    // and a contract node resolve a named type field the same way: in the
    // module that declared its holder.
    const valueSchemaHost = valueSchemaHostOf(
      analyzerContractScope(
        defs,
        aliases,
        { aliasesByModule, rootModules, libraries },
        listRequests(allManifests, { derivedShapes: defs.derivedShapeLookup }),
        judgeWithoutShapes,
      ),
    );

    // The child applications the loader followed, by declaring file and source.
    const applicationSources = options?.applicationSources ?? {};

    // A kind spelled through a scoped `Telo.Import`, which names no module.
    let scopedImports: ScopedImportIndex | undefined;
    const scopedImportNamed = (m: ResourceManifest): ScopedImportReading | undefined => {
      const dot = m.kind.indexOf(".");
      if (dot <= 0) return undefined;
      scopedImports ??= scopedImportIndex(
        (allManifests as ResourceManifest[]).map((manifest) => ({ manifest, condition: TRUE, path: [] })),
        (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
        undefined,
      );
      const entry = scopedImports.get((m.metadata as { module?: string } | undefined)?.module ?? "")?.get(m.kind.slice(0, dot))?.[0];
      return entry && { place: entry.place };
    };
    const ownCheckWorld: OwnCheckWorld = {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      libraries,
      moduleCallNames,
      celFacts: celJudge,
      moduleDocuments: options?.moduleDocuments ?? [],
      applicationSources,
      declaredScope,
      validationSchemaFor,
      projectionScope: resourceProjectionScope,
      narrowing: undefined,
      validator: shapeAwareValidator,
      valueSchemaHost,
      types: declarationRequests,
      identifierNames: (m) => {
        const graph = getCallGraph();
        const steps = [...graph.nodes.values()].filter(
          (node) => node.type === "step" && (graph.nodes.get(node.owner) as ResourceGraphNode | undefined)?.manifest === m,
        ) as StepGraphNode[];
        return declarationNameFindings(m, defs, aliases, rootModules, steps, { aliasesByModule, rootModules, libraries }).map(
          asOwnFinding,
        );
      },
      scopedImportNamed,
      moduleFiles: (module) => filesOfModule(manifests, module),
      libraryModules: new Set((options?.moduleDocuments ?? []).map((library) => library.module)),
      rawOf: () => undefined,
      groupOf: () => undefined,
    };
    /** A declaration's own checks of `group`: judged here, or — in a run whose
     *  sites are keyed — once per key outside it. */
    const ownGroupFindings = (group: OwnGroup, m: ResourceManifest, judge: () => OwnFinding[]): void => {
      if (judging && !isJudgedDeclaration(m)) return;
      for (const { diagnostic } of judge()) diagnostics.push(diagnostic);
    };
    let runLoadedModules: Set<string> | undefined;
    let runReachNames: ((module: string | undefined) => readonly string[]) | undefined;
    /** What each dependency definition's body relation rules find, never reported. */
    const dependencyRelationFindings: AnalysisDiagnostic[] = [];
    let runReached: ReachedDefinitions | undefined;
    const reachedInRun = () =>
      (runReached ??= reachedDefinitions(
        allManifests as ResourceManifest[],
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        loadedLibraryDeclarations(rootModules, options?.moduleDocuments),
      ));
    /** A relational group judged per instance: each instance of `m` judged
     *  here, or — in a run whose sites are keyed — by its site's key, once,
     *  outside the run. */
    const relationGroupFindings = (group: RelationalGroup, m: ResourceManifest): void => {
      if (judging && !isJudgedDeclaration(m)) {
        // Another declaration's rules find, of a judgement, only what they
        // find because the judged declaration joins their sets.
        if (group !== "resourceRules" && group !== "referrerRules") return;
        const without = new Set(
          withJudgedWithheld(() => directRelationFindings(group, m, relationEnvironment())).map(({ diagnostic }) =>
            relationFindingIdentity(diagnostic),
          ),
        );
        for (const { diagnostic } of directRelationFindings(group, m, relationEnvironment())) {
          if (!without.has(relationFindingIdentity(diagnostic))) diagnostics.push(judgedRelationFinding(diagnostic));
        }
        return;
      }
      if (isRelationStage(group)) reportRelationStage(group);
      for (const { diagnostic } of directRelationFindings(group, m, relationEnvironment())) {
        if (!definitionCoverOnly(diagnostic)) diagnostics.push(diagnostic);
        // A dependency's template definition the run reads feeds the cover.
        else if (reachedInRun().has(m)) dependencyRelationFindings.push(diagnostic);
      }
      return;
    };
    const readerScopes: DirectRelationEnvironment["readerScopes"] = new WeakMap();
    const readings = new DeclarationReadings();
    const relationEnvironment = (): DirectRelationEnvironment => ({
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      libraries,
      validator: shapeAwareValidator,
      requests: declarationRequests,
      declaredScope,
      moduleCallNames,
      functions: moduleFunctions,
      moduleLoaded: (module) => (runLoadedModules ??= loadedModulesOf(allManifests as ResourceManifest[])).has(module),
      celFacts: celJudge,
      narrowing: undefined,
      moduleDocuments: options?.moduleDocuments ?? [],
      applicationSources,
      namesIn: (runReachNames ??= bodyReachNames(() => allManifests as ResourceManifest[])),
      readerScopes,
      readings,
    });

    // A rule condition may call a function only where the analyzer can run it:
    // judged per condition, once per key.
    for (const declarer of ownRuleDeclarers) relationGroupFindings("ruleCalls", declarer);

    // Where a finding is reported: a forward view's moved to its consumer while
    // it still names the declaration it is about, a scope member's into its
    // holder, an inline extraction's back to the chain root so position-index
    // lookups land on the parent doc, a choice's to the place it was written.
    const topLevel = (allManifests as unknown as ResourceManifest[]).filter(
      (m) => !isScopeMemberDeclaration(m),
    );
    const placement = new Placement({
      ...(forwardViews ? { views: forwardViews } : {}),
      scopeMembers,
      origins: syntheticOrigins(topLevel),
      forms: formPlaces(topLevel),
      refusals: unreadableModuleRefusals(unreadableFiles),
    });
    const placed = (found: AnalysisDiagnostic[]): AnalysisDiagnostic[] => placement.place(found);

    const plainReferrerFailures = new Map<
      string,
      { m: ResourceManifest; declarer: ResourceDefinition; ruleDeclarer: string | undefined; rule: ReferrerRule; reason: string }
    >();
    // The rules a judgement of evaluated values judges, and nothing else.
    const onlyRules = judging ? onlyRulesJudged() : undefined;
    /** The other declarations whose rules' sets the judged one joins. */
    const judgePeers = (): void => {
      for (const m of allManifests) {
        if (isJudgedDeclaration(m) || !this.judgedPeer?.(m) || declaredDefinitionOf(m, declaredScope).status !== "ok") continue;
        relationGroupFindings("resourceRules", m);
        relationGroupFindings("referrerRules", m);
      }
    };
    // Validate each non-definition, non-system resource; its rules are this
    // configuration's.
    for (const m of judgedOf(allManifests)) {
      const filePath = (m.metadata as { source?: string } | undefined)?.source;
      const declared = declaredDefinitionOf(m, declaredScope);
      if (onlyRules) {
        if (declared.status === "ok") {
          relationGroupFindings("resourceRules", m);
          relationGroupFindings("referrerRules", m);
        }
        continue;
      }
      const ownSchemaFindings = () =>
        ownGroupFindings("schema", m, () => ownSchemaChecks(ownCheckWorld, m, declared));
      // A choice nothing decides, a forwarded export and an injected input
      // declare nothing of their own to judge here.
      if (declared.status === "skip") continue;
      // What the kind says of the declaration: judged here, or — in a run whose
      // sites are keyed — once per key outside it.
      diagnostics.push(...declarationKindFindings(ownCheckWorld, m, declared));
      if (declared.status === "missing") continue;
      // An abstract carries no template body, so the per-resource walk has nothing
      // to check in it beyond its shape. Definitions are walked whole: their
      // template bodies contain CEL that must be checked against `self` /
      // `inputs` / `result`.
      if (declared.status === "abstract-document") {
        ownSchemaFindings();
        continue;
      }
      if (declared.status !== "ok") continue;
      const resource = { kind: m.kind, name: m.metadata?.name as string };
      const { definition, ownModule, entryScoped, scopeResolver } = declared;

      // Validate resource config against the definition's AUTHOR-FACING schema —
      // inheritance-resolved, with `kind` / `metadata` injected. See
      // `validationSchemaFor`, which is where both derivations and the reason
      // they are memoized per definition live.
      const schema = validationSchemaFor(definition);
      ownSchemaFindings();

      // Resource rules — relationships between this resource's own fields that
      // JSON Schema cannot state, declared by the kind as CEL over `self` and
      // `this`. A merge-form `extends` child is judged by its ancestors' rules
      // and its own (`declaredResourceRules`), each as its declarer's.
      relationGroupFindings("resourceRules", m);

      // Referrer rules — what must be true of whoever REFERENCES a resource,
      // declared by the kind that has the requirement rather than by the kind
      // that must satisfy it — judged at each place this resource references
      // another declaration.
      relationGroupFindings("referrerRules", m);
      // A resource of a kind declaring referrer rules: each rule of the
      // entry's own modules is unexercised unless a referrer meets it, and a
      // condition that does not compile is reported here.
      const referrerRuleGroups = declaredReferrerRules(
        definition,
        importerDefResolver(defs, aliases),
      );
      for (const { declarer, rules: referrerRules } of referrerRuleGroups) {
        const ruleDeclarer = (declarer.metadata as { module?: string } | undefined)?.module;
        const moduleNames = moduleCallNamesOf(moduleCallNames, declarer as unknown as ResourceManifest);
        for (const rule of referrerRules) {
          const key = `${ruleDeclarer}.${declarer.metadata?.name}#${rule.code}`;
          const tracked = referrerRuleTally.get(key);
          if (tracked) referrerRuleSubjects.set(key, tracked);
          // A condition that does not compile is judged once per rule and shown
          // at the first declaration of its kind in written order, outside
          // every run of a union (`ruleAbsence`).
          if (judging) continue;
          const compiled = compileRuleCondition(rule.condition, moduleNames);
          if (!("reason" in compiled)) continue;
          const failureKey = `${ruleDeclarer ?? ""}.${declarer.metadata?.name ?? ""}\u0000${rule.code}`;
          const known = plainReferrerFailures.get(failureKey);
          if (
            !known ||
            this.order.compareDeclarations(m, known.m) < 0 ||
            (this.order.compareDeclarations(m, known.m) === 0 && compareCodePoints(String(m.kind), String(known.m.kind)) < 0)
          ) {
            plainReferrerFailures.set(failureKey, { m, declarer, ruleDeclarer, rule, reason: compiled.reason });
          }
        }
      }

      // Every inline declaration extraction left in place inside this
      // resource's step bodies: its kind, whether it can be instantiated, and
      // its config schema.
      relationGroupFindings("nested", m);
    }
    if (onlyRules) {
      judgePeers();
      return { diagnostics: placed(diagnostics), refusals: [], ruleReports };
    }
    for (const { m, declarer, ruleDeclarer, rule, reason } of plainReferrerFailures.values()) {
      for (const report of reportReferrerRules(
        m as unknown as ResourceManifest,
        declarer as unknown as ResourceManifest,
        [{ kind: "failed", rule, reason }],
        !ruleDeclarer || rootModules.has(ruleDeclarer),
      )) {
        pushIn("ruleAbsence", ruleFailureDiagnostic(report, ruleDeclarer, referrerRuleDiagnostic(report)));
      }
    }

    // A rule whose collection was empty on every resource of its kind is a rule
    // nothing proved. `check()` types `self` only shallowly (cel-js takes a flat
    // field map, so `columns` is `map`), which means a typo below the first level
    // survives declaration validation and is caught only by evaluation — so a
    // rule that never evaluated has been verified by nothing at all. Reported
    // only when the kind HAS resources here: a kind nobody instantiated in this
    // workspace says nothing about the rule.
    // Every rule verdict is decided in the order it is written, by the
    // finishing step.
    reportConditionedPass("ruleAbsence");
    for (const [key, tracked] of referrerRuleSubjects) ruleReports.seen(key, tracked.order, tracked.report);

    // Template-body structural validations: a template's entry points against
    // the contracts of their dispatch target and of the definition itself,
    // each body entry against its own kind, each splice against the mapping
    // it emits into, and each forward against the entry field receiving it.
    for (const m of allManifests) {
      if (m.kind !== "Telo.Definition") continue;
      relationGroupFindings("templateTargets", m);
      relationGroupFindings("templateSplices", m);
      relationGroupFindings("templateEntries", m);
      relationGroupFindings("templateForwards", m);
      // Each body entry as a subject of the reference checks, which the
      // reference pass skips in a kind document, and — for a definition the
      // resource walk does not read — of the rules among entries.
      relationGroupFindings("references", m);
      if (declaredDefinitionOf(m, declaredScope).status !== "ok") {
        relationGroupFindings("resourceRules", m);
        relationGroupFindings("referrerRules", m);
      }
    }

    // A consumer's slot typed from a referenced declaration
    // (`x-telo-schema-projection-from`) that does not resolve.
    for (const m of allManifests) {
      const kind = (m as Record<string, any>).kind;
      if (typeof kind !== "string" || isModuleKind(kind) || isKindDocumentOrImport(m) || !isEntryDeclaration(m, rootModules)) continue;
      relationGroupFindings("contracts", m);
    }
    // Recorded for every declaration, whoever calls it: a contract nobody asked
    // for in one load says nothing of whether it changed.
    if (isRecordingReads()) {
      const contracts = analyzerContractScope(defs, aliases, { aliasesByModule, rootModules, libraries }, declarationRequests, judgeWithoutShapes);
      for (const m of allManifests as ResourceManifest[]) {
        // Whatever names a shape is made of it: a resource, a kind with all that
        // runs through it, a module document with the inputs it declares.
        const shapes = shapesNamedIn(m);
        if (shapes.length > 0) readingFor(m, "", () => recordRead(undefined, "shapes", shapes));
        if (typeof m.kind !== "string" || isModuleKind(m.kind) || isKindDocumentOrImport(m)) continue;
        const definition = contracts.resolveIn(m.kind, (m.metadata as { module?: string } | undefined)?.module);
        for (const direction of CONTRACT_DIRECTIONS) {
          const contract = resolveContract(direction, m, definition, contracts);
          readingFor(m, "", () => recordRead(undefined, direction, contract?.schema));
        }
      }
    }

    // Validate CEL syntax and context variable access in all manifests. The
    // walker discovers every compiled CEL node by scanning the value tree and
    // hands back the `x-telo-context` schema matched at the enclosing path; the
    // per-path resolution (step context, kernel-globals merge, x-telo-context-*
    // annotation resolution) stays here because it depends on analyzer-internal
    // state (definitions, aliases, the typed CEL env).
    // Per-resource state computed at enter and read by that resource's CEL
    // sites. The manifest / resource / filePath come straight off each CelSite's
    // `source` (no need to capture them); the derived step / invocation / error
    // context is the scope resolver's, read back from it where a CHECK needs the
    // same schema an expression is typed against.
    const celWalk: ManifestVisitor = {
        onResourceEnter: (e) => {
          const m = e.source;
          readingFor(m, "", () => celJudge.enterResource(m, e.definition as unknown as ResourceDefinition | undefined));
          // Its calls through its own fields: unbound module calls, reference
          // outputs and a slot's arguments.
          relationGroupFindings("unboundCalls", m);
          relationGroupFindings("referenceOutputs", m);
          relationGroupFindings("slotHolderMembers", m);
          relationGroupFindings("slotInputs", m);
          // Its step body's calls and its bindings.
          relationGroupFindings("stepInputs", m);
          relationGroupFindings("bindings", m);
          // What it holds at its kind's slots: accessors, browser exports and
          // computed reference slots.
          relationGroupFindings("accessors", m);
          relationGroupFindings("browserExports", m);
          relationGroupFindings("computedRefSlots", m);
        },
        onCel: (e) => readingFor(e.source, e.path, () => {
          diagnostics.push(...eachFoundAt(e.source as unknown as ResourceManifest, (found) => celJudge.judge(e, "all", found)));
        }),
      };
    const walkOptions = { aliases, aliasesByModule, rootModules };
    const walk = (skip?: (m: ResourceManifest) => boolean): void => {
      visitManifest(allManifests, defs, celWalk, { ...walkOptions, ...(skip ? { skip } : {}) });
      visitManifest(
        scopedImportMembers,
        defs,
        {
          onResourceEnter: (e) =>
            readingFor(e.source, "", () => celJudge.enterResource(e.source, e.definition as unknown as ResourceDefinition | undefined)),
          onCel: celWalk.onCel,
        },
        { ...walkOptions, ...(skip ? { skip } : {}) },
      );
    };
    walk(judging ? (m) => !isJudgedDeclaration(m) : undefined);

    // A clock read inside a region that re-runs on a resume, judged by the type
    // the walk above recorded for each expression's reads.
    pushIn(
      "durableRegions",
      ...validateTimeVaryingReads({
        graph: getCallGraph(),
        resolveDef: zoneKinds(),
        schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
        reportModules: rootModules,
        moduleCallNames,
        moduleCallFlags: (caller, qualified) => callableFlags.ofCall(caller, qualified),
        timeVarying: (manifest, path) => celJudge.timeVaryingByPath.get(manifest)?.get(path) === true,
      }),
    );

    // A call that is not safe to repeat, inside anything that repeats it: judged
    // once each expression is typed, since a value that may be null clears nothing.
    if (!options?.skipValidation) {
      pushIn(
        "zoneViolations",
        ...validateRepeats({
          graph: dispatchGraph(),
          ...(forwardViews ? { forwardViews } : {}),
          resolveDef: zoneKinds(),
          schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
          declarations: declarationRequests,
          external: (ref) => defs.schemaForId(ref),
          reportModules: rootModules,
          moduleCallNames,
          moduleCallFlags: (caller, qualified) => callableFlags.ofCall(caller, qualified),
          facts: celJudge,
          manifests: allManifests as unknown as ResourceManifest[],
        }),
      );
    }

    // A kind document's annotations, and the formats its accessors name — judged
    // against the type the walk above recorded for each chain, at every resource
    // and template-body entry of the entry's own modules.
    if (!options?.skipValidation) {
      for (const m of allManifests) {
        const module = (m.metadata as { module?: string } | undefined)?.module;
        if (module && !rootModules.has(module)) continue;
        if (!m.kind) continue;
        if (m.kind === "Telo.Definition" || m.kind === "Telo.Abstract" || m.kind === "Telo.JsonSchema") {
          relationGroupFindings("annotations", m);
        }
        // The formats its accessor chains name against their fields'.
        relationGroupFindings("accessorFormats", m);
      }
    }

    // Entries of a list that fill a binding's members and read each other's
    // through it, in a cycle — none could be entered first: judged per list,
    // once per key.
    if (!options?.skipValidation) {
      for (const m of judgedOf(allManifests)) relationGroupFindings("fillCycles", m as ResourceManifest);
    }

    // Each value an expression produces against the slot it flows into: a
    // declaration's own fields, then a template's top-level `inputs:`, then the
    // argument maps of its calls.
    for (const m of allManifests) {
      if (declaredDefinitionOf(m, declaredScope).status === "ok") relationGroupFindings("slotFitOwn", m);
    }
    for (const m of allManifests) {
      if (m.kind === "Telo.Definition") relationGroupFindings("slotFitTemplate", m);
    }
    for (const m of allManifests) {
      if (m.metadata?.name && m.kind) relationGroupFindings("slotFitCalls", m);
    }
    if (judging) judgePeers();

    // Validate resource references (Phase 3)
    reportConditionedPass("scopedDuplicates");
    reportConditionedPass("references");
    pushIn("references", 
      ...validateReferences(
        allManifests,
        { aliases, definitions: defs, aliasesByModule },
        moduleFunctions,
        false,
        this.order,
      ),
    );
    reportConditionedPass("duplicateNames");

    // The static half of `ERR_CIRCULAR_DEPENDENCY`, over the graph `prepare()`
    // orders boot by and in its wording. A loop with no participant in the
    // entry's own modules is a dependency's, reported by its own check.
    reportConditionedPass("cycles");
    const dependencyGraph = buildDependencyGraph(
      allManifests as unknown as ResourceManifest[],
      defs,
      aliases,
      aliasesByModule,
      getCallGraph(),
    );
    for (const cycle of dependencyGraph ? [...(dependencyGraph.cycles ?? []), ...scopedCycles(getCallGraph())] : []) {
      const own = cycle.filter((node) => {
        const module = (node.manifest.metadata as { module?: string } | undefined)?.module;
        return !module || rootModules.has(module);
      });
      // A loop through an import is reported at the import.
      const anchor = own.find((node) => node.kind === "Telo.Import") ?? own[0];
      if (!anchor) continue;
      pushIn("cycles", {
        severity: DiagnosticSeverity.Error,
        code: "DEPENDENCY_CYCLE",
        source: SOURCE,
        message: formatCycle(cycle),
        data: {
          resource: { kind: anchor.kind, name: anchor.name },
          filePath: (anchor.manifest.metadata as { source?: string } | undefined)?.source,
          path: "metadata.name",
        },
      });
    }

    // Validate step `invoke` references — the slots inside a step body, where
    // the reference reach stops, so a missing instance or a kind-instead-of-
    // instance ref there is caught statically, not at runtime.
    for (const m of allManifests) relationGroupFindings("stepInvokes", m as ResourceManifest);

    // `required:` inside a `status:` block — reported here rather than by the
    // AJV shape, which could only say "must NOT be valid" without naming the
    // rule or the fix.
    if (!judging) {
      reportConditionedPass("observedStateDeclarations");
      pushIn("observedStateDeclarations", ...observedStateRequiredDiagnostics(allManifests));
    }

    // Validate `extends` fields.
    if (!judging) {
      reportDocumentStage("extends");
      pushIn("kindDocuments", ...validateExtends(allManifests, defs, aliases, rootModules));
      reportDocumentStage("baseMapping");
      pushIn("kindDocuments", ...validateBaseMapping(allManifests, defs, aliases, aliasesByModule, rootModules));
    }
    // What each reference slot's target is wired to: judged per slot, once per key.
    for (const m of allManifests) relationGroupFindings("slotWiring", m as ResourceManifest);
    // A leftover `inputs:` map reads the declaration and its kind alone: judged
    // per key.
    for (const m of allManifests) {
      ownGroupFindings("contractInputsForm", m as ResourceManifest, () =>
        contractInputsFormFindings(ownCheckWorld, m as ResourceManifest).map(asOwnFinding),
      );
    }

    // Validate provider coherence rules for `provide:` template-target definitions.
    if (!judging) {
      reportDocumentStage("kindImplementation");
      pushIn("kindDocuments", ...validateKindImplementation(allManifests, defs, aliases, rootModules));
      reportDocumentStage("observedStateMapping");
      pushIn("kindDocuments", ...validateObservedStateMapping(allManifests, defs, aliases, aliasesByModule, rootModules));
    }

    // Validate throws: declarations and catches: coverage (rules 1, 4, 7), over
    // the ladder the CEL scope rule typed each entry's caught data from.
    reportConditionedPass("throwsCoverage");
    pushIn("throwsCoverage", 
      ...validateThrowsCoverage(
        allManifests,
        defs,
        aliases,
        this.celEnv,
        aliasesByModule,
        rootModules,
        libraryManifests,
        catchLadder(),
        forwardViews ? (manifest, path) => forwardViews.bodyWroteWhole(manifest, path) : undefined,
      ),
    );

    // Warn about declared variables / secrets / ports that no CEL references.
    if (!judging) {
      reportConditionedPass("unusedDeclarations");
      pushIn("unusedDeclarations", 
        // Every expression as written, whichever branch this configuration takes,
        // counts as a read of an input.
        ...validateUnusedDeclarations(allManifests),
      );
    }

    // What a template definition's text alone decides of its body — its entry
    // names, two entries under one name, its dispatch slots and `targets:`.
    if (!judging) {
      reportConditionedPass("templateBody");
      pushIn("templateBody", 
        ...validateTemplateBody(allManifests, defs, aliases, aliasesByModule, rootModules).filter((d) => !holdsRepresentativeKey(d)),
      );
    }

    // A library's export list, resolved against what it declares — otherwise a
    // listed name that exists nowhere fails in the consumer's file.
    if (!judging) {
      reportConditionedPass("exports");
      // Only what the union holds as declarations of its own: not what extraction
      // named, a scope member nor a forward view.
      pushIn("exports", ...validateExports(
        allManifests.filter((m) => !analysisOnlyDocs.has(m) && !isScopeMemberDeclaration(m) && !isGeneratedDeclaration(m)),
        defs,
        aliases,
        rootModules,
      ));
    }

    // A library's migrations: the tags, kinds and bindings they may hold, and
    // each `match` proved disjoint from the current spelling it rewrites.
    if (!judging) {
      reportDocumentStage("libraryMigrations");
      pushIn("moduleDocuments", ...validateLibraryMigrations(allManifests as unknown as ResourceManifest[], defs, rootModules));
    }

    // A library's declared resource inputs, and every import that supplies them.
    if (!judging) {
      reportConditionedPass("resourceInputs");
      pushIn("resourceInputs", 
        ...validateResourceInputs(
          allManifests,
          defs,
          aliases,
          rootModules,
          (supplied, required, isDeclaration) =>
            kindSatisfies(supplied, required, defs, isDeclaration),
          options?.moduleDocuments ?? [],
        ),
      );
    }

    // What the entry's imports supply, against what each library was checked
    // against: read over the set as written, a union of no choice.
    if (!judging && !options?.skipValidation && (options?.moduleDocuments?.length ?? 0) > 0) {
      let throwsCtx: ResolveCtx | undefined;
      const supplied = this.suppliedInputs({
        union: () => {
          const union = expandUnion(written, new ConditionSpace([]), new Map(), undefined, true);
          drawOutNamedInlines(union, namedInlineScopeOf(registry));
          return union;
        },
        manifests: written,
        registry,
        rootModules,
        libraries,
        documents: options!.moduleDocuments!,
        universe: TRUE,
        throwersOf: ({ value, importer, module, within }) => {
          throwsCtx ??= createResolveCtx(allManifests, defs, aliases, aliasesByModule, rootModules, libraryManifests);
          const manifest = resolveRefManifest(value, throwsCtx, { module, within, writer: importer });
          if (!manifest) return [];
          const { codes } = resolveThrowsUnion(manifest, throwsCtx);
          return [
            { manifest, codes: [...codes].map(([code, { inputs }]) => ({ code, ...(inputs ? { inputs } : {}), condition: TRUE })) },
          ];
        },
      });
      pushIn("resourceInputs", ...supplied.found.flatMap((finding) => finding.render(PLAIN_READER)));
    }

    // Need types, needs and every import that supplies one — the need table's
    // refusals for the entry's own modules. The kernel raises the same table's
    // `ERR_` twins at load, for every module.
    if (!judging) reportConditionedPass("needTable");
    if (!judging) pushIn("needTable", 
      ...needTableDiagnostics(
        allManifests as unknown as ResourceManifest[],
        rootModules,
        (module, kind) =>
          declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(kind),
        (kind) => defs.resolve(kind),
        options?.moduleDocuments ?? [],
        (manifest) => defs.referenceSites(manifest, aliases, aliasesByModule),
        (kind) => {
          const definition = defs.resolve(kind);
          return definition ? readApplicationSourceSlot(defs.effectiveSchemaOf(definition))?.feeds.needs : undefined;
        },
        (kind) => {
          const definition = defs.resolve(kind);
          return definition ? readApplicationSourceSlot(defs.effectiveSchemaOf(definition)) !== undefined : false;
        },
      ),
    );

    // A library's optional resource input referenced where this configuration
    // does not prove it present; a dependency's, at the import omitting it.
    reportConditionedPass("optionalInputReferences");
    for (const reference of optionalInputReferences(allManifests as unknown as ResourceManifest[], getCallGraph(), (module) =>
      module === undefined || rootModules.has(module),
    )) {
      pushIn("optionalInputReferences", {
        severity: DiagnosticSeverity.Error,
        code: "RESOURCE_INPUT_OPTIONAL_REFERENCED",
        source: SOURCE,
        message: optionalInputReferenceMessage(reference),
        data: {
          resource: { kind: reference.holder.kind, name: reference.holder.metadata?.name as string },
          filePath: (reference.holder.metadata as { source?: string } | undefined)?.source,
          path: reference.path,
        },
      });
    }
    const choiceFree: WorldReader<Condition> = { holds: (held) => held === TRUE, taken: (element) => element.condition === TRUE };
    if (!judging) pushIn(
      "optionalInputReferences",
      ...this.omittedInputFindings(
        allManifests as unknown as ResourceManifest[],
        rootModules,
        registry,
        options?.moduleDocuments ?? [],
        NO_CHOICE_SPACE,
        new Map(),
      ).flatMap((finding) => finding.render(choiceFree)),
    );

    // A resource running a child application, held to what the child the
    // loader followed declares. Its own fields' half is judged per key; a whole
    // `!ref` it supplies as a need, per key at the need.
    reportOwnStage("applicationInputs");
    diagnostics.push(
      ...validateApplicationInputs(
        allManifests as unknown as ResourceManifest[],
        rootModules,
        applicationSources,
        applicationInputsScope(ownCheckWorld),
      ),
    );
    for (const m of allManifests) relationGroupFindings("applicationNeeds", m as ResourceManifest);

    // An import alias a kind has already put in CEL scope, where a call through
    // that name would reach the module instead of the variable.
    if (!judging) {
      reportConditionedPass("moduleCallNames");
      pushIn("moduleCallNames", ...validateModuleCallNames(
        allManifests,
        defs,
        aliases,
        aliasesByModule,
        rootModules,
        this.order,
        // The declarations a run's graph holds a node for.
        allManifests.filter((m) => typeof m.metadata?.name === "string" && typeof m.kind === "string" && !isKindDocumentOrImport(m)),
      ));
    }

    // What a callable kind may declare, and what a signature may say. The
    // kernel refuses the same definitions at registration, reading the same
    // rules — see `validate-callable-kinds.ts`. An instance's is the plain
    // driver of the `callableInstances` own group; a signature `!ref` naming
    // nothing is `namedShapeReferences`'.
    reportOwnStage("callableInstances");
    diagnostics.push(
      ...validateCallableInstances(
        allManifests as unknown as ResourceManifest[],
        defs,
        aliases,
        aliasesByModule,
        rootModules,
      ),
    );
    if (!judging) {
      reportDocumentStage("callableKinds");
      pushIn(
        "kindDocuments",
        ...validateCallableKindDocuments(allManifests as unknown as ResourceManifest[], defs, aliases, aliasesByModule, rootModules),
      );
    }
    // What a native function's data slot holds: the referent's configuration,
    // which must be data — the static half of the kernel's delivery at creation.
    // Over every configuration it is the `callableData` pass, once.
    reportConditionedPass("callableData");
    pushIn("callableData", ...validateCallableData({
      manifests: allManifests as unknown as ResourceManifest[],
      rootModules,
      resolveDef: moduleScopedDefResolver<ResourceDefinition>(defs, aliases, {
        aliasesByModule,
        rootModules,
      }),
      shapes: defs.shapeLookup,
      kinds: defs,
      sitesOf: (manifest) => defs.referenceSites(manifest, aliases, aliasesByModule),
      scope: resourceProjectionScope,
      libraries,
      moduleDocuments: options?.moduleDocuments ?? [],
      forwards: forwardViews,
    }));

    // An inline declaration referencing a name declared by a scope it was
    // written inside but is created outside of.
    for (const m of allManifests) relationGroupFindings("scopedNameReach", m as ResourceManifest);

    // A kind document declared as a scope member, which no per-resource pass
    // reaches: its role and its document, as the kernel judges them when
    // the scope creates it.
    if (!judging) {
      reportDocumentStage("libraryScopedKindDocuments");
      pushIn(
        "moduleDocuments",
        ...validateLibraryScopedKindDocuments(
          options?.moduleDocuments ?? [],
          defs,
          aliases,
          aliasesByModule,
          rootModules,
          reach,
          (member, kind) => validateScopedKindDocument(defs, aliases, member, kind),
        ),
      );
    }
    reportDocumentStage("scopedKindDocuments");
    pushIn("scopedKindDocuments", ...validateScopedKindMembers(collectedMembers.kindDocuments, rootModules, (member, kind) => validateScopedKindDocument(defs, aliases, member, kind)));

    // `x-telo-text-keys` outside a kind's `schema:` on the entry's own documents:
    // judged per key; a library's own documents are judged
    // once with the module documents.
    for (const m of allManifests as unknown as ResourceManifest[]) {
      ownGroupFindings("textKeysPlacement", m, () => textKeysPlacementFindings(ownCheckWorld, m).map(asOwnFinding));
    }
    if (!judging) {
      reportDocumentStage("libraryTextKeys");
      pushIn("moduleDocuments", ...libraryTextKeyPlacementFindings(options?.moduleDocuments ?? [], reach));
    }

    // A browser export an imported library's resource names, judged against
    // that library's own entries; the entry's own modules are judged by the
    // per-resource walk. Skipped whole when no kind declares the annotation.
    if (!judging) {
      reportDocumentStage("libraryBrowserExports");
      pushIn(
        "moduleDocuments",
        ...libraryBrowserExportFindings(
          { libraries: options?.moduleDocuments ?? [], defs, aliases, aliasesByModule, rootModules, reach },
          allManifests as unknown as ResourceManifest[],
        ),
      );
    }

    // The built-in text vocabulary: each literal text judged as the module that
    // wrote it writes, catalogs, values pairings, the two text annotations, and
    // the texts each catalog's import closure shows.
    reportConditionedPass("texts");
    pushIn("texts", 
      ...validateTexts({
        // A scoped import's text inputs are its module's, as an `imports:` entry's are.
        manifests: [...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers],
        rootModules,
        resolveDef: moduleScopedDefResolver<ResourceDefinition>(defs, aliases, {
          aliasesByModule,
          rootModules,
        }),
        kinds: defs,
        moduleDocuments: options?.moduleDocuments ?? [],
        moduleCallNames,
        schemaForId: (id) => defs.schemaForId(id),
        accepts: (fragment, value) => defs.validateResourceConfig(value, TEXT_FRAGMENT_SCHEMAS[fragment]),
        valueKindAt: (manifest, path) => {
          const type = celCheckedTypeByPath.get(manifest)?.get(path);
          if (type !== undefined && type.kind !== "dyn") return celTypeValueKind(type);
          const produced = celSourceSchemaByPath.get(manifest)?.get(path);
          return produced ? schemaValueKind(produced) : undefined;
        },
        producedSchemaAt: (manifest, path) => celSourceSchemaByPath.get(manifest)?.get(path),
        scopeSourceAt: (manifest, path, segments) =>
          scopePathSchema(manifest, path, segments, {
            definitionOf: (m) =>
              definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule) as ResourceDefinition | undefined,
            defs,
            aliases,
            aliasesByModule,
            declarations: declarationRequests,
            referenceHost: celScope.referenceHost,
          }),
        ...(forwardViews
          ? {
              writerAt: (manifest, path) => forwardViews.bodyWriterAt(manifest, path),
              bodyWroteWhole: (manifest, path) => forwardViews.bodyWroteWhole(manifest, path),
            }
          : {}),
        ...(judging ? { judgement: { judged: isJudgedDeclaration, application: judging.applicationTexts } } : {}),
      }),
    );

    // Each schema node a CEL binding is typed from that the type checker
    // cannot read, once, where it is written; where keys judge the sites, the
    // driver reports them over every configuration, outside any run.
    diagnostics.push(
      ...unjudgedSchemaFindings(celScope.environments(), rootModules, this.unresolvedReferences).map(
        (found) => found.diagnostic,
      ),
    );

    const loadReads = recorder && !readsStale && this.loadReadsOf(recorder, {
      graph: getCallGraph(),
      analyzed: allManifests as unknown as ResourceManifest[],
      ...(forwardViews ? { views: forwardViews } : {}),
      defs,
      aliases,
      aliasesByModule,
      rootModules,
    });
    return {
      ...(loadReads ? { loadReads } : {}),
      diagnostics: placed(diagnostics),
      refusals: [
        ...(consumers ? [runRefusals(consumers.refused, consumers.diagnostics)] : []),
        ...(expansion ? [runRefusals(expansion.refused, expansion.diagnostics)] : []),
      ],
      reportsObservedState,
      ruleReports,
      ...(judging
        ? {}
        : {
            dependencyDefinitionFindings: [
              ...dependencyDefinitionPasses(
                allManifests as ResourceManifest[],
                { defs, aliases, aliasesByModule },
                reachedInRun(),
                true,
              ),
              ...dependencyRelationFindings,
            ],
          }),
    };
  }

  analyzeErrors(
    manifests: ResourceManifest[],
    options?: AnalysisOptions,
    registry?: AnalysisRegistry,
    zoneExportCache?: ZoneExportCache,
  ): AnalysisDiagnostic[] {
    return this.analyze(manifests, options, registry, zoneExportCache).filter(
      (d) => d.severity === DiagnosticSeverity.Error,
    );
  }

  normalize(
    manifests: ResourceManifest[],
    registry: AnalysisRegistry,
    // Forwarded foreign exports used only as cross-module resolution targets (see
    // resolveRefSentinels). The kernel passes its analyzer-flattened set so the
    // entry-only runtime pass can still resolve `!ref Alias.name`.
    crossModuleTargets?: ResourceManifest[],
  ): ResourceManifest[] {
    const ctx = registry._context();
    const normalized = normalizeInlineResources(manifests, ctx.definitions!, ctx.aliases, ctx.aliasesByModule);
    // Resolve !ref sentinels after normalize so both the original and
    // inline-extracted manifests get their refs canonicalized to
    // marked resolved references for the kernel that consumes this output.
    resolveRefSentinels(
      normalized,
      ctx.aliases,
      ctx.aliasesByModule,
      listResolution(normalized, crossModuleTargets ?? []),
      ctx.definitions!,
    );
    // Canonicalize import-scoped schema `$ref`s (`telo://Self|Alias/Type`) so the
    // kernel that executes this output compiles inputs/outputs against the same
    // ids the type controllers register their schemas under.
    resolveSchemaTypeRefs(normalized, ctx.aliases, ctx.aliasesByModule, ctx.definitions);
    return normalized;
  }

  /** The expansion refusals of `manifests` — a library's raw documents, read in
   *  the registry's scope — which the kernel raises when an import loads the
   *  library, as `telo check` reports them at the library itself. */
  expansionRefusals(
    manifests: ResourceManifest[],
    registry: AnalysisRegistry,
    /** The application's load-time set: the forwarded documents of the
     *  library's own imports and those imports, which say how the library binds
     *  a dependency's inputs its choices read. */
    related: readonly ResourceManifest[] = [],
  ): AnalysisDiagnostic[] {
    return withKindScopes(registryKindScopes(registry, manifests), () => this.expansionRefusalsIn(manifests, registry, related));
  }

  /** {@link expansionRefusals} inside its kind scopes. */
  private expansionRefusalsIn(
    manifests: ResourceManifest[],
    registry: AnalysisRegistry,
    related: readonly ResourceManifest[],
  ): AnalysisDiagnostic[] {
    const ctx = registry._context();
    const documents = manifests.filter(isExpansionSentinel);
    const declarations = manifests.filter((m) => !isExpansionSentinel(m));
    const positions = readExpansionSites(declarations, documents, ctx.definitions!, ctx.aliases, ctx.aliasesByModule);
    // Its choices, read as the root they are in its own check: every refusal an
    // error, labelled with the configurations it holds in.
    const library = moduleIdentityOfDocument(declarations.find((m) => isModuleKind(m.kind)));
    const ownFiles = new Set(manifests.map((m) => (m.metadata as { source?: unknown } | undefined)?.source));
    const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: unknown } | undefined)?.module;
    const dependencies = related.filter((m) =>
      m.kind === "Telo.Import"
        ? moduleOf(m) === library &&
          typeof (m.metadata as { resolvedModule?: unknown }).resolvedModule === "string"
        : moduleOf(m) !== library && !isModuleKind(m.kind),
    );
    const set = [...declarations, ...dependencies.filter((m) => !isExpansionSentinel(m))];
    const choices = readChoices(
      set,
      [...documents, ...dependencies.filter(isExpansionSentinel)],
      choiceScopeOf(set, registry),
    );
    const choiceErrors = mergeConfigurationDiagnostics(
      [],
      choices.diagnostics.filter(
        (d) =>
          d.diagnostic.severity === DiagnosticSeverity.Error &&
          ownFiles.has((d.diagnostic.data as { filePath?: unknown } | undefined)?.filePath),
      ),
      choices.dimensions,
    );
    // Its template definitions, judged with no consumer: what is refused there
    // is refused at the import as at the library's own check.
    const templateErrors = declarations.some(holdsTemplateConstructs)
      ? readTemplateDefinitions({
          manifests: declarations,
          reading: positions,
          choices,
          registry: ctx.definitions!,
          aliases: ctx.aliases!,
          aliasesByModule: ctx.aliasesByModule ?? new Map(),
          // An import's reading: no module here is the entry's own.
          entryModules: new Set(),
        }).diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error)
      : [];
    // What a construct the reader refuses holds is its refusal's.
    return [
      ...positions.diagnostics,
      ...finishFindings(
        [...choiceErrors, ...templateErrors].map((diagnostic) => ({ diagnostic, condition: TRUE })),
        {
          space: NO_CHOICE_SPACE,
          universe: TRUE,
          dimensions: [],
          unmerged: true,
          settling: () => {
            throw new Error("internal: an import's expansion refusals settle no rule verdict.");
          },
          covers: expansionCovers(positions.refused, { condition: TRUE }, () => false),
        },
      ),
    ];
  }

  /** The author-written `__ref` keys {@link validateReferenceForms} refuses in
   *  `manifests` — a raw, unresolved manifest set — read in the registry's
   *  scope, and every reference slot whose value branch could not finish
   *  validating its value (`SCHEMA_NESTING_EXCEEDED`). Only resolution writes the
   *  marker, so a library carrying one is refused when an import loads it, whose
   *  own analysis is not the entry's; a library's legacy `{ kind, name }` is read
   *  as the reference it means. */
  referenceForms(manifests: ResourceManifest[], registry: AnalysisRegistry): AnalysisDiagnostic[] {
    const ctx = registry._context();
    const found = withKindScopes(registryKindScopes(registry, manifests), () =>
      validateReferenceForms(manifests, ctx.definitions!, ctx.aliases, ctx.aliasesByModule),
    );
    return [...found.filter((d) => d.code === SCHEMA_NESTING_EXCEEDED), ...markerFormRefusals(found)];
  }

  /** Each reference, in a library's documents as one import expanded and
   *  normalized them, to a resource input of `omitted` — `optional: true`
   *  inputs that import leaves out — refused as `telo check` refuses it. */
  omittedInputRefusals(
    manifests: ResourceManifest[],
    registry: AnalysisRegistry,
    omitted: ReadonlySet<string>,
  ): string[] {
    if (omitted.size === 0) return [];
    const ctx = registry._context();
    const graph = buildCallGraph(manifests, ctx.definitions!, {
      aliases: ctx.aliases,
      aliasesByModule: ctx.aliasesByModule,
    });
    return withKindScopes(registryKindScopes(registry, manifests), () =>
      optionalInputReferences(manifests, graph, (_module, input) => omitted.has(input)).map(optionalInputReferenceMessage),
    );
  }

  /** What the entry's imports supply their libraries, held to what each library
   *  was checked against: the values it types by an input, and the codes the
   *  supplied resource raises. */
  private suppliedInputs(inputs: {
    readonly union: () => ConditionedExpansion;
    readonly manifests: readonly ResourceManifest[];
    readonly registry: AnalysisRegistry;
    readonly rootModules: ReadonlySet<string>;
    readonly libraries: LibraryDeclarations;
    readonly documents: readonly ModuleDocuments[];
    readonly universe: Condition;
    readonly scopedImports?: () => ScopedImportIndex;
    readonly varying?: VaryingShapes;
    readonly throwersOf: SubstitutionInputs["throwersOf"];
  }): PassTable {
    const ctx = inputs.registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const { documents, universe, rootModules } = inputs;
    const scopeFields = (holder: ResourceManifest) => scopeFieldsOf(defs, holder, aliases, aliasesByModule);
    const values = new LibraryValues({
      registry: inputs.registry,
      documents,
      libraries: inputs.libraries,
      scopeFieldsOf: scopeFields,
      importer: inputs.manifests,
      ...(inputs.varying ? { varying: inputs.varying.classes } : {}),
    });
    if (!values.some) return fixedPassTable([]);
    const union = inputs.union();
    const importer = new ModuleUnion(union, {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      libraries: inputs.libraries,
      ...(inputs.varying ? { varying: inputs.varying } : {}),
    });
    const scoped = inputs.scopedImports?.() ?? scopedImportIndex(union.declarations, scopeFields, union.space);
    const entries = heldEntryImports(union, rootModules, scoped);
    const libraryManifests = new Map(documents.map((d) => [d.module, d.manifests]));
    return fixedPassTable([
      ...substitutionFindings({
        importer,
        entries,
        documents,
        universe,
        throws: createResolveCtx([], defs, aliases, aliasesByModule, new Set(rootModules), libraryManifests),
        throwersOf: inputs.throwersOf,
      }),
      ...suppliedValueFindings({ importer, entries, values, universe }),
    ]);
  }

  /** A dependency's reference to an optional resource input an import of it
   *  omits, at the entry's import reaching that import, each with where it
   *  holds in `space`: what the library's own configurations hold of it, carried
   *  through what the import says of them. `libraries` keeps each library's read. */
  private omittedInputFindings(
    manifests: ResourceManifest[],
    rootModules: ReadonlySet<string>,
    registry: AnalysisRegistry,
    documents: readonly ModuleDocuments[],
    space: ConditionSpace,
    libraries: Map<ModuleDocuments, LibraryReferences>,
  ): ReadFinding[] {
    return omittedInputFindings(manifests, documents, {
      space,
      rootModules,
      manifests,
      library: (target) => {
        let known = libraries.get(target);
        if (!known) {
          const view = registry.forModule(target.module);
          const ctx = view._context();
          const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
          known = libraryOptionalReferences(target, {
            defs: ctx.definitions!,
            aliases: ctx.aliases!,
            aliasesByModule,
            scopeFieldsOf: (holder) => scopeFieldsOf(ctx.definitions!, holder, ctx.aliases!, aliasesByModule),
            documents,
            importer: manifests,
            view,
          });
          libraries.set(target, known);
        }
        return known;
      },
    });
  }

  prepare(
    manifests: ResourceManifest[],
    registry: AnalysisRegistry,
  ): { diagnostics: AnalysisDiagnostic[]; order: string[] | null; cycleError: string | null } {
    const ctx = registry._context();
    const diagnostics = inFamily("references", validateReferences(manifests, ctx));
    const errors = diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error);
    if (errors.length > 0) {
      return { diagnostics: errors, order: null, cycleError: null };
    }
    const graph = buildDependencyGraph(
      manifests,
      ctx.definitions!,
      ctx.aliases,
      ctx.aliasesByModule,
    );
    if (graph.cycle) {
      return { diagnostics: [], order: null, cycleError: formatCycle(graph.cycle) };
    }
    return {
      diagnostics: [],
      order: graph.order ? graph.order.map((n) => n.name) : null,
      cycleError: null,
    };
  }
}

/** The document as written that an analysis's own copy stands for, by its
 *  module, kind and name. */
function writtenDocumentOf(written: readonly ResourceManifest[]): (manifest: ResourceManifest) => ResourceManifest | undefined {
  const keyOf = (m: ResourceManifest) =>
    JSON.stringify([(m.metadata as { module?: unknown } | undefined)?.module ?? null, m.kind, m.metadata?.name ?? null]);
  const byKey = new Map<string, ResourceManifest>();
  for (const m of written) if (!byKey.has(keyOf(m))) byKey.set(keyOf(m), m);
  return (manifest) => byKey.get(keyOf(manifest));
}
