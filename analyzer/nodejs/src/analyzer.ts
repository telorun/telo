import { effectiveStatusSchema, importerDefResolver } from "./extends-resolution.js";
import { OBSERVED_MAPPING_FIELD } from "./observed-state-mapping.js";
import { scopedImportIndex, type ScopedImportEntry, type ScopedImportIndex, type ScopedImportReading } from "./scoped-import-index.js";
import { isScopedImport, scopedImportKindMessage, scopeHoldersOf, type ScopedImportPlace } from "./scoped-import-identity.js";
import { moduleImportAliases, scopeArrayNameCollisions, scopedImportAliasCollisions } from "./validate-scoped-imports.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import {
  canonicalTypeSchemaId,
  isCompiledValue,
  schemaPattern,
  schemaPatternRefusal,
  parseCanonicalTypeSchemaId,
  parseTeloTypeRef,
  structuralShapeSchema,
  VALUE_TYPES,
  X_TELO_TYPE,
} from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { memberSlotSchemas, membersSlotOf } from "./members-value-slot.js";
import { valueTypeRefusalCode } from "./schema-error-report.js";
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
  scopeResolverForModule,
} from "./alias-resolver.js";
import { AnalysisRegistry } from "./analysis-registry.js";
import { registerDefinitions, type DefinitionRegistration } from "./definition-registration.js";
import { type KindScopes, kindScopeOf, printWrittenKind, printedKindOf, quoteKind, quoteKindFor, quoteWrittenKind, quotedKindOf, withKindScopes } from "./kind-spelling.js";
import { BUILTIN_VOCABULARY_KIND, BUILTIN_VOCABULARY_NOT_A_MODULE } from "./builtin-vocabulary.js";
import {
  buildCelEnvironment,
  buildImportInputCelEnvironment,
  buildTypedCelEnvironment,
  parseCelSource,
  type CelHandlers,
} from "./cel-environment.js";
import { DefinitionRegistry, type VaryingShapeClasses, type DefinitionLookup } from "./definition-registry.js";
import { readDeprecation } from "./deprecation.js";
import {
  deliversToController,
  type ContractDirection,
  type DefResolver,
  ancestorChain,
  effectiveContractField,
  inheritedCapability,
  inheritedRequiredFields,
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
  edgeParityLine,
  nodeIdFor,
  referencePlacesOf,
  referrerSlotsOf,
  type CallGraphEdge,
  type ResourceGraphNode,
  type StepGraphNode,
} from "./call-graph.js";
import { contextFillCycles, fillCycleLists, type FillCycleHost } from "./context-fill-cycle.js";
import { libraryDeclarations, type LibraryDeclarations } from "./library-declarations.js";
import {
  buildDependencyGraph,
  dependencyParityLines,
  dependencyStructure,
  formatCycle,
  scopedCycles,
  scopedStructure,
} from "./dependency-graph.js";
import { conditionedCallGraph, slotSides, type ConditionedCallGraph } from "./conditioned-call-graph.js";
import { cycleFindings, type CycleFindings } from "./cycle-findings.js";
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
import { computeSuggestKind } from "./kind-suggest.js";
import {
  isInstantiableDefinition,
  userFacingImplementationsOf,
} from "./instantiable-kind.js";
import { visitManifest, type ManifestVisitor } from "./manifest-visitor.js";
import { declaringModuleScope, definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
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
import { runZoneAnalysis, type ZoneExportCache } from "./resolve-zone-requirements.js";
import { validateDurableRegions, validateTimeVaryingReads } from "./validate-durable-regions.js";
import { CLOCK_ROOT, clockInScope } from "./clock-root.js";
import { validateZoneViolations } from "./validate-zone-violations.js";
import { ManifestRootSchema, manifestFragmentRef } from "./manifest-schemas.js";
import { gatherPropertySchemas, resolveLocalRef, walkStepArray } from "./schema-walk.js";
import {
  buildStepContextSchema,
  CelScopeResolver,
  collectErrorContextScopes,
  manifestRootForResolver,
} from "./cel-scope.js";
import { capabilityExtendsExecutable } from "./executable-capability.js";
import { capabilityProblem, type CapabilityProblem } from "./capability-roster.js";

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
  navigatePath,
} from "./peer-binding.js";
import { compileRuleCondition, conditionCallRefusals, conditionModuleCalls, RuleFailureLedger } from "./rule-condition.js";
import {
  describeProjectionFailure,
  isReportedAtConsumer,
  projectionScopeOf,
  resolveSchemaProjections,
  type ProjectionFailure,
  type ProjectionScope,
} from "./schema-projection.js";
import {
  validateDynamicSelectors,
  validateRefSlotDeclarations,
  type RefSlotIssue,
} from "./validate-ref-slots.js";
import { retryForProblems } from "./retry-for-slot.js";
import { pathParamsAnnotationProblems, pathParamsProblems } from "./path-params-slot.js";
import { namespacePrefixProblems, XPATH_PREFIX_UNDECLARED } from "./namespaces-from-slot.js";
import { renderValuePath } from "./value-schema-walk.js";
import { PROPERTY_NAME_UNDECLARED, propertyNameFindings } from "./property-name-of.js";
import { catchesForProblems } from "./catches-for-slot.js";
import { raisesProblems } from "./raises-slot.js";
import { effectiveThrows } from "./throws-ceiling.js";
import { serializableAnnotationProblems, serializableProblems } from "./serializable-slot.js";
import { scopeOpenedByProblems, scopeSlotProblems } from "./validate-scope-slots.js";
import { topologyRoleProblems } from "./validate-topology-roles.js";
import { caughtMemberProblems } from "./validate-caught-members.js";
import { CatchLadder } from "./catch-scope.js";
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
  sinkAttachmentFindings,
  unusedDeclarationFindings,
  type PassBodyFinding,
  type ReadFinding,
  type PassTable,
  type UnionPassName,
} from "./union-passes.js";
import { placedPassFindings, unionWorld } from "./union-placement.js";
import type { WorldReader } from "./world-reader.js";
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
import { configuredNamedShapes, libraryNamedShapes, namedShapesAmong, shapeSchemaWithCanonicalKinds, viewShapeLookup } from "./configured-named-shapes.js";
import { foldedNamedShapes } from "./named-shape-extends.js";
import { syntheticOrigins } from "./rewrite-synthetic-origins.js";
import {
  collectScopeMembers,
  isScopeMemberDeclaration,
  outOfReachNames,
  ScopeMembers,
  walkOwnCelExpressions,
} from "./scope-members.js";
import {
  navigateSchemaToExprPath,
  resolveRefIn,
  fittingUnionBranches,
  selectUnionBranch,
  substituteCelFields,
  VALUE_BRAND_BASE,
  type CompatJudgement,
  type ExternalSchemaResolver,
  type SchemaIssue,
} from "./schema-compat.js";
import { ownValuePositions } from "./own-value-positions.js";
import {
  SCHEMA_NESTING_EXCEEDED,
  schemaNestingExceededMessage,
  judgeWithoutShapes,
  validateAgainstSchema,
  type SchemaValidationOutcome,
  type ValidationUnfinished,
} from "./schema-validation.js";
import { shapeNamedBy } from "./referenced-shape.js";
import { isCallableKind, RETURNS_FROM_ANNOTATION } from "./callable-signature.js";
import type { CallableSlotContext } from "./callable-slot.js";
import { schemaFromIsKindDecidable } from "./schema-from-sites.js";
import { valueSchemaJudgement, type ShapeAwareValidator } from "./validate-value-schema.js";
import {
  declared,
  issuesOf,
  asking,
  joinJudgements,
  mapJudgement,
  NO_CONDITIONS,
  unfinishedOf,
  withConditions,
  type ConditionJudge,
  type Judgement,
  type ValueComparison,
} from "./schema-comparison.js";
import { answeringInOrder, judgeComparison, judgePlan, judgePrepared, prepared, resolveJudgement } from "./schema-judge.js";
import { fillReadingAt, placeSegments, relocatedFill } from "./fill-reading.js";
import {
  boundaryPlanJudge,
  focusedSchema,
  judgePairSubVerdict,
  judgeSubVerdictValue,
  type BoundaryFills,
  type BoundaryLeaf,
} from "./comparison-boundaries.js";
import { slotKindResolverOf, valueSchemaFromProblems } from "./validate-value-schema-location.js";
import { readSourcesOf } from "./cel-access-chains.js";
import { annotationDeclarationProblems } from "./annotation-declarations.js";
import {
  knownValueProblems,
  knownValuesAnnotationProblems,
  knownValuesAnnotationsIn,
  knownValuesPlaces,
  knownValuesHost,
  VALUE_UNKNOWN,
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
  DiagnosticTag,
  type AnalysisDiagnostic,
  type AnalysisOptions,
} from "./types.js";
import {
  getManifestItem,
  resolveContextAnnotations,
  resolveTypeFieldToSchema,
} from "./validate-cel-context.js";
import {
  accessorBindingNamesAt,
  accessorFieldAt,
  celEvalModeAt,
  celEvalSites,
  concreteEvalPaths,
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
import { throwsFindings } from "./throws-findings.js";
import { zoneRegionFindings } from "./zone-region-findings.js";
import { validateExtends } from "./validate-extends.js";
import { validateObservedStateMapping } from "./validate-observed-state-mapping.js";
import { validateImportAndSinkLogging, validateModuleDocumentLogging } from "./validate-logging.js";
import { validateControllerSelectorDocuments, validateModuleDocumentArtifact } from "./validate-module-artifact.js";
import { validateNativeEntries } from "./validate-native-entries.js";
import { validateSourceEntries } from "./validate-source-entries.js";
import { validateIncludePlacement } from "./validate-include-placement.js";
import { validateApplicationArguments } from "./validate-application-arguments.js";
import { validateKindHostPathDefaults, validateLibraryHostPathDefaults } from "./validate-host-path-defaults.js";
import { isNullPortDefaultFinding, validateInputDefaults } from "./validate-input-defaults.js";
import { untaggedInterpolationInManifests, untaggedInterpolationInLibraries, validateUntaggedInterpolation } from "./untagged-interpolation.js";
import {
  alsoAccepts,
  HOST_PATH_SOURCES,
} from "./host-path-slot.js";
import { validateImportHostPaths } from "./validate-import-host-paths.js";
import { bindReaderOf, bindReaderOver } from "./bind-endpoints.js";
import { portBindPass, portListenerPass } from "./port-findings.js";
import { validatePortBinds } from "./validate-port-binds.js";
import { validatePortListeners } from "./validate-port-listeners.js";
import { moduleFileEntryMismatches } from "./validate-host-path-entries.js";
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
  filesOfUnreadableModules,
  gateRefusals,
  reachedLibraryDocuments,
  requiresGateInput,
  unreadableModuleRefusals,
} from "./requires-gate.js";
import { libraryOptionalReferences, omittedInputFindings, type LibraryReferences } from "./omitted-input-references.js";
import { importInputClasses } from "./import-input-classes.js";
import { isEntryOwned } from "./entry-ownership.js";
import { schemaAnnotationFindings, schemaProjectionDiagnostic, valueTypeSlotDiagnostic } from "./schema-annotation-diagnostics.js";
import { importHostPathFindings } from "./import-host-path-findings.js";
import { inputShapeLookup, kindDocumentFindings, kindDocumentsOf, moduleDocumentFindings } from "./document-findings.js";
import { NamedShapeReader, PLAIN_READER } from "./named-shape-reader.js";
import { BoundarySplit } from "./boundary-split.js";
import { namedShapeReferenceFinding, namedShapeReferenceSites } from "./named-shape-references.js";
import { schemaCompileFindings } from "./schema-compile-findings.js";
import { moduleInputCycleDiagnostics, schemaInPlaceCycleFindings } from "./schema-in-place-cycle-findings.js";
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
  retryFieldsOf,
  type CallScopes,
  type CallSiteArguments,
  type StepInputIssue,
} from "./validate-step-inputs.js";
import { outputToIssuesAt, outputToTargetKeys, referenceOutputIssuesAt } from "./validate-reference-output.js";
import { HOLDER_MEMBER_UNDECLARED, undeclaredHolderMemberIssuesAt } from "./holder-members.js";
import { nestedInlineAnchors, validateNestedInline } from "./validate-nested-inline.js";
import { validateProviderCoherence } from "./validate-provider-coherence.js";
import {
  computedReferencePaths,
  isExportTarget,
  kindSatisfies,
  loadedModulesOf,
  referenceSiteDiagnostics,
  referentKindErrors,
  schemaFromDeclaredFailures,
  schemaFromFailureDiagnostic,
  schemaFromSiteDiagnostics,
  scopeEntryDiagnostics,
  validateReferences,
  type ReferenceSiteScope,
} from "./validate-references.js";
import type { ReachSite } from "./reference-reach.js";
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
import { Placement, provenanceOf, type CarriedCover } from "./placement.js";
import { isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration, readSuppliedResources } from "./resource-input.js";
import type { ModuleDocuments } from "./module-documents.js";
import { optionalInputReferenceMessage, optionalInputReferences } from "./optional-input-references.js";
import { isKindDocument, kindDeclarationOf } from "./kind-declaration.js";
import { needTableReportsFinding, needTypeOf } from "./need-type.js";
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
import { dispatchTargetOf, templateBodies } from "./template-body.js";
import {
  conditionedViewShownAs,
  bodyDispatchPathsInto,
  dispatchSlotsInto,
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
  resolveReference,
  scopeReadAt,
  scopeSiteAt,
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
  nestedDeclarationsOf,
  type NestedCandidate,
  placedViews,
  type BuiltView,
  type ConsumerBody,
  selfForwardPath,
  templateForwardsOf,
} from "./template-forward.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { declareInScope, declaringScopeOf, scopeMemberOf, scopedImportsHeldBy } from "./scope-members.js";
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
import { entryImports, importAnchoredDiagnostic, importReach, reachedInstances, type ImportReach } from "./reaching-import.js";
import { textSlotAccessorProblems } from "./text-slot-accessor.js";
import { textValuesProblems } from "./text-values.js";
import { scopePathSchema } from "./scope-path-schema.js";
import { misplacedTextKeys, textKeysProblems } from "./text-keys.js";
import { celTypeValueKind, schemaValueKind } from "./text-judgement.js";
import { frozenSchemaCopy, isFrozenSchema } from "./frozen-kind-schema.js";
import { moduleLangOf } from "./module-lang.js";
import { isJudgedDeclaration, judgedRelationFinding, relationFindingIdentity, withJudgedWithheld, withJudgementReading } from "./judged-declaration.js";
import {
  judgedCopy,
  judgementFindings,
  judgementPopulation,
  type DeclarationFinding,
  type DeclarationPlacement,
  type JudgedLoad,
} from "./declaration-judgement.js";
import { withJudgementValidators } from "./validator-cache.js";
import { isForwardedDeclaration, isForwardedExport, isReExportedCopy } from "./forwarded-declaration.js";
import { validateThrowsCoverage } from "./validate-throws-coverage.js";
import { readStepSlot } from "./step-slot.js";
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
import { expandChoices, isStandInDeclaration, relocatePath, type ChoiceExpansion } from "./choice-expansion.js";
import { withNarrowedLiterals } from "./narrowed-literals.js";
import {
  pathOf as choicePathOf,
  readChoices,
  STAND_IN,
  type ChoiceReading,
  type ConfigurationDiagnostic,
  type Decisions,
  type UnreachableBranch,
} from "./choice-reading.js";
import {
  EVERYWHERE,
  expandUnion,
  holdingOf,
  isAlternatives,
  isEverywhere,
  meet,
  relocatorOf,
  takenAt,
  type ChoiceStep,
  type ConditionedView,
  type PlaceMapping,
  type ViewCrossing,
  type Holding,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type Forcing,
  type Projected,
  World,
  viewChainOf,
} from "./conditioned-expansion.js";
import {
  answersName,
  holdsWhole,
  doorCare,
  doorRequests,
  doorReferrers,
  doorResolution,
  DoorRefusal,
  holdsChoice,
  holdsContentOf,
  narrowingAt,
  narrowingOfReads,
  valueInAt,
  type DoorCare,
  type DoorForwards,
  type DoorLayers,
  type DoorScope,
} from "./key-door.js";
import { viewsCarrying } from "./forward-view-referrers.js";
import { compareCodePoints, FindingOrder } from "./finding-order.js";
import {
  analysisOrder,
  countNodes,
  KeyParts,
  partManifests,
  rankForwardViews,
  templateKeyOf,
  templateVariantsOf,
  type RegionPart,
  type TemplateVariantOf,
} from "./key-parts.js";
import { TypedEnvironments } from "./typed-environments.js";
import { ConditionedNameIndex } from "./conditioned-name-index.js";
import { declarationOf, listResolution, namesResolution, resolveReferenceOutcome } from "./reference-resolution.js";
import { NOT_AN_INPUT, resourceInputBinding } from "./resource-input-binding.js";
import { listRequests, type DeclarationRequests, type ReferringSlot } from "./declaration-requests.js";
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
import { removedKindReason, undeclaredKindMessage } from "./undeclared-kind.js";
import { resolveScopeValues, synthesisOf, valueSchemaSlots, type ValueSchemaHost } from "./value-schema-slot.js";
import { fieldPlace, pointerReads, READS_IDENTITY, READS_WHOLE, type ReadPlace, type Referent, type ReferentPlace, type ReferentReads } from "./read-place.js";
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
import { readTemplateConsumers, type ConsumerExpansion, type TemplateConsumers } from "./template-consumers.js";
import { consumerExpansionPass, type HeldEntryImport, type HeldRefusal, type LibraryExpansion, type NestedConsumer } from "./consumer-expansion-findings.js";
import { reportLabel } from "./template-consumer-expansion.js";
import { selfForwardMarker } from "./template-consumer-expansion.js";
import {
  ABSENT,
  assignmentKey,
  PRESENT,
  enumerateConfigurations,
  restrictConfigurations,
  configurationsCondition,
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
  recordingCarveFocus,
  SCHEMA_CARVE_KEYWORD,
  valueAtPointer,
  withCarveContext,
  withFill,
  type BoundaryFill,
  type CarveContext,
  type SchemaCarveSummary,
} from "./schema-carve.js";
import { CelJudge, emptyCelFactMaps, replayCelFacts, type CelFactMaps, type CelSiteFacts } from "./cel-judge.js";
import { celSiteName, isBodySiteId } from "./cel-site-name.js";
import {
  solveCelSites,
  type CensusOccurrences,
  type CelOccurrenceFacts,
  type CelSiteVerdict,
  type KeyCoverage,
  type KeyRequest,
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
  type RunFacts,
  viewSiteNameOf,
  viewAnchorText,
  relationSitePath,
  type RelationSite,
  type WholeNameReader,
} from "./cel-site-solve.js";
import { carvedWhere, nestedPlacesOf, ownSiteHolding, type OwnSite } from "./own-check-sites.js";
import type { CarveSummary, UnionPlaces, UnionPlan } from "./schema-findings-judge.js";
import type { UnionOutcome } from "./union-outcome.js";
import { quotingIssue, relocatedRendering, rerootedQuotes, withQuotedPath, type QuotedPlace, type WrittenPlace } from "./quoted-place.js";
import {
  everyOptionOf,
  manifestHolding,
  shallowMember,
  placeByUnionKeys,
  placeByProjectedKeys,
  regionRootMapping,
  carveStandIn,
  carveOfStandIn,
  positionsOf,
  regionParity,
  type UnionPlace,
  regionSkeleton,
  valueAtKeys,
} from "./region-part.js";
import {
  isAtOrAbove,
  relationSiteId,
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
  observingRelationParity,
  observingDependencyParity,
  reportDependencyParity,
  reportAnalysisRun,
  reportRunFindings,
  reportKeyCost,
  reportIdentifierPass,
  reportOwnStage,
  reportPassBranch,
  reportRelationStage,
  reportBodyFinding,
  reportConditionedPass,
  inAnalysisStage,
  reportDocumentStage,
  reportRelationParity,
  withKeyOpen,
  type AnalysisRunPurpose,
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
 *  instance; a shape `within` writes no reference to, of a module its kind's
 *  module reaches through its own imports, in the instance its kind's module
 *  reaches it through; otherwise the instance of the alias `within` spells the
 *  shape's module through — its `kind:`, or a `telo://<Alias>/<Type>` it
 *  writes — or the one alias its module imports that module under. A site
 *  naming none of several reads no one instance (`NamedShapeReader.classesIn`). */
function shapeInstanceOf(
  id: string,
  within: ResourceManifest,
  aliases: AliasResolver,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): readonly string[] {
  const own = importPathOf(within) ?? [];
  const named = parseCanonicalTypeSchemaId(id);
  const shapeModule = named?.moduleName;
  const metadata = (within.metadata ?? {}) as { module?: unknown; name?: unknown; resolvedModuleName?: unknown };
  if (within.kind === "Telo.Import" && metadata.resolvedModuleName === shapeModule && typeof metadata.name === "string") {
    return importPathThrough(within, metadata.name);
  }
  if (shapeModule === undefined || shapeModule === metadata.module) return own;
  const scope = moduleAliasScope(within.metadata, aliases, aliasesByModule);
  const candidates = scope.aliasesFor(shapeModule).filter((each) => each !== "Self");
  if (writtenShapeAliases(within, named!.typeName, candidates, false).length === 0) {
    const throughKind = kindModuleInstance(within, shapeModule, scope, aliasesByModule);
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

/** The one path of import aliases `from` reaches module `to` along; none when
 *  there is none, or several. Each module is visited once. */
function importAliasPath(
  from: string,
  to: string,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): string[] | undefined {
  const AMBIGUOUS = null;
  const memo = new Map<string, string[] | undefined | typeof AMBIGUOUS>();
  const pathFrom = (module: string): string[] | undefined | typeof AMBIGUOUS => {
    if (memo.has(module)) return memo.get(module);
    // A module on the walk reaches nothing through itself.
    memo.set(module, undefined);
    const table = aliasesByModule.get(module);
    let found: string[] | undefined | typeof AMBIGUOUS;
    const direct = table?.aliasesFor(to).filter((alias) => alias !== "Self") ?? [];
    if (direct.length > 0) found = direct.length === 1 ? [direct[0]!] : AMBIGUOUS;
    else {
      for (const alias of table?.knownAliases() ?? []) {
        const next = table!.moduleForAlias(alias);
        if (next === undefined || next === module) continue;
        const rest = pathFrom(next);
        if (rest === undefined) continue;
        if (rest === AMBIGUOUS || found !== undefined) {
          found = AMBIGUOUS;
          break;
        }
        found = [alias, ...rest];
      }
    }
    memo.set(module, found);
    return found;
  };
  return pathFrom(from) ?? undefined;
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

/** `body` run with a named-shape layer open on `defs` (`shared` deciding which
 *  shapes the shared registry takes), and what the layer registered. */
function withShapeLayer<T>(
  defs: DefinitionRegistry,
  shared: (id: string) => boolean,
  body: () => T,
): { result: T; registered: ReadonlyMap<string, Record<string, any>> } {
  defs.openShapeLayer(shared);
  let registered: ReadonlyMap<string, Record<string, any>> | undefined;
  try {
    const result = body();
    registered = defs.closeShapeLayer();
    return { result, registered };
  } finally {
    if (registered === undefined) defs.closeShapeLayer();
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
      const held = reader.classIn(shapeInstanceOf(id, within, setup.aliases, setup.aliasesByModule), id, read);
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
    }).result,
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

/** What one configuration decides: the branch each choice takes, and each
 *  input value typed as the literal it holds. */
interface AnalysisConfiguration {
  readonly decisions: Decisions;
  readonly narrowing: InputNarrowing;
  /** The template definitions whose bodies are read lifted outside every run:
   *  the run holds each with its body left out, so no pass of it reads one. */
  readonly liftedBodies?: ReadonlySet<ResourceManifest>;
  /** Set where each declaration's own checks and relation instances are judged
   *  once per key outside the run, and the passes that carry presence
   *  conditions once over the union: the run judges none of them. */
  readonly own?: true;
  /** Set on the registration run of a union: it judges the kind documents'
   *  findings of the registration loop once, for the union's `kindDocuments`
   *  pass, and no keyed run judges them. */
  readonly collectKind?: true;
  /** The value an expression has in this configuration, when it decides it —
   *  what a consumer's value feeding a template's choice is read as. */
  readonly decidedValue?: (holder: ResourceManifest, source: string) => { value: unknown } | undefined;
  /** How CEL sites are judged in this run: none is — the facts of each site's
   *  key in this configuration are read for the stages still judged in it. */
  readonly cel?: {
    readonly mode: "configuration";
    readonly factsOf: (site: string) => RunFacts | undefined;
    /** The typed environments the keys judging the sites were read against. */
    readonly environments: () => Iterable<CelEnvironment>;
  };
  /** What the run is for: the registration every configuration reads, one
   *  configuration, or a branch no configuration takes. */
  readonly run: Exclude<AnalysisRunPurpose, "whole" | "door">;
}

/** The code of a probe placement moves to find where a place is written. */
const PLACEMENT_PROBE = "PLACEMENT_PROBE";

/** A key's environment held to the census, while the census is checked: each
 *  occurrence the door judged is one the census holds at the site's name, and
 *  the requesting site's own is among them. */
function heldToCensus(site: string, census: CensusOccurrences, judged: readonly { engine: string; source: string }[]): void {
  const text = (e: { engine: string; source: string }) => JSON.stringify([e.engine, e.source]);
  const held = new Set(census.all.map(text));
  const stray = judged.find((e) => !held.has(text(e)));
  if (stray) throw new Error(`internal: the door judged '${stray.source}' as the CEL site ${site}, which the census does not hold there.`);
  const met = new Set(judged.map(text));
  if (!census.own.some((e) => met.has(text(e)))) {
    throw new Error(`internal: the CEL site ${site}'s own occurrence is missing from its key's environment.`);
  }
}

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
type ViewEvaluation = (view: ConditionedView, unionKeys: readonly (string | number)[]) => boolean;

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

/** The entry's imports over the union, each where it is present: its
 *  top-level `Telo.Import` documents, then the scoped imports its declarations
 *  write, each anchored at the member inside its holder as the union holds it —
 *  in the order a configuration's {@link entryImports} lists those it holds. */
function heldEntryImports(union: ConditionedExpansion, rootModules: ReadonlySet<string>, scoped: ScopedImportIndex): HeldEntryImport[] {
  const imports = union.declarations.filter((d) => d.manifest.kind === "Telo.Import" && !isScopedImport(d.manifest));
  const held = new Map(imports.map((d) => [d.manifest, d] as const));
  const out: HeldEntryImport[] = entryImports(
    imports.map((d) => d.manifest),
    rootModules,
  ).map((entry) => ({ ...entry, holding: held.get(entry.manifest)! }));
  const written: ScopedImportEntry[] = [];
  for (const [module, byAlias] of scoped) {
    if (rootModules.has(module)) for (const entries of byAlias.values()) written.push(...entries);
  }
  const order = new Map(union.declarations.map((d, i) => [d.manifest, i] as const));
  written.sort(
    (a, b) =>
      (order.get(a.declaration.manifest) ?? -1) - (order.get(b.declaration.manifest) ?? -1) ||
      writtenOrder(a.declaration.manifest, a.unionKeys, b.unionKeys),
  );
  for (const entry of written) {
    const holder = entry.declaration.manifest;
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    out.push({
      manifest: entry.member as unknown as ResourceManifest,
      anchor: {
        alias: entry.place.alias,
        ...(typeof meta?.source === "string" ? { filePath: meta.source } : {}),
        path: pathText(entry.unionKeys),
        resource: { kind: (holder.kind as string | undefined) ?? expansionTagLabel(holder)!, name: String(meta?.name ?? "") },
      },
      holders: scopeHoldersOf(entry.member) ?? [],
      holding: entry.holding,
    });
  }
  return out;
}

/** Which of two places in `declaration`, at union keys, is written first —
 *  the order a walk of the declaration's keys meets them in. */
function writtenOrder(declaration: ResourceManifest, a: readonly (string | number)[], b: readonly (string | number)[]): number {
  let at: unknown = declaration;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [x, y] = [a[i]!, b[i]!];
    if (x !== y) {
      if (typeof x === "number" && typeof y === "number") return x - y;
      const keys = at && typeof at === "object" && !isAlternatives(at) ? Object.keys(at) : [];
      return keys.indexOf(String(x)) - keys.indexOf(String(y)) || compareCodePoints(String(x), String(y));
    }
    at = at && typeof at === "object" && !isAlternatives(at) ? (at as Record<string | number, unknown>)[x] : undefined;
  }
  return a.length - b.length;
}

/** A consumer's expanded body, as the view builder reads it. */
function consumerBody(expansion: ConsumerExpansion | undefined): ConsumerBody | undefined {
  return expansion && { definition: expansion.expansion.definition, refused: expansion.refused };
}

/** What every key's environment reads, built once per analysis: the
 *  registries the registration run filled, the union, name resolution over it,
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
  /** The kind documents and the imports. */
  readonly kindsAndImports: readonly ConditionedDeclaration[];
  readonly writtenRefusals: ReadonlySet<AnalysisDiagnostic>;
  readonly libraryManifests: ReadonlyMap<string, ResourceManifest[]>;
  /** Every key's typed CEL environments, by content. */
  readonly typedEnvironments: TypedEnvironments;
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
  "kindCapability",
  "kindRefSlots",
  "kindSlotAnnotations",
  "kindZoneSlots",
  "kindRules",
  "kindValueTypes",
];

interface ConfigurationAnalysis {
  diagnostics: AnalysisDiagnostic[];
  /** What the registration run found in the kind documents. */
  kindFindings?: AnalysisDiagnostic[];
  /** The refusals whose consequences the run's findings hold only where they
   *  do not: the consumer expansions' and the expansion reader's. */
  refusals: readonly RunRefusals[];
  expansion?: ExpansionReading;
  consumerReads?: readonly { holder: ResourceManifest; source: string }[];
  /** Whether the run's own observed-state index holds a declaration that reports. */
  reportsObservedState?: boolean;
  /** The run's boot order and call graph, while their parity is observed. */
  dependencyParity?: { boot: string[]; edges: string[]; incoming: string[] };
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
    declarations.filter((m) => isModuleKind(m.kind)).map((m) => m.metadata?.name as string),
  );
  return reachedDefinitions(
    declarations,
    scope.definitions!,
    scope.aliases!,
    scope.aliasesByModule ?? new Map(),
    entryModules,
    loadedLibraryDeclarations(declarations, entryModules, libraries),
  );
}

/** The declarations of every library the entry loads. */
function loadedLibraryDeclarations(
  declarations: readonly ResourceManifest[],
  entryModules: ReadonlySet<string>,
  libraries: AnalysisOptions["moduleDocuments"],
): ResourceManifest[] {
  const via = importReach(declarations, entryModules);
  return (libraries ?? []).filter((d) => !entryModules.has(d.module) && via.loads(d)).flatMap((d) => d.manifests);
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
  const rootModules = new Set(manifests.filter((m) => isModuleKind(m.kind)).map((m) => m.metadata?.name as string));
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

/** What a run holds with its body left out: every definition whose body is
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

import { TextLanguageScope, validateTexts } from "./validate-texts.js";
import { textFindings } from "./text-findings.js";
import type { TextFragment } from "./text-slot.js";

/** One schema per text fragment, so the registry's per-schema validator memo
 *  compiles each once. */
const TEXT_FRAGMENT_SCHEMAS: Readonly<Record<TextFragment, Record<string, any>>> = {
  Message: { $ref: manifestFragmentRef("Message") },
  Text: { $ref: manifestFragmentRef("Text") },
  TextCatalog: { $ref: manifestFragmentRef("TextCatalog") },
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


/** A reference constraint a kind's schema writes that names no kind, as a diagnostic. */
function refConstraintDiagnostic(
  issue: RefConstraintIssue,
  defs: DefinitionRegistry,
  moduleDocuments: NonNullable<AnalysisOptions["moduleDocuments"]>,
): AnalysisDiagnostic | undefined {
  // An `unknown` prefix is also what an ALREADY-CANONICAL value looks like
  // (`acme.Store` names a module, not an alias). Now that every kind is
  // registered, the registry separates the two — anything it resolves was
  // canonical, anything it doesn't names nothing at all.
  if (issue.reason === "unknown" && defs.resolve(issue.ref)) return undefined;
  const resource = {
    kind: issue.manifest.kind,
    name: issue.manifest.metadata?.name as string,
  };
  const filePath = (issue.manifest.metadata as { source?: string } | undefined)?.source;
  const data = { resource, filePath, path: issue.path };
  if (issue.annotation === "referrer") {
    // Mirrors ZONE_PROVIDER_UNRESOLVED: a filter naming no kind matches no
    // referrer, so the rule would pass on every manifest while checking
    // nothing — reported at the kind that wrote it, since the consumer
    // cannot see that the check is inert.
    return {
      severity: DiagnosticSeverity.Error,
      code: "REFERRER_RULE_INVALID",
      source: SOURCE,
      message:
        `x-telo-referrer-rules 'referrer: ${issue.ref}' at '${issue.path}' names no kind. ` +
        `The prefix must be an import alias declared in this file's 'imports:' map, ` +
        `'Self' for a kind in this library, or 'Telo' for a built-in. A filter that ` +
        `matches nothing leaves the rule inert. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.annotation === "reachable") {
    // A walk finding no reference of a kind that does not exist checks
    // nothing, while every resource reads as passing it.
    return {
      severity: DiagnosticSeverity.Error,
      code: "RESOURCE_RULE_INVALID",
      source: SOURCE,
      message:
        `x-telo-resource-rules 'reachable.kind: ${issue.ref}' at '${issue.path}' names no kind. ` +
        `The prefix must be an import alias declared in this file's 'imports:' map, ` +
        `'Self' for a kind in this library, or 'Telo' for a built-in. A walk for a kind that ` +
        `does not exist finds nothing, so the rule checks nothing. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.annotation === "resourceRuleKinds" || issue.annotation === "referrerRuleKinds") {
    // `satisfies` against a kind that does not exist holds for nothing, so the
    // rule would judge every declaration as outside the list.
    const family = issue.annotation === "resourceRuleKinds" ? "resource" : "referrer";
    return {
      severity: DiagnosticSeverity.Error,
      code: family === "resource" ? "RESOURCE_RULE_INVALID" : "REFERRER_RULE_INVALID",
      source: SOURCE,
      message:
        `x-telo-${family}-rules 'kinds' entry '${issue.ref}' at '${issue.path}' names no kind. ` +
        `The prefix must be an import alias declared in this file's 'imports:' map, ` +
        `'Self' for a kind in this library, or 'Telo' for a built-in. 'satisfies' against a kind that ` +
        `does not exist holds for nothing. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.annotation === "zone") {
    // Mirrors X_TELO_REF_UNRESOLVED: an unresolvable provider kind would
    // leave the requirement silently unenforced — no provider ever
    // matches a kind that does not exist.
    return {
      severity: DiagnosticSeverity.Error,
      code: "ZONE_PROVIDER_UNRESOLVED",
      source: SOURCE,
      message:
        `x-telo-requires-zone '${issue.ref}' at '${issue.path}' names no kind. The prefix ` +
        `must be an import alias declared in this file's 'imports:' map, 'Self' for a kind ` +
        `in this library, or 'Telo' for a built-in. An unresolvable zone would leave the ` +
        `requirement silently unenforced. Known aliases: ` +
        `${issue.knownAliases?.join(", ") || "(none)"}.`,
      data,
    };
  }
  if (issue.reason === "legacy") {
    return {
      severity: DiagnosticSeverity.Warning,
      code: "X_TELO_REF_LEGACY_IDENTITY",
      source: SOURCE,
      message:
        `x-telo-ref '${issue.ref}' at '${issue.path}' uses the deprecated ` +
        `'<namespace>/<module>#<Kind>' form. Write the target as an alias-qualified kind ` +
        `instead — '<Alias>.<Kind>' for a module declared in this file's 'imports:' map, ` +
        `'Self.<Kind>' for a kind in this library, or 'Telo.<Kind>' for a built-in capability.`,
      data,
    };
  }
  if (issue.reason === "gated") {
    const name = issue.ref.slice(issue.ref.indexOf(".") + 1);
    const module = issue.gate?.module;
    if (module !== undefined && !defs.resolve(`${module}.${name}`)) {
      const libraryDoc = moduleDocuments.find((doc) => doc.module === module)?.manifests.find((doc) => doc.kind === "Telo.Library");
      return {
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: `x-telo-ref at '${issue.path}': ${undeclaredKindMessage(issue.ref, module, name, removedKindReason(libraryDoc, name))}`,
        data,
      };
    }
    return {
      severity: DiagnosticSeverity.Error,
      code: "KIND_NOT_EXPORTED",
      source: SOURCE,
      message:
        `x-telo-ref '${issue.ref}' at '${issue.path}' targets a kind module ` +
        `'${issue.gate?.module}' does not export. Add ` +
        `'${issue.ref.slice(issue.ref.indexOf(".") + 1)}' to that module's exports.kinds. ` +
        `Exported kinds: ${issue.gate?.exported.join(", ") || "(none)"}.`,
      data,
    };
  }
  return {
    severity: DiagnosticSeverity.Error,
    code: "X_TELO_REF_UNRESOLVED",
    source: SOURCE,
    message:
      `x-telo-ref '${issue.ref}' at '${issue.path}' names no kind. The prefix must be an ` +
      `import alias declared in this file's 'imports:' map, 'Self' for a kind in this ` +
      `library, or 'Telo' for a built-in capability. An unresolvable constraint would ` +
      `leave the slot accepting any resource. Known aliases: ` +
      `${issue.knownAliases?.join(", ") || "(none)"}.`,
    data,
  };
}

/** One mapping from a ref-slot issue to a diagnostic — the shape is identical
 *  for the schema-level and the manifest-level (dynamic selector) checks. */
function refSlotIssueDiagnostic(issue: RefSlotIssue): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: issue.code,
    source: SOURCE,
    message: issue.message,
    data: {
      resource: { kind: issue.manifest.kind, name: issue.manifest.metadata?.name as string },
      filePath: (issue.manifest.metadata as { source?: string } | undefined)?.source,
      path: issue.path,
    },
  };
}

/**
 * A schema finding on a `Telo.Definition` / `Telo.Abstract` document that a
 * dedicated check reports instead, so each mistake is one diagnostic: the
 * `capability:` enum (the roster's `CAPABILITY_UNKNOWN` /
 * `CAPABILITY_NOT_DECLARABLE`), the `extends:` pattern (`EXTENDS_MALFORMED`) and
 * rule 8's `throws:` refusal (`THROWS_ON_NON_DISPATCH_CAPABILITY`).
 */
function kindDocumentFindingReportedElsewhere(issue: SchemaIssue): boolean {
  if (issue.path === "capability" || issue.path === "extends") return true;
  if (/^throws\.(inherit|passthrough)$/.test(issue.path) && issue.keyword === "false schema") return true;
  return issue.path === "" && issue.keyword === "if";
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

/** The views of `view`'s consumer beside it that a relation key judging a site
 *  of `view` reads: every one a chain of references aimed between them joins
 *  it to, either way, and one referencing a declaration whose referrers its
 *  classes read. */
function siblingViewsRead(setup: KeySetup, view: ConditionedView, coverage: KeyCoverage): ConditionedView[] {
  const views = setup.viewsByUpstream.get(view.upstream) ?? [];
  const held = new Set(siblingGroupOf(views, view));
  if (coverage.referrers.size > 0) {
    const referencing = viewsReferencing(views);
    for (const name of coverage.referrers) for (const other of referencing.get(name) ?? []) held.add(other);
  }
  held.delete(view);
  if (held.size === 0) return [];
  const order = viewOrder(views);
  return [...held].sort((a, b) => order.get(a)! - order.get(b)!);
}

/**
 * What a key's door reads of a declaration's referrers beyond the references
 * its layers write ({@link DoorForwards}), over what the key normalized: the
 * declaration a drawn-out one was written in, found among the key's parts and
 * regions, and the union's forward views carrying a referrer's reference
 * forward ({@link viewsCarrying}), each held as a region. A view the key does
 * not hold is unanswered, unless the key builds its group's views itself.
 */
function keyDoorForwards(
  setup: KeySetup,
  witness: World,
  /** The key's parts and regions, then the shared layer's parts. */
  parts: readonly { readonly declaration: ConditionedDeclaration; readonly manifests: readonly ResourceManifest[] }[],
  built: ReturnType<typeof buildTemplateForwardViews> | undefined,
): DoorForwards {
  const builtViews = built !== undefined;
  const declarationOf = new Map<ResourceManifest, ConditionedDeclaration>();
  const viewRegion = new Map<ConditionedDeclaration, ResourceManifest>();
  for (const part of parts) {
    for (const m of part.manifests) if (!declarationOf.has(m)) declarationOf.set(m, part.declaration);
    if (setup.views.has(part.declaration) && part.manifests[0] && !viewRegion.has(part.declaration)) viewRegion.set(part.declaration, part.manifests[0]);
  }
  let byName: Map<string, ResourceManifest[]> | undefined;
  const named = (name: string): readonly ResourceManifest[] => {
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
  };
  const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: unknown } | undefined)?.module;
  const parentOf = (m: ResourceManifest): ResourceManifest | undefined => {
    const origin = (m.metadata as { xTeloOrigin?: { parentKind?: string; parentName?: string } } | undefined)?.xTeloOrigin;
    if (!origin?.parentName) return undefined;
    return named(origin.parentName).find((each) => each.kind === origin.parentKind && moduleOf(each) === moduleOf(m));
  };
  /** The declaration of the union `m` stands for, and where in it. */
  const placeOf = (m: ResourceManifest): { declaration: ConditionedDeclaration; within: (string | number)[] } | undefined => {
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
  const viewOf = new Map<ResourceManifest, ConditionedView>();
  for (const [view, region] of viewRegion) viewOf.set(region, view as ConditionedView);
  return {
    parentOf,
    entryOf: (m) => {
      const entry = built?.entryOf(m);
      if (entry) return { entryKind: entry.entryKind, entryName: entry.entryName, consumer: entry.root };
      const view = viewOf.get(m);
      if (!view) return undefined;
      // A consumer written inside a declaration is reported where that one is.
      return { entryKind: view.entryKind, entryName: view.entryName, consumer: (view.consumer.declaredIn ?? view.consumer).manifest };
    },
    viewsOf: (referrer, path) => {
      const at = placeOf(referrer);
      if (!at) return [];
      const out: ReferringSlot[] = [];
      for (const { view, carried } of viewsCarrying(setup.union, at.declaration, at.within, [[...at.within, ...parseKeys(path)]], witness)) {
        if (!setup.parts.presentAt(view, witness)) continue;
        const region = viewRegion.get(view);
        if (!region) {
          if (builtViews) continue;
          return undefined;
        }
        for (const unionKeys of carried) {
          const place = placeByUnionKeys(setup.union, view, unionKeys, witness);
          if (place.present) out.push({ manifest: region, path: pathText(place.at) });
        }
      }
      return out;
    },
  };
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
 *  classes read. Read `whole` (the reference side) or `byNameWhole` (by-name
 *  parity's), those are held whole too. */
function keySelection(
  setup: KeySetup,
  declaration: ConditionedDeclaration,
  coverage: KeyCoverage,
  whole = false,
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
  if (!whole) return { declarations, byName, wholeByName };
  declarations.push(...byName.keys());
  return { declarations, byName: new Map(), wholeByName };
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

/** What a declaration's own checks read: the registries, the declarations
 *  named through requests, and what the configuration decides of the declaring
 *  module's inputs. */
interface OwnCheckWorld {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
  readonly libraries: LibraryDeclarations | undefined;
  /** The names a CEL call's receiver may be, per declaring module. */
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  /** What each expression was typed as, by the key judging it. */
  readonly celFacts: CelFactMaps;
  /** Each imported library's full documents. */
  readonly moduleDocuments: NonNullable<AnalysisOptions["moduleDocuments"]>;
  /** The child applications the loader followed, by declaring file and source. */
  readonly applicationSources: NonNullable<AnalysisOptions["applicationSources"]>;
  /** Which definition a declaration's own checks read. */
  readonly declaredScope: DeclaredDefinitionScope;
  readonly validationSchemaFor: (definition: ResourceDefinition) => Record<string, any>;
  readonly projectionScope: ProjectionScope;
  readonly narrowing: InputNarrowing | undefined;
  readonly validator: ShapeAwareValidator;
  readonly valueSchemaHost: ValueSchemaHost;
  readonly types: DeclarationRequests;
  /** The names a declaration writes and its steps', judged. */
  readonly identifierNames: (m: ResourceManifest) => OwnFinding[];
  /** The documents of the libraries the module documents carry, whose text keys
   *  are judged with them. */
  readonly libraryModules: ReadonlySet<string>;
  /** The scoped `Telo.Import` a kind's alias names, which names no module: its
   *  place, or — where which one is present varies — the alias, decided where
   *  the finding is emitted. */
  readonly scopedImportNamed: (m: ResourceManifest) => ScopedImportReading | undefined;
  /** `m` as written, where it is the root of what a key judges. */
  readonly rawOf: (m: ResourceManifest) => ResourceManifest | undefined;
  /** Every declaration a key judges, where `m` is the root of what it judges. */
  readonly groupOf: (m: ResourceManifest) => readonly ResourceManifest[] | undefined;
  /** Whether the declarations of this world are a configuration run's. */
  readonly inConfigurationRun: boolean;
  /** A sub-verdict's position: the declaration is held to the shape its
   *  reference names there, and to nothing else. */
  readonly focus?: { readonly ref: string; readonly at: readonly (string | number)[] };
  /** How a key's door fills `m`'s defaults, where it stands boundaries in. */
  readonly creation?: (m: ResourceManifest) => OwnCreation | undefined;
}

/** How the walk filling a declaration's defaults meets the boundaries a key's
 *  door stands in. */
interface OwnCreation {
  /** What a sub-verdict's holder filled at its position before reaching it;
   *  `way`, where its door holds nothing of the position, which the holder
   *  filled whole: the way to it is written empty first. */
  readonly prefill?: { readonly at: readonly (string | number)[]; readonly fill: BoundaryFill; readonly way?: boolean };
  /** Only what the walk reaches is asked for: nothing is validated. */
  readonly discover: boolean;
  /** `prepare`, each boundary's fill written where the walk reaches its stand-in. */
  filling<T>(prepare: () => T): T;
  /** Told the schema the value was filled against, as handed and as filled. */
  prepared(schema: Record<string, any>, handed: unknown, filled: unknown): void;
}

/** One own-check finding and the place its check judged: where a keyword is
 *  evaluated — a missing member's parent for `required` — else its own. */
interface OwnFinding {
  readonly diagnostic: AnalysisDiagnostic;
  readonly judgedAt: string;
}

/** Every literal an import supplies, held to the entry its library declares. */
function importInputFindings(world: OwnCheckWorld, m: ResourceManifest): OwnFinding[] {
  reportOwnStage("importInputs", world.inConfigurationRun);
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
      reportOwnStage("referenceForms", world.inConfigurationRun);
      return validateInstanceReferenceForms([raw], world.defs, world.aliases, world.aliasesByModule).map((d) => {
        const site = formSiteOf(d);
        return asOwnFinding(site ? { ...d, data: { ...(d.data as object), ownForm: site } as DiagnosticData } : d);
      });
    },
  ],
  [
    "includePlacement",
    (world, m) => {
      reportOwnStage("includePlacement", world.inConfigurationRun);
      return validateIncludePlacement([m]).map(asOwnFinding);
    },
  ],
  [
    "untaggedInterpolation",
    (world, m) => {
      reportOwnStage("untaggedInterpolation", world.inConfigurationRun);
      return untaggedInterpolationInManifests([m], world.rootModules).map(asOwnFinding);
    },
  ],
  [
    "applicationInputs",
    (world, m) => {
      const group = world.groupOf(m);
      if (!group) return [];
      reportOwnStage("applicationInputs", world.inConfigurationRun);
      return validateApplicationInputs(group, world.rootModules, world.applicationSources, applicationInputsScope(world)).map(asOwnFinding);
    },
  ],
  ["importInputs", (world, m) => importInputFindings(world, m)],
  [
    "importAndSinkLogging",
    (world, m) => {
      reportOwnStage("importAndSinkLogging", world.inConfigurationRun);
      return validateImportAndSinkLogging([m], world.defs, world.aliases, world.aliasesByModule).map(asOwnFinding);
    },
  ],
  [
    "callableInstances",
    (world, m) => {
      reportOwnStage("callableInstances", world.inConfigurationRun);
      return validateCallableInstances([m], world.defs, world.aliases, world.aliasesByModule, world.rootModules).map(asOwnFinding);
    },
  ],
  [
    "valueTypeSlots",
    (world, m) => {
      const raw = world.rawOf(m);
      if (!raw) return [];
      reportOwnStage("valueTypeSlots", world.inConfigurationRun);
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
      reportOwnStage("shapeRefSlots", world.inConfigurationRun);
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
  reportOwnStage("contractInputsForm", world.inConfigurationRun);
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

function duplicateSchemaIdDiagnostic(m: ResourceManifest, ownModule: string, typeName: string): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "DUPLICATE_SCHEMA_ID",
    source: SOURCE,
    message:
      `Type '${typeName}' collides with the kind '${ownModule}.${typeName}': both claim the ` +
      `schema id '${canonicalTypeSchemaId(ownModule, typeName)}'. A '$ref' to it would ` +
      `resolve to the kind's schema. Rename one of them.`,
    data: {
      resource: { kind: m.kind, name: typeName },
      filePath: (m.metadata as { source?: string } | undefined)?.source,
      path: "metadata.name",
    },
  };
}

/** `x-telo-text-keys` outside a kind's `schema:` on a document the entry's own
 *  modules write. A library's own documents are judged with the module documents. */
function textKeysPlacementFindings(world: OwnCheckWorld, m: ResourceManifest): AnalysisDiagnostic[] {
  reportOwnStage("textKeysPlacement", world.inConfigurationRun);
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
  return inheritedCapability(world.defs.resolve(canonicalKind), (k) => world.defs.resolve(k)) === "Telo.Type" ? scope : undefined;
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

/** What a declaration's `kind` says of it: no kind or name, a kind its module
 *  does not export or does not import, one nothing declares, an abstract one, a
 *  deprecated one. */
function declarationKindFindings(world: OwnCheckWorld, m: ResourceManifest, declared: DeclaredDefinition): AnalysisDiagnostic[] {
  reportOwnStage("kindSite", world.inConfigurationRun);
  const { defs, aliases, aliasesByModule, rootModules } = world;
  const filePath = (m.metadata as { source?: string } | undefined)?.source;
  const resource = { kind: m.kind, name: m.metadata?.name as string };
  const found = (diagnostic: AnalysisDiagnostic): AnalysisDiagnostic[] => [diagnostic];
  switch (declared.status) {
    case "missing":
      return found({
        severity: DiagnosticSeverity.Error,
        code: "MISSING_KIND_OR_NAME",
        source: SOURCE,
        message: "Resource is missing required 'kind' or 'metadata.name' field.",
        data: { filePath, path: declared.path },
      });
    case "gated":
      return found({
        severity: DiagnosticSeverity.Error,
        code: "KIND_NOT_EXPORTED",
        source: SOURCE,
        message:
          `Kind ${quoteKind(`${declared.module}.${m.kind.slice(m.kind.indexOf(".") + 1)}`, undefined, m.kind)} is not exported by module '${declared.module}'. ` +
          `Add '${m.kind.slice(m.kind.indexOf(".") + 1)}' to that module's exports.kinds ` +
          `to make it importable. Exported kinds: ${declared.exported.join(", ") || "(none)"}.`,
        data: { resource, filePath, path: "kind" },
      });
    case "undeclared": {
      const libraryDoc = world.moduleDocuments
        .find((doc) => doc.module === declared.module)
        ?.manifests.find((doc) => doc.kind === "Telo.Library");
      return found({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: undeclaredKindMessage(m.kind, declared.module, declared.name, removedKindReason(libraryDoc, declared.name)),
        data: { resource, filePath, path: "kind" },
      });
    }
    case "unimported": {
      // The kernel resolves an entry-module resource's kind through that module's
      // own aliases alone, so a module another module imports is not reachable by
      // its name from here, however the registry keys its definitions.
      const { prefix, ownAliases } = declared;
      const suffix = m.kind.slice(prefix.length + 1);
      const repair =
        ownAliases.length > 0
          ? `This module imports it as '${ownAliases[0]}' — write '${ownAliases[0]}.${suffix}'.`
          : `It is loaded through another module's imports, which does not make its kinds ` +
            `available here — add it to this module's 'imports:'.`;
      return found({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message:
          `Kind '${m.kind}': no module imported with alias '${prefix}' in this module. ` +
          `${repair} Known aliases: ${aliases.knownAliases().join(", ") || "(none)"}.`,
        data: {
          resource,
          filePath,
          path: "kind",
          ...(ownAliases.length > 0
            ? { suggestedKind: `${ownAliases[0]}.${suffix}`, fix: { replacement: `${ownAliases[0]}.${suffix}` } }
            : {}),
        },
      });
    }
    case "builtin-vocabulary":
      // Registered nowhere on purpose; say what the document is rather than
      // suggesting a kind of a similar spelling.
      return found({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: BUILTIN_VOCABULARY_NOT_A_MODULE,
        data: { resource, filePath, path: "kind" },
      });
    case "undefined": {
      // Worded by the scoped-import index's reader, which decides where each wording holds.
      const scopedImport = world.scopedImportNamed(m);
      const worded = (diagnostic: AnalysisDiagnostic) => found(stampedIn("scopedImportKinds", diagnostic));
      if (scopedImport && "place" in scopedImport) {
        return worded({
          severity: DiagnosticSeverity.Error,
          code: "UNDEFINED_KIND",
          source: SOURCE,
          message: scopedImportKindMessage(m.kind, scopedImport.place),
          data: { resource, filePath, path: "kind" },
        });
      }
      const suggestedKind = computeSuggestKind(m.kind, aliases, defs);
      const hint = suggestedKind ? ` Did you mean '${suggestedKind}'?` : "";
      return worded({
        severity: DiagnosticSeverity.Error,
        code: "UNDEFINED_KIND",
        source: SOURCE,
        message: `No Telo.Definition found for kind '${m.kind}'.${hint}`,
        // `suggestedKind` is kept beside the generic `fix` because it names
        // what the replacement IS; the fix is how to apply it.
        data: {
          resource,
          filePath,
          path: "kind",
          suggestedKind,
          ...(suggestedKind ? { fix: { replacement: suggestedKind } } : {}),
          ...(scopedImport ? { scopedImportOf: { ...scopedImport, kind: m.kind } } : {}),
        },
      });
    }
    case "not-instantiable": {
      // An abstract names a CONTRACT for reference slots, not something to
      // instantiate — the kernel refuses it outright at `create()`. Reported at
      // the declaration, with the kernel's hint: the concrete implementations
      // this analysis holds, spelled through the aliases this scope has, or the
      // reason there are none.
      const canonical = declared.resolvedKind ?? m.kind;
      const impls = userFacingImplementationsOf(canonical, declared.scopeResolver ?? aliases, defs);
      const kindInfo = quoteKind(canonical, undefined, m.kind);
      const hint = impls.length
        ? `instantiate a concrete implementation: ${impls.join(", ")}`
        : "no concrete implementations are registered — import a module that provides one";
      return found({
        severity: DiagnosticSeverity.Error,
        code: "ABSTRACT_KIND_INSTANTIATED",
        source: SOURCE,
        message: `Kind ${kindInfo} is abstract and cannot be instantiated directly; ${hint}.`,
        data: { resource, filePath, path: "kind" },
      });
    }
    case "ok": {
      // A kind its own author marked `metadata.deprecated` still works exactly as
      // it did, so this is a WARNING at the line that has to change. It reads the
      // kind THIS resolution found — alias- and gate-aware and scope-dependent —
      // and is entry-module-scoped: a library's internal use of a kind its own
      // author deprecated is that author's concern. No `DiagnosticFix`: `replacedBy`
      // names a kind through the DECLARING module's aliases, and a kind swap is not
      // a whole-value replacement.
      const { definition, ownModule } = declared;
      const deprecation = readDeprecation(definition.metadata);
      if (!deprecation || (ownModule && !rootModules.has(ownModule))) return [];
      // Resolved in the declaring library's scope, then spelled for the file the
      // warning lands in: `Self.Thing` means nothing there.
      const declaringScope =
        scopeResolverForModule((definition.metadata as { module?: string } | undefined)?.module, rootModules, aliasesByModule) ?? aliases;
      const replacement = deprecation.replacedBy
        ? quoteKindFor(m, declaringScope.resolveKind(deprecation.replacedBy) ?? deprecation.replacedBy)
        : undefined;
      return found({
        severity: DiagnosticSeverity.Warning,
        code: "DEPRECATED_KIND",
        source: SOURCE,
        // Warning-grade AND a deprecation: the severity says it must eventually be
        // dealt with, the tag says what it is, and an editor strikes the kind
        // through on the strength of the second.
        tags: [DiagnosticTag.Deprecated],
        message: `Kind ${quotedKindOf(m)} is deprecated: ${deprecation.reason}` + (replacement ? ` Use ${replacement} instead.` : ""),
        data: { resource, filePath, path: "kind" },
      });
    }
    default:
      return [];
  }
}

/** The alias tables a load-time pass over `manifests` spells kinds in: the
 *  registry's, the modules `manifests` declare being its roots. */
function registryKindScopes(registry: AnalysisRegistry, manifests: readonly ResourceManifest[]): KindScopes {
  const ctx = registry._context();
  return {
    aliases: ctx.aliases ?? new AliasResolver(),
    aliasesByModule: ctx.aliasesByModule ?? new Map(),
    rootModules: new Set(manifests.filter((m) => isModuleKind(m.kind)).map((m) => m.metadata?.name as string)),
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
    message: `${printedKindOf(identity)}/${name}: ${message}`,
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
    message: schemaNestingExceededMessage(`${printedKindOf(identity)}/${name}`, place, unfinished),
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

/** How a known-values pointer is followed through the kind a kind document
 *  declares: from its effective schema, across each reference slot into the
 *  kinds the slot accepts, read in the document's module. */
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
        const schema = scope.defs.effectiveSchemaOf(scope.defs.resolve(aliases.resolveKind(kind) ?? kind)) as
          | Record<string, any>
          | undefined;
        if (!schema) return undefined;
        schemas.push(schema);
      }
      return schemas;
    },
  };
}
const TEMPLATE_DOCUMENTS: ReadonlySet<string> = new Set(["Telo.Definition"]);

/** What each relation of a template definition's entry points reads beside
 *  its anchor: the dispatch target and the body naming it, or the contract
 *  its `result:` is mapped onto. */
const TEMPLATE_TARGET_READS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  inputs: [["invoke"], ["provide"], ["resources"]],
  result: [["invoke"], ["provide"], ["outputType"], ["extends"], ["capability"]],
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
  // evaluated; the capability is inherited along `extends`.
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
      for (const [key, field] of Object.entries(node as Record<string, unknown>)) {
        if (key !== String(anchor[depth])) members[key] = shallowMember(field);
      }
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
): RelationReaderScope {
  return {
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
  const readerScope = directReaderScope(m, env.declaredScope, libraries, env.moduleCallNames, (module) => env.namesIn(module));
  const out: RelationFinding[] = [];
  for (const instance of reader.instances(region, readerScope)) {
    const reads = reader.reads(instance, region, readerScope);
    const declared = reads.places.map((keys) => pathText(keys));
    const refuse = (what: string): never => {
      throw new Error(`internal: the ${group} rule of ${m.kind}/${m.metadata?.name} asked for ${what}, which it does not read.`);
    };
    const door: RelationDoor = {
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
        const within = isAtOrAbove(instance.anchor, keys) || reads.places.some((place) => isAtOrAbove(place, keys));
        if (!reads.facts || !within) refuse(`what the expression at '${pathText(keys)}' was typed as`);
        return relationFactsIn(env.celFacts, m, pathText(keys));
      },
      enclosing: () => {
        if (!reads.enclosing) refuse("what encloses its anchor");
        return enclosingOf(m, instance.anchor);
      },
      narrowing: env.narrowing,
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
    const judgement = reader.judge(instance, { identity: region.identity, anchor: instance.anchor, value: valueAtKeys(m, instance.anchor), door });
    out.push(...resolveJudgement(judgement, (plan) => judgePlan(plan, defs), defs));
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
  configurationRun: boolean,
): AnalysisDiagnostic[] {
  const judged = (manifests: readonly ResourceManifest[]) =>
    writtenNestedStampPlaces(manifests, scope.defs, scope.aliases, scope.aliasesByModule);
  reportDocumentStage("nestedStamps", configurationRun);
  const out = judged(written)
    .filter((place) => isEntryOwned(place.root, rootModules) && !isForwardedDeclaration(place.root))
    .map(nestedStampDiagnostic);
  if (libraries.length > 0) {
    reportDocumentStage("libraryNestedStamps", configurationRun);
    out.push(...dependencyNestedStampDiagnostics({ libraries, rootModules, reach, judged }));
  }
  return inFamily("expansion", out);
}

const scopeFieldsByDefinition = new WeakMap<object, readonly string[]>();

/** The top-level fields a declaration of `holder`'s kind declares a scope at
 *  (`x-telo-scope`), its kind read in the module that declared it. */
function scopeFieldsOf(
  defs: DefinitionRegistry,
  holder: { readonly kind: unknown; readonly metadata: unknown },
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): readonly string[] {
  if (typeof holder.kind !== "string") return [];
  const definition = definitionInScope(defs, holder.kind, holder.metadata as Record<string, unknown> | undefined, aliases, aliasesByModule);
  if (!definition) return [];
  let known = scopeFieldsByDefinition.get(definition as unknown as object);
  if (!known) {
    const schema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
    const properties = (schema?.properties ?? {}) as Record<string, unknown>;
    known = Object.keys(properties).filter((field) => {
      const node = properties[field];
      return !!node && typeof node === "object" && "x-telo-scope" in node;
    });
    scopeFieldsByDefinition.set(definition as unknown as object, known);
  }
  return known;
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

const dispatchReadsByRegistry = new WeakMap<DefinitionLookup, Map<string, ReferentReads>>();

/**
 * What a dispatch to a declaration reads in it, its `direction` contract
 * typing the call: what that contract reads (`contractReads`, the kind's
 * resolved along `extends`), the value slot its kind derives an output
 * contract from, and, for a step, the fields declaring a re-attempt — read off
 * the declaration it resolves to, never the kind stamped on the reference. One
 * function per registry and form, so a declaration read twice is read once.
 */
function dispatchContractReads(
  direction: ContractDirection,
  scope: Pick<RelationReaderScope, "defs" | "aliases">,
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
      ...(retry && referent.schema ? retryFieldsOf(referent.schema).map((field) => ({ kind: "value" as const, keys: [field] })) : []),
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
  scope: Pick<RelationReaderScope, "defs" | "aliases">,
  retry = false,
): RelationTarget | undefined {
  // A reference resolving to nothing here is read too: what it resolves to is
  // the read, wherever it does.
  if (!isResolvedReference(reference) && !isRefSentinel(reference)) return undefined;
  return { at, hop: "resolved", reads: dispatchContractReads(direction, scope, retry), transitive: false };
}

/**
 * What a template definition's top-level `inputs:` reads depending on what
 * its dispatch slots and body hold: the body entry dispatched — found by the
 * one reader the template call site finds it with — read for its input
 * contract under its kind, beneath the entry.
 */
function templateDispatchRead(identity: DeclarationIdentity, scope: ContractScopes): DependentRead {
  return (place): DependentReads => {
    const md: Record<string, any> = {
      kind: identity.kind,
      metadata: identity.metadata,
      invoke: place(["invoke"]),
      provide: place(["provide"]),
      resources: place(["resources"]),
    };
    for (const slot of ["invoke", "provide"] as const) {
      const target = dispatchTargetOf(md, slot);
      if (!target?.entry) continue;
      const index = (md.resources as unknown[]).indexOf(target.entry);
      const definition = moduleScopedDefResolver<ResourceDefinition>(scope.defs, scope.aliases, {
        aliasesByModule: scope.aliasesByModule,
        rootModules: scope.rootModules as Set<string>,
        libraries: scope.libraries,
      }).in(target.kind, identity.metadata.module as string | undefined);
      const kindContract = definition ? effectiveContractField(definition, rootDefResolver(scope), "inputType") : undefined;
      return declaredReads(
        contractReads(
          "inputType",
          target.entry,
          kindContract,
          definition as Record<string, any> | undefined,
          scope.defs.effectiveKindOf(definition)?.projectionDeclarer,
        ),
        ["resources", index],
      );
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
function referenceWalkOf(holder: ResourceManifest, scope: Pick<RelationReaderScope, "defs" | "aliases" | "aliasesByModule">) {
  const out = {
    definition: undefined as ResourceDefinition | undefined,
    sites: [] as (Parameters<NonNullable<ManifestVisitor["onRef"]>>[0] & { keys: (string | number)[] })[],
    scopeEntries: [] as { path: string; refName: string; keys: (string | number)[] }[],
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
      },
      onRef: (e) => out.sites.push({ ...e, keys: parseKeys(e.concretePath) }),
      onSchemaFrom: (e) => out.schemaFrom.push({ ...e, keys: parseKeys(e.concretePath) }),
    },
    { aliases: scope.aliases, aliasesByModule: scope.aliasesByModule, skip: isKindDocument, expand: true },
  );
  return out;
}

/** A target the reference checks resolve a name to: what Phase 3 holds by
 *  name — no kind document, import or dependency's code. */
function isResolutionTarget(m: ResourceManifest | undefined): m is ResourceManifest {
  return !!m?.metadata?.name && !isKindDocument(m) && m.kind !== "Telo.Import" && !isForwardedDeclaration(m);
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

/** What one reference site is judged against, through a door. */
function referenceSiteScopeOf(door: RelationDoor): ReferenceSiteScope {
  let slots: CallableSlotContext | undefined;
  return {
    registry: door.defs,
    aliases: door.aliases,
    aliasesByModule: door.aliasesByModule,
    moduleLoaded: (module) => door.moduleLoaded(module),
    exportedIn: (name, module, importPath) => {
      const found = door.requests.names.inModule(name, module, importPath);
      return found && isExportTarget(found) ? found : undefined;
    },
    resolveLocal: (name, module, within) => {
      const found = door.requests.names.resolve(name, module, within);
      return isResolutionTarget(found) ? found : undefined;
    },
    boundIn: door.requests.names,
    callableSlots: () => {
      if (!slots) {
        slots = {
          resources: door.requests.kindDocuments(),
          registry: door.defs,
          resolveDef: (kind) => door.defs.resolve(kind) ?? door.defs.resolve(door.aliases.resolveKind(kind) ?? kind),
          functions: door.callables,
        };
      }
      return slots;
    },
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
  const site = referenceWalkOf(region.holder as ResourceManifest, scope).sites.find((each) => pathText(each.keys) === pathText(anchor));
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
    const metadata = (item as { metadata?: { name?: unknown; xTeloOrigin?: unknown } } | null)?.metadata;
    const name = metadata?.name;
    if (typeof name !== "string") {
      if (name !== undefined) dynamic = true;
      return;
    }
    names.push(name);
    if (!index.has(name) && typeof (item as { kind?: unknown }).kind === "string") index.set(name, i);
    if (metadata!.xTeloOrigin) extracted.add(name);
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
    narrowing: door.narrowing,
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
    const { exercise: _exercise, failure: _failure, ...verdict } = report;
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
    message: `${printedKindOf(identity)}/${String(identity.metadata.name)}: ${message}`,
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
  if (!isRefSentinel(value)) return [];
  const target = refSentinelTarget(value);
  if (!target || (target.alias && target.alias !== "Self")) return [];
  const list = door.place(["resources"]);
  const siblings = bodySiblingsOf(list, subject.module);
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
            scope: moduleAliasScope(identity.metadata, door.aliases, door.aliasesByModule),
          },
        ]
      : target.indexes.length > 0 || siblings.names.includes(target.name) || siblings.dynamic
        ? []
        : bodyReachIn(door, target.name, subject.module).map((referent) => ({
            referent,
            scope: moduleAliasScope(referent.metadata, door.aliases, door.aliasesByModule),
          }));
  const kinds = [...new Set(site.refs.flatMap((ref) => ref.slot.kinds))];
  const slots = referenceSiteScopeOf(door).callableSlots;
  return mapJudgement(
    joinJudgements(referents.map(({ referent, scope }) => referentKindErrors(referent, value.source, kinds, door.defs as DefinitionRegistry, scope, slots, moduleAliasScope(identity.metadata, door.aliases, door.aliasesByModule)))),
    (verdicts) => [
      ...unknown,
      ...verdicts
        .filter((errors) => errors.length > 0)
        .map((errors) =>
          bodyFinding(identity, door.rootModules, "REFERENCE_KIND_MISMATCH", bodyReferenceKindMessage(site.path, subject.label, errors), path),
        ),
    ],
  );
}

/** What a reference site of a body entry reads: the entry's identity, the
 *  body's entries read by name, the names its target may have meant by
 *  presence, and the kind of what a bare `!ref` names. */
function bodyReferenceReads(instance: RelationInstance, region: RelationRegion, scope: RelationReaderScope): RelationReads {
  const subject = bodySubjectAt(region.identity, region.holder, instance.anchor)!;
  const value = region.valueAt(instance.anchor);
  if (!isRefSentinel(value)) return bodySubjectReads({ places: [] }, subject, scope, false);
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
  if (!subject || !isRefSentinel(value)) return [];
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
    .filter((slot) => !(slot.tag === "cel" && isBindingForward(slot.source, bindingsAt?.(`${prefix}.${slot.path}`) ?? [])))
    .map((slot) =>
      bodyFinding(
        identity,
        door.rootModules,
        "REF_SLOT_COMPUTED",
        refSlotComputedReason(slot, { at: `on ${subject.label}`, forwardable: true }),
        `${prefix}.${slot.path}`,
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
function ruleConditionsOf(document: unknown): { anchor: (string | number)[]; condition: string; code: string }[] {
  const schema = (document as { schema?: unknown } | null)?.schema;
  const out: { anchor: (string | number)[]; condition: string; code: string }[] = [];
  for (const [annotation, raw, code] of [
    [RESOURCE_RULES_ANNOTATION, readRawResourceRules(schema), "RESOURCE_RULE_INVALID"],
    [REFERRER_RULES_ANNOTATION, readRawReferrerRules(schema), "REFERRER_RULE_INVALID"],
  ] as const) {
    if (!Array.isArray(raw)) continue;
    raw.forEach((entry, index) => {
      const condition = entry && typeof entry === "object" ? celSourceOf((entry as { condition?: unknown }).condition) : undefined;
      if (condition) out.push({ anchor: ["schema", annotation, index, "condition"], condition, code });
    });
  }
  return out;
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
      const site = walk.sites.find((each) => each.concretePath === path);
      if (!site) return [];
      reportConditionedPass("references", false);
      const computed = computedReferencePaths(subject, walk.definition, door.defs, door.aliases, door.aliasesByModule).has(path);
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
        namedShapeReferenceSites(region.holder as ResourceManifest, scope.rootModules, scope).map((site) => site.keys),
        region,
      ),
    reads: (instance, region, scope) => {
      const site = namedShapeReferenceSites(region.holder as ResourceManifest, scope.rootModules, scope).find(
        (each) => pathText(each.keys) === pathText(instance.anchor),
      );
      return { places: [], scopes: true, ...(site ? { shapes: [site.name] } : {}) };
    },
    judge: (instance, { value, door }) => {
      const subject = door.subject();
      const site = namedShapeReferenceSites(subject, door.rootModules, door).find(
        (each) => pathText(each.keys) === pathText(instance.anchor),
      );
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
  // A scope entry written as a reference rather than declared inline.
  scopeEntries: {
    instances: (region, scope) =>
      referencesJudged(region.identity)
        ? uniqueAnchors(referenceWalkOf(region.holder as ResourceManifest, scope).scopeEntries.map((entry) => entry.keys), region)
        : [],
    reads: () => ({ places: [] }),
    judge: (instance, { identity, value }) => {
      reportConditionedPass("references", false);
      const path = pathText(instance.anchor);
      const refName = isRefSentinel(value) ? value.source : String((value as { name?: unknown } | undefined)?.name);
      return scopeEntryDiagnostics(identityManifest(identity), [{ path, refName }]).map((diagnostic) => ({ diagnostic: stampedIn("references", diagnostic), judgedAt: path }));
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
      reportConditionedPass("references", false);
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
      const site = referenceWalkOf(region.holder as ResourceManifest, scope).schemaFrom.find(
        (each) => pathText(each.keys) === pathText(instance.anchor),
      );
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
      const site = referenceWalkOf(subject, door).schemaFrom.find((each) => each.concretePath === path);
      if (!site) return [];
      reportConditionedPass("references", false);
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
      const sites = scope.defs.referenceSites(region.holder as ResourceManifest, scope.aliases, scope.aliasesByModule);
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
      const site = door.defs.referenceSites(holder, door.aliases, door.aliasesByModule).find((each) => each.path === path);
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
      const sites = scope.defs.referenceSites(region.holder as ResourceManifest, scope.aliases, scope.aliasesByModule);
      return uniqueAnchors(
        sites.filter((site) => slotHolderInputs(site) !== undefined).map((site) => site.keys),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const target = dispatchTarget(region.valueAt(instance.anchor), instance.anchor, "inputType", scope);
      return { places: [], scopes: true, ...(target ? { targets: [target] } : {}) };
    },
    judge: (instance, { identity, value, door }) => {
      const holder = anchorHolder(identity, instance.anchor, value);
      const path = pathText(instance.anchor);
      const site = door.defs.referenceSites(holder, door.aliases, door.aliasesByModule).find((each) => each.path === path);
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
      return { places: [], scopes: true, ...(targets.length > 0 ? { targets } : {}) };
    },
    judge: (instance, { identity, value, door }) => {
      const holder = anchorHolder(identity, instance.anchor, value);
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
        for (const site of door.defs.referenceSites(m, door.aliases, door.aliasesByModule)) {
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
            message: `${printedKindOf(found.manifest)}/${meta?.name as string}: ${found.message}`,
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
      for (const site of scope.defs.referenceSites(region.holder as ResourceManifest, scope.aliases, scope.aliasesByModule)) {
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
        places: instance.related ?? [],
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
        const holder = anchorHolder(identity, instance.anchor, value);
        const path = pathText(instance.anchor);
        const reached = door.defs.referenceSites(holder, door.aliases, door.aliasesByModule).find((each) => each.path === path);
        if (values === undefined) {
          // No map is written: judged as the default its property declares.
          site = reached && omittedSlotCallSite(reached, manifest as Record<string, any>, ctx);
        } else if (values && typeof values === "object" && !Array.isArray(values)) {
          site = callSiteAt("slot", pathText(inputsKeys), values as Record<string, any>, value as Record<string, any>, manifest as Record<string, any>, ctx);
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
      return accessorProblems({ site, path, keys: [...instance.anchor], value, bindings: accessorBindingNamesAt(sites, path) })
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
        // An input contract's annotations other than the known values are read
        // by nothing here; those are held to the kind declaring the contract.
        const inline = inlineContractSchema(value);
        if (!inline) return [];
        return asking((ask) =>
          knownValuesAnnotationProblems(inline.schema, inline.at, ask.shape, reach).map((problem) =>
            relationFindingAt(identity, "SCHEMA_VIOLATION", problem.message, problem.path),
          ),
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
          .filter(({ condition }) => conditionModuleCalls(condition, names).length > 0)
          .map(({ anchor }) => anchor),
        region,
      );
    },
    reads: (instance, region, scope) => {
      const source = celSourceOf(region.valueAt(instance.anchor));
      return { places: [], calls: source ? conditionModuleCalls(source, scope.moduleNames(region.identity)) : [] };
    },
    judge: (instance, { identity, value, door }) => {
      const source = celSourceOf(value);
      const code = ruleConditionsOf(door.subject()).find((rule) => pathText(rule.anchor) === pathText(instance.anchor))?.code;
      if (!source || !code) return [];
      const path = pathText(instance.anchor);
      const subject = door.subject();
      return conditionCallRefusals(source, door.moduleNames(identity), (qualified) => door.callables.ofCall(subject, qualified)).map(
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
    instances: (region) => fieldInstances(region, TEMPLATE_DOCUMENTS, ["inputs", "result"]),
    // `inputs:` reads the dispatched entry's input contract, found through
    // its dispatch slots; `result:` the named shapes its output contract names.
    reads: (instance, region, scope) =>
      instance.anchor[0] === "inputs"
        ? { places: TEMPLATE_TARGET_READS.inputs!, dependent: templateDispatchRead(region.identity, scope) }
        : { places: TEMPLATE_TARGET_READS.result!, targets: [identityTarget(["outputType"])] },
    judge: (instance, input) => templateTargetChecks(instance.anchor[0] as "inputs" | "result", input),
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

/** Where the place at `keys` of a lifted template definition normalized with
 *  its body as `variant` decides it (`normalized`) is written: an entry inline
 *  normalization drew out of another followed back to it. */
function writtenBodyKeys(normalized: ResourceManifest, variant: DefinitionProjection, keys: readonly (string | number)[]): (string | number)[] {
  return parseKeys(variant.expansion.relocate(pathText(projectedBodyKeys(normalized, keys))));
}

/** Where the place at `keys` of a normalized template document stands in the
 *  document as projected: an entry inline normalization drew out of another
 *  followed back to its place in that entry, as {@link positionsOf} places a
 *  declaration drawn out of a top-level one. Any other place is its own. */
function projectedBodyKeys(holder: unknown, keys: readonly (string | number)[]): readonly (string | number)[] {
  const document = holder as { kind?: unknown; resources?: unknown } | null;
  if (!document || typeof document.kind !== "string" || !TEMPLATE_DOCUMENTS.has(document.kind)) return keys;
  const entries = document.resources;
  let at = keys;
  for (let depth = 0; Array.isArray(entries) && at[0] === "resources" && typeof at[1] === "number" && depth < entries.length; depth++) {
    const origin = (
      entries[at[1]] as
        | { metadata?: { xTeloOrigin?: { parentName?: unknown; keysFromParent?: readonly (string | number)[]; pathFromParent?: unknown } } }
        | undefined
    )?.metadata?.xTeloOrigin;
    const fromParent = origin?.keysFromParent ?? (typeof origin?.pathFromParent === "string" ? parseKeys(origin.pathFromParent) : undefined);
    if (typeof origin?.parentName !== "string" || !fromParent) break;
    const parent = entries.findIndex((entry) => (entry as { metadata?: { name?: unknown } } | null)?.metadata?.name === origin.parentName);
    if (parent < 0) break;
    at = ["resources", parent, ...fromParent, ...at.slice(2)];
  }
  return at;
}

/** Every instance of `group` a lifted template definition's body holds at
 *  `witness`, by where its anchor is written: found in the definition
 *  normalized whole, its body as the witness decides it. */
function liftedBodyInstances(setup: KeySetup, group: string, declaration: ConditionedDeclaration, witness: World) {
  const part = setup.parts.regionsAt(declaration, [[]], witness);
  const variant = setup.parts.bodyOf(declaration.manifest, witness);
  const definition = part.manifests[0]!;
  // What a body subject reads beside its region: the body as written and the
  // loops its places stand in.
  if (setup.templates && !bodyFactsOf.has(definition)) {
    const written = writtenBodyEntryNames(setup.templates.readingOf(declaration.manifest));
    bodyFactsOf.set(definition, {
      written,
      bindingsAt: (path) => Object.keys(loopBindingsAtPath(variant, definition as { resources?: unknown }, path) ?? {}),
    });
  }
  const found = withCensusShapes(setup, () =>
    reachAt(setup, witness, () =>
      instancesIn(readerOf(group), part.manifests, [], keyReaderScope(setup)).filter(
        (each) => each.manifest === definition && TEMPLATE_BODY_FIELDS.includes(String(each.anchor[0])),
      ),
    ),
  );
  return { part, instances: found.map((each) => ({ each, written: writtenBodyKeys(definition, variant, each.anchor) })) };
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
 *  template body: found and judged in the definition whole. */
function inLiftedBody(setup: KeySetup, declaration: ConditionedDeclaration, keys: readonly (string | number)[]): boolean {
  return setup.parts.lifted(declaration.manifest) && TEMPLATE_BODY_FIELDS.includes(String(keys[0]));
}

/** The instance of `group` a lifted template body holds at `written` at
 *  `witness`, with the whole it is found in — an internal error where the
 *  reader no longer reports it there. */
function liftedBodyInstance(setup: KeySetup, group: string, declaration: ConditionedDeclaration, written: readonly (string | number)[], witness: World, site: string) {
  const { part, instances } = liftedBodyInstances(setup, group, declaration, witness);
  const found = instances.find((each) => pathText(each.written) === pathText(written))?.each;
  if (!found) throw new Error(`internal: the ${group} reader lost the anchor of ${site} at '${pathText(written)}'.`);
  return { part, found };
}

/** The instance of `group` anchored at a region's root — an internal error
 *  where the reader no longer reports it there (a lost anchor). */
function instanceAtRoot(group: string, part: RegionPart, site: string, scope: RelationReaderScope) {
  const found = instancesIn(readerOf(group), part.manifests, part.at, scope).find(
    (each) => pathText(each.anchor) === pathText(part.at),
  );
  if (!found) throw new Error(`internal: the ${group} reader lost the anchor of ${site} at '${pathText(part.at)}'.`);
  return found;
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
  return withShapeLayer(setup.defs, (id) => !setup.namedShapes.varies(id), () => {
    for (const id of setup.variantShapes) {
      const shape = setup.censusShape(id);
      if (shape) setup.defs.registerNamedTypeSchema(id, shape);
    }
    return body();
  }).result;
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
          issue.path ? `${path}.${issue.path}` : path,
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
          message: schemaNestingExceededMessage(`${printedKindOf(identity)}/${name}`, `the value a '...' splice emits at '${path}'`, unfinished),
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
  if (!definition) return [];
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
  const forward = { at: instance.anchor.slice(2), self, route: [] };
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
            ? `${printedKindOf(m)}/${name}: ${issue.message}`
            : issue.code === "LIVE_VALUE_RETRIED"
            ? `${printedKindOf(m)}/${name}: at '${issue.path}', ${issue.message}`
            : issue.unfinished
              ? schemaNestingExceededMessage(`${printedKindOf(m)}/${name}`, `the inputs at '${issue.path}'`, issue.unfinished)
            : issue.omitted
              ? `${printedKindOf(m)}/${name}: the call at '${issue.path}' writes no 'inputs:', so ${issue.targetLabel} is sent ` +
                `the default ${JSON.stringify(issue.omitted.default)} its argument map declares, which does not satisfy ` +
                `its declared inputType: ${issue.message}. Write 'inputs:' at '${issue.omitted.inputsPath}' with the arguments it needs.`
              : `${printedKindOf(m)}/${name}: inputs at '${issue.path}' do not satisfy ${issue.targetLabel}'s declared inputType: ${issue.message}`,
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
    concreteEvalPaths(m, scope.replace(/^\$\.?/, "")).some((segments) => {
      const path = segments.map((segment, i) => (/^\d+$/.test(segment) ? `[${segment}]` : i === 0 ? segment : `.${segment}`)).join("");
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
        message: `${printedKindOf(m)}/${bindingsName}: the kind's schema points '${BINDINGS_ANNOTATION}' at more than one field (${celBindingSites.fields.join(", ")}). Every annotated context must name the same bindings field.`,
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
          message: `${printedKindOf(m)}/${bindingsName}: '${celBindingSites.field}' has a cycle — ${cycle.join(" → ")}. A binding is resolved from the ones it references, so it cannot reference itself, directly or through others.`,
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
              ? `${printedKindOf(m)}/${bindingsName}: binding '${name}' shadows a variable already in scope here (${[...inScope].sort().join(", ")}). Rename the binding — a scope variable always wins, so this one would never be read.`
              : namesModule
                ? `${printedKindOf(m)}/${bindingsName}: binding '${name}' names a module here (an imports: alias, Self, or this module's own name), so a call written '${name}.f(…)' resolves to that module's function. Rename the binding.`
                : `${printedKindOf(m)}/${bindingsName}: binding '${name}' is a CEL keyword, so no expression can read it as a reference. Rename the binding.`,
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
          message: `${printedKindOf(m)}/${bindingsName}: ${violation.message}`,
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
    return defs.environment(canonical) ? undefined : `module '${module}' declares no 'Telo.CelEnvironment' named '${suffix}'`;
  }
  const exported = scope.environmentsThrough(alias);
  return (
    `module '${module}' exports no environment of that name` +
    ` (${exported.length > 0 ? `it exports ${exported.map((each) => `'${each}'`).join(", ")}` : "it exports none"}; a library exports one through 'exports.resources')`
  );
}

/** An accessor field holding a `!path`, by keys in its declaration, with
 *  the schemas its kind declares there when `withSlots` asks for them. */
interface AccessorChainField {
  readonly keys: readonly (string | number)[];
  readonly slots: readonly Record<string, any>[];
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
  const holder = anchorHolder(identity, leaf, value) as Record<string, any>;
  for (const { at, members } of door.enclosing()) {
    const object = at.length === 0 ? holder : (valueAtKeys(holder, at) as Record<string, any> | undefined);
    if (!object || Array.isArray(object)) continue;
    for (const [key, member] of Object.entries(members)) if (!(key in object)) object[key] = member;
  }
  const path = pathText(leaf);
  const field = accessorChainFieldsOf(holder, identity, door, namedShape).find((each) => pathText(each.keys) === path);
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
      const reads = slotFitReads(region.identity, instance.anchor, region.holder as Record<string, any>, scope);
      return {
        places: reads.places,
        scopes: true,
        facts: true,
        enclosing: true,
        targets: reads.targets,
        ...(reads.dependent ? { dependent: reads.dependent } : {}),
      };
    },
    judge: (instance, input) =>
      mapJudgement(slotFitAt(instance, input), (found) => (found && found.phase === phase ? [found.finding] : [])),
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

const validationSchemas = new WeakMap<object, Record<string, any>>();

/** What a declaration's configuration is validated against: its kind's author
 *  schema, `kind` and `metadata` admitted where it is closed. */
function validationSchemaOfDefinition(definition: ResourceDefinition, scope: Pick<RelationReaderScope, "defs" | "aliases">): Record<string, any> {
  const author = authorSchemaOf(definition, scope);
  let known = validationSchemas.get(author);
  if (!known) {
    const admitted =
      author.additionalProperties === false
        ? { ...author, properties: { kind: { type: "string" }, metadata: { type: "object" }, ...author.properties } }
        : author;
    // Frozen beside a frozen author schema, so the registry's validator cache
    // holds what it compiles.
    known = admitted !== author && isFrozenSchema(author) ? frozenSchemaCopy(admitted) : admitted;
    validationSchemas.set(author, known);
  }
  return known;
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
 * way to the leaf and what each object on the way holds beside it.
 */
function slotFitReads(
  identity: DeclarationIdentity,
  leaf: readonly (string | number)[],
  holder: Record<string, any>,
  scope: ContractScopes,
  namedShape: ExternalSchemaResolver = (ref) => scope.defs.schemaForId(ref),
): {
  places: (readonly (string | number)[])[];
  targets: RelationTarget[];
  dependent?: DependentRead;
} {
  const { defs, aliases, aliasesByModule } = scope;
  const definition = namedDeclarationDefinition(identity, scope);
  const author = definition ? authorSchemaOf(definition, scope) : undefined;
  if (identity.kind === "Telo.Import" || (author && readApplicationSourceSlot(author))) {
    return { places: [[]], targets: [] };
  }
  const places = new Map<string, readonly (string | number)[]>();
  const add = (keys: readonly (string | number)[]) => places.set(pathText(keys), keys);
  const targets: RelationTarget[] = [];
  if (author) {
    const schema = validationSchemaOfDefinition(definition!, scope);
    // A field whose value IS a callable's result reads the result it declares.
    for (const slot of collectCelValueSlots(holder, schema, "", namedShape)) {
      const returns = slot.path === pathText(leaf) ? slot.schema[RETURNS_FROM_ANNOTATION] : undefined;
      if (typeof returns === "string" && returns.length > 0) add(returns.split("/"));
    }
    for (const { scope: at, from } of valueSchemaSlots(schema)) {
      if (!resolveScopeValues(holder, at).some(({ path }) => isAtOrAbove(parseKeys(path), leaf))) continue;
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
  const effective = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
  if (effective) {
    for (const item of stepItemsOf(holder, effective)) {
      const itemKeys = parseKeys(item.path);
      if (!isAtOrAbove([...itemKeys, item.inputsField], leaf)) continue;
      add(itemKeys);
      const target = dispatchTarget(item.value[item.invokeField], [...itemKeys, item.invokeField], "inputType", scope);
      if (target) targets.push(target);
    }
  }
  for (const site of defs.referenceSites(holder as ResourceManifest, aliases, aliasesByModule)) {
    const inputs = slotInputsPath(site);
    if (inputs === undefined || !isAtOrAbove(parseKeys(inputs), leaf)) continue;
    add(site.keys);
    const target = dispatchTarget(valueAtKeys(holder, site.keys), site.keys, "inputType", scope);
    if (target) targets.push(target);
  }
  if (identity.kind === "Telo.Definition" && leaf[0] === "inputs") {
    for (const keys of TEMPLATE_TARGET_READS.inputs!) add(keys);
    return { places: [...places.values()], targets, dependent: templateDispatchRead(identity, scope) };
  }
  // A definition's `observed:` is held to its `status:`, folded along `extends`.
  if (identity.kind === "Telo.Definition" && leaf[0] === OBSERVED_MAPPING_FIELD) {
    add(["status"]);
    add(["extends"]);
  }
  return { places: [...places.values()], targets };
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
): Judgement<{ phase: SlotFitPhase; finding: RelationFinding } | undefined> {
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
): Judgement<{ phase: SlotFitPhase; finding: RelationFinding } | undefined> {
  const { defs, aliases, aliasesByModule } = door;
  const rootModules = door.rootModules as Set<string>;
  const leaf = instance.anchor;
  const leafPath = pathText(leaf);
  // The way to the leaf, what each object on it holds beside it, and what the
  // leaf's slots read.
  let m = anchorHolder(identity, leaf, value) as Record<string, any>;
  for (const { at, members } of door.enclosing()) {
    const holder = at.length === 0 ? m : (valueAtKeys(m, at) as Record<string, any> | undefined);
    if (!holder || Array.isArray(holder)) continue;
    for (const [key, member] of Object.entries(members)) if (!(key in holder)) holder[key] = member;
  }
  for (const keys of slotFitReads(identity, leaf, m, door, namedShape).places) {
    const read = door.place(keys);
    if (keys.length === 0) m = read as Record<string, any>;
    else setAtKeys(m, keys, read);
  }
  const manifest = m as ResourceManifest;
  const name = identity.metadata.name as string;
  const resource = { kind: identity.kind, name };
  const filePath = identity.metadata.source as string | undefined;
  const slots: (JoinSlot & { phase: SlotFitPhase })[] = [];
  let narrowed: ReadonlySet<string> = new Set();
  // A call site reached by two enumerations (a boot target's inline step is a
  // step and a reference slot) contributes each argument leaf once.
  const callSiteSlots = new Map<string, JoinSlot & { phase: SlotFitPhase }>();
  const atLeaf = (slot: CelValueSlot) => slot.path === leafPath;
  const joinCallSite = (phase: SlotFitPhase, site: CallSiteArguments, label = { kind: identity.kind, name: name ?? "" }) => {
    const enumerated = new Set(callSiteSlots.keys());
    for (const slot of collectCelValueSlots(site.values, site.schema, site.path, namedShape).filter(atLeaf)) {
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
        for (const slot of collectCelValueSlots(at, slotSchema, path, namedShape).filter(atLeaf)) {
          slots.push({ manifest, resource, filePath, ...slot, phase: "own" });
        }
      };
      own(manifest, schema);
      // An import's field-by-field need supply is typed by the TARGET's need
      // type, which the import's own schema cannot know.
      const needSlots = importNeedsSlotSchema(
        manifest,
        (module, kind) => declaringModuleScope(module, aliases, { aliasesByModule, rootModules }).resolveKind(kind),
        (kind) => defs.resolve(kind),
      );
      if (needSlots) own(manifest, needSlots);
      // An import's `variables:` / `secrets:` are typed by the library's
      // declared entries.
      const inputSlots = !ownModule || rootModules.has(ownModule) ? door.importInputsSchema(manifest) : undefined;
      if (inputSlots) own(manifest, inputSlots);
      // A child application's inputs are typed by what the child declares.
      const childSlots = entryScoped ? door.applicationInputsSchema(manifest, schema) : undefined;
      if (childSlots) own(manifest, childSlots);
      // A whole-value chain to an input the configuration decides is held to
      // its slot as that literal, so its site is not judged here.
      narrowed = withNarrowedLiterals(manifest as Record<string, unknown>, door.narrowing?.(ownModule, importPathOf(manifest))?.chains).paths;
      // An `x-telo-value-schema-from` slot's expressions, each held to the
      // type its location reaches.
      const valueSchemaHost = valueSchemaHostOf(
        analyzerContractScope(defs, aliases, { aliasesByModule, rootModules, libraries: door.libraries }, door.requests, conditions),
      );
      for (const site of valueSchemaSites(manifest, schema, { types: door.requests, valueSchemaHost })) {
        own(site.value, site.schema, site.path);
      }
    }
  }

  // A template's top-level `inputs:` against its dispatch target's contract.
  if (identity.kind === "Telo.Definition") {
    const templateInputs = templateCallSite(manifest, {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      types: door.requests,
      conditions,
      resolveTarget: () => undefined,
    });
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
      for (const slot of collectCelValueSlots(observed, status, OBSERVED_MAPPING_FIELD, namedShape).filter(atLeaf)) {
        slots.push({ manifest, resource, filePath, ...slot, phase: "template" });
      }
    }
  }

  // The argument maps of its calls: a reference slot's `inputs:` and a step's.
  const calls: Judgement<StepInputIssue[]>[] = [];
  if (typeof name === "string") {
    const ctx = doorCallContext(door, leaf, conditions);
    const argumentMaps: CallSiteArguments[] = [];
    const caller = identityManifest(identity) as Record<string, any>;
    for (const site of defs.referenceSites(manifest, aliases, aliasesByModule)) {
      const inputs = slotInputsPath(site);
      if (inputs === undefined || !isAtOrAbove(parseKeys(inputs), leaf)) continue;
      const invoke = site.data;
      const values = valueAtKeys(manifest, parseKeys(inputs));
      if (!invoke || typeof invoke !== "object" || Array.isArray(invoke)) continue;
      if (!values || typeof values !== "object" || Array.isArray(values)) continue;
      const call = callSiteAt("slot", inputs, values as Record<string, any>, invoke as Record<string, any>, caller, ctx);
      calls.push(checkCallSite(call, caller, door.requests, defs, aliases, doorScopes(door), conditions, undefined, argumentMaps));
    }
    const effective = defs.effectiveSchemaOf(namedDeclarationDefinition(identity, door)) as Record<string, any> | undefined;
    for (const item of effective ? stepItemsOf(manifest, effective) : []) {
      if (!isAtOrAbove([...parseKeys(item.path), item.inputsField], leaf)) continue;
      const call = stepCallSiteOf(item, caller, ctx);
      if (call) calls.push(checkCallSite(call, caller, door.requests, defs, aliases, doorScopes(door), conditions, undefined, argumentMaps));
    }
    for (const site of argumentMaps) joinCallSite("calls", site);
  }
  // The calls' comparisons are judged, their verdicts unread: the expressions
  // are joined with the slots their argument maps declare.
  return mapJudgement(joinJudgements(calls), () =>
    slotFitVerdict(instance, identity, value, door, slots, narrowed, callSiteSlots, namedShape),
  );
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
): Judgement<{ phase: SlotFitPhase; finding: RelationFinding } | undefined> {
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
  const from = (index: number): Judgement<{ phase: SlotFitPhase; finding: RelationFinding } | undefined> => {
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

/** The definition the manifest walk resolves `m`'s kind to: in the alias scope
 *  of the module that declared it. */
function walkedDefinitionOf(world: OwnCheckWorld, m: ResourceManifest): ResourceDefinition | undefined {
  const resolvedKind = moduleAliasScope(m.metadata, world.aliases, world.aliasesByModule)?.resolveKind(m.kind);
  return (world.defs.resolve(m.kind) ?? (resolvedKind ? world.defs.resolve(resolvedKind) : undefined)) as
    | ResourceDefinition
    | undefined;
}

/** A diagnostic about `m` at `path`, judged there. */
function ownFindingAt(m: ResourceManifest, code: string, message: string, path: string, warning = false): OwnFinding {
  return {
    diagnostic: {
      severity: warning ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
      code,
      source: SOURCE,
      message: `${printedKindOf(m)}/${m.metadata?.name as string}: ${message}`,
      data: {
        resource: { kind: m.kind, name: m.metadata?.name as string },
        filePath: (m.metadata as { source?: string } | undefined)?.source,
        path,
      },
    },
    judgedAt: path,
  };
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
      module === undefined ? rootModules.has(candidate.metadata?.name as string) : candidate.metadata?.name === module,
    );
  return doc ? readBrowserEntries(doc).entries : [];
}

/** The place a schema issue's keyword was evaluated at. */
function judgedPlaceOf(issue: SchemaIssue): string {
  if (issue.keyword !== "required" || issue.missingProperty === undefined) return issue.path;
  const keys = parseKeys(issue.path);
  keys.pop();
  return pathText(keys);
}

/** The code a projection failure reported at its consumer is raised under. */
function projectionFailureCode(failure: ProjectionFailure): string {
  return failure.reason === "condition-unfinished" ? SCHEMA_NESTING_EXCEEDED : "SCHEMA_PROJECTION_FROM_UNRESOLVED";
}

/** `SCHEMA_NESTING_EXCEEDED` for a validation of `m` that could not finish: of
 *  the value at `path`, the whole declaration when there is none, `place` naming
 *  it in the message. */
function nestingDiagnostic(
  m: ResourceManifest,
  place: string,
  unfinished: ValidationUnfinished,
  path?: string,
): AnalysisDiagnostic {
  const name = m.metadata?.name as string;
  const diagnostic: AnalysisDiagnostic = {
    severity: DiagnosticSeverity.Error,
    code: SCHEMA_NESTING_EXCEEDED,
    source: SOURCE,
    message: schemaNestingExceededMessage(`${printedKindOf(m)}/${name}`, place, unfinished),
    data: {
      resource: { kind: m.kind, name },
      filePath: (m.metadata as { source?: string } | undefined)?.source,
      ...(path ? { path } : {}),
    },
  };
  return path ? withQuotedPath(diagnostic, path) : diagnostic;
}

/** `value` with an empty object or list at each missing place on the way to
 *  `at`, the place itself left as it is. */
function withWayTo(value: unknown, at: readonly (string | number)[]): unknown {
  if (at.length === 0 || value === null || typeof value !== "object") return value;
  const [key, ...rest] = at;
  const holder = value as Record<string | number, unknown>;
  const inner = holder[key as string] ?? (rest.length === 0 ? undefined : typeof rest[0] === "number" ? [] : {});
  const next = withWayTo(inner, rest);
  if (next === holder[key as string]) return value;
  const copy = (Array.isArray(value) ? [...value] : { ...holder }) as Record<string | number, unknown>;
  copy[key as string] = next;
  return copy;
}

/**
 * A declaration's own schema checks: the built-in shape of a `Telo.Abstract`;
 * for a declaration of a resolved kind, its configuration against the kind's
 * author schema (projections resolved, decided inputs as their literals), each
 * `x-telo-value-schema-from` slot against the types its locations name, and a
 * module file named at a host-path slot against the entry the slot names.
 */
function ownSchemaChecks(world: OwnCheckWorld, m: ResourceManifest, declared: DeclaredDefinition): OwnFinding[] {
  const { defs, aliases, rootModules } = world;
  const out: OwnFinding[] = [];
  const filePath = (m.metadata as { source?: string } | undefined)?.source;
  const push = (diagnostic: AnalysisDiagnostic, judgedAt = (diagnostic.data as { path?: string }).path ?? "") =>
    out.push({ diagnostic, judgedAt });
  if (declared.status === "abstract-document") {
    // An abstract is held to the built-in `Telo.Abstract` schema, which the
    // kernel validates it against when it registers.
    const abstractDefinition = defs.resolve("Telo.Abstract");
    if (!abstractDefinition) return out;
    const verdict = judgeComparison({ kind: "value", value: m, schema: world.validationSchemaFor(abstractDefinition) }, defs);
    const unfinished = unfinishedOf(verdict);
    if (unfinished) {
      push(nestingDiagnostic(m, "the document", unfinished));
      return out;
    }
    for (const issue of issuesOf(verdict)) {
      // `throws:` is the rule-8 pass's, which names the rule.
      if (kindDocumentFindingReportedElsewhere(issue) || /^throws(\.|$)/.test(issue.path)) continue;
      const quoted = quotingIssue(`${printedKindOf(m)}/${m.metadata?.name as string}: `, issue, issue.path);
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: "SCHEMA_VIOLATION",
          source: SOURCE,
          message: quoted.message,
          data: {
            resource: { kind: m.kind, name: m.metadata?.name as string },
            filePath,
            path: issue.path,
            ...(quoted.quotedPlace ? { quotedPlace: quoted.quotedPlace } : {}),
          },
        },
        judgedPlaceOf(issue),
      );
    }
    return out;
  }
  if (declared.status !== "ok") return out;
  const { definition, ownModule } = declared;
  const resource = { kind: m.kind, name: m.metadata?.name as string };
  const schema = world.focus ? focusedSchema(world.focus.at, world.focus.ref) : world.validationSchemaFor(definition);
  if (Object.keys(schema).length === 0) return out;
  // A kind's own schema may point a slot at a PROJECTION — of a resource it
  // references, or of this very declaration — resolved per resource. A failure
  // is reported, never dropped: an entry that could not be read vanishes from
  // the projected shape, so the slot typed from it would reject a field the
  // author did declare with nothing saying why.
  const projectionFailures: ProjectionFailure[] = [];
  const projected = resolveSchemaProjections(
    schema,
    m as Record<string, any>,
    world.projectionScope,
    projectionFailures,
  ) as Record<string, any>;
  if (!ownModule || rootModules.has(ownModule)) {
    for (const failure of projectionFailures) {
      // A projection through a library's own resource INPUT is the injection
      // site's to judge.
      if (!isReportedAtConsumer(failure)) continue;
      push({
        severity: DiagnosticSeverity.Error,
        code: projectionFailureCode(failure),
        source: SOURCE,
        message: `${printedKindOf(m)}/${resource.name}: ${describeProjectionFailure(failure)}`,
        data: { resource, filePath, path: pointerToPath(failure.pointer) },
      });
    }
  }
  // AJV on substituted data — CEL fields replaced with typed placeholders —
  // through the REGISTRY, so a kind whose schema references a shape declared
  // elsewhere is checked on the instance that holds it. A whole-value chain to
  // an input the configuration decides is held to its slot as that literal.
  const narrowed = withNarrowedLiterals(m as Record<string, unknown>, world.narrowing?.(ownModule, importPathOf(m))?.chains);
  const creation = world.creation?.(m);
  // A sub-verdict's value as the validator holds it on reaching its boundary.
  const handed = creation?.prefill
    ? withFill(
        creation.prefill.way ? withWayTo(narrowed.value, creation.prefill.at) : narrowed.value,
        relocatedFill(creation.prefill.fill, creation.prefill.at),
      )
    : narrowed.value;
  const comparison: ValueComparison = {
    kind: "value",
    value: handed,
    schema: projected,
    // A resource's own config: the kernel decodes its plain-encoded
    // literals and fills its defaults when it creates it.
    substitute: { decode: true },
    defaults: "creation",
    // Each value validated on its own is a leaf of the resource's depth.
    ownValues: ownValuePositions(m as Record<string, unknown>, projected, defs.referenceSites(m, aliases, world.aliasesByModule)),
  };
  const ready = creation ? creation.filling(() => prepared(comparison, projected, defs)) : prepared(comparison, projected, defs);
  creation?.prepared(projected, handed, ready.data);
  if (creation?.discover) return out;
  // A sub-verdict's summary is read off this validation.
  const own = recordingCarveFocus(() => judgePrepared(comparison, projected, ready, defs));
  // Value slots that must satisfy a type declared elsewhere on the resource
  // (`x-telo-value-schema-from`).
  const valueSchemaDeclared = valueSchemaJudgement(m as Record<string, any>, schema, world.types, world.valueSchemaHost);
  const valueSchema = resolveJudgement(valueSchemaDeclared, (plan) => judgePlan(plan, defs), defs);
  // A validation that could not finish holds no verdict on its value: that is
  // its one finding.
  const ownUnfinished = unfinishedOf(own);
  if (ownUnfinished) push(nestingDiagnostic(m, "the resource", ownUnfinished));
  for (const { path, unfinished } of valueSchema.unfinished) push(nestingDiagnostic(m, `'${path}'`, unfinished, path));
  const issues = [...issuesOf(own), ...valueSchema.issues];
  // A module file named at a host-path slot that says what the path names,
  // where the loader found the other kind of entry.
  if (!ownModule || rootModules.has(ownModule)) {
    // A shape whose values are stored or serialized holds no live value.
    for (const problem of serializableProblems(
      projected,
      m,
      (value) => world.valueSchemaHost.typeSchemaOf(value, m as Record<string, any>),
      (ref) => defs.schemaForId(ref),
    )) {
      push({
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_NOT_SERIALIZABLE",
        source: SOURCE,
        message: `${printedKindOf(m)}/${resource.name}: ${problem.message}`,
        data: { resource, filePath, path: pointerToPath(problem.pointer) },
      });
    }
    // A map of path variables against the template it fills.
    for (const problem of pathParamsProblems(projected, m as Record<string, any>, {
      external: (ref) => defs.schemaForId(ref),
      declarationOf: (value, holder) => {
        const found = world.projectionScope.resolveManifest(value, holder);
        return found && "manifest" in found ? found.manifest : undefined;
      },
    })) {
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: problem.code,
          source: SOURCE,
          message: `${printedKindOf(m)}/${resource.name}: ${problem.message}`,
          data: { resource, filePath, path: problem.path },
        },
        problem.judgedAt,
      );
    }
    // A selector's namespace prefixes against the map its annotation names.
    for (const problem of namespacePrefixProblems(projected, m as Record<string, unknown>, (ref) => defs.schemaForId(ref))) {
      push({
        severity: DiagnosticSeverity.Error,
        code: XPATH_PREFIX_UNDECLARED,
        source: SOURCE,
        message: `${printedKindOf(m)}/${resource.name}: ${problem.message}`,
        data: { resource, filePath, path: problem.path },
      });
    }
    // A literal against the map its known values are read from.
    const knownHost = knownValuesHost(world.types, defs, aliases, world.aliasesByModule);
    for (const problem of knownValueProblems(projected, m as Record<string, unknown>, m as Record<string, any>, knownHost)) {
      const path = renderValuePath(problem.path);
      push({
        severity: DiagnosticSeverity.Error,
        code: VALUE_UNKNOWN,
        source: SOURCE,
        message: `${printedKindOf(m)}/${resource.name}: ${problem.message}`,
        data: { resource, filePath, path },
      });
    }
    // A string naming a property of a schema computed from the resource.
    for (const finding of propertyNameFindings(m as Record<string, any>, synthesisOf(world.valueSchemaHost))) {
      push({
        severity: DiagnosticSeverity.Error,
        code: PROPERTY_NAME_UNDECLARED,
        source: SOURCE,
        message: `${printedKindOf(m)}/${resource.name}: ${finding.message}`,
        data: { resource, filePath, path: finding.path },
      });
    }
    for (const diagnostic of moduleFileEntryMismatches(m, (path) => navigateSchemaToExprPath(projected, path))) {
      push(diagnostic);
    }
  }
  // A child extending without `base:` keeps its parent's `required` on its own
  // surface; a missing field it inherits says so, matched against names derived
  // from the parent, never against the validator's prose.
  const inheritedRequired = inheritedRequiredFields(definition, importerDefResolver(defs, aliases));
  const parentKind = (definition as { extends?: string } | undefined)?.extends;
  const fulfilment = needTypeOf(definition) !== undefined;
  const kindDocument = m.kind === "Telo.Definition";
  for (const issue of issues) {
    // An undeclared or missing field of a fulfilment is the need table's one
    // report.
    if (fulfilment && needTableReportsFinding(issue)) continue;
    if (kindDocument && kindDocumentFindingReportedElsewhere(issue)) continue;
    // A port's `default: null` is `DEFAULT_INVALID`'s one report.
    if (isNullPortDefaultFinding(m, issue.path)) continue;
    const judgedAt = judgedPlaceOf(issue);
    const inherited =
      issue.keyword === "required" && issue.missingProperty !== undefined
        ? inheritedRequired.filter((f) => f === issue.missingProperty)
        : [];
    const hint =
      inherited.length > 0 && parentKind
        ? ` — ${inherited.map((f) => `'${f}'`).join(", ")} ${inherited.length > 1 ? "come" : "comes"} from ${quoteKindFor(m, parentKind)}, which this kind extends without a 'base:' mapping, so the parent's required fields stay on this kind's author surface. Add 'base:' to set them internally; that also narrows the surface to this kind's own schema.`
        : "";
    // A value type admitting text refuses one that does not read under its own
    // code, the reason already in the message.
    const label = `${printedKindOf(m)}/${resource.name}: `;
    const quote = (quoted: { quotedPlace?: QuotedPlace[] }) => (quoted.quotedPlace ? { quotedPlace: quoted.quotedPlace } : {});
    const textRefusal = valueTypeRefusalCode(issue);
    if (textRefusal !== undefined) {
      const quoted = quotingIssue(label, issue, issue.path);
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: textRefusal,
          source: SOURCE,
          message: quoted.message,
          data: { resource, filePath, path: issue.path, ...quote(quoted) },
        },
        judgedAt,
      );
      continue;
    }
    // A relative literal at a host-path slot is its own finding, with the
    // repair that is right when the path names a file of the module.
    if (issue.valueType && VALUE_TYPES.get(issue.valueType)?.fromHost !== undefined) {
      const written = navigatePath(m, issue.path);
      // A tag that always builds a string (`!interpolate`) is a string source
      // whatever its text, never a relative literal to repair.
      const slotSchema = navigateSchemaToExprPath(projected, issue.path);
      if (isTaggedSentinel(written)) {
        push(
          {
            severity: DiagnosticSeverity.Error,
            code: "HOST_PATH_UNTYPED_SOURCE",
            source: SOURCE,
            message:
              `${printedKindOf(m)}/${resource.name}: '${issue.path}' is a Telo.HostPath, but !${written.engine} ` +
              `produces a plain string. ${HOST_PATH_SOURCES}${alsoAccepts(slotSchema)}`,
            data: { resource, filePath, path: issue.path },
          },
          judgedAt,
        );
        continue;
      }
      const quoted = quotingIssue(label, issue, issue.path, `.${alsoAccepts(slotSchema)}`);
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: "HOST_PATH_RELATIVE",
          source: SOURCE,
          message: quoted.message,
          data: {
            resource,
            filePath,
            path: issue.path,
            ...quote(quoted),
            ...(typeof written === "string" ? { fix: { replacement: written, tag: "module-path" as const } } : {}),
          },
        },
        judgedAt,
      );
      continue;
    }
    const quoted = quotingIssue(label, issue, issue.path, hint);
    push(
      {
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_VIOLATION",
        source: SOURCE,
        message: quoted.message,
        data: { resource, filePath, path: issue.path, ...quote(quoted) },
      },
      judgedAt,
    );
  }
  return out;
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
 * Is this kind acceptable in a slot that transfers control?
 *
 * The executable side is a POSITIVE test against the `Telo.Executable`
 * hierarchy: a capability that is, or `extends`, `Telo.Executable` is
 * executable, so a future executable capability opts in with one `extends:`
 * edge — no name list here to keep in step. This replaced
 * `NON_INVOKABLE_CAPABILITIES`, a maintained set of capabilities the analyzer
 * believed could never be invoked, which was unsound in the direction that
 * rejects working manifests: it listed `Telo.Provider`, and a model kind is a
 * Provider the agent controller invokes directly — the divergence being
 * structural versus nominal, since the kernel tests method presence at dispatch
 * while any static test can only read a declared capability.
 *
 * Outside the hierarchy nothing is guessed: `Telo.Provider` (entry points by
 * convention) and `Telo.Service` (some services are invocable) pass, an unknown
 * capability passes (rejecting it would be the wrong polarity for third-party
 * extensions), and only the kernel-owned capabilities whose CONTRACT has no
 * entry point — `Telo.Type`, `Telo.Mount`, `Telo.Template`, `Telo.Sink` (a sink
 * is written to through a direct contract on the controller instance, never
 * dispatched) — are rejected. That last set is the capabilities' own
 * definition, not a belief about controllers.
 */
function isExecutableKind(kind: string, defs: DefinitionLookup, aliases: AliasResolver): boolean {
  const capability = defs.effectiveKind(aliases.resolveKind(kind) ?? kind)?.capability;
  if (!capability) return true;
  if (capabilityExtendsExecutable(capability, defs)) return true;
  return !NO_ENTRY_POINT_CAPABILITIES.has(capability);
}

/** Kernel-owned capabilities whose contract declares no entry point. */
const NO_ENTRY_POINT_CAPABILITIES = new Set([
  "Telo.Mount",
  "Telo.Type",
  "Telo.Template",
  "Telo.Sink",
  // A callable's `call(args)` is synchronous and receives no context, so it is
  // deliberately outside `Telo.Executable`: a step's `invoke:` must refuse it,
  // and the kernel's own dispatch finds neither `invoke` nor `run` on the
  // instance (ERR_RESOURCE_NOT_INVOKABLE). A function is reached from inside a
  // CEL expression through its module name, never as a step.
  "Telo.Callable",
]);

/**
 * Where a step's `invoke:` is written in `holder` — step `invoke` references
 * (e.g. `Telo.Sequence` steps), each judged at its own relation site.
 *
 * A schema's reference reach stops at a step body — step `invoke` slots sit in
 * the shared step grammar, and reaching them would make Phase 5 inject live
 * instances there, breaking the invoke dispatch path (see
 * `reference-reach.ts`). A consequence is that the reference sites never hold
 * these slots, so a bad step invoke would pass `telo check` and only fail at
 * runtime. These sites cover exactly those slots, in two dimensions:
 *   - Existence: an `invoke: !ref <name>` that names a missing instance — or a
 *     *kind* instead of an exported instance (`!ref Acme.Stream`) — is a still-a-
 *     sentinel after Phase 2.5 resolution → `UNRESOLVED_REFERENCE` (runtime
 *     `ERR_RESOURCE_NOT_FOUND`).
 *   - Invokability: a resolved instance whose kind fails `isExecutableKind` —
 *     outside the `Telo.Executable` hierarchy AND declaring a capability whose
 *     contract has no entry point → `REFERENCE_KIND_MISMATCH` (runtime
 *     `ERR_RESOURCE_NOT_INVOKABLE`).
 *
 * Generic and topology-driven — it walks steps via the same step-slot
 * / `x-telo-topology-role` annotations `buildStepContextSchema` uses (through the
 * shared `walkStepArray`), so nested branches (then/else/do/catch/cases) are
 * covered and no `Telo.Sequence` field name is hardcoded.
 */
function stepInvokePlaces(holder: Record<string, any>, defs: DefinitionLookup, aliases: AliasResolver): (string | number)[][] {
  if (typeof holder.kind !== "string") return [];
  const defSchema = defs.effectiveSchema(aliases.resolveKind(holder.kind) ?? holder.kind) as Record<string, any> | undefined;
  if (!defSchema?.properties) return [];
  const out: (string | number)[][] = [];
  for (const [fieldName, fieldSchema] of Object.entries(defSchema.properties as Record<string, any>)) {
    const invokeField = readStepSlot(fieldSchema)?.invoke;
    if (!invokeField) continue;
    const steps = holder[fieldName];
    if (!Array.isArray(steps)) continue;
    const stepItemSchema = resolveLocalRef(fieldSchema.items as Record<string, any> | undefined, defSchema);
    walkStepArray(steps, stepItemSchema, defSchema, fieldName, (s, stepPath) => {
      const invoke = s[invokeField];
      if (invoke === undefined || invoke === null) return;
      out.push(parseKeys(`${stepPath}.${invokeField}`));
    });
  }
  return out;
}

/**
 * What the step invoke at `path` of `holder` holds: a reference to a declared
 * instance of an executable kind, or an inline declaration of one. A reference
 * into an import this analysis did not load is skipped rather than
 * false-flagged, as at a reference slot.
 */
function stepInvokeFindings(holder: ResourceManifest, value: unknown, path: string, door: RelationDoor): AnalysisDiagnostic[] {
  const { defs, aliases } = door;
  const resource = { kind: holder.kind, name: holder.metadata?.name as string };
  const filePath = (holder.metadata as { source?: string } | undefined)?.source;
  const found = (code: string, message: string): AnalysisDiagnostic[] => [
    withQuotedPath({ severity: DiagnosticSeverity.Error, code, source: SOURCE, message, data: { resource, filePath, path } }, path),
  ];
  if (isRefSentinel(value)) {
    // An unresolved `!ref` is a miss: a real instance would have resolved to
    // `{kind, name}` in Phase 2.5.
    const refName = value.source;
    const dot = refName.indexOf(".");
    const aliasPrefix = dot > 0 ? refName.slice(0, dot) : undefined;
    const sites = referenceSiteScopeOf(door);
    if (aliasPrefix && aliasPrefix !== "Self" && aliases.hasAlias(aliasPrefix)) {
      const module = aliases.moduleForAlias(aliasPrefix);
      // Partial single-file analysis (import not loaded) — skip to avoid a false miss.
      if (module && !door.moduleLoaded(module)) return [];
      // An export a choice nothing decides stands in for is judged once its
      // choice is decided.
      if (module && isStandInDeclaration(sites.exportedIn(refName.slice(dot + 1), module, importPathThrough(holder, aliasPrefix)))) {
        return [];
      }
      return found(
        "UNRESOLVED_REFERENCE",
        `${printedKindOf(holder)}/${resource.name}: step invoke at '${path}' → '${refName}' is not an exported instance of module '${module ?? aliasPrefix}' (reference a declared instance, not a kind)`,
      );
    }
    const localName = aliasPrefix === "Self" ? refName.slice(dot + 1) : refName;
    const address = addressOf(holder);
    const within = address ? scopeSiteAtPath(address, declaredScopes(defs.referenceSites(holder, aliases)), path) : undefined;
    if (sites.resolveLocal(localName, (holder.metadata as { module?: string } | undefined)?.module, within)) return [];
    return found("UNRESOLVED_REFERENCE", `${printedKindOf(holder)}/${resource.name}: step invoke at '${path}' → resource '${localName}' not found`);
  }
  // Resolved `{kind, name}` (or an inline `{kind, …}` definition) — the
  // instance exists. Mirror the kernel's ERR_RESOURCE_NOT_INVOKABLE, which
  // fires when the instance has neither an `invoke` nor a `run` method
  // (evaluation-context.ts). That is a per-instance property, so the static
  // test only rejects a kind whose declared capability names no entry point.
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const kind = (value as Record<string, unknown>).kind;
  if (typeof kind !== "string" || isExecutableKind(kind, defs, aliases)) return [];
  const capability = defs.effectiveKind(aliases.resolveKind(kind) ?? kind)?.capability;
  return found(
    "REFERENCE_KIND_MISMATCH",
    `${printedKindOf(holder)}/${resource.name}: step invoke at '${path}' → ${quoteWrittenKind(kind, kindScopeOf(holder))} is a ${capability} and cannot be invoked in a step — it has no invoke or run method (runtime ERR_RESOURCE_NOT_INVOKABLE)`,
  );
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
/** How the zone walks resolve a kind read off a node of a given module. */
function regionDefResolver(
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): (kind: string, module?: string) => ResourceDefinition | undefined {
  return (kind, module) => {
    const scope = moduleAliasScope({ module }, aliases, aliasesByModule);
    const canonical = scope.resolveKind(kind);
    return defs.resolve(kind) ?? (canonical ? defs.resolve(canonical) : undefined);
  };
}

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
 *  returned once per declaration and must fit each. */
function collectCelValueSlots(
  data: unknown,
  schema: Record<string, any>,
  path: string,
  external: ExternalSchemaResolver,
): CelValueSlot[] {
  return declaredCelSlots(data, schema, path, schema, external).map((slot) => ({
    path: slot.path,
    schema: namedSlotShape(slot, external),
  }));
}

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

function declaredCelSlots(
  data: unknown,
  raw: Record<string, any>,
  path: string,
  base: Record<string, any>,
  external: ExternalSchemaResolver,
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
      const byPath = new Map<string, DeclaredCelSlot[]>();
      for (const branch of fits) {
        for (const slot of declaredCelSlots(data, branch, path, root, external)) {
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
      return declaredCelSlots(child, undeclared.schema, childPath, undeclared.root, external);
    }
    return declaring.flatMap((node) => declaredCelSlots(child, node.schema, childPath, node.root, external));
  };

  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i++) {
      slots.push(
        ...childSlots(data[i], `${path}[${i}]`, (conjunct) => [conjunct.schema.items], {
          schema: {},
          root: entered.root,
        }),
      );
    }
  } else if (data !== null && typeof data === "object") {
    // An object of a value type's members: each member is a slot of its own, typed
    // by the member's schema with the slot's argument laid over it.
    const members = membersSlotOf(entered.schema);
    if (members) {
      const schemas = memberSlotSchemas(members);
      for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
        if (!schemas[k]) continue;
        slots.push(...declaredCelSlots(v, schemas[k]!, path ? `${path}.${k}` : k, schemas[k]!, external));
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
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      slots.push(
        ...childSlots(
          v,
          path ? `${path}.${k}` : k,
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
 * The body entry a finding about a template definition as written is at, and
 * its place in the entry by union keys — each option of a choice it passes
 * left out, as a forward view's places are — or undefined off every literally
 * named entry.
 */
function writtenBodyEntryPlace(definition: ResourceManifest, path: string): { entry: string; path: string } | undefined {
  const keys = parseKeys(path);
  const entries = (definition as { resources?: unknown }).resources;
  if (keys[0] !== "resources" || typeof keys[1] !== "number" || !Array.isArray(entries)) return undefined;
  let node: unknown = entries[keys[1]];
  let at = 2;
  let entry: string | undefined;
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
  return entry === undefined || at < keys.length ? undefined : { entry, path: pathText(inner) };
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
  const held = new Map<string, { writtenBy: { name: unknown; source: unknown }; entry: string; code: string; path: string; condition: Condition }>();
  for (const { diagnostic, condition } of findings) {
    // A rule verdict's carrier is no finding: what it decides covers by itself.
    if (condition === FALSE || diagnostic.code === RESOURCE_RULE_REPORT) continue;
    const data = diagnostic.data as { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown } | undefined;
    if (data?.resource?.kind !== "Telo.Definition" || typeof data.path !== "string") continue;
    const definition = written.get(coverKey("Telo.Definition", data.resource.name, data.filePath));
    const place = definition && writtenBodyEntryPlace(definition, data.path);
    if (!place) continue;
    const key = JSON.stringify([data.resource.name, data.filePath, place.entry, String(diagnostic.code), place.path]);
    const known = held.get(key);
    if (known) known.condition = space.or(known.condition, condition);
    else {
      held.set(key, {
        writtenBy: { name: data.resource.name, source: data.filePath },
        entry: place.entry,
        code: String(diagnostic.code),
        path: place.path,
        condition,
      });
    }
  }
  return [...held.values()].map(({ writtenBy, entry, code, path, condition }) => {
    const byView = new Map<ViewBinding | undefined, Condition>();
    return {
      declarations: [bodyEntryCoverKey(writtenBy, entry)],
      covers: (d: AnalysisDiagnostic) => {
        const body = provenanceOf(d)?.bodyEntry;
        if (!body || String(d.code) !== code || body.path !== path) return FALSE;
        let where = byView.get(body.binding);
        if (where === undefined) byView.set(body.binding, (where = composedThrough(condition, body.binding, space)));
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
   * flatten. Registers nothing: every configuration run reads `registration`.
   */
  analyzeRegistered(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache?: ZoneExportCache,
  ): AnalysisDiagnostic[] {
    assertManifestPositions(manifests);
    for (const manifest of manifests) recordDocumentPlaces(manifest);
    const order = new FindingOrder(manifests, options?.positions);
    const outer = this.order;
    const outerUnresolved = this.unresolvedReferences;
    this.order = order;
    this.unresolvedReferences = [];
    const registered = registration.registry._context();
    const scopes = {
      aliases: registered.aliases!,
      aliasesByModule: registered.aliasesByModule!,
      rootModules: registration.rootModules as Set<string>,
    };
    try {
      const found = withKindScopes(scopes, () => this.analyzeFindings(manifests, options, registration, zoneExportCache));
      return order.sort([...found, ...unreportedReferenceFindings(this.unresolvedReferences, found)]);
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
   */
  judgeDeclaration(
    load: JudgedLoad,
    document: ResourceManifest,
    placement: DeclarationPlacement,
    judgement?: { readonly untrusted?: boolean },
  ): DeclarationFinding[] {
    const { judged, generated } = judgedCopy(load, document, placement);
    const population = judgementPopulation(load, judged);
    const manifests = [...population.manifests, judged];
    const registration: DefinitionRegistration = load.registration.rootModules.has(placement.module)
      ? load.registration
      : { ...load.registration, rootModules: new Set([...load.registration.rootModules, placement.module]) };
    const options: AnalysisOptions = {
      moduleDocuments: load.moduleDocuments,
      ...(load.applicationSources ? { applicationSources: load.applicationSources } : {}),
    };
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
        };
        const found = withJudgementReading(reading, () =>
          this.choiceFreeFindings(manifests, manifests, options, registration, undefined, true),
        );
        const findings = order.sort([...found, ...unreportedReferenceFindings(this.unresolvedReferences, found)]);
        return judgementFindings(findings, generated);
      } finally {
        this.order = outer;
        this.unresolvedReferences = outerUnresolved;
        this.judgedPeer = outerPeer;
      }
    });
  }

  /** The findings of one run over a set no choice varies, finished; with
   *  `judging`, a declaration judgement's. */
  private choiceFreeFindings(
    manifests: ResourceManifest[],
    declarations: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache: ZoneExportCache | undefined,
    judging: boolean,
  ): AnalysisDiagnostic[] {
    const run = this.analyzeConfiguration(manifests, options, registration, zoneExportCache, undefined, judging);
    return finishFindings(
      run.diagnostics.map((diagnostic) => ({ diagnostic, condition: TRUE })),
      {
        space: NO_CHOICE_SPACE,
        universe: TRUE,
        dimensions: [],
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
        at: {},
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
    // read, and the branch each takes in each. The analysis runs once per
    // configuration over that configuration's expansion, and the merge
    // reports each finding once, labelled with the configurations it holds in.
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
      restrictConfigurations([], [{}], within);
      return this.choiceFreeFindings(manifests, declarations, options, registration, zoneExportCache, false);
    }
    const read = inAnalysisStage("setupRun", () => this.readConfigurations(manifests, options, registration, written));
    const { choices } = read;
    const scopeRegistry = read.registry;
    const scope = scopeRegistry._context();
    // A dependency's definition is expanded too, so its body is typed with its
    // bindings in scope, and what is found in it is its own module's to report.
    const entryModules = new Set(
      declarations.filter((m) => isModuleKind(m.kind)).map((m) => m.metadata?.name as string),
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
    // The configurations `within` keeps, labelled among themselves.
    const restricted = inAnalysisStage("configurationList", () =>
      restrictConfigurations(choices.dimensions, enumerateConfigurations(choices.dimensions), within, space),
    );
    // A verdict already attested for every configuration needs only the
    // registrations one run makes.
    const configurations = options?.skipValidation ? restricted.configurations.slice(0, 1) : restricted.configurations;
    // The union holds every configuration's expansion whatever `within` keeps,
    // so a branch no configuration takes is read at its own baseline. The
    // configurations kept are the care set of every key some configuration
    // holds: what they do not vary its door holds fixed, and its condition holds
    // only among them.
    const universe = inAnalysisStage("configurationCondition", () => configurationsCondition(space, configurations));
    // Every CEL site, judged once per key outside every configuration run: a
    // context judges a site in a configuration its key's condition holds in.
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
    // The named shapes no configuration varies are the shared registry's: every
    // run keeps the others in a layer of its own, and outside a run they are
    // withheld — a key reaches one only through its door.
    const scopeDefs = scopeRegistry._context().definitions!;
    const isNamedShape = (m: ResourceManifest): boolean => inheritedCapability(definitionOf(m, m), (k) => scopeDefs.resolve(k)) === "Telo.Type";
    // A warm boot (`skipValidation`) judges nothing, but promotes the same
    // shapes a cold one does: classified over the union all the same.
    const shapeUnion =
      union ??
      (options?.skipValidation
        ? expandUnion(manifests, space, choices.branchConditions(space), (sentinel) => read.refused.has(sentinel), true, choices.unreachable)
        : undefined);
    // What varies is judged over every configuration `within` keeps, though a
    // warm boot runs only the first: the one run must not make a shape the
    // others vary look constant, and register it shared.
    const shapeUniverse = options?.skipValidation ? configurationsCondition(space, restricted.configurations) : universe;
    // The one reader of the named shapes over every configuration.
    const shapeReader = shapeUnion
      ? inAnalysisStage("namedShapes", () => {
          const ctx = scopeRegistry._context();
          const scope = { defs: scopeDefs, aliases: ctx.aliases!, aliasesByModule: ctx.aliasesByModule ?? new Map(), rootModules: entryModules };
          return new NamedShapeReader({
            space,
            universe: shapeUniverse,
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
          });
        })
      : undefined;
    /** Whether some configuration varies the named shape at `id`: the reader
     *  holds more than one class of it, or none somewhere. */
    const shapeVaries = (id: string): boolean => shapeReader !== undefined && shapeReader.varies(id);
    const variantShapes = inAnalysisStage("namedShapes", () => {
      const varying = shapeReader ? shapeReader.declaredIds().filter(shapeVaries) : [];
      // A shape no configuration kept varies is registered as the reader holds it:
      // the registration run may have read another configuration of it, or —
      // narrowed to configurations where it is declared — none holding it.
      for (const [id, schema] of read.shapes) {
        if (!shapeVaries(id)) scopeDefs.registerNamedTypeSchema(id, shapeReader?.classes(id)[0]?.schema ?? schema);
      }
      for (const id of shapeReader?.declaredIds() ?? []) {
        if (read.shapes.has(id) || shapeVaries(id)) continue;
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
        const all = union!.declarations
          .filter((declaration) => isNamedShape(declaration.manifest))
          .map((declaration) => everyOptionOf(declaration.manifest) as ResourceManifest);
        everyOptionShapes = configuredNamedShapes(
          all,
          scope,
          libraryNamedShapes(options, scopeDefs, scope.aliases, scope.aliasesByModule, scope.rootModules),
        );
      }
      const named = parseCanonicalTypeSchemaId(ref)!;
      return everyOptionShapes(named.moduleName, named.typeName);
    };
    /** One run, with a named-shape layer of its own when shapes vary. */
    const inShapeLayer = <T>(body: () => T): T => {
      if (!shapeReader) return body();
      const { result, registered } = withShapeLayer(scopeDefs, (id) => !shapeVaries(id), body);
      scopeDefs.withholdShapes(registered.keys());
      return result;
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
              return shapeInstanceOf(id, within, ctx.aliases!, ctx.aliasesByModule ?? new Map());
            },
            isNamedShape,
            scopeAt: (declaration, projected, keys) => {
              const address = addressOf(declaration.manifest);
              if (!address) return undefined;
              const ctx = scopeRegistry._context();
              const sites = scopeDefs.referenceSites(projected as ResourceManifest, ctx.aliases, ctx.aliasesByModule);
              return scopeSiteAt(address, declaredScopes(sites), keys);
            },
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
              nestedPlacesOf: (declaration) => {
                const started = observingKeyCosts() ? performance.now() : undefined;
                // Read through the conditioned reach: a slot a varying named
                // shape declares holds its declaration only where it is a slot.
                const places = nestedPlacesOf(union, declaration, (projected, witness) => keySetup!.parts.nestedAt(projected, witness));
                if (started !== undefined) {
                  reportKeyCost({ kind: "nested-places", enumerations: places.enumerations, milliseconds: performance.now() - started });
                }
                return places;
              },
            },
            judgeOwnKey: (request) => this.judgeOwnKey(keySetup!, request),
            readsBeyondPresence: (request) => readsBeyondPresence(keySetup!, request),
            relationGroups: RELATION_GROUPS,
            uncarvedGroups: UNCARVED_GROUPS,
            relationAnchors: (group, declaration, unionKeys, witness) => {
              const part = keySetup!.parts.regionAt(declaration, unionKeys, witness);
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
              liftedBodyInstances(keySetup!, group, declaration, witness).instances.map((each) => each.written),
            writtenBodyKeysAt: (declaration, keys, witness) =>
              writtenBodyKeys(
                keySetup!.parts.regionsAt(declaration, [[]], witness).manifests[0]!,
                keySetup!.parts.bodyOf(declaration.manifest, witness),
                keys,
              ),
            relationReads: (group, declaration, unionKeys, witness, carved) => {
              const label = `${declaration.manifest.kind}/${declaration.manifest.metadata?.name}`;
              const lifted = inLiftedBody(keySetup!, declaration, unionKeys)
                ? liftedBodyInstance(keySetup!, group, declaration, unionKeys, witness, label)
                : undefined;
              const part = lifted?.part ?? keySetup!.parts.regionsAt(declaration, [unionKeys], witness, carved);
              return withCensusShapes(keySetup!, () => reachAt(keySetup!, witness, () => {
                const found = lifted?.found ?? instanceAtRoot(group, part, label, keyReaderScope(keySetup!));
                const reads = readerOf(group).reads(found.instance, found.region, keyReaderScope(keySetup!));
                const at = (keys: readonly (string | number)[]) => [...found.position, ...keys];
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
            judgeRelationSubVerdict: (request) => this.judgeRelationSubVerdict(keySetup!, request),
            judgeRelationPairSubVerdict: (request) => this.judgeRelationPairSubVerdict(keySetup!, request),
          }));
      // The passes that carry conditions, each run once over the union.
      const libraryReferences = new Map<ModuleDocuments, LibraryReferences>();
      let cycleTable: CycleFindings | undefined;
      let callGraphOfTables: ConditionedCallGraph | undefined;
      // What the consumers' expansion refuses, which covers what else is found there.
      let consumerPass: ReturnType<typeof consumerExpansionPass> | undefined;
      const passTables: Record<UnionPassName, PassTable> | undefined = solution
        ? (() => {
            const { defs, aliases, aliasesByModule, rootModules, names, parts } = keySetup!;
            reportConditionedPass("duplicateNames", false);
            reportConditionedPass("unusedDeclarations", false);
            reportConditionedPass("sinkAttachment", false);
            reportConditionedPass("observedStateDeclarations", false);
            reportConditionedPass("markReach", false);
            reportConditionedPass("scopedDuplicates", false);
            reportConditionedPass("scopedSinks", false);
            reportConditionedPass("cycles", false);
            reportConditionedPass("rethrowPlacement", false);
            reportConditionedPass("zoneRequirements", false);
            reportConditionedPass("zoneViolations", false);
            reportConditionedPass("durableRegions", false);
            reportConditionedPass("throwsCoverage", false);
            reportConditionedPass("resourceInputs", false);
            reportConditionedPass("optionalInputReferences", false);
            reportConditionedPass("templateBody", false);
            reportConditionedPass("needTable", false);
            reportConditionedPass("texts", false);
            reportConditionedPass("moduleDocuments", false);
            reportConditionedPass("kindDocuments", false);
            reportConditionedPass("scopedKindDocuments", false);
            reportConditionedPass("expansion", false);
            reportConditionedPass("importHostPaths", false);
            reportConditionedPass("moduleCallNames", false);
            reportConditionedPass("exports", false);
            reportConditionedPass("callableData", false);
            reportConditionedPass("scopedCoReferrers", false);
            reportConditionedPass("unreachedCoReferrers", false);
            reportConditionedPass("dynamicSelectors", false);
            reportConditionedPass("observedStateNeverRun", false);
            reportConditionedPass("targetDuplicates", false);
            reportConditionedPass("consumerExpansion", false);
            reportConditionedPass("portBinds", false);
            reportConditionedPass("portListeners", false);
            const moduleScopes = { aliasesByModule, rootModules: new Set(rootModules) };
            // Where a root module's optional need or resource input is proven present.
            const presentResource = (name: string): Condition =>
              space.some(
                choices.dimensions
                  .filter((d) => d.input === "resources" && d.needPath?.length === 1 && d.needPath[0] === name)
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
              ...(keySetup!.varying ? { varying: keySetup!.varying } : {}),
              libraries: options?.moduleDocuments,
              ...(observingDependencyParity() ? { parity: universe } : {}),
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
                rootModules.has((d.manifest.metadata as { module?: string } | undefined)?.module ?? (d.manifest.metadata?.name as string)),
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
                lifted: { parts, base: World.key(configurations[0]!), bodyUnits },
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
                  libraries: consumers.libraries(
                    heldEntryImports(
                      union!,
                      new Set(rootModules),
                      (keySetup!.scopedImportIndex ??= scopedImportIndex(
                        union!.declarations,
                        (holder) => scopeFieldsOf(defs, holder, aliases, aliasesByModule),
                        space,
                      )),
                    ),
                  ),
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
                read.kindFindings,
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
                capabilityOf: (m) =>
                  typeof m.kind === "string"
                    ? inheritedCapability(definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule), resolveMarkDef)
                    : undefined,
                isNamedShape,
                deadBranches: choices.unreachable,
              })),
              cycles: (cycleTable = inAnalysisStage("pass:cycles", () => cycleFindings({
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
                parity: observingDependencyParity(),
              }))),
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
              throwsCoverage: inAnalysisStage("pass:throwsCoverage", () => throwsFindings({
                graph: callGraph,
                union: union!,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                env: this.celEnv,
                libraries: new Map((options?.moduleDocuments ?? []).map((doc) => [doc.module, doc.manifests])),
                deadBranches: choices.unreachable,
              })),
              resourceInputs: inAnalysisStage("pass:resourceInputs", () => resourceInputFindings({
                union: union!,
                names,
                parts,
                defs,
                aliases,
                rootModules,
                acceptsKind: (supplied, required, isDeclaration) => kindSatisfies(supplied, required, defs, isDeclaration),
                documents: options?.moduleDocuments ?? [],
                base: World.key(configurations[0]!),
                universe,
              })),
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
                base: World.key(configurations[0]!),
                universe,
                defs,
                aliases,
                aliasesByModule,
                rootModules,
                reads: reached.has,
                isOwn: isOwnDefinition,
                bodyUnits,
                writtenEntries: (definition) => writtenBodyEntryNames(templates!.readingOf(definition)),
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
                base: World.key(configurations[0]!),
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
                base: World.key(configurations[0]!),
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
      if (absence) reportConditionedPass("ruleAbsence", false);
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
       *  branch's once the configurations' findings are read. */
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
        reportConditionedPass("scopedImportCollisions", false);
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
      inAnalysisStage("configurationRuns", () => {
      for (const assignment of configurations) {
        const at = space.assignment(assignment);
        const run = inShapeLayer(() => this.analyzeConfiguration(manifests, options, registration, zoneExportCache, {
          run: "configuration",
          decisions: choices.decide(assignment),
          narrowing: choices.narrowing(assignment),
          ...(liftedBodies ? { liftedBodies } : {}),
          decidedValue: (holder, source) => choices.valueIn(holder, source, assignment),
          ...(solution
            ? {
                cel: {
                  mode: "configuration" as const,
                  factsOf: (site: string) => solution.runFactsAt(site, assignment),
                  environments: () => keySetup!.typedEnvironments.environments(),
                },
                own: true as const,
              }
            : {}),
        }));
        if (solution && observingRelationParity()) {
          this.checkRelationParity(keySetup!, solution, World.key(assignment), run.reportsObservedState);
        }
        if (cycleTable && run.dependencyParity) {
          // The lifted lines are the one part of each table's this run's configuration holds in.
          const lifted = (cycleTable.parity ?? []).filter((part) => space.holds(part.condition, assignment));
          if (lifted.length !== 1) throw new Error(`internal: ${lifted.length} parts of the cycle table's parity lines hold in one configuration.`);
          const graph = (callGraphOfTables!.parity ?? []).filter((part) => space.holds(part.condition, assignment));
          if (graph.length !== 1) throw new Error(`internal: ${graph.length} parts of the call graph's parity lines hold in one configuration.`);
          reportDependencyParity({
            assignment: assignmentKey(assignment),
            run: run.dependencyParity.boot,
            lifted: [...lifted[0]!.lines],
            edges: { run: run.dependencyParity.edges, lifted: [...graph[0]!.edges] },
            incoming: { run: run.dependencyParity.incoming, lifted: [...graph[0]!.incoming] },
          });
        }
        if (run.ruleReports) throw new Error("internal: a configuration run of a conditioned analysis settled rule verdicts of its own.");
        for (const diagnostic of run.diagnostics) placedFindings.push({ diagnostic, condition: at });
      }
      });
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
          ...finishFindings(placedFindings, { ...finishing, covers: [...consumerCovers, ...bodyEntryCovers()], at: configurations[0]! }),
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
          false,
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
      // A branch no configuration takes is still checked: expanded in a
      // configuration reaching its choice, with that branch taken, and only what
      // is found inside it kept — in no configuration, which its label says. Its
      // expressions are judged there, once, outside the run, whatever `within`
      // keeps; the run asks only for the sites in its reach. An option of a
      // choice inside it is checked the same way, every option on the way that
      // the baseline does not take forced beside it.
      inAnalysisStage("deadBranchRuns", () => {
      for (const unreachable of choices.unreachable) {
        const decisions = new Map(choices.decide(unreachable.baseline));
        for (const [sentinel, branch] of unreachable.forcing) decisions.set(sentinel, branch);
        const factsOf = (site: string) => solution?.runFactsInDeadBranch(site, unreachable.site.sentinel as object, unreachable.branch);
        const run = inShapeLayer(() => this.analyzeConfiguration(manifests, options, registration, zoneExportCache, {
          run: "unreachable",
          decisions,
          narrowing: choices.narrowing(unreachable.baseline),
          ...(liftedBodies ? { liftedBodies } : {}),
          decidedValue: (holder, source) => choices.valueIn(holder, source, unreachable.baseline),
          // A branch no configuration takes reports no schema the environments read.
          cel: { mode: "configuration", factsOf, environments: () => [] },
          ...(solution ? { own: true as const } : {}),
        }));
        if (solution && observingRelationParity()) {
          this.checkRelationParity(
            keySetup!,
            solution,
            unreachable.world,
          );
        }
        if (run.ruleReports) throw new Error("internal: the run of a branch no configuration takes settled rule verdicts of its own.");
        const dead = deadWorldOf(unreachable);
        for (const diagnostic of run.diagnostics) placedFindings.push({ diagnostic, condition: FALSE, dead });
      }
      });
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
   * the dimensions of the whole space, every configuration `options.within`
   * keeps, and the union of every configuration's expansion over the whole
   * space with each element's presence condition — the one `analyze` reads,
   * whatever `within` keeps — beside the one configuration's expansion it
   * projects to.
   */
  configurationsOf(
    manifests: ResourceManifest[],
    options?: AnalysisOptions,
    registry?: AnalysisRegistry,
  ): {
    readonly dimensions: readonly Dimension[];
    readonly configurations: readonly Assignment[];
    readonly union: ConditionedExpansion;
    /** The template definitions the union's bodies are read from. */
    readonly templates: TemplateDefinitions | undefined;
    /** The branches no configuration takes, each with a configuration reaching
     *  its choice. */
    readonly unreachable: readonly UnreachableBranch[];
    expansionAt(assignment: Assignment): ResourceManifest[];
    /** The expansion of `assignment` with `forcing`'s choices taking the branch
     *  it names, and how its positions move back to where they are written. */
    expansionOf(assignment: Assignment, forcing?: Decisions): ChoiceExpansion;
    /** The forward views the one view builder makes over `assignment`'s own
     *  expansion — with `forcing`'s choices taking the branch it names — each
     *  projected there: its content and its place map. */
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
    // The oracle's enumeration: what `within` keeps, listed for the differential.
    const restricted = restrictConfigurations(choices.dimensions, enumerateConfigurations(choices.dimensions), options?.within ?? {}, space);
    const { union } = this.configurationUnion(manifests, choices, refused, scopeRegistry, space, templates, options?.moduleDocuments);
    // The set the union expands, as a configuration run holds it.
    manifests = withCoReferrerStandIns(manifests, scopeRegistry, options?.moduleDocuments);
    return {
      dimensions: choices.dimensions,
      templates,
      configurations: restricted.configurations,
      union,
      unreachable: choices.unreachable,
      expansionAt: (assignment) => expandChoices(manifests, choices.decide(assignment), skip, true).manifests,
      expansionOf: (assignment, forcing) => {
        const decisions = new Map(choices.decide(assignment));
        for (const [sentinel, branch] of forcing ?? []) decisions.set(sentinel, branch);
        return expandChoices(manifests, decisions, skip, true);
      },
      viewsAt: (assignment, forcing) => {
        // The same builder over the configuration's own expansion: a union of
        // no choice, every value it decides read in this configuration.
        const decisions = new Map(choices.decide(assignment));
        for (const [sentinel, branch] of forcing ?? []) decisions.set(sentinel, branch);
        const one = expandUnion(
          expandChoices(manifests, decisions, skip, true).manifests,
          new ConditionSpace([]),
          new Map(),
        );
        this.holdForwardViews(
          one,
          scopeRegistry,
          (holder, source) => {
            const decided = choices.valueIn(holder, source, assignment);
            return decided && [{ value: decided.value, condition: TRUE }];
          },
          this.runNestedConsumers(one, scopeRegistry),
          options?.moduleDocuments,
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
    for (const definition of templates?.definitions ?? []) union.addBody(templates!.readingOf(definition));
    const nested = this.liftedNestedConsumers(union, registry);
    const held = this.holdForwardViews(
      union,
      registry,
      (holder, source) => choices.valueOutcomes(holder, source, space),
      nested.map((n) => n.declaration),
      libraries,
    );
    return {
      union,
      views: held.evaluated,
      consumers: {
        lifted: held.consumers,
        nested: new Map(nested.map((n) => [n.declaration.manifest, n])),
        expandIn: held.expandIn,
        libraries: held.libraries,
      },
    };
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
  private liftedNestedConsumers(union: ConditionedExpansion, registry: AnalysisRegistry): NestedConsumer[] {
    const ctx = registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const rootModules = new Set(
      union.declarations.filter((d) => isModuleKind(d.manifest.kind)).map((d) => d.manifest.metadata?.name as string),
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
      const forcing = dead?.forcing;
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
   * Every forward view of `union`'s declarations, held beside them: the one
   * view builder over every configuration at once, each consumer's body
   * expanded lifted — a value a choice decides read in each of its options, a
   * value chained to a dimension in each value `valueOutcomes` gives it, a
   * reference in each declaration it names where it names it.
   */
  private holdForwardViews(
    union: ConditionedExpansion,
    registry: AnalysisRegistry,
    valueOutcomes: (
      holder: ResourceManifest,
      source: string,
    ) => readonly { readonly value: unknown; readonly condition: Condition }[] | undefined,
    /** The consumers written beneath its declarations, each held in it. */
    nested: readonly ConditionedDeclaration[],
    /** The imported libraries' documents, whose named shapes a view reads. */
    libraries: AnalysisOptions["moduleDocuments"],
  ): { evaluated: ViewEvaluation; consumers: TemplateConsumers; expandIn: LiftedConsumers["expandIn"]; libraries: LiftedConsumers["libraries"] } {
    const ctx = registry._context();
    const defs = ctx.definitions!;
    const aliases = ctx.aliases!;
    const aliasesByModule = ctx.aliasesByModule ?? new Map<string, AliasResolver>();
    const { space } = union;
    const manifests = union.declarations.map((d) => d.manifest);
    const rootModules = new Set(
      manifests.filter((m) => isModuleKind(m.kind)).map((m) => m.metadata?.name as string),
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
    const sites = new WeakMap<object, Map<string, Set<string>>>();
    const steps = new WeakMap<object, Map<string, object>>();
    const syntheticStep = (holder: ResourceManifest, source: string): object => {
      let bySource = steps.get(holder);
      if (!bySource) steps.set(holder, (bySource = new Map()));
      let step = bySource.get(source);
      if (!step) bySource.set(source, (step = {}));
      return step;
    };
    /** Every value `source`, written in `holder`, takes, each where it holds. */
    const liftedValueOutcomes = (holder: ResourceManifest, source: string) => {
      const outcomes = valueOutcomes(holder, source);
      if (!outcomes) return undefined;
      // Decided by a dimension: a step of its own, so a forced witness
      // reads it by its condition.
      const sentinel = syntheticStep(holder, source) as ChoiceStep["sentinel"];
      return outcomes.map(({ value, condition }, i): { value: unknown; holding: Holding } => ({
        value,
        holding: condition === TRUE ? EVERYWHERE : { condition, path: [{ sentinel, branch: String(i), taken: condition }] },
      }));
    };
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
      ...(only ? { only } : {}),
      lift: {
        space,
        ...(holds ? { holds } : {}),
        presence: (consumer) => (declared.get(consumer) ?? nestedDeclared.get(consumer))?.condition ?? TRUE,
        declarationsAt: (value, at) =>
          targetsOf(value, at.holder, declaringScopeOf(at.holder))?.map((t) => ({
            declaration: t.declaration,
            module: t.declaration ? moduleOfManifest(t.declaration) : undefined,
            holding: t.holding,
          })),
        valueOutcomes: liftedValueOutcomes,
        emitted: (value, instance, forwards, self) =>
          self
            ? selfForwardMarker(value, self)
            : forwards === undefined
              ? value
              : { __templateForward: { holder: forwards[0]?.holder as ResourceManifest, keys: [], outcomes: forwards } },
        writtenAt: (consumer) => union.placeOf(consumer).at,
      },
    });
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
      bodyOf: (consumer) => consumerBody(consumers.expansions.get(consumer)),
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
      const runner = built.runners.get(view.upstream);
      const dispatchedBy = runner ? dispatchSlotsInto(runner, view.entryName) : [];
      const dispatchPaths = runner ? bodyDispatchPathsInto(runner, view.entryName) : [];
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
        body: view.body,
        ...(dispatchedBy.length > 0 ? { dispatchedBy } : {}),
        ...(dispatchPaths.length > 0 ? { dispatchPaths } : {}),
        ...(view.root.unreachable ? { unreachable: true as const } : {}),
      };
      held.set(view.manifest, conditioned);
      linksOf.set(conditioned, view);
      union.addView(conditioned);
    }
    // A view's place holds a value its upstream evaluated before forwarding it
    // where the upstream's kind marks the path it came from compile-eval — at
    // any template further out.
    const evaluatedBefore = (view: ConditionedView, unionKeys: readonly (string | number)[]): boolean => {
      const path = formatPath(unionKeys);
      // A place with no written place in the consumer's world — an expression
      // the body wrote — is typed by the definition's own check.
      if (view.body?.noPlace.has(path)) return true;
      const link = linksOf.get(view)?.links.find((l) => l.at === path || path.startsWith(`${l.at}.`) || path.startsWith(`${l.at}[`));
      if (!link) return false;
      const upstreamPath = link.from + path.slice(link.at.length);
      if (celEvalModeAt(built.sites.get(view.upstream.manifest) ?? NO_CEL_EVAL_SITES, upstreamPath) === "compile") return true;
      const outer = view.upstream as ConditionedView;
      return linksOf.has(outer) && evaluatedBefore(outer, parseKeys(upstreamPath));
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
      const via = importReach(manifests, rootModules);
      const instances = reachedInstances(manifests, rootModules, entries);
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
      const out: LibraryExpansion[] = [];
      for (const documents of documentsOf) {
        if (rootModules.has(documents.module) || !via.loads(documents)) continue;
        for (const instance of instances) {
          if (instance.module !== documents.module) continue;
          const instanceManifests = documents.manifests.map(
            (m) => ({ ...m, metadata: { ...m.metadata, importPath: instance.path } }) as unknown as ResourceManifest,
          );
          const own = namesResolution(instanceManifests);
          const expanded = readTemplateConsumers({
            manifests: instanceManifests,
            names: own,
            registry: defs,
            shapes,
            aliases,
            aliasesByModule,
            rootModules,
            consumerModules: new Set([documents.module]),
            decidedValue: () => undefined,
            lift: {
              space,
              declarationsAt: (value, at) => {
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
                const scope = moduleAliasScope(at.holder.metadata, aliases, aliasesByModule);
                const declaration = declarationOf(
                  resolveReferenceOutcome(own, reference, module, (alias) => scope?.moduleForAlias(alias), undefined, at.holder),
                );
                return [{ declaration, module: declaration ? moduleOfManifest(declaration) : undefined, holding: EVERYWHERE }];
              },
              valueOutcomes: liftedValueOutcomes,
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
                message: `${reportLabel(holder)}: ${text}`,
                data: {
                  resource: { kind: holder.kind, name: meta?.name },
                  ...(typeof meta?.source === "string" ? { filePath: meta.source } : {}),
                  path: pathText(keys),
                },
              };
              return importAnchoredDiagnostic(code, documents.module, anchor, written.message, writtenPlaceOf(written));
            },
          }));
          out.push({ expanded, reaches });
        }
      }
      return out;
    };
    return { evaluated: evaluatedBefore, consumers, expandIn: expandLifted, libraries: expandLibraries };
  }

  /** What every configuration's analysis reads before it runs: the set's
   *  definitions registered, then its choices read in the scope they
   *  register, and the constructs the expansion reader refuses. */
  private readConfigurations(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    written: ChoiceReading,
  ): {
    choices: ChoiceReading;
    registry: AnalysisRegistry;
    refused: ReadonlySet<unknown>;
    expansion: ExpansionReading | undefined;
    /** The named shapes the registration run registered, none of them shared
     *  yet. */
    shapes: ReadonlyMap<string, Record<string, any>>;
    /** What the setup run found in the kind documents. */
    kindFindings: readonly AnalysisDiagnostic[];
  } {
    const documents = manifests.filter(isExpansionSentinel);
    const declarations = documents.length > 0 ? manifests.filter((m) => !isExpansionSentinel(m)) : manifests;
    // A choice's module calls and its branches' kinds are read in the scope the
    // set's own declarations registered.
    const scopeRegistry = registration.registry;
    const first = written.firstConfiguration;
    // Which named shapes a configuration varies is read off the union, which
    // the choices read here decide: until then every shape stays this run's.
    const defs = scopeRegistry._context().definitions!;
    let setup: ReturnType<StaticAnalyzer["analyzeConfiguration"]> | undefined;
    let choices = written;
    const shapes = withShapeLayer(defs, () => false, () => {
      setup = this.analyzeConfiguration(manifests, { ...options, skipValidation: true }, registration, undefined, {
        run: "setup",
        decisions: written.decide(first),
        narrowing: written.narrowing(first),
        ...(options?.skipValidation ? {} : { collectKind: true as const }),
      });
      const consumerReads = setup.consumerReads ?? [];
      if (written.sites.length > 0 || consumerReads.length > 0 || written.dimensions.length > 0) {
        choices = readChoices(
          declarations,
          documents,
          choiceScopeOf(manifests, scopeRegistry, [], registeredNeedTable(manifests, scopeRegistry, options?.moduleDocuments)),
          consumerReads,
          refusedSentinels(setup.expansion),
        );
      }
    }).registered;
    const refused = refusedSentinels(setup!.expansion);
    return { choices, registry: scopeRegistry, refused, expansion: setup!.expansion, shapes, kindFindings: setup!.kindFindings ?? [] };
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
      if (isModuleKind(m.kind) && m.metadata?.name) rootModules.add(m.metadata.name as string);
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
      globalsOverlays: new ModuleGlobalsOverlays(),
      kindsAndImports,
      writtenRefusals: new Set(expansion?.diagnostics ?? []),
      libraryManifests,
      typedEnvironments,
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
    /** Whether the module documents are held whole, rather than read as each
     *  declaring module's globals base. */
    whole = false,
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
    for (const each of whole ? [selection, setup.moduleDocuments, shared.dependent] : [selection, shared.dependent]) {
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
    const group = new Set<ResourceManifest>(ownRegion?.manifests ?? ownPart?.manifests ?? []);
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
    // too, as the regions held of it.
    const regionMembers = [
      ...regions
        .filter((region) => !selected.has(region.declaration))
        .flatMap((region) => region.manifests.filter((m) => m !== region.projection.value)),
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
            (consumer) => consumerBody(consumers?.expansions.get(consumer)),
            consumers?.bindingOf,
            viewShapes,
          );
    const allManifests = [...own];
    const moduleDocuments = whole ? own.filter((m) => isModuleKind(m.kind)) : setup.moduleBases(witness);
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
    const viewRegions = [...held, ...parts]
      .filter((region) => setup.views.has(region.declaration))
      .sort((a, b) => setup.union.views.indexOf(a.declaration as ConditionedView) - setup.union.views.indexOf(b.declaration as ConditionedView));
    const layout = new Map<ResourceManifest, readonly number[]>();
    for (const region of viewRegions) {
      const order = setup.union.views.indexOf(region.declaration as ConditionedView);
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
      const consumerPlaces = setup.union.project(consumer, witness.assignment, witness.forcing).places;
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
        places: setup.union.project(view.manifest, witness.assignment, witness.forcing).places,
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
    const sharedParts = new Set<object>(shared.parts);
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
    const forwards = keyDoorForwards(setup, witness, [...regions, ...held, ...parts, ...shared.parts], forwardViews);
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
   *  about it is reported at. */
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
        probes.push({
          severity: DiagnosticSeverity.Hint,
          code: `${PLACEMENT_PROBE}:${probed.length}`,
          source: SOURCE,
          message: "",
          data: { resource: { kind: m.kind, name: meta?.name as string }, filePath: meta?.source as string | undefined, path },
        });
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
      expressions.set(site, [...(expressions.get(site) ?? []), { engine, source }]);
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
      return reachAt(setup, request.witness, () => this.judgeKeyIn(setup, request));
    } finally {
      if (started !== undefined) reportKeyCost({ kind: "door", family: "cel", site: request.site, milliseconds: performance.now() - started });
    }
  }

  private judgeKeyIn(setup: KeySetup, request: KeyRequest): CelSiteVerdict {
    const { union, defs, aliases, aliasesByModule, rootModules, libraries, moduleCallNames, options } = setup;
    const { coverage, witness } = request;
    // A key is judged on its site's region (`CelRegion`), read at this witness:
    // its read producers carved, each stand-in carrying its producer's fact.
    // Without one — and on the reference side — the declaration is held whole.
    const region = request.region && !request.whole ? request.region(witness) : undefined;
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
      ...(part ? {} : { own: request.declaration }),
    };
    const selection = keySelection(setup, request.declaration, coverage, request.whole || request.byNameWhole);
    const normalized = this.normalizeKey(
      setup,
      scope,
      // The site's own declaration only where a class covers it by name.
      part ? selection.declarations.slice(1) : selection.declarations,
      // A region's site is judged where the union holds it: a forwarded value
      // as a site of the view holding it, never through a view built here.
      part || setup.views.has(request.declaration) ? "none" : "group",
      part ? [part] : [],
      request.whole,
      part,
      selection.byName,
      selection.wholeByName,
    );
    if (observingKeyCosts() && !request.whole && !request.byNameWhole) {
      reportDoorNodes("cel", request.site, normalized);
      reportKeyCost({ kind: "cel", site: request.site, nodes: normalized.nodes });
    }
    const { scopeMembers, templateVariants, forwardViews } = normalized;
    const groupManifests = [...normalized.groupManifests];
    const moduleScopes = { aliasesByModule, rootModules, libraries };
    // A scoped import of the group is no analysed member, yet its
    // `variables:` / `secrets:` are sites of its holder's.
    const celManifests = [...groupManifests, ...scopedImportsHeldBy(scopeMembers.all, groupManifests)];

    const { siteOf, expressionsOf, holdersOf } = this.siteIdsOf(celManifests, normalized.placed);
    const stepNames = region?.stepNames;
    const siteHolders = holdersOf(request.site);
    // The steps the site reads: a step it cannot reach is typed open, its
    // target never asked for. The inputs it reads: what its classes narrow.
    let stepsRead: Set<string> | undefined = new Set();
    const inputsRead = { whole: new Set<string>(), entries: new Set<string>() };
    for (const { engine, source } of expressionsOf(request.site)) {
      for (const expression of readSourcesOf(engine, source)) {
        const parsed = parseCelSource(expression);
        for (const chain of parsed ? extractAccessChains(parsed.root) : []) {
          const [head, name] = chain;
          if (head === "variables" || head === "secrets" || head === "resources") {
            if (name === undefined || name === INDEX_SEGMENT) inputsRead.whole.add(head);
            else inputsRead.entries.add(`${head}.${name}`);
          }
          if (head !== "steps" || !stepsRead) continue;
          if (chain.length < 2 || name === INDEX_SEGMENT) stepsRead = undefined;
          else stepsRead.add(name!);
        }
      }
    }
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
    // A body site's `resources` record lists the body as written — every entry
    // some way of deciding it declares — but an entry the site reads, which is
    // there exactly where its key's class says.
    const bodyHolder =
      isBodySiteId(request.site) && setup.templates?.definitions.includes(request.declaration.manifest)
        ? request.declaration.manifest
        : undefined;
    const mayHold = (definition: ResourceManifest): ReadonlyMap<string, string | undefined> | undefined => {
      if (!bodyHolder || templateKeyOf(definition) !== templateKeyOf(bodyHolder) || inputsRead.whole.has("resources")) return undefined;
      const may = new Map<string, string | undefined>(mayBodyEntries(setup.templates!.readingOf(bodyHolder)));
      for (const read of inputsRead.entries) if (read.startsWith("resources.") && may.has(read.slice(10))) may.set(read.slice(10), undefined);
      return may;
    };
    const bodyResources = bodyResourcesFor(
      defs,
      aliases,
      moduleScopes,
      (definition) => templateVariants.get(templateKeyOf(definition))?.variant.expansion.families,
      mayHold,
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
      if (coverage.observed === undefined) {
        throw new DoorRefusal(request.site, "whether any declaration reports observed state");
      }
      return coverage.observed;
    };
    const witnessRead: WorldReader<Condition> = {
      holds: (held) => union.space.holds(held, witness.assignment),
      taken: () => {
        throw new Error("internal: a named shape's class is read by its condition alone.");
      },
    };
    const instanceOf = (id: string) => shapeInstanceOf(id, request.declaration.manifest, aliases, aliasesByModule);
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
            { schema: (declared as Record<string, any>).schema, extends: (declared as Record<string, any>).extends },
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
      request.whole ? narrowingAt(setup.choices, witness) : narrowingOfReads(narrowingAt(setup.choices, witness), inputsRead),
      bodyResources,
      request.whole ? undefined : setup.globalsOverlays,
    );
    const moduleManifest =
      requests.moduleDocuments().find((mm) => mm.kind === "Telo.Application") ??
      requests.moduleDocuments().find((mm) => mm.kind === "Telo.Library");
    const libraryManifests = setup.libraryManifests as Map<string, ResourceManifest[]>;
    let catchLadderMemo: CatchLadder | undefined;
    const catchLadder = (): CatchLadder =>
      (catchLadderMemo ??= new CatchLadder(requests, defs, aliases, this.celEnv, aliasesByModule, new Set(rootModules), libraryManifests));
    let ownCatchListsMemo: CatchLadder | undefined;
    const ownCatchLists = (): CatchLadder =>
      (ownCatchListsMemo ??= new CatchLadder(
        listRequests(groupManifests),
        defs,
        aliases,
        this.celEnv,
        aliasesByModule,
        new Set(rootModules),
        libraryManifests,
      ));
    let observedStateContextMemo: Record<string, any> | null | undefined;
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
        ownCatchLists().holdsCatchEntryAt(m, path) ? catchLadder().caughtDataAt(m, path) : undefined,
      loopBindingsAt: (m, path) => {
        const found = templateVariants.get(templateKeyOf(m));
        return found ? loopBindingsAtPath(found.variant, m as { resources?: unknown }, path) : undefined;
      },
      ...(stepsRead ? { stepsRead } : {}),
      ...(stepNames ? { stepNamesAt: (m: ResourceManifest) => (siteHolders.has(m) ? stepNames : undefined) } : {}),
      typedEnvironments: setup.typedEnvironments,
      varyingShapeAnswer,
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
      configurationRun: false,
      onSchemaDependencies: (dependencies) => split.read(dependencies),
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
          celJudge.judge(e, "site", found, { site: request.site, key: request.key });
          // Where the run meets this occurrence: the manifest it stands in.
          facts.push({ layout: normalized.layout.get(m) ?? [], ...celJudge.factsAt(m, e.path, e.expr) });
          expressions.push({ engine: e.engineName, source: e.expr, module: m });
        },
      },
      { aliases, aliasesByModule, rootModules, shapes: readShapes },
    );
    if (expressions.length === 0) {
      throw new Error(`internal: the CEL site ${request.site} is missing from its key's environment.`);
    }
    if (request.census) heldToCensus(request.site, request.census, expressions);
    const diagnostics = normalized.placed(found);
    // A read the key does not cover is a refusal, whatever the verdict: a call
    // to a function, or a read of a declared `resources` entry — a member or
    // the whole value — whose content no class of the key holds.
    for (const { engine, source, module } of expressions) {
      const names = moduleCallNamesOf(moduleCallNames, module);
      for (const expression of readSourcesOf(engine, source)) {
        const parsed = parseCelSource(expression, names);
        if (!parsed) continue;
        for (const call of qualifiedCallsOf(parsed.root)) {
          const callee = call.slice(call.indexOf(".") + 1);
          if (!answersName(scope, callee)) throw new DoorRefusal(request.site, `for the function '${call}'`);
        }
        for (const chain of extractAccessChains(parsed.root)) {
          if (chain[0] !== "resources") continue;
          const read = chain[1] === undefined || chain[1] === INDEX_SEGMENT ? [...setup.names.names()] : [chain[1]];
          for (const name of read) {
            if (setup.names.declarationsNamed(name).length === 0 || holdsContentOf(scope, name)) continue;
            throw new DoorRefusal(request.site, `for the content of 'resources.${name}'`);
          }
        }
      }
    }
    const splitOn = split.discriminating();
    return { diagnostics, facts, ...(splitOn.length > 0 ? { split: splitOn } : {}) };
  }

  /**
   * Hold the census and the region parts to what normalizing each declaration
   * whole gives at `witness`: every group's enumeration of the whole against
   * the census anchors holding there, and each anchor's and read place's
   * region normalized on its own against the whole restricted to it. Run only
   * while observed (`observeRelationParity`).
   */
  private checkRelationParity(
    setup: KeySetup,
    solution: CelSiteSolution,
    witness: World,
    runObserved?: boolean,
  ): void {
    const carves = solution.carveParityAt(witness);
    const keys = solution.keyParityAt(witness);
    const observed = this.observedParityAt(setup, solution, witness, runObserved);
    withCensusShapes(setup, () => reachAt(setup, witness, () => this.relationParityAt(setup, solution, witness, carves, keys, observed)));
  }

  /** Where the observed-state class's flag differs from the flag of every
   *  declaration and view present at `witness`, and from the configuration
   *  run's own when `runObserved` is given. */
  private observedParityAt(
    setup: KeySetup,
    solution: CelSiteSolution,
    witness: World,
    runObserved: boolean | undefined,
  ): string[] {
    const class_ = solution.observedAt(witness);
    const present = [...setup.union.declarations, ...setup.union.views].filter((d) => setup.parts.presentAt(d, witness));
    const found: string[] = [];
    const whole = this.reportsObservedStateAt(setup, present, witness);
    if (class_ !== whole) found.push(`the observed-state class holds ${class_}, every present declaration and view ${whole}`);
    if (runObserved !== undefined && class_ !== runObserved) {
      found.push(`the observed-state class holds ${class_}, the configuration run's index ${runObserved}`);
    }
    return found;
  }

  private relationParityAt(
    setup: KeySetup,
    solution: CelSiteSolution,
    witness: World,
    carves: ReturnType<CelSiteSolution["carveParityAt"]>,
    keys: ReturnType<CelSiteSolution["keyParityAt"]>,
    observed: readonly string[],
  ): void {
    const census: string[] = [];
    const regions: string[] = [];
    let anchors = 0;
    let places = 0;
    const anchorsByGroup: Record<string, number> = {};
    const { union } = setup;
    const bySite = new Map<ConditionedDeclaration, RelationSite[]>();
    for (const site of solution.relationSites.values()) {
      bySite.set(site.declaration, [...(bySite.get(site.declaration) ?? []), site]);
    }
    for (const declaration of [...union.declarations, ...union.views]) {
      if (!setup.parts.presentAt(declaration, witness)) continue;
      const isView = setup.views.has(declaration);
      const holder = isView ? declaration.manifest : declaration.holder;
      const meta = (isView ? { ...declaration.manifest.metadata, name: viewSiteNameOf(union, declaration as ConditionedView) } : holder.metadata) as
        | { name?: unknown; source?: unknown }
        | undefined;
      const kind = holder.kind ?? expansionTagLabel(holder);
      const whole = setup.parts.partAt(declaration, witness);
      // A view standing for a scope member is written where the member is; the
      // part of a region says so at its root, and the whole says it nowhere.
      const writtenAt = isView && declaration.at.length > 0 ? [{ from: [] as (string | number)[], to: declaration.at }] : [];
      const enumerated = new Set<string>();
      // A body view's options stand where the lifted body wrote them, which
      // its whole normalization moves nothing by: its places go through the
      // union walk's mapping, as a region's root does.
      const bodyPlace = (place: UnionPlace): PlaceMapping[] =>
        isView && (declaration as ConditionedView).body !== undefined ? [regionRootMapping(place)] : [];
      for (const group of RELATION_GROUPS) {
        const reader = readerOf(group);
        for (const each of instancesIn(reader, whole.manifests, [], keyReaderScope(setup))) {
          // A lifted template body's anchors are found and held off its reading.
          if (each.manifest === whole.manifests[0] && inLiftedBody(setup, declaration, each.anchor)) continue;
          if (inUnreadBody(setup, declaration, each.anchor)) continue;
          anchors++;
          anchorsByGroup[group] = (anchorsByGroup[group] ?? 0) + 1;
          const place = placeByProjectedKeys(union, declaration, each.anchor, witness);
          if (!place.present) {
            census.push(`${kind}/${meta?.name}: the ${group} anchor at '${pathText(each.anchor)}' is in no place of the union`);
            continue;
          }
          const id = solution.relationSiteIdAt(
            declaration,
            relationSiteId(group, kind, meta?.name, meta?.source, isView ? viewAnchorText(place) : pathText(place.written)),
          );
          enumerated.add(id);
          // The anchor's region with its key's carves, against the declaration
          // normalized whole with the same places carved.
          const carved = carves.carved.get(id) ?? [];
          if (carved.length > 0) {
            places++;
            const wholeCarved = setup.parts.regionsAt(declaration, [[]], witness, carved);
            const part = setup.parts.regionsAt(declaration, [place.unionKeys], witness, carved);
            for (const mismatch of regionParity(
              { manifests: wholeCarved.manifests, mappings: [...writtenAt, ...bodyPlace(place), ...wholeCarved.projection.places.mappings] },
              { manifests: part.manifests, mappings: part.projection.places.mappings },
              each.anchor,
            )) {
              regions.push(`${id} (carved): ${mismatch}`);
            }
          }
          const readPlaces = reader.reads(each.instance, each.region, keyReaderScope(setup)).places.map((keys) => [...each.position, ...keys]);
          for (const keys of [each.anchor, ...readPlaces]) {
            const at = placeByProjectedKeys(union, declaration, keys, witness);
            if (!at.present) continue;
            places++;
            const part = setup.parts.regionAt(declaration, at.unionKeys, witness);
            for (const mismatch of regionParity(
              { manifests: whole.manifests, mappings: [...writtenAt, ...bodyPlace(at), ...whole.projection.places.mappings] },
              { manifests: part.manifests, mappings: part.projection.places.mappings },
              keys,
            )) {
              regions.push(`${id}: ${mismatch}`);
            }
          }
        }
      }
      const holding = new Set<string>();
      for (const site of bySite.get(declaration) ?? []) {
        if (inLiftedBody(setup, declaration, site.unionKeys)) continue;
        const path = relationSitePath(site);
        if (takenAt(union.space, site.condition, path, witness.assignment, witness.forcing)) holding.add(site.id);
      }
      for (const id of enumerated) if (!holding.has(id)) census.push(`the census holds no ${id}`);
      for (const id of holding) if (!enumerated.has(id)) census.push(`the census holds ${id}, which the declaration does not`);
    }
    reportRelationParity({
      witness: `${assignmentKey(witness.assignment)}${witness.forcing ? " (forced)" : ""}`,
      census,
      regions,
      carves: [...carves.mismatches, ...keys.mismatches],
      observed,
      byName: keys.byName,
      keySites: keys.compared,
      anchors,
      anchorsByGroup,
      places,
    });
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
      return reachAt(setup, request.witness, () => this.judgeRelationKeyIn(setup, request));
    } finally {
      if (started !== undefined) {
        reportKeyCost({ kind: "door", family: "relation", site: request.site.id, milliseconds: performance.now() - started });
      }
    }
  }

  private judgeRelationKeyIn(setup: KeySetup, request: RelationKeyRequest): RelationVerdict {
    const { site, witness, coverage, reads, roots, carved } = request;
    const { defs, aliases, aliasesByModule, rootModules, libraries } = setup;
    const reader = readerOf(site.group);
    if (isRelationStage(site.group)) reportRelationStage(site.group, false);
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
    const declared = new Set(reads.places.map((keys) => pathText(keys)));
    const scope: DoorScope = {
      site: site.id,
      union: setup.union,
      names: setup.names,
      witness,
      coverage,
      care: setup.careAt(witness),
    };
    // The site's own declaration only where a class covers it by name. A
    // view's reference to a sibling entry is aimed at that sibling's view for
    // the same consumer, which its door holds beside it.
    const selection = keySelection(setup, site.declaration, coverage, request.byNameWhole);
    const siblings = setup.views.has(site.declaration)
      ? siblingViewsRead(setup, site.declaration as ConditionedView, coverage)
      : [];
    const normalized = this.normalizeKey(
      setup,
      scope,
      [...selection.declarations.slice(1), ...siblings],
      "none",
      [part],
      false,
      undefined,
      selection.byName,
      selection.wholeByName,
    );
    if (!request.byNameWhole) reportDoorNodes("relation", site.id, normalized);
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
    const positions = positionsOf(part.manifests);
    const holding = (keys: readonly (string | number)[]) => manifestHolding(positions, [...found.position, ...keys]);
    // What the expressions of the part were typed as, by their keys at the witness.
    let factMaps: CelFactMaps | undefined;
    const factsOfPart = (): CelFactMaps => {
      if (factMaps) return factMaps;
      const maps = emptyCelFactMaps();
      const { siteOf } = this.siteIdsOf(part.manifests, normalized.placed);
      const occurrences = new Map<string, number>();
      visitManifest(
        [...part.manifests],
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
            replayCelFacts(maps, m, e.path, request.celFactsAt(id)?.filter((facts) => facts.source === e.expr)[occurrence]);
          },
        },
        { aliases, aliasesByModule, rootModules: new Set(rootModules), shapes: defs.shapeLookup },
      );
      return (factMaps = maps);
    };
    const read = (keys: readonly (string | number)[]) =>
      isAtOrAbove(found.instance.anchor, keys) ||
      reads.places.some((place) => isAtOrAbove(place, [...found.position, ...keys]));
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
        if (!reads.scopes) {
          throw new DoorRefusal(site.id, `for what the reference at '${pathText([...found.position, ...keys])}' names, which its reader does not declare`);
        }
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
        if (!reads.scopes) {
          throw new DoorRefusal(site.id, `for what the reference at '${path}' names, which its reader does not declare`);
        }
        return callSiteContext(holder, requests, defs, aliases, { aliasesByModule, rootModules: new Set(rootModules), libraries }, NO_CONDITIONS).resolveTarget(
          reference,
          path,
        );
      },
      place: (keys) => {
        const inHolder = [...found.position, ...keys];
        if (!declared.has(pathText(inHolder))) throw new DoorRefusal(site.id, `for the place '${pathText(inHolder)}', which its reader does not declare`);
        const at = holding(keys);
        return at ? valueAtKeys(at.manifest, at.keys) : undefined;
      },
      subject: () => found.manifest,
      callables,
      functions: (caller) => callables.dispatchFor(caller),
      enclosing: () => {
        if (!reads.enclosing) throw new DoorRefusal(site.id, "for what encloses its anchor, which its reader does not declare");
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
        if (!reads.facts || !read(keys)) {
          throw new DoorRefusal(site.id, `for what the expression at '${pathText([...found.position, ...keys])}' was typed as, which its reader does not declare`);
        }
        const at = holding(keys);
        return at ? relationFactsIn(factsOfPart(), at.manifest, pathText(at.keys)) : undefined;
      },
      steps: () => {
        if (!reads.steps) throw new DoorRefusal(site.id, "for the step results, which its reader does not declare");
        const effective = defs.effectiveSchemaOf(
          definitionInScope(defs, found.manifest.kind, found.manifest.metadata, aliases, aliasesByModule),
        ) as Record<string, any> | undefined;
        return effective
          ? buildStepContextSchema(found.manifest as Record<string, any>, effective, requests, defs, aliases, { aliasesByModule, rootModules: new Set(rootModules), libraries }, new Set(reads.steps))
          : undefined;
      },
    };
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
          ).result;
    return { diagnostics: normalized.placed(findings.map((each) => each.diagnostic)), leaves };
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
        }).result;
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
      }).result;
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
    const started = observingKeyCosts() && !request.whole && !request.focus?.discover ? performance.now() : undefined;
    try {
      return reachAt(setup, request.witness, () => this.judgeOwnKeyIn(setup, request));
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
    const door = !request.whole && !site.unit && !site.units ? focus?.door : undefined;
    const carved = (door ? door.carved : carvedWhere(site, holdsHere).map((text) => JSON.parse(text) as (string | number)[])).filter(
      (keys) => ![...roots.values()].some((root) => isAtOrAbove(root, keys) || isAtOrAbove(keys, root)),
    );
    // A lifted template body's sites are judged on the definition whole, its
    // body as the witness decides it.
    const regional = door !== undefined || (!request.whole && !site.unit && !site.units && (site.unionKeys.length > 0 || carved.length > 0));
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
      ...(region ? {} : { own: site.declaration }),
    };
    const selection = keySelection(setup, site.declaration, coverage, request.whole || request.byNameWhole);
    const normalized = this.normalizeKey(
      setup,
      scope,
      // The site's own declaration only where a class covers it by name.
      region ? selection.declarations.slice(1) : selection.declarations,
      // A view's schema checks are its own sites': a schema key's door builds
      // none.
      "none",
      region ? [region] : [],
      request.whole,
      region,
      selection.byName,
      selection.wholeByName,
    );
    const counted = !request.whole && !request.byNameWhole && !focus?.discover;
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
      rawOf: (m) => (m === group[0] && !setup.views.has(site.declaration) ? normalized.raw : undefined),
      creation: (m) => creation(m),
      groupOf: (m) => (m === group[0] ? group : undefined),
      inConfigurationRun: false,
      identifierNames: (m) => {
        // Step names from the references of the key's own declarations, the
        // only step recursion: no graph is built.
        if (!identifierPassReported) {
          reportIdentifierPass(false);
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
          }).result;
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
    const probes: AnalysisDiagnostic[] = [];
    raw.forEach(({ finding }, i) => {
      for (const path of [finding.judgedAt, (finding.diagnostic.data as { path?: string }).path ?? ""]) {
        probes.push({
          ...finding.diagnostic,
          code: `${PLACEMENT_PROBE}:${i}`,
          data: { ...(finding.diagnostic.data as Record<string, unknown>), path },
        });
      }
    });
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
    const diagnostics = normalized
      .placed(found)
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

  /** One configuration's analysis: `configuration` decides every choice and
   *  types each input it decides; without one, the manifests hold none. */
  private analyzeConfiguration(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache?: ZoneExportCache,
    configuration?: AnalysisConfiguration,
    judging = false,
  ): ConfigurationAnalysis {
    const purpose = configuration?.run ?? "whole";
    reportAnalysisRun(purpose);
    const started = observingKeyCosts() ? performance.now() : undefined;
    try {
      const run = this.analyzeConfigurationIn(manifests, options, registration, zoneExportCache, configuration, judging);
      reportRunFindings(purpose, () => ({
        diagnostics: run.diagnostics,
        ruleVerdicts: run.ruleReports !== undefined,
        dependencyDefinitionFindings: run.dependencyDefinitionFindings ?? [],
      }));
      return run;
    } finally {
      if (started !== undefined) reportKeyCost({ kind: "run", purpose, milliseconds: performance.now() - started });
    }
  }

  private analyzeConfigurationIn(
    manifests: ResourceManifest[],
    options: AnalysisOptions | undefined,
    registration: DefinitionRegistration,
    zoneExportCache?: ZoneExportCache,
    configuration?: AnalysisConfiguration,
    /** Set for a declaration judgement: only the judged declaration and the
     *  relations it takes part in are judged, and no module or kind document. */
    judging = false,
  ): ConfigurationAnalysis {
    const diagnostics: AnalysisDiagnostic[] = [];
    /** What a pass judging declarations one by one judges: the judged ones alone
     *  in a judgement. */
    const judgedOf = <T extends ResourceManifest>(list: T[]): T[] => (judging ? list.filter(isJudgedDeclaration) : list);
    const pushIn = (family: AnalysisFamily, ...found: AnalysisDiagnostic[]): void => {
      diagnostics.push(...inFamily(family, found));
    };
    // The kind documents' findings of the registration loop hold in every
    // configuration, so they are judged once: here for a plain analysis, by the
    // registration run for a union, and by no keyed run.
    const collectKind = configuration?.collectKind === true;
    const keyedRun = configuration?.own === true;
    const judgesKinds = !judging && (collectKind || (!options?.skipValidation && !keyedRun));
    const kindFindings: AnalysisDiagnostic[] = [];
    const kindOut = (family: AnalysisFamily, ...found: AnalysisDiagnostic[]): void => {
      if (collectKind) kindFindings.push(...inFamily(family, found));
      else pushIn(family, ...found);
    };
    const kindStage = (stage: DocumentStage): void => reportDocumentStage(stage, configuration !== undefined && !collectKind);
    const celFactsOf = configuration?.cel?.factsOf;
    // A whole document written behind an expansion tag declares nothing until it
    // is expanded, so no pass reads it as a declaration; the expansion reader
    // judges it.
    const written = manifests;
    const expansionDocuments = manifests.filter(isExpansionSentinel);
    if (expansionDocuments.length > 0) {
      manifests = manifests.filter((m) => !isExpansionSentinel(m));
    }
    let expansion: ExpansionReading | undefined;
    let choiceExpansion: ChoiceExpansion | undefined;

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
    if (!options?.skipValidation && !configuration?.own && !judging) {
      reportDocumentStage("importAliases", configuration !== undefined);
      pushIn("moduleDocuments", ...registration.duplicateAliases, ...(registration.reexportDuplicates ?? []));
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
    // Abstracts declare contracts that implementations target via `extends` (canonical)
    // or `capability: <AbstractKind>` (legacy). Until they're registered, validateReferences
    // can't resolve x-telo-ref entries pointing at library-declared abstracts — so abstracts
    // must go through register() too, not just the kernel builtins in the constructor.
    //
    // Normalize alias-prefixed `capability` and `extends` to canonical form using the
    // declaring scope's resolver, so `extendedBy` is keyed by canonical kind regardless
    // of alias choices. `capability` covers the legacy implements-this-abstract overload;
    // `extends` is the canonical first-class form.
    const refConstraintIssues: RefConstraintIssue[] = [];
    const refSlotIssues: RefSlotIssue[] = [];
    const shapeConstraintIssues: RefConstraintIssue[] = [];
    const shapeSlotIssues: RefSlotIssue[] = [];
    const scopeSlotDiagnostics: AnalysisDiagnostic[] = [];
    const zoneSlotIssues: ZoneSlotIssue[] = [];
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
    /** A `capability:` the roster refuses, at the declaration for the entry's
     *  own modules and at the entry's `imports:` entry reaching a dependency's. */
    const capabilityDiagnostic = (
      m: ResourceManifest,
      declaringModule: string | undefined,
      issue: CapabilityProblem,
    ): AnalysisDiagnostic => {
      const label = `${printedKindOf(m)} '${m.metadata?.name as string}'`;
      const written: AnalysisDiagnostic = {
        severity: DiagnosticSeverity.Error,
        code: issue.code,
        source: SOURCE,
        message: `${label}: ${issue.message}`,
        data: {
          resource: { kind: m.kind, name: m.metadata?.name as string },
          filePath: (m.metadata as { source?: string } | undefined)?.source,
          path: "capability",
        },
      };
      const via = declaringModule ? reach.of(declaringModule) : undefined;
      return declaringModule && via
        ? importAnchoredDiagnostic(issue.code, declaringModule, via, written.message, writtenPlaceOf(written))
        : written;
    };
    const projectionIssues: SchemaProjectionIssue[] = [];
    const resourceRuleIssues: ResourceRuleIssue[] = [];
    const referrerRuleIssues: ReferrerRuleIssue[] = [];
    /** Definition docs of the entry's own modules that may declare rules. Their
     *  referrer-rule declarations are checked after every kind is registered,
     *  because a `peers:` pointer is checked against the REFERRER kind's schema
     *  and that kind may be declared later in the same file. */
    const ownRuleDeclarers: ResourceManifest[] = [];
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
    if (judgesKinds) {
      for (const stage of KIND_LOOP_STAGES) kindStage(stage);
    }
    for (const registered of registration.definitions) {
      const { manifest: m, module: ownModule } = registered;
      // A refused capability is reported for a dependency's definition too —
      // anchored at the `imports:` entry reaching it — since the manifest
      // importing it cannot start.
      if (registered.capability && judgesKinds) kindOut("kindDocuments", capabilityDiagnostic(m, ownModule, registered.capability));
      // The rest only for definitions the author can edit: a published
      // dependency's is not the consumer's to fix.
      const entryOwned = isEntryOwned(m, rootModules);
      if (entryOwned && judgesKinds) {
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
      // Both rule families are checked once every kind is registered: a
      // resource rule against the MERGED schema, a referrer rule's `peers:`
      // against the REFERRER kind's schema.
      if (entryOwned && (judgesKinds || keyedRun)) ownRuleDeclarers.push(m);
    }

    // Where every expansion construct stands, read once every kind is known;
    // then this configuration's expansion, which every pass below reads. A
    // construct the reader refuses stays as written.
    // A lifted template body is read outside every run: the run holds its
    // definition with the body left out, so no pass below enters it.
    const lifted = configuration?.liftedBodies;
    const liftedKeys = lifted ? new Set([...lifted].filter((m) => m.kind === "Telo.Definition").map(templateKeyOf)) : undefined;
    const bodyBlind = lifted
      ? (list: ResourceManifest[]) => list.map((m) => (lifted.has(m) ? withoutTemplateBody(m) : m))
      : undefined;
    expansion = readExpansionSites(bodyBlind ? bodyBlind(manifests) : manifests, expansionDocuments, defs, aliases, aliasesByModule);
    if (configuration) {
      const refused = new Set(expansion.sites.filter((site) => site.refusal).map((site) => site.value));
      choiceExpansion = expandChoices(
        written,
        configuration.decisions,
        (sentinel) => refused.has(sentinel),
        true,
      );
      manifests = choiceExpansion.manifests;
    }
    if (bodyBlind) manifests = bodyBlind(manifests);
    // A kind document's are the union's once; every other declaration's are its
    // own keys', judged outside the runs.
    for (const m of manifests) {
      if (!isEntryOwned(m, rootModules) || !judgesKinds || (collectKind && !isKindDocument(m))) continue;
      valueTypeSlotIssues.push(...validateValueTypeSlots(m as unknown as ResourceManifest));
      // A derivation is written wherever a schema is — an instance's own
      // contract or a named shape as much as a definition's.
      projectionIssues.push(
        ...validateSchemaProjection(m as unknown as ResourceManifest, (document) =>
          defs.effectiveSchemaOf(document as unknown as ResourceDefinition),
        ),
      );
    }

    /** A named shape: a resource whose kind's capability is `Telo.Type`. A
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
      if (inheritedCapability(defs.resolve(canonicalKind), (k) => defs.resolve(k)) !== "Telo.Type") return undefined;
      return { ownModule, typeName: m.metadata.name as string, scope };
    };

    const libraryShapes = libraryNamedShapes(options, defs, aliases, aliasesByModule, rootModules);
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
    /** Every named shape `set` holds with its `extends` parents folded, as the
     *  kernel registers it — a shape the set holds before a library's own. */
    const foldedShapesOf = (
      set: readonly ResourceManifest[],
      // Registration reads each shape with its nested shape references made
      // canonical in its own module, before folding mixes modules.
      canonical = false,
    ): Array<{ m: ResourceManifest; id: string; schema: Record<string, any> }> => {
      const shapes = set.flatMap((m) => {
        const shape = namedShapeOf(m);
        if (!shape) return [];
        const written = shapeSchemaWithCanonicalKinds(m.schema as Record<string, any>, shape.scope);
        const schema = canonical
          ? canonicalShapeSchema(written, shape.ownModule, (alias, name) => shape.scope.declaringModule(alias, name))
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
      return shapes.map(({ m, shape, schema }) => ({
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
    if (!collectKind && !keyedRun && judgesKinds) {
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
        d.metadata?.module ? `${d.metadata.module}.${d.metadata.name}` : d.metadata?.name;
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
    for (const declarer of judgesKinds ? ownRuleDeclarers : []) {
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
    for (const declarer of judgesKinds ? ownRuleDeclarers : []) {
      const name = declarer.metadata?.name as string;
      const module = (declarer.metadata as { module?: string } | undefined)?.module;
      const registered = defs.resolve(module ? `${module}.${name}` : name) ?? (declarer as unknown as ResourceDefinition);
      const declared = new Set(Object.keys(effectiveThrows(registered, (k) => defs.resolve(k))?.codes ?? {}));
      for (const problem of raisesProblems(declarer as { metadata?: { name?: unknown }; schema?: unknown }, declared)) {
        scopeSlotDiagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "RAISES_INVALID",
          source: SOURCE,
          message: problem.message,
          data: {
            resource: { kind: declarer.kind, name },
            filePath: (declarer.metadata as { source?: string } | undefined)?.source,
            path: problem.path,
          },
        });
      }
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
    for (const declarer of judgesKinds ? ownRuleDeclarers : []) {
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
    // slot's need type and the kind's own capability may be declared anywhere.
    // The slot on the kind's own schema; its holder on the merged one, as the
    // kernel judges it — a slot an abstract declares binds each implementation.
    if (judgesKinds) {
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
    if (judgesKinds) {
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
    }

    // Reference-form validation — enforce `!ref` as the only reference shape.
    // Runs on the RAW manifests, BEFORE inline extraction and sentinel
    // resolution, while an author-written `{kind, name}` is still
    // distinguishable from the resolver's own substitution (after Phase 2/2.5
    // they are the same object).
    if (!options?.skipValidation || collectKind) {
      for (const issue of refConstraintIssues) {
        const found = refConstraintDiagnostic(issue, defs, options?.moduleDocuments ?? []);
        if (found) kindOut("kindDocuments", found);
      }
      // Each reference form judged once per key of its declaration, and a
      // definition's body once with the kind documents, outside the runs.
      if (!configuration?.own && !collectKind) {
        reportOwnStage("referenceForms", configuration !== undefined);
        diagnostics.push(
          ...validateReferenceForms(judging ? manifests.filter(isJudgedDeclaration) : manifests, defs, aliases, aliasesByModule, {
            resolvedIn: judging ? isJudgedDeclaration : undefined,
          }),
        );
      }
      if (!configuration?.own && !collectKind) diagnostics.push(...expansion.diagnostics);
      // A named shape's own declaration is its keys' to judge.
      for (const issue of shapeConstraintIssues) {
        const found = refConstraintDiagnostic(issue, defs, options?.moduleDocuments ?? []);
        if (found) diagnostics.push(found);
      }
      for (const issue of shapeSlotIssues) diagnostics.push(refSlotIssueDiagnostic(issue));
      // The x-telo-ref annotation's own validity — the strict half of the
      // accessor split; `readRefSlot` stays lenient so surfaces keep working
      // mid-migration, and this reports what leniency would silently absorb.
      for (const issue of refSlotIssues) kindOut("kindDocuments", refSlotIssueDiagnostic(issue));
      kindOut("kindDocuments", ...scopeSlotDiagnostics);
      // The same split for `x-telo-type`. Its reader returns a slot with no
      // entry for a name it does not know, which is what an unrecognized brand
      // used to do SILENTLY — the slot simply lost its identity.
      for (const issue of valueTypeSlotIssues) {
        const found = valueTypeSlotDiagnostic(issue);
        if (isKindDocument(issue.manifest)) kindOut("kindDocuments", found);
        else diagnostics.push(found);
      }
      // Same split for the two zone annotations. Unreadable ones fail in
      // OPPOSITE directions — a dropped requirement is silently unenforced, a
      // dropped provision invents failures — so neither can be left to
      // leniency.
      // A projection nothing can read does not fail — it stops typing the
      // consumers counting on it, which puts a misspelled field back where the
      // projection exists to catch it earlier.
      for (const issue of [...resourceRuleIssues, ...referrerRuleIssues]) {
        kindOut("ruleAbsence", ruleIssueDiagnostic(issue));
      }
      for (const issue of projectionIssues) {
        const found = schemaProjectionDiagnostic(issue);
        if (isKindDocument(issue.manifest)) kindOut("kindDocuments", found);
        else diagnostics.push(found);
      }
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
    }

    // The `callsCoReferrers` fan-out is closed-world at the assembly root: each
    // imported library's co-referrers, holders and the paths reaching them join
    // the set as that library's code.
    const standIns = coReferrerStandIns(manifests, options?.moduleDocuments ?? [], { defs, aliases, aliasesByModule });
    if (standIns.length > 0) manifests = [...manifests, ...standIns];

    // A stamp an author wrote on a nested declaration is refused as written, in
    // every option of every choice — a library's at the import reaching it —
    // judged once with the expansion's refusals, outside every run.
    if (!options?.skipValidation && !configuration?.own && !collectKind) {
      diagnostics.push(
        ...nestedStampFindings(written, options?.moduleDocuments ?? [], rootModules, reach, { defs, aliases, aliasesByModule }, configuration !== undefined),
      );
    }

    // Phase 2: extract inline resources from x-telo-ref slots into first-class
    // manifests, each stamped with its holder's module.
    const allManifests = normalizeInlineResources(manifests, defs, aliases, aliasesByModule);

    // Phase 2.5: resolve `!ref <name>` sentinels at every ref slot to canonical
    // {kind, name} objects so downstream phases (validation, dependency graph,
    // kernel controllers) see a uniform shape. Runs after normalize so both
    // original and inline-extracted manifests have their sentinels resolved.
    resolveRefSentinels(allManifests, aliases, aliasesByModule, listResolution(allManifests), defs);

    // Every `x-telo-scope` member is a declaration of its holder's module,
    // scoped to the holder: it joins the analysed set and runs through every
    // pass a top-level resource does, and `scopeMembers.relocate` below reports
    // what a pass finds about it at its place inside the holder.
    const collectedMembers = collectScopeMembers(allManifests as unknown as ResourceManifest[], (d) =>
      defs.referenceSites(d, aliases, aliasesByModule),
    );
    const scopeMembers = new ScopeMembers([
      ...collectedMembers.analysed,
      ...collectedMembers.kindDocuments,
    ]);
    allManifests.push(...collectedMembers.analysed.map((member) => member.declaration));
    // A scoped import is no analysed member, yet its `variables:` /
    // `secrets:` are judged as an `imports:` entry's are: its CEL in the
    // import's environment, its inputs against its library's.
    const scopedImportMembers = scopedImportsHeldBy(scopeMembers.all, allManifests as unknown as ResourceManifest[]);
    // A scoped import named like an import of its module, and a name two scope
    // arrays of one holder share: judged once over the union, outside the runs.
    if (!configuration?.own && configuration?.run !== "setup" && !judging) {
      reportConditionedPass("scopedImportCollisions", configuration !== undefined);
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
          decidedValue: configuration?.decidedValue ?? (() => undefined),
        })
      : undefined;
    // What each consumer's expansion refuses: over every configuration it is
    // the `consumerExpansion` pass, read once outside the runs, which expand
    // a consumer here only for the forward views built over it.
    const judgesConsumers = !configuration?.own && configuration?.run !== "setup";
    if (judgesConsumers) reportConditionedPass("consumerExpansion", configuration !== undefined);
    if (consumers && judgesConsumers) pushIn("consumerExpansion", ...consumers.diagnostics);
    // A dependency's own declarations of another library's templated kind: the
    // entry's check does not read them as written, yet the kernel expands each at
    // its `init()` all the same. Their choices are decided through the import
    // binding by the configuration in force (a literal is a fact, a chain to the
    // entry's dimensions is decided per configuration), and everything the
    // expansion refuses is reported at the entry's `imports:` entry reaching the
    // dependency. A value chained to an open binding is the configuration
    // reading's one refusal at that binding; what follows from it is dropped.
    const libraryDocuments = options?.moduleDocuments ?? [];
    const dependencyReads: { holder: ResourceManifest; source: string }[] = [];
    if (
      !judging &&
      (judgesConsumers || configuration?.run === "setup") &&
      libraryDocuments.some((d) => d.manifests.some(holdsTemplateConstructs))
    ) {
      const via = importReach(manifests as ResourceManifest[], rootModules);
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
        if (rootModules.has(documents.module) || !via.loads(documents)) continue;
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
            decidedValue: configuration?.decidedValue ?? (() => undefined),
            resourceInputs,
          });
          dependencyReads.push(...dependencyConsumers.reads);
          if (options?.skipValidation) continue;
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
          (consumer) => consumerBody(consumers?.expansions.get(consumer)),
          consumers?.bindingOf,
          viewShapes,
        );
    if (forwardViews) allManifests.push(...forwardViews.analyzed);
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
        return entry && { entryKind: entry.entryKind, entryName: entry.entryName, consumer: entry.root };
      },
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




    // A `use` case map's selector written in CEL is a hard diagnostic — a call
    // graph known only at runtime is not statically analyzable, and no fallback
    // is conservative for every consumer. Scoped to the entry's own modules:
    // a published dependency's manifest is not the consumer's to fix.
    // Over every configuration both are passes over the conditioned call graph
    // (`dynamicSelectors`, `scopedCoReferrers`), read once.
    const judgesGraphPasses = !configuration?.own && configuration?.run !== "setup";
    if (!options?.skipValidation) {
      // The run's graph is read as the declarations stand here, with the named
      // shapes the run registers in place, whichever reader asks first.
      getCallGraph();
      if (judgesGraphPasses) {
        reportConditionedPass("dynamicSelectors", configuration !== undefined);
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
      }

      // A co-referrer declared in a scope exists only while the scope runs, so
      // no dispatch through a `callsCoReferrers` slot can reach it.
      const coReferrerKindOf = (m: ResourceManifest): string | undefined => coReferrerKindIn(defs, aliases, aliasesByModule, m);
      if (judgesGraphPasses) {
        reportConditionedPass("scopedCoReferrers", configuration !== undefined);
        pushIn("scopedCoReferrers", ...coReferrerScopedDiagnostics(getCallGraph(), defs, rootModules, reach, coReferrerKindOf));
      }
      // A co-referrer no dispatch reaches is never called; a library's is judged
      // by whoever imports it, so only under an Application root. Over every
      // configuration, the `unreachedCoReferrers` pass.
      if (judgesGraphPasses) {
        reportConditionedPass("unreachedCoReferrers", configuration !== undefined);
        if (allManifests.some((m) => m.kind === "Telo.Application")) {
          pushIn("unreachedCoReferrers", ...unreachedCoReferrerDiagnostics(getCallGraph(), defs, rootModules, coReferrerKindOf));
        }
      }

      // Zone requirements — a projection over the same graph: propagate along
      // `call` edges, discharge at providing slots under correlation, fire at
      // terminating edges and boot. Imported libraries' export contracts are
      // derived over their full documents (options.moduleDocuments — the
      // flattened view no longer holds their internal dispatch chains), cached
      // per library in the host-lifetime `zoneExportCache`.
      if (!configuration?.own) {
        reportConditionedPass("zoneRequirements", configuration !== undefined);
        pushIn("zoneRequirements", 
          ...runZoneAnalysis({
            manifests: allManifests as unknown as ResourceManifest[],
            graph: withTemplateDispatchEdges(getCallGraph(), forwardViews),
            shownAs: templateViewShownAs(forwardViews),
            defs,
            aliases,
            aliasesByModule,
            rootModules,
            moduleDocuments: options?.moduleDocuments,
            cache: zoneExportCache,
          }),
        );
      }

      // A region must not contain a resource that declares it cannot honour what
      // the region promises — the downward walk over every zone attribute. The
      // durable rules walk the same regions once each function's flags are
      // derived, below.
      if (!configuration?.own) {
        reportConditionedPass("zoneViolations", configuration !== undefined);
        pushIn("zoneViolations", 
          ...validateZoneViolations({
            graph: getCallGraph(),
            resolveDef: regionDefResolver(defs, aliases, aliasesByModule),
            schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
            reportModules: rootModules,
          }),
        );
      }
    }

    // Phase 2.6: register each named `Telo.Type` resource's schema under its
    // canonical module-scoped id (`telo://<module>/<name>`), validate
    // `telo://Self|Alias/Type` schema refs resolve to one, then rewrite those
    // refs to the canonical id so AJV resolves them at compile time. Register
    // and validate BEFORE the rewrite, while the authored authority is intact.
    // The schema registered is the shape's with its `extends` parents folded —
    // what the kernel registers, so a nested `$ref` to it reads the inherited
    // members too.
    for (const { m, id, schema } of foldedShapesOf(allManifests as unknown as ResourceManifest[], true)) {
      const typeName = m.metadata.name as string;
      const ownModule = (m.metadata as { module: string }).module;
      const registered = defs.registerNamedTypeSchema(id, schema);
      // Kinds and named types share one `telo://<module>/<Name>` id space. A
      // collision would leave every `$ref` to that id resolving to the kind's
      // schema — validating the wrong shape, silently — so it is an error, not
      // a last-writer-wins.
      // Judged with the declaration's names, once per key, outside a keyed run.
      if (!registered && !options?.skipValidation && !configuration?.own) {
        diagnostics.push(duplicateSchemaIdDiagnostic(m, ownModule, typeName));
      }
    }
    // Declared runtime requirements, FIRST among the validators and suppressing
    // the rest for any module this runtime cannot read. A module that adopted
    // newer syntax also produces the vocabulary errors that syntax causes here —
    // an unknown `use` token, an object where a zone annotation expects a
    // pointer, an `additionalProperties` violation against a kernel-owned
    // schema — every one of which is true and blames the module's author for a
    // version skew. Reporting them beside the gate would bury the one message
    // that names the actual cause and the actual fix.
    // Keyed runs and the registration run judge none: the union's pass does.
    const judgesDocuments = !configuration?.own && configuration?.run !== "setup" && !judging;
    if (judgesDocuments) reportDocumentStage("requires", configuration !== undefined);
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
      // once per key outside a keyed run. Before the references are made
      // canonical, while the authored authority is intact.
      if (!configuration?.own) {
        for (const m of judging ? allManifests.filter(isJudgedDeclaration) : allManifests) {
          reportRelationStage("namedShapeReferences", configuration !== undefined);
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
            narrowing: configuration?.narrowing,
            moduleDocuments: options?.moduleDocuments ?? [],
            applicationSources: options?.applicationSources ?? {},
            namesIn: bodyReachNames(() => allManifests as ResourceManifest[]),
          })) {
            diagnostics.push(diagnostic);
          }
        }
      }
      // §14.1 / §10.3: redaction paths and `on_full: block` are statically
      // detectable, so they fail `telo check` rather than only at boot.
      // What each import and each sink declares is judged beside the document;
      // the module document's own `logging:` is the union's pass.
      if (!configuration?.own) {
        reportOwnStage("importAndSinkLogging", configuration !== undefined);
        diagnostics.push(...validateImportAndSinkLogging(allManifests, defs, aliases, aliasesByModule));
      }
      if (!configuration?.own && !judging) {
        reportDocumentStage("logging", configuration !== undefined);
        pushIn("moduleDocuments", ...validateModuleDocumentLogging(allManifests));
        reportDocumentStage("metricViews", configuration !== undefined);
        pushIn("moduleDocuments", ...validateMetricViews(allManifests as ResourceManifest[]));
      }
      if (!configuration?.own) {
        reportConditionedPass("sinkAttachment", configuration !== undefined);
        reportConditionedPass("scopedSinks", configuration !== undefined);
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
      }
      // Module-artifact surface: bundled-controller selector qualifiers and the
      // published `layers:` index. Every case is decidable from the manifest and
      // would otherwise fail on a consumer's machine — or, for a mistyped platform
      // axis, silently offer one platform's binary to every host.
      if (!configuration?.own && !judging) {
        reportDocumentStage("controllerSelectors", configuration !== undefined);
        pushIn("kindDocuments", ...validateControllerSelectorDocuments(allManifests));
        reportDocumentStage("moduleArtifact", configuration !== undefined);
        pushIn("moduleDocuments", ...validateModuleDocumentArtifact(allManifests));
      }
      // The module doc's `native:` block: each rule decides whether a platform's
      // file can ever match a host, or whether two layers would write one path.
      if (!configuration?.own && !judging) {
        reportDocumentStage("nativeEntries", configuration !== undefined);
        pushIn("moduleDocuments", ...validateNativeEntries(allManifests, rootModules));
      }
      // The module doc's `sources:` block: where each staged file comes from.
      if (!configuration?.own && !judging) {
        reportDocumentStage("sourceEntries", configuration !== undefined);
        pushIn("moduleDocuments", ...validateSourceEntries(allManifests, rootModules));
      }
      // The descriptive `metadata:` surface. Nothing in the kernel branches on
      // these fields, which is precisely why they need a check: a mistyped one
      // has no runtime failure mode that would ever surface it.
      if (!configuration?.own && !judging) {
        reportDocumentStage("kindMetadata", configuration !== undefined);
        pushIn("kindDocuments", ...validateKindDocumentMetadata(allManifests, defs, aliases, rootModules));
        reportDocumentStage("moduleMetadata", configuration !== undefined);
        pushIn("moduleDocuments", ...validateModuleDocumentMetadata(allManifests, defs, aliases));
      }
      // Every author-written name. Telo has no lexer, so a name's shape is
      // unchecked where it is declared and its consequences land at whichever
      // CEL site reads it — for a hyphen, sometimes as silent arithmetic. Takes
      // the call graph for step names rather than re-walking the step arrays.
      // A name's verdict reads the name and its kind's level alone, so in a run
      // whose sites are keyed each declaration's names are judged once per key
      // of its schema sites, outside the run.
      if (!configuration?.own) {
        reportIdentifierPass(configuration !== undefined);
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
      }
      // A `rethrow:` outside every catch: branch has no caught failure to re-raise.
      if (!configuration?.own) {
        reportConditionedPass("rethrowPlacement", configuration !== undefined);
        pushIn("rethrowPlacement", 
          ...validateRethrowPlacement(defs, aliases, rootModules, getCallGraph(), {
            aliasesByModule,
            rootModules,
            libraries,
          }),
        );
      }
      // A file embed resolves at resource creation, so one written on a doc that
      // is never instantiated is read by nothing and would ship silently.
      if (!configuration?.own) {
        reportOwnStage("includePlacement", configuration !== undefined);
        diagnostics.push(...validateIncludePlacement(allManifests));
      }
      // A relative host path is read only where the host supplies it, so one a
      // kind or a library writes as its own default names nothing fixed.
      if (!configuration?.own && !judging) {
        reportDocumentStage("kindHostPathDefaults", configuration !== undefined);
        pushIn("kindDocuments", ...validateKindHostPathDefaults(allManifests as unknown as ResourceManifest[], rootModules));
        reportDocumentStage("hostPathDefaults", configuration !== undefined);
        pushIn("moduleDocuments", ...validateLibraryHostPathDefaults(allManifests as unknown as ResourceManifest[], rootModules));
      }
      // The command-line bindings the kernel parses argv against: a conflict
      // between two of them, or a secret on the command line.
      if (!configuration?.own && !judging) {
        reportDocumentStage("applicationArguments", configuration !== undefined);
        pushIn("moduleDocuments", ...validateApplicationArguments(allManifests as unknown as ResourceManifest[], rootModules));
        reportDocumentStage("inputDefaults", configuration !== undefined);
        pushIn("moduleDocuments", ...validateInputDefaults(
            allManifests as unknown as ResourceManifest[],
            { aliases, aliasesByModule, rootModules },
            inputShapeLookup(plainShapeReader(allManifests as unknown as ResourceManifest[]), PLAIN_READER, {
              aliases,
              aliasesByModule,
              rootModules,
            }),
          ),
        );
        // An input entry recursing in place: refused where it is declared, a
        // dependency's at the import reaching it.
        reportDocumentStage("inputCycles", configuration !== undefined);
        pushIn("moduleDocuments", ...moduleInputCycleDiagnostics(allManifests as unknown as ResourceManifest[], rootModules, reach));
        reportDocumentStage("libraryInputCycles", configuration !== undefined);
        pushIn(
          "moduleDocuments",
          ...moduleInputCycleDiagnostics(reachedLibraryDocuments(allManifests as unknown as ResourceManifest[], options?.moduleDocuments), rootModules, reach, true),
        );
      }
    }
    if (!options?.skipValidation && !configuration?.own) {
      // A `${{` left in a plain string: unmigrated, or no readable hole.
      reportOwnStage("untaggedInterpolation", configuration !== undefined);
      reportDocumentStage("libraryUntagged", configuration !== undefined);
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
      if (!isDerivedShapeCandidate(m, derivedScope)) continue;
      const ownModule = (m.metadata as { module: string }).module;
      const typeName = m.metadata!.name as string;
      const schema = derivedShapeOf(m as unknown as Record<string, any>, derivedSynthesis);
      if (!schema) continue;
      const registered = defs.registerDerivedShape(canonicalTypeSchemaId(ownModule, typeName), schema);
      if (!registered && !options?.skipValidation && !configuration?.own) {
        diagnostics.push(duplicateSchemaIdDiagnostic(m, ownModule, typeName));
      }
    }

    // A text slot at or beneath an accessor field, a malformed text, browser-export,
    // application-source, path-params or co-referrer annotation: the kernel
    // refuses the kind when it registers it, so a dependency's is reported at the
    // `imports:` entry reaching it. Judged once, each named shape it reaches read
    // through the named-shape reader: here for a plain analysis, by the union's
    // `kindDocuments` pass otherwise.
    if (configuration === undefined && !options?.skipValidation && !judging) {
      reportDocumentStage("kindAnnotations", false);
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
    if (configuration === undefined && !options?.skipValidation && !judging) {
      reportDocumentStage("kindContracts", false);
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
        ...(expansion ? { expansion } : {}),
        ...(collectKind ? { kindFindings } : {}),
        ...(consumers || dependencyReads.length > 0
          ? { consumerReads: [...(consumers?.reads ?? []), ...dependencyReads] }
          : {}),
      };
    }

    // `x-telo-sensitive` and `x-telo-span-attribute` are read by ONE consumer —
    // the kernel, off a bound contract, following `$ref` — so both run the
    // kernel's own walk over every declared contract, once named shapes resolve.
    // A mark no contract reaches is inert; for a security control above all,
    // inert-and-silent is the failure worth reporting.
    const resolveMarkDef: DefResolver = importerDefResolver(defs, aliases);
    const capabilityOf = (m: ResourceManifest): string | undefined =>
      typeof m.kind === "string"
        ? inheritedCapability(
            definitionInScope(defs, m.kind, m.metadata, aliases, aliasesByModule),
            resolveMarkDef,
          )
        : undefined;
    if (!configuration?.own) reportConditionedPass("markReach", configuration !== undefined);
    for (const issue of configuration?.own
      ? []
      : [
          ...validateSensitiveSlots(judgedOf(allManifests as ResourceManifest[]), rootModules, capabilityOf),
          ...validateSpanAttributes(judgedOf(allManifests as ResourceManifest[]), rootModules, capabilityOf),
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
    // named shape judged as a pair: once for the kind documents, outside the
    // keyed runs.
    // A judged declaration's schemas are its kind's, but for a named shape's own.
    if (!configuration?.own && (!judging || judgedOf(allManifests as ResourceManifest[]).some((m) => namedShapeOf(m)))) {
      reportDocumentStage("schemaCompile", configuration !== undefined);
      for (const found of schemaCompileFindings(allManifests as ResourceManifest[], plainShapeReader(allManifests as ResourceManifest[]), {
        defs,
        aliases,
        aliasesByModule,
        rootModules,
      })) {
        if (found.held !== FALSE) pushIn("kindDocuments", ...found.render(PLAIN_READER));
      }
      // A schema recursing in place: refused at its declaration, and validated
      // against by nothing.
      reportDocumentStage("schemaInPlaceCycle", configuration !== undefined);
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
    // module document, outside the keyed runs.
    if (!configuration?.own && !judging) {
      reportDocumentStage("libraryBlocks", configuration !== undefined);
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
    if (!configuration?.own && configuration?.run !== "setup") reportConditionedPass("observedStateNeverRun", configuration !== undefined);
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
    if (!configuration?.own && configuration?.run !== "setup") {
      reportConditionedPass("targetDuplicates", configuration !== undefined);
      pushIn("targetDuplicates", ...startedRead().duplicates);
    }

    // Each function's determinism and host-backedness, derived over everything
    // it reaches — read by the durable rules, the compile-eval warning, rule
    // conditions and the slots holding a function.
    const callableFlags = moduleFunctions.flags;
    // Durable regions — the call graph walked DOWNWARD. Every rule here keys off
    // a zone attribute rather than off any kind, so a backend that ships its own
    // workflow kind is covered without the analyzer knowing it exists: going
    // native costs a module, not a change here.
    if (!configuration?.own) {
      reportConditionedPass("durableRegions", configuration !== undefined);
      pushIn("durableRegions", 
        ...validateDurableRegions({
          graph: getCallGraph(),
          resolveDef: regionDefResolver(defs, aliases, aliasesByModule),
          schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
          reportModules: rootModules,
          moduleCallNames,
          moduleCallFlags: (caller, qualified) => callableFlags.ofCall(caller, qualified),
        }),
      );
    }

    // Build typed kernel globals schema so x-telo-context chain validation
    // recognises variables, secrets, resources, env automatically
    const kernelGlobals = buildKernelGlobalsIndex(
      declarationRequests,
      observedState,
      moduleFunctions,
      analysisOnlyDocs,
      scopedResources,
      configuration?.narrowing,
      bodyResources,
    );
    // What an import hands a library's host-path input, read against the
    // importer's own declarations — the library resolves nothing it is given.
    if (!configuration?.own) {
      reportConditionedPass("importHostPaths", configuration !== undefined);
      pushIn(
        "importHostPaths",
        ...validateImportHostPaths(
          judgedOf([...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers]),
          rootModules,
          kernelGlobals,
        ),
      );
    }
    // A bind endpoint's written address, held to the exposure of the port it binds,
    // and each root port no listen endpoint reaches — over every configuration,
    // the union's `portBinds` / `portListeners` passes.
    const bindReader = bindReaderOf(registry, rootModules);
    if (!configuration?.own && configuration?.run !== "setup") {
      reportConditionedPass("portBinds", configuration !== undefined);
      pushIn(
        "portBinds",
        ...validatePortBinds(
          [...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers],
          rootModules,
          bindReader,
          (m) => analysisOnlyDocs.has(m),
        ),
      );
    }
    if (!options?.skipValidation && !configuration?.own && configuration?.run !== "setup") {
      reportConditionedPass("portListeners", configuration !== undefined);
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
    if (!configuration?.own) {
      reportOwnStage("importInputs", configuration !== undefined);
      diagnostics.push(
        ...validateImportInputs(
          judgedOf([...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers]),
          rootModules,
          options?.moduleDocuments ?? [],
          defs,
          aliasesByModule,
        ),
      );
    }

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
      ...(configuration?.own ? {} : { started: startedRead }),
      ...(forwardViews ? { forwardViews } : {}),
      textLanguages,
      bodyEvalModeAt,
      bodyHandsOn,
      scopeMemberClause,
      validationSchemaFor: (definition) => validationSchemaFor(definition),
      configurationRun: celFactsOf !== undefined,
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
      narrowing: configuration?.narrowing,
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
      libraryModules: new Set((options?.moduleDocuments ?? []).map((library) => library.module)),
      rawOf: () => undefined,
      groupOf: () => undefined,
      inConfigurationRun: configuration !== undefined,
    };
    /** A declaration's own checks of `group`: judged here, or — in a run whose
     *  sites are keyed — once per key outside it. */
    const ownGroupFindings = (group: OwnGroup, m: ResourceManifest, judge: () => OwnFinding[]): void => {
      if (configuration?.own || (judging && !isJudgedDeclaration(m))) return;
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
        loadedLibraryDeclarations(allManifests as ResourceManifest[], rootModules, options?.moduleDocuments),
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
      if (!configuration?.own) {
        if (isRelationStage(group)) reportRelationStage(group, configuration !== undefined);
        for (const { diagnostic } of directRelationFindings(group, m, relationEnvironment())) {
          if (!definitionCoverOnly(diagnostic)) diagnostics.push(diagnostic);
          // A dependency's template definition the run reads feeds the cover.
          else if (!configuration && reachedInRun().has(m)) dependencyRelationFindings.push(diagnostic);
        }
        return;
      }
    };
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
      narrowing: configuration?.narrowing,
      moduleDocuments: options?.moduleDocuments ?? [],
      applicationSources,
      namesIn: (runReachNames ??= bodyReachNames(() => allManifests as ResourceManifest[])),
    });

    // A rule condition may call a function only where the analyzer can run it:
    // judged per condition, once per key, outside every configuration run.
    for (const declarer of ownRuleDeclarers) relationGroupFindings("ruleCalls", declarer);

    const plainReferrerFailures = new Map<
      string,
      { m: ResourceManifest; declarer: ResourceDefinition; ruleDeclarer: string | undefined; rule: ReferrerRule; reason: string }
    >();
    // Validate each non-definition, non-system resource; its rules are this
    // configuration's.
    for (const m of judgedOf(allManifests)) {
      const filePath = (m.metadata as { source?: string } | undefined)?.source;
      const declared = declaredDefinitionOf(m, declaredScope);
      const ownSchemaFindings = () =>
        ownGroupFindings("schema", m, () => ownSchemaChecks(ownCheckWorld, m, declared));
      // A choice nothing decides, a forwarded export and an injected input
      // declare nothing of their own to judge here.
      if (declared.status === "skip") continue;
      // What the kind says of the declaration: judged here, or — in a run whose
      // sites are keyed — once per key outside it.
      if (!configuration?.own) diagnostics.push(...declarationKindFindings(ownCheckWorld, m, declared));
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
          const tracked = configuration?.own ? undefined : referrerRuleTally.get(key);
          if (tracked) referrerRuleSubjects.set(key, tracked);
          // A condition that does not compile is judged once per rule and shown
          // at the first declaration of its kind in written order, outside
          // every run of a union (`ruleAbsence`).
          if (configuration?.own || configuration?.run === "setup" || judging) continue;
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
    if (!configuration?.own) {
      reportConditionedPass("ruleAbsence", configuration !== undefined);
      for (const [key, tracked] of referrerRuleSubjects) ruleReports.seen(key, tracked.order, tracked.report);
    }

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
      ...(choiceExpansion ? { expansion: (found: AnalysisDiagnostic[]) => choiceExpansion.relocate(found) } : {}),
    });
    const placed = (found: AnalysisDiagnostic[]): AnalysisDiagnostic[] => placement.place(found);
    /** Each CEL expression's site, in a run judging or marking sites: the
     *  written place a finding about it is reported at, found for every
     *  expression of the run at once. An expression no finding about could be
     *  reported for has none. */
    const celSiteIds = new Map<ResourceManifest, Map<string, string>>();
    if (celFactsOf) {
      const probes: AnalysisDiagnostic[] = [];
      const probed: { m: ResourceManifest; path: string }[] = [];
      for (const m of [...(allManifests as unknown as ResourceManifest[]), ...scopedImportMembers]) {
        const meta = m.metadata as { name?: unknown; source?: unknown } | undefined;
        walkOwnCelExpressions(m, "", (source, path) => {
          probes.push({
            severity: DiagnosticSeverity.Hint,
            code: `${PLACEMENT_PROBE}:${probed.length}`,
            source: SOURCE,
            message: "",
            data: { resource: { kind: m.kind, name: meta?.name as string }, filePath: meta?.source as string | undefined, path },
          });
          probed.push({ m, path });
        });
      }
      for (const at of placed(probes)) {
        const { m, path } = probed[Number(String(at.code).slice(PLACEMENT_PROBE.length + 1))]!;
        const site = placedSiteName(at);
        if (site === undefined) continue;
        let byPath = celSiteIds.get(m);
        if (!byPath) celSiteIds.set(m, (byPath = new Map()));
        byPath.set(path, site);
      }
    }
    const celSiteOf = (m: ResourceManifest, path: string): string | undefined => celSiteIds.get(m)?.get(path);

    // CEL sites, in a run that marks them (`configuration.cel`): each site's
    // occurrences in walk order.
    let celOccurrences = new Map<string, number>();
    const celWalk: ManifestVisitor = {
        onResourceEnter: (e) => {
          const m = e.source;
          celJudge.enterResource(m, e.definition as unknown as ResourceDefinition | undefined);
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
        onCel: (e) => {
          const m = e.source as unknown as ResourceManifest;
          if (!celFactsOf) {
            celJudge.judge(e, "all", diagnostics);
            return;
          }
          // A forwarded expression is a site where it is evaluated; a `!ref`
          // names a resource and has nothing to judge.
          if (forwardViews?.defersCel(e.source, e.path) || e.engineName === REF_ENGINE) return;
          const site = celSiteOf(m, e.path);
          if (site === undefined) return;
          const occurrence = celOccurrences.get(site) ?? 0;
          celOccurrences.set(site, occurrence + 1);
          // A configuration run: nothing is judged; what the site's key found
          // types the checks over the whole application still judged here.
          // Over every configuration, what starts a status read's producer is
          // the `observedStateNeverRun` pass's.
          if (!configuration?.own) celJudge.judge(e, "never-run", diagnostics);
          celJudge.replay(m, e.path, celFactsOf!(site)?.facts[occurrence]);
        },
      };
    const walkOptions = { aliases, aliasesByModule, rootModules };
    const walk = (skip?: (m: ResourceManifest) => boolean): void => {
      celOccurrences = new Map();
      visitManifest(allManifests, defs, celWalk, { ...walkOptions, ...(skip ? { skip } : {}) });
      visitManifest(
        scopedImportMembers,
        defs,
        { onResourceEnter: (e) => celJudge.enterResource(e.source, e.definition as unknown as ResourceDefinition | undefined), onCel: celWalk.onCel },
        { ...walkOptions, ...(skip ? { skip } : {}) },
      );
    };
    walk(judging ? (m) => !isJudgedDeclaration(m) : undefined);

    // A clock read inside a region that re-runs on a resume, judged by the type
    // the walk above recorded for each expression's reads.
    if (!configuration?.own) {
      pushIn(
        "durableRegions",
        ...validateTimeVaryingReads({
          graph: getCallGraph(),
          resolveDef: regionDefResolver(defs, aliases, aliasesByModule),
          schemaOf: (def) => defs.effectiveSchemaOf(def) as Record<string, any> | undefined,
          reportModules: rootModules,
          moduleCallNames,
          moduleCallFlags: (caller, qualified) => callableFlags.ofCall(caller, qualified),
          timeVarying: (manifest, path) => celJudge.timeVaryingByPath.get(manifest)?.get(path) === true,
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
    // The other declarations whose rules' sets the judged one joins.
    if (judging) {
      for (const m of allManifests) {
        if (isJudgedDeclaration(m) || !this.judgedPeer?.(m) || declaredDefinitionOf(m, declaredScope).status !== "ok") continue;
        relationGroupFindings("resourceRules", m);
        relationGroupFindings("referrerRules", m);
      }
    }

    // Validate resource references (Phase 3)
    if (!configuration?.own) reportConditionedPass("scopedDuplicates", configuration !== undefined);
    if (configuration?.own) {
      // Each reference check judged per site, once over every configuration:
      // marked where the pass reports it — per declaration its scope entries,
      // then its reference slots; then every declaration's schema-from slots.
      const judged = allManifests.filter(
        (m) => !!m.metadata?.name && !!m.kind && referencesJudged(identityOf(m as ResourceManifest)),
      ) as ResourceManifest[];
      for (const m of judged) {
        relationGroupFindings("scopeEntries", m);
        relationGroupFindings("references", m);
      }
      for (const m of judged) {
        relationGroupFindings("schemaFromKinds", m);
        relationGroupFindings("schemaFrom", m);
      }
    } else {
      reportConditionedPass("references", configuration !== undefined);
      pushIn("references", 
        ...validateReferences(
          allManifests,
          { aliases, definitions: defs, aliasesByModule },
          moduleFunctions,
          false,
          this.order,
        ),
      );
    }
    if (!configuration?.own) reportConditionedPass("duplicateNames", configuration !== undefined);

    // The static half of `ERR_CIRCULAR_DEPENDENCY`, over the graph `prepare()`
    // orders boot by and in its wording. A loop with no participant in the
    // entry's own modules is a dependency's, reported by its own check.
    if (!configuration?.own) reportConditionedPass("cycles", configuration !== undefined);
    const dependencyParity = observingDependencyParity()
      ? (() => {
          const { nodes, deps } = dependencyStructure(allManifests as unknown as ResourceManifest[], defs, aliases, aliasesByModule, getCallGraph());
          const scoped = scopedStructure(getCallGraph());
          const members = new Map([...scoped.groups.values()].flatMap((group) => [...group]));
          const identity = (id: string) => {
            const node = nodes.get(id) ?? members.get(id)!;
            return `${node.kind} ${node.name} ${(node.manifest.metadata as { module?: string } | undefined)?.module ?? ""}`;
          };
          const graph = getCallGraph();
          const nodeIdentity = (id: string | undefined): string | undefined => {
            if (id === undefined) return undefined;
            const node = graph.nodes.get(id);
            if (node?.type !== "resource") return `? ${id}`;
            const module = (node.manifest.metadata as { module?: string } | undefined)?.module;
            const holder = node.scopeOwner ? graph.nodes.get(node.scopeOwner) : undefined;
            const held = module ?? (holder?.type === "resource" ? (holder.manifest.metadata as { module?: string } | undefined)?.module : undefined);
            return `${node.kind} ${node.name} ${held ?? ""}`;
          };
          const line = (edge: CallGraphEdge) => {
            const from = graph.nodes.get(edge.from);
            return edgeParityLine(nodeIdentity(from?.type === "step" ? from.owner : edge.from)!, edge, nodeIdentity(edge.to));
          };
          const edges = graph.edges.map(line).sort();
          const incoming = [...graph.nodes.values()]
            .filter((node) => node.type === "resource")
            .map((node) => graph.edgesTo(node.id).map((edge) => `${nodeIdentity(node.id)} <- ${line(edge)}`))
            .sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""))
            .flat();
          return {
            boot: dependencyParityLines(
              { nodes: [...nodes.keys()], targets: (id) => [...(deps.get(id) ?? [])] },
              [...scoped.groups.values()].map((group) => ({ nodes: [...group.keys()], targets: (id: string) => [...(scoped.deps.get(id) ?? [])] })),
              identity,
            ),
            edges,
            incoming,
          };
        })()
      : undefined;
    const dependencyGraph = configuration?.own ? undefined : buildDependencyGraph(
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
    if (!configuration?.own && !judging) {
      reportConditionedPass("observedStateDeclarations", configuration !== undefined);
      pushIn("observedStateDeclarations", ...observedStateRequiredDiagnostics(allManifests));
    }

    // Validate `extends` fields and flag legacy `capability: <UserAbstract>` overload.
    if (!configuration?.own && !judging) {
      reportDocumentStage("extends", configuration !== undefined);
      pushIn("kindDocuments", ...validateExtends(allManifests, defs, aliases, rootModules));
      reportDocumentStage("baseMapping", configuration !== undefined);
      pushIn("kindDocuments", ...validateBaseMapping(allManifests, defs, aliases, rootModules));
    }
    // What each reference slot's target is wired to: judged per slot, once per key.
    for (const m of allManifests) relationGroupFindings("slotWiring", m as ResourceManifest);
    // A leftover `inputs:` map reads the declaration and its kind alone: judged
    // per key outside a keyed run.
    for (const m of allManifests) {
      ownGroupFindings("contractInputsForm", m as ResourceManifest, () =>
        contractInputsFormFindings(ownCheckWorld, m as ResourceManifest).map(asOwnFinding),
      );
    }

    // Validate provider coherence rules for `provide:` template-target definitions.
    if (!configuration?.own && !judging) {
      reportDocumentStage("providerCoherence", configuration !== undefined);
      pushIn("kindDocuments", ...validateProviderCoherence(allManifests, defs, aliases, rootModules));
      reportDocumentStage("observedStateMapping", configuration !== undefined);
      pushIn("kindDocuments", ...validateObservedStateMapping(allManifests, defs, aliases, aliasesByModule, rootModules));
    }

    // Validate throws: declarations and catches: coverage (rules 1, 4, 7), over
    // the ladder the CEL scope rule typed each entry's caught data from.
    if (!configuration?.own) {
      reportConditionedPass("throwsCoverage", configuration !== undefined);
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
    }

    // Warn about declared variables / secrets / ports that no CEL references.
    if (!configuration?.own && !judging) {
      reportConditionedPass("unusedDeclarations", configuration !== undefined);
      pushIn("unusedDeclarations", 
        // Every expression as written, whichever branch this configuration takes,
        // counts as a read of an input.
        ...validateUnusedDeclarations(configuration ? [...allManifests, ...written] : allManifests),
      );
    }

    // What a template definition's text alone decides of its body — its entry
    // names, two entries under one name, its dispatch slots and `targets:`.
    if (!configuration?.own && !judging) {
      reportConditionedPass("templateBody", configuration !== undefined);
      pushIn("templateBody", 
        ...validateTemplateBody(allManifests, defs, aliases, aliasesByModule, rootModules).filter((d) => !holdsRepresentativeKey(d)),
      );
    }

    // A library's export list, resolved against what it declares — otherwise a
    // listed name that exists nowhere fails in the consumer's file.
    if (!configuration?.own && configuration?.run !== "setup" && !judging) {
      reportConditionedPass("exports", configuration !== undefined);
      // Only what the union holds as declarations of its own: not what a run
      // draws out of them (extraction, scope members) nor a forward view.
      pushIn("exports", ...validateExports(
        allManifests.filter((m) => !analysisOnlyDocs.has(m) && !isScopeMemberDeclaration(m) && !(m.metadata as { xTeloOrigin?: unknown } | undefined)?.xTeloOrigin),
        defs,
        aliases,
        rootModules,
      ));
    }

    // A library's migrations: the tags, kinds and bindings they may hold, and
    // each `match` proved disjoint from the current spelling it rewrites.
    if (!configuration?.own && configuration?.run !== "setup" && !judging) {
      reportDocumentStage("libraryMigrations", configuration !== undefined);
      pushIn("moduleDocuments", ...validateLibraryMigrations(allManifests as unknown as ResourceManifest[], defs, rootModules));
    }

    // A library's declared resource inputs, and every import that supplies them.
    if (!configuration?.own && !judging) {
      reportConditionedPass("resourceInputs", configuration !== undefined);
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

    // Need types, needs and every import that supplies one — the need table's
    // refusals for the entry's own modules. The kernel raises the same table's
    // `ERR_` twins at load, for every module.
    if (!configuration?.own && !judging) reportConditionedPass("needTable", configuration !== undefined);
    if (!configuration?.own && !judging) pushIn("needTable", 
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
        // A need this configuration proves present may be referenced.
        (module) => {
          if (!rootModules.has(module)) return undefined;
          const present = configuration?.narrowing?.(module)?.present;
          if (!present) return undefined;
          const names = new Set<string>();
          for (const chain of present) if (chain.startsWith("resources.")) names.add(chain.slice("resources.".length));
          return names;
        },
      ),
    );

    // A library's optional resource input referenced where this configuration
    // does not prove it present; a dependency's, at the import omitting it.
    if (!configuration?.own) {
      reportConditionedPass("optionalInputReferences", configuration !== undefined);
      for (const reference of optionalInputReferences(allManifests as unknown as ResourceManifest[], getCallGraph(), (module, input) =>
        module === undefined || rootModules.has(module)
          ? !configuration?.narrowing?.(module)?.present?.has(`resources.${input}`)
          : false,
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
    }

    // A resource running a child application, held to what the child the
    // loader followed declares. Its own fields' half is judged per key outside
    // a keyed run; a whole `!ref` it supplies as a need, per key at the need.
    if (!configuration?.own) {
      reportOwnStage("applicationInputs", configuration !== undefined);
      diagnostics.push(
        ...validateApplicationInputs(
          allManifests as unknown as ResourceManifest[],
          rootModules,
          applicationSources,
          applicationInputsScope(ownCheckWorld),
        ),
      );
    }
    for (const m of allManifests) relationGroupFindings("applicationNeeds", m as ResourceManifest);

    // An import alias a kind has already put in CEL scope, where a call through
    // that name would reach the module instead of the variable.
    if (!configuration?.own && configuration?.run !== "setup" && !judging) {
      reportConditionedPass("moduleCallNames", configuration !== undefined);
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
    if (!configuration?.own) {
      reportOwnStage("callableInstances", configuration !== undefined);
      diagnostics.push(
        ...validateCallableInstances(
          allManifests as unknown as ResourceManifest[],
          defs,
          aliases,
          aliasesByModule,
          rootModules,
        ),
      );
    }
    if (!configuration?.own && !judging) {
      reportDocumentStage("callableKinds", configuration !== undefined);
      pushIn(
        "kindDocuments",
        ...validateCallableKindDocuments(allManifests as unknown as ResourceManifest[], defs, aliases, aliasesByModule, rootModules),
      );
    }
    // What a native function's data slot holds: the referent's configuration,
    // which must be data — the static half of the kernel's delivery at creation.
    // Over every configuration it is the `callableData` pass, once.
    if (!configuration?.own && configuration?.run !== "setup") {
      reportConditionedPass("callableData", configuration !== undefined);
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
    }

    // An inline declaration referencing a name declared by a scope it was
    // written inside but is created outside of.
    for (const m of allManifests) relationGroupFindings("scopedNameReach", m as ResourceManifest);

    // A kind document declared as a scope member, which no per-resource pass
    // reaches: its capability and its document, as the kernel judges them when
    // the scope creates it.
    if (!configuration?.own && !judging) {
      reportDocumentStage("libraryScopedKindDocuments", configuration !== undefined);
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
    if (!configuration?.own) {
      reportDocumentStage("scopedKindDocuments", configuration !== undefined);
      pushIn("scopedKindDocuments", ...validateScopedKindMembers(collectedMembers.kindDocuments, rootModules, (member, kind) => validateScopedKindDocument(defs, aliases, member, kind)));
    }

    // `x-telo-text-keys` outside a kind's `schema:` on the entry's own documents:
    // judged per key outside a keyed run; a library's own documents are judged
    // once with the module documents.
    for (const m of allManifests as unknown as ResourceManifest[]) {
      ownGroupFindings("textKeysPlacement", m, () => textKeysPlacementFindings(ownCheckWorld, m).map(asOwnFinding));
    }
    if (!configuration?.own && !judging) {
      reportDocumentStage("libraryTextKeys", configuration !== undefined);
      pushIn("moduleDocuments", ...libraryTextKeyPlacementFindings(options?.moduleDocuments ?? [], reach));
    }

    // A browser export an imported library's resource names, judged against
    // that library's own entries; the entry's own modules are judged by the
    // per-resource walk. Skipped whole when no kind declares the annotation.
    if (!configuration?.own && !judging) {
      reportDocumentStage("libraryBrowserExports", configuration !== undefined);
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
    if (!configuration?.own) reportConditionedPass("texts", configuration !== undefined);
    if (!configuration?.own) pushIn("texts", 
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
      }),
    );

    // Each schema node a CEL binding is typed from that the type checker
    // cannot read, once, where it is written; where keys judge the sites, the
    // driver reports them over every configuration, outside any run.
    if (!configuration?.cel) {
      diagnostics.push(
        ...unjudgedSchemaFindings(celScope.environments(), rootModules, this.unresolvedReferences).map(
          (found) => found.diagnostic,
        ),
      );
    }

    return {
      diagnostics: placed(diagnostics),
      // A configuration's or a branch's run contributes no refusal: the union's
      // covers hold what the expansion reader and a consumer's expansion refuse.
      refusals: configuration
        ? []
        : [
            ...(consumers && judgesConsumers ? [runRefusals(consumers.refused, consumers.diagnostics)] : []),
            ...(expansion ? [runRefusals(expansion.refused, expansion.diagnostics)] : []),
          ],
      ...(expansion ? { expansion } : {}),
      reportsObservedState,
      ...(dependencyParity ? { dependencyParity } : {}),
      ...(configuration?.own ? {} : { ruleReports }),
      ...(configuration || judging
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
    const library = declarations.find((m) => isModuleKind(m.kind))?.metadata?.name as string | undefined;
    const ownFiles = new Set(manifests.map((m) => (m.metadata as { source?: unknown } | undefined)?.source));
    const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: unknown } | undefined)?.module;
    const dependencies = related.filter((m) =>
      m.kind === "Telo.Import"
        ? moduleOf(m) === library &&
          typeof (m.metadata as { resolvedModuleName?: unknown }).resolvedModuleName === "string"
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
          registry: ctx.definitions!,
          aliases: ctx.aliases!,
          aliasesByModule: ctx.aliasesByModule ?? new Map(),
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
          settling: () => {
            throw new Error("internal: an import's expansion refusals settle no rule verdict.");
          },
          covers: expansionCovers(positions.refused, { condition: TRUE }, () => false),
          at: {},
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
