export { AnalysisRegistry, type PreparedDocumentKind } from "./analysis-registry.js";
export type { EffectiveKind } from "./definition-registry.js";
export {
  listRequests,
  type DeclarationRequests,
  type ListRequestOptions,
  type NameRequests,
  type ReferringSlot,
} from "./declaration-requests.js";
export type { RefFieldInfo } from "./analysis-registry.js";
export { StaticAnalyzer } from "./analyzer.js";
export {
    importFailureDiagnostics,
    importResolutionDiagnostics,
} from "./import-resolution-diagnostics.js";
export {
  APPLICATION_SOURCE_ANNOTATION,
  readApplicationSourceSlot,
  type ApplicationInputBlock,
  type ApplicationSourceSlot,
} from "./application-source-slot.js";
export { collectApplicationSources, type ApplicationSourceRecords } from "./child-application.js";
export { assembleGraphDiagnostics, compromisedFiles, partitionAnalysisDiagnostics } from "./graph-diagnostics.js";
export {
  entryFailureRefusal,
  importFailureRefusal,
  loadRefusal,
  migrationFailureRefusal,
  needRefusal,
  type CarriedFinding,
  type LoadRefusal,
  type LoadRefusalHost,
  type NeedFinding,
  type NeedRefusal,
  parseFindingsRefusal,
} from "./load-refusal.js";
export { runtimeCodeOf } from "./load-refusal-code.js";
export { PORT_LISTENER_UNDECLARED, undeclaredListenerPortsIn } from "./validate-port-listeners.js";
export { analyzeLoadedGraph, type GraphAnalysis, type GraphAnalysisOptions } from "./graph-analysis.js";
export { registerLoadedGraph, type RegisteredGraph } from "./graph-registration.js";
export { JUDGEMENT_RULE_COST_BUDGET, JudgementRuleCost } from "./judgement-rules.js";
export { type DeclarationFinding, type DeclarationJudgement, type DeclarationPlacement, type JudgedLoad } from "./declaration-judgement.js";
export { JUDGED_DECLARATION_STAMP } from "./judged-declaration.js";
export { validatorCompiles } from "./validator-cache.js";
export {
  observeDefinitionRegistrations,
  registerDefinitions,
  type DefinitionRegistration,
  type RegisteredDefinition,
} from "./definition-registration.js";
export {
  analyzeDependencies,
  dependencyVerdictKey,
  DependencyVerdictMemo,
  libraryGraph,
  NO_DEPENDENCY_VERDICT_STORE,
  type DependencyAnalysis,
  type DependencyAnalysisOptions,
  type DependencyVerdict,
  type DependencyVerdictRecord,
  type DependencyVerdictStore,
} from "./dependency-verdicts.js";
export { moduleOrigins, type ModuleOrigin } from "./module-origin.js";
export { diagnosticIdentity, unionDiagnostics } from "./diagnostic-identity.js";
export { collectFilePositions, findPositions, locateDiagnostic, resolveRange } from "./diagnostic-location.js";
export { FindingOrder, withoutConfigurationClause } from "./finding-order.js";
export type { DiagnosticPositions } from "./diagnostic-location.js";
export { writtenFailureSite, writtenRootOf, type WrittenFailureSite } from "./failure-site.js";
export type {
    ApplicationSourceLoad,
    GraphLoadError,
    ImportEdge,
    LoadedFile,
    LoadedGraph,
    LoadedModule,
    ParseError,
    UnloadedModules,
} from "./loaded-types.js";
export {
    exportDuplicateCode,
    exportDuplicates,
    exportDuplicateSentence,
    type ExportDuplicate,
    type ExportList,
} from "./export-duplicates.js";
export {
    exportOwner,
    exportReach,
    importTarget,
    kindDocumentIn,
    type KindDeclaration,
    type LoadedKindScope,
    type ReachedOwner,
} from "./loaded-kind-scope.js";
export {
    graphReexports,
    libraryReexports,
    markedImports,
    reexportDuplicateCode,
    reexportDuplicateSentence,
    reexportEntryTexts,
    type ComputedReexport,
    type LibraryReexports,
    type ReexportDuplicate,
    type ReexportHolder,
} from "./reexport-selection.js";
export {
    collectModuleDocuments,
    flattenForAnalyzer,
    flattenLoadedModule,
    forwardReExportManifests,
    parseExportEntry,
    reExportSpecsFromExports,
    resolveExportedKinds,
    selectModuleManifestsForAnalysis,
    resolveExportedEnvironments,
    stampExportedEnvironments,
    stampExportedKinds,
    stampReExportedKinds,
    stampRequiredNeeds,
    stampRequiredResources,
    stampResolvedSource,
    stampSharedLifecycle,
    stampScopedImportsIn,
    type ParsedExportEntry,
    type ReExportSpec,
} from "./flatten-for-analyzer.js";
export { pathCrossesNestedResource } from "./cel-judge.js";
export {
    assignModuleIdentities,
    claimModuleIdentities,
    declaredModuleName,
    ModuleIdentities,
    moduleIdentitiesOf,
    moduleIdentityOf,
    moduleIdentityOfDocument,
    moduleSourceDigest,
    portableModuleSource,
    type ModuleIdentityGraph,
} from "./module-identity.js";
export { canonicalKindName, printedModuleName } from "./kind-spelling.js";
export {
  accessorBindingOf,
  accessorFields,
  accessorProblems,
  accessorTagEngines,
  misplacedPathMessage,
  misplacedPaths,
  withAccessorBindings,
  type AccessorBinding,
  type AccessorField,
  type AccessorProblem,
  type AccessorTag,
} from "./accessor-binding.js";
export {
  delegatedBindingOf,
  delegatedFields,
  delegatedProblems,
  delegatedTree,
  isDelegatedExpression,
  withDelegatedBindings,
  type DelegatedBinding,
  type DelegatedField,
  type DelegatedLocation,
  type DelegatedProblem,
  type DelegatedWriting,
} from "./delegated-binding.js";
export {
  CEL_ENVIRONMENT_KIND,
  evalAnnotationProblem,
  isCelEnvironmentDoc,
  readCelEnvironment,
  unsuppliedFunctionReason,
  type CelEnvironmentShape,
} from "./cel-environment-document.js";
export {
  accessorFieldAt,
  accessorRootsAt,
  accessorSiteAt,
  buildAccessorSites,
  buildEvalPaths,
  celEvalModeAt,
  celEvalSites,
  concreteEvalPaths,
  evalPathOfScope,
  scopeOfEvalPath,
  declaredEvalMode,
  delegatedEnvironmentOf,
  delegatedFieldAt,
  delegatedRootsAt,
  delegatedSiteAt,
  declaresCelRegion,
  evalAnnotationOf,
  evalPathCovers,
  extractCelRegionScopes,
  governedCelEvalSites,
  implicitEvalSites,
  mergeCelEvalSites,
  opensStepBody,
  pathMatchesScope,
  scopeMatchOf,
  stepBodyAt,
  NO_CEL_EVAL_SITES,
  NO_NAMED_SHAPES,
} from "./eval-paths.js";
export type {
  AccessorSite,
  CelEvalMode,
  CelEvalSites,
  DelegatedSite,
  EvalAnnotation,
  NamedShapeLookup,
  ScopeMatch,
} from "./eval-paths.js";
export {
  forwardKeys,
  isIndexedForward,
  isSelfForward,
  plainSelfPath,
  readForwardPath,
  type ForwardIndex,
  type ForwardPath,
  type ForwardSegment,
} from "./template-self-forward.js";
export { undeclaredSelfFieldClause, undeclaredSelfReads, type UndeclaredSelfRead } from "./template-self-view.js";
export {
  injectedDeclarations,
  isInjectedDeclaration,
  readLibraryLifecycle,
  readResourceInputs,
  readSuppliedResources,
} from "./resource-input.js";
export type { LibraryLifecycle, ResourceInput } from "./resource-input.js";
// Which kind a document declares, and its definition — the one answer every
// consumer reads instead of testing a document's `kind:`.
export { isKindDocument, kindDeclarationOf } from "./kind-declaration.js";
// Need types and needs, read once for `telo check`, the kernel and the report.
export {
  injectedNeedDeclarations,
  injectedNeedOf,
  isNeedTypeDoc,
  holdsSensitiveMembers,
  isTextFieldSchema,
  NEED_TYPE_CONTROLLER_ENTRY,
  NEED_TYPE_KIND,
  needParametersWithDefaults,
  needReadingSchema,
  needSupplyOf,
  needTypeOf,
  readNeeds,
  readNeedTypeShape,
  readSuppliedNeeds,
  sensitiveNeedFields,
} from "./need-type.js";
export type { NeedDeclaration, NeedSupply, NeedTypeShape } from "./need-type.js";
export {
  constraintObservations,
  needEntryAt,
  needFeatures,
  needGraphFromLoadedGraph,
  needGraphFromManifests,
  needGraphScopeOf,
  needVersionRange,
  outermostNeedEntry,
  resolveNeedTable,
} from "./need-table.js";
export { isNeedTableDiagnostic, registeredNeedTable } from "./validate-needs.js";
export {
  inputRequirements,
  needEnvNames,
  reportedDimensions,
  requirementDimensions,
  requirementDimensionsOf,
  requirementSentence,
  type InputRequirement,
  type InputRequirements,
  type ReportedDimension,
  type RequirementDimension,
} from "./input-requirements.js";
export {
  OBSERVATION_DEADLINES,
  observationDeadline,
  observesProblems,
} from "./observing-slot.js";
export type { ObservationDeadline, ObservesProblem } from "./observing-slot.js";
export {
  CO_REFERRER_CALL_CODE,
  canonicalKindOf,
  coReferrerCallProblems,
  coReferrerSlotKinds,
  kindIsA,
} from "./co-referrer-slot.js";
export type { CoReferrerCallProblem } from "./co-referrer-slot.js";
export { COMPLETED_WHEN_CODE, completedWhenProblems } from "./completed-when-slot.js";
export { OUTPUT_TO_CODE, outputToProblems } from "./output-to-slot.js";
export { PASSES_CODE, passesProblems, readPassesLocation } from "./passes-slot.js";
export type { PassesLocation, PassesProblem, PassesReading } from "./passes-slot.js";
export type { OutputToProblem } from "./output-to-slot.js";
export { withReachedFragmentDefs } from "./pointer-base-fragments.js";
export {
  followSchemaReferences,
  isPointerReference,
  resolveSchemaReference,
  schemaReferenceParts,
} from "./schema-reference.js";
export type { SchemaReferenceParts, SchemaReferenceTarget } from "./schema-reference.js";
export { authoredSchemaRef } from "./authored-schema-refs.js";
export { isLinkedDefKey, isLinkedReference, schemaReferenceLabel, SchemaLinker } from "./linked-schemas.js";
export { selfContainedSchema } from "./self-contained-schema.js";
export type { SchemaModule, SiblingSchema } from "./linked-schemas.js";
export { readSchemaFrom, type SchemaFromAnchor } from "./schema-from-sites.js";
export type { CompletedWhenProblem } from "./completed-when-slot.js";
export {
  coReferrerScopedMessage,
  CoReferrerSearch,
  instancesInLoadOrder,
  registeredCoReferrerCalls,
  scopedCoReferrerCalls,
} from "./co-referrers.js";
export type { CoReferrerInstance, CoReferrerReading } from "./co-referrers.js";
export { CO_REFERRER_SCOPED } from "./validate-co-referrers.js";
export { CO_REFERRER_UNREACHED } from "./validate-unreached-co-referrers.js";
export type {
  NeedEnvField,
  NeedApplicationSite,
  NeedEnvironmentEntry,
  NeedField,
  NeedGraph,
  NeedGraphReference,
  NeedGraphScope,
  NeedImporterEntry,
  NeedProblem,
  NeedSuppliedEntry,
  NeedSupplyForm,
  NeedTable,
  NeedTableEntry,
} from "./need-table.js";
export {
  addressLabel,
  HOST_PATTERN_ORIGIN,
  invalidLabelReason,
  isAddressNeedType,
  normalizeHost,
  parseHostPattern,
  parseHostPatternOrigin,
  PUBLIC_HOST_PATTERN_TYPE,
  PUBLIC_URL_HOST_VALUES,
  PUBLIC_URL_SECONDARY_TEMPLATE_ENV,
  PUBLIC_URL_TEMPLATE_ENV,
  PUBLIC_URL_TYPE,
} from "./public-address.js";
export type { HostPattern } from "./public-address.js";
export { DESKTOP_HOST_TYPE } from "./desktop-host.js";
export { CLOCK_ROOT } from "./clock-root.js";
export {
  directoryForwardRefusal,
  directorySizeBytes,
  DURABLE_DIRECTORY_TYPE,
  durableDirectoryParameters,
  STATE_DIR_HOST_VALUE,
} from "./durable-directory.js";
export type { DirectoryAccess, DurableDirectoryParameters } from "./durable-directory.js";
export {
  encodeKey,
  GENERATED_PASSWORD_TYPE,
  GENERATED_SECRET_KEY_TYPE,
  generatedKeyParameters,
  generatedCharacterRules,
  generatedSecretField,
  generatedSecretInfo,
  generatedValueRefusal,
  isGeneratedSecretType,
  SECRET_SEED_HOST_VALUE,
} from "./generated-secret.js";
export type {
  CharacterSet,
  GeneratedKeyParameters,
  GeneratedPasswordParameters,
  KeyEncoding,
} from "./generated-secret.js";
export { derivedNeedEnvName, envNameSegment, NEED_ENV_PREFIX } from "./need-env-name.js";
export {
  BINDINGS_ANNOTATION,
  bindingContextProperties,
  bindingDependencies,
  findBindingSites,
  resolveBindingOrder,
} from "./cel-bindings.js";
export type { BindingSites } from "./cel-bindings.js";
export {
  CEL_RESERVED_WORDS,
  checkName,
  isTypeLevelDocument,
} from "./identifier-name.js";
export type { NameLevel, NameViolation } from "./identifier-name.js";
export {
  analyzedKind,
  applyObservedStateNode,
  applyReadingNode,
  buildObservedStateIndex,
  buildObservedStateResourcesSchema,
  observedStateRead,
  reportsFromInit,
  startupObservedStateReads,
  validateObservedStateDeclarations,
} from "./validate-observed-state.js";
export { graphDeclarationOf, startedDeclarations, type StartedDeclarations } from "./started-declarations.js";
export { bodyResourcesFor, templateBodyResourcesOf } from "./template-body-resources.js";
export { importPathOf } from "./scoped-name-resolver.js";
export type { TemplateBodyResources } from "./template-body-resources.js";
export type { AnalyzedResource, ObservedStateRead } from "./validate-observed-state.js";
export {
  hasTemplateBody,
  OBSERVED_MAPPING_FIELD,
  observedEntryReads,
  observedStateFactsOf,
  observedStateMappingProblem,
  observedStateProblem,
} from "./observed-state-mapping.js";
export type { ObservedEntryRead, ObservedStateFacts, ObservedStateMappingProblem } from "./observed-state-mapping.js";
export { moduleScopedDefResolver, scopeResolverForModule } from "./alias-resolver.js";
export type { ModuleScopes } from "./alias-resolver.js";
export {
  ancestorChain,
  contractDeclarer,
  controllerBearingAncestor,
  effectiveAuthorSchema,
  effectiveContractField,
  effectiveStatusSchema,
  hasOwnControllerOrTemplate,
  holdsMappingResources,
  MAPPING_ROOT,
  mappingPlaceOf,
  kindRole,
  isInheritedDelegation,
  mappingFieldFor,
  needsContractMapping,
  publishedOwnFields,
  resolveParent,
  textKeysDeclarer,
} from "./extends-resolution.js";
export type {
  ContractDirection,
  DefResolver,
  ReplacingDeclaration,
  SignatureDirection,
} from "./extends-resolution.js";
// A template's `targets:`, read once for `telo check` and the kernel.
export {
  templateTargetProblems,
  templateTargetsOf,
} from "./template-targets.js";
// What a definition's role says of its template body and its implementation,
// read once for `telo check` and the kernel.
export {
  bodyTargetProblem,
  kindImplementationMissing,
  templateDispatchRoleProblems,
  writesTemplateBody,
  type TemplateDispatchRoleProblem,
} from "./template-dispatch-role.js";
export { nearestName } from "./nearest-name.js";
// A derived throw union on a role no caller catches from, read once for `telo check` and the kernel.
export { nonDispatchThrowsProblem } from "./validate-throws-coverage.js";
// An ancestor's `throws:` as a ceiling, read once for `telo check` and the kernel.
export {
  codesOutsideCeiling,
  declaredDisplayMessageEntries,
  dispatchesThrows,
  effectiveThrows,
  throwsNotSubstitutableMessage,
  type DeclaredDisplayMessageEntry,
} from "./throws-ceiling.js";
// The codes a retry may repeat after, read once for `telo check` and the kernel.
export { retryableCodes, retryableMarkProblems, unretryableCodes, type RetryableMarkProblem } from "./retryable-codes.js";
export { builtinDocumentSchema, declarableBuiltinKinds } from "./builtins.js";
// The closed role roster, read from the built-in entries for `telo check`, the
// kernel and the editor support alike.
export {
  acceptsRole,
  acquiresAtInitOf,
  answersCaller,
  builtinKindNames,
  declarableRoles,
  dispatchKeysOf,
  dispatchTargetsOf,
  entryPointOf,
  extendsNotDeclarableProblem,
  isDispatched,
  isRole,
  isRosterEntry,
  isStartSlot,
  kindRoleMissingMessage,
  observedStateOf,
  reportingRoles,
  roleDescription,
  quotedKindList,
  roleRoster,
  rolesUnder,
  slotRoles,
  startsArgumentFree,
  takesCallInputs,
  throwsAllowedRoles,
  TEMPLATE_DISPATCH_KEYS,
} from "./role-roster.js";
export type {
  EntryPoint,
  ObservedStateTiming,
  RoleProblem,
  RoleRosterEntry,
  TemplateDispatchKey,
} from "./role-roster.js";
export type { TemplateTarget, TemplateTargetProblem } from "./template-targets.js";
// A schema recursing in place, refused by `telo check` and by the kernel's
// registration guards from one rule.
export { inPlaceCycleMessage, SCHEMA_IN_PLACE_CYCLE, type InPlaceHop } from "./schema-in-place-cycle.js";
export {
  callableInstanceSchemaDocuments,
  localInPlaceCycles,
  moduleInputSchemaDocuments,
  shapeInPlaceCycle,
  type DocumentCycle,
} from "./validated-schemas.js";
// The built-in vocabulary as the `Telo.Builtins` archive: the bytes this build
// renders, its one reader, and the slicing `telo builtins` prints with.
export { BUILTIN_VOCABULARY_ARCHIVE } from "./builtin-vocabulary/index.js";
export { builtinBrowserEntries } from "./builtin-browser-entries.js";
export {
  BUILTIN_VOCABULARY_KIND,
  BUILTIN_VOCABULARY_NOT_A_MODULE,
  builtinVocabularyImportMessage,
  isBuiltinVocabularyRoot,
  readBuiltinVocabulary,
} from "./builtin-vocabulary.js";
export type { BuiltinBrowserEntry, BuiltinVocabulary, BuiltinVocabularyReading } from "./builtin-vocabulary.js";
// The archive's built-in translations, the lowest layer of every application's set.
export { builtinTranslationCatalogs } from "./builtin-translations.js";
export type { BuiltinTranslationCatalog } from "./builtin-translations.js";
// `Telo` and `Self` as kind prefixes no module or import may take.
export {
  RESERVED_KIND_PREFIXES,
  isReservedKindPrefix,
  reservedImportAliasMessage,
  reservedLibraryNameMessage,
  reservedModuleNameMessage,
} from "./reserved-kind-prefix.js";
export {
  builtinVocabularyEntries,
  describeBuiltinNames,
  selectBuiltins,
} from "./builtin-vocabulary-slices.js";
export type {
  BuiltinEntryClass,
  BuiltinSelection,
  BuiltinVocabularyEntry,
} from "./builtin-vocabulary-slices.js";
// The callable signature, and the rules a callable kind is subject to. Shared
// with the kernel so its definition-registration refusal and `telo check` cannot
// drift — the `buildEvalPaths` / `evalPathCovers` precedent.
export {
  CALLABLE_ROLE,
  callableBodyField,
  claimsDeterministic,
  parameterSchemaOf,
  FUNCTION_KIND,
  isCallableKind,
  argumentRecordSchema,
  readDeterministic,
  readParams,
  readReturns,
  resolveSignature,
  signatureDeclarer,
  signatureSchemaOf,
} from "./callable-signature.js";
export type {
  CallableSignature,
  SignatureParam,
  SignatureResult,
} from "./callable-signature.js";
export { callArgumentBinding } from "./callable-binding.js";
export type { ArityRefusal, CallArgumentBinding } from "./callable-binding.js";
export {
  callableInstanceIssues,
  callableKindIssues,
  declaredSignatureIssues,
  validateCallableInstances,
  validateCallableKindDocuments,
} from "./validate-callable-kinds.js";
export type { CallableKindIssue } from "./validate-callable-kinds.js";
export {
  callableReferenceNotDataMessage,
  isDataSite,
  isDataSlot,
  isNativeCallableKind,
} from "./callable-data-slot.js";
export type { NotData, NotDataReason } from "./callable-data-slot.js";
export { validateSensitiveSlots } from "./validate-sensitive-slots.js";
export type { SensitiveSlotIssue } from "./validate-sensitive-slots.js";
export { validateSpanAttributes } from "./validate-span-attributes.js";
export {
  aggregationRefusal,
  defaultAggregationOf,
  DISPATCH_DURATION_BOUNDARIES,
  METRIC_AGGREGATIONS,
  metricViewProblems,
  RUNTIME_INSTRUMENT_PREFIX,
  RUNTIME_INSTRUMENTS,
  RUNTIME_METER_SCOPE,
  viewAggregationKey,
  viewSelects,
  type MetricAggregationKey,
  type MetricViewProblem,
  type RuntimeInstrument,
} from "./metric-view.js";
export { validateMetricViews } from "./validate-metric-views.js";
export type { SpanAttributeIssue } from "./validate-span-attributes.js";
export {
  describeSpanAttributeProblem,
  RUNTIME_SPAN_ATTRIBUTES,
  spanAttributePaths,
  X_TELO_SPAN_ATTRIBUTE,
} from "./span-attribute.js";
export type {
  SpanAttributePath,
  SpanAttributeProblem,
  SpanAttributeReading,
} from "./span-attribute.js";
export { declaredCelViewAt, declaredViewPaths } from "./declared-cel-view.js";
export {
  isMultipartFileMember,
  liveValueIn,
  SERIALIZABLE_MULTIPART,
  serializableAnnotationProblems,
  serializableProblems,
  serializableSites,
  X_TELO_SERIALIZABLE,
} from "./serializable-slot.js";
export type {
  LiveValueNode,
  OmittedMember,
  SerializableMode,
  SerializableAnnotationProblem,
  SerializableProblem,
  SerializableSite,
} from "./serializable-slot.js";
export {
  defaultBearingPaths,
  declaredScalarPaths,
  normalizeDeclaredScalars,
  PERMISSIVE_CONTRACT,
  reachesMembersSlot,
  resolveContract,
  resolveContractSchema,
  sensitivePaths,
  unansweredSchema,
  withLiveValuesSkipped,
} from "./invocation-contract.js";
export type {
  ContractOrigin,
  ContractScope,
  DeclaredScalarForm,
  DeclaredScalarPath,
  ResolvedContract,
} from "./invocation-contract.js";
export {
  hasIntermediateWildcard,
  parseRedactionPath,
  RedactionPathError,
} from "./redaction-path.js";
export type { RedactionSegment } from "./redaction-path.js";
export {
  buildCallGraph,
  nodeIdFor,
  projectToPairs,
  resolveScopedName,
  resourceId,
} from "./call-graph.js";
export type {
  BuildCallGraphOptions,
  CallGraph,
  CallGraphEdge,
  CallGraphNode,
  ResourceGraphNode,
  StepGraphNode,
} from "./call-graph.js";
export { celResourceReads } from "./cel-access-chains.js";
// The pair a host outside this package needs to read an expression the way the
// checker does: build the table once, then ask it per manifest. The file's own
// derivations (`accessChains`, `moduleCallNamesOfFile`, `ROOT_MODULE_KEY`) are
// load-time internals with no reader beyond the analyzer.
export { moduleCallNamesByModule, moduleCallNamesOf } from "./module-call-names.js";
export { declarationSignature, diffManifests } from "./manifest-diff.js";
export type {
  DiffEntry,
  ManifestDiff,
  ManifestDiffOptions,
  ResourceChangeKind,
} from "./manifest-diff.js";
export {
  AMBIENT_ROLES,
  buildModuleGraph,
  contentKey,
  edgeClassOf,
  isAmbientRole,
  isAmbientHold,
  isOrderedRow,
  isUnwired,
  templateModule,
  ABSENT_ALTERNATIVE,
} from "./module-graph.js";
export type {
  BuildModuleGraphOptions,
  TemplateModule,
  EdgeClass,
  GraphAlternative,
  GraphChoice,
  GraphEdge,
  GraphKind,
  GraphNewEntry,
  GraphNode,
  GraphPort,
  GraphRegion,
  GraphRepeat,
  GraphRow,
  GraphRowArray,
  ModuleGraph,
  ModuleGraphDeps,
  NodeOwnership,
  PortAlternative,
  PortSlot,
  RowKind,
} from "./module-graph.js";
export type { WriteMember } from "./write-site.js";
export { canonicalLoopSource, iteratesFamilySource, type LoopView } from "./family-source.js";
export { satisfiesValueBranch, type ValueBranchOutcome } from "./reference-field-map.js";
export {
  carriesReferenceMarker,
  declaresNameField,
  isInlineDeclaration,
  isResolvedReference,
  RESOLVED_REFERENCE_MARKER,
  resolvedReference,
} from "./resolved-reference.js";
export type { ResolvedReference } from "./resolved-reference.js";
export {
  readExpansionSites,
  type ExpansionPosition,
  type ExpansionReading,
  type ExpansionSite,
} from "./expansion-sites.js";
export {
  branchForValue,
  readChoices,
  STAND_IN,
  type ChoiceReading,
  type ChoiceSite,
  type ConfigurationDiagnostic,
  type Decisions,
  type StandInConstruct,
} from "./choice-reading.js";
export { expandChoices, isStandInDeclaration, type ChoiceExpansion } from "./choice-expansion.js";
export { isShapeReadInPlace } from "./inline-shape.js";
export {
  describeEmitted,
  emittedIdentity,
  emittedInlineName,
  elementIndexText,
  expandTemplateBody,
  frameKey,
  isConsumerForward,
  parseKeys,
  pathText,
  TEMPLATE_BODY_FIELDS,
  type ConsumerForward,
  type FamilyExpansion,
  type FamilyMember,
  type LoopBinding,
  type LoopElement,
  type LoopFrame,
  type LoopInstance,
  type TemplateBodyExpansion,
  type TemplateExpander,
} from "./template-expansion.js";
export { holdsTemplateConstructs } from "./template-definition-check.js";
export { bootEntryStepName, normalizeInlineResources } from "./normalize-inline-resources.js";
export { isGeneratedDeclaration, writtenInlineName } from "./generated-name.js";
export {
  bodyEntryStamps,
  METADATA_RESERVED_FIELD,
  METADATA_STAMPS,
  metadataStampMessage,
  withoutStamps,
  writtenNestedStamps,
  type WrittenStampPlace,
} from "./metadata-stamps.js";
export {
  PREPARED_LIMIT_EXCEEDED,
  PREPARED_LIMITS,
  readDeclaration,
  type DeclarationReading,
  type PreparedDocumentFinding,
  type PreparedLimit,
  type PreparedLimitName,
} from "./declaration-text.js";
export type { StoredTag } from "./yaml-document-value.js";
export {
  compilePreparedDocument,
  readPreparedDocument,
  renderPointer,
  type MappedReference,
  type PreparedDocumentHost,
  type PreparedDocumentReading,
  type PreparedInline,
  type PreparedStandIn,
  type TargetContract,
} from "./prepared-document.js";
export { readTemplateConsumers } from "./template-consumers.js";
export {
  createConsumerExpander,
  forwardMarker,
  moduleOf as manifestModuleOf,
  type ConsumerExpansion,
  type ConsumerExpansionEnvironment,
  type ConsumerLift,
  type Location as ExpansionLocation,
} from "./template-consumer-expansion.js";
export { readDecisionExpression, readsOnlyInputs, type DecisionExpression, type DecisionRead } from "./decision-reads.js";
export { choiceScopeOf, type ChoiceScope } from "./choice-scope.js";
export {
  ABSENT,
  admitsAbsence,
  agreesWith,
  assignmentOf,
  describeBlocks,
  entriesOfBlocks,
  needDimensionKey,
  PRESENT,
  restrictConfigurations,
  type Assignment,
  type Dimension,
  type ReachedNeed,
} from "./configuration-dimensions.js";
export {
  ConditionSpace,
  FALSE as CONDITION_FALSE,
  TRUE as CONDITION_TRUE,
  type Condition,
  type ConditionBlock,
  type ConditionDimension,
  type DefinitionDimension,
  type DefinitionRole,
} from "./presence-condition.js";
export {
  Alternatives,
  expandUnion,
  isAlternatives,
  type AlternativeOption,
  type BranchConditions,
  type ConditionedDeclaration,
  type ConditionedElement,
  type ConditionedExpansion,
  type ConditionedView,
  type ChoiceStep,
  type Forcing,
  type Holding,
  type PlaceMap,
  type PlaceMapping,
  type Projected,
  type UnreachableOption,
  type ViewCrossing,
  type World,
} from "./conditioned-expansion.js";
export {
  ConditionedNameIndex,
  type ConditionedOutcome,
  type NamePopulation,
} from "./conditioned-name-index.js";
export {
  listResolution,
  namesResolution,
  outcomeOf,
  resolveReferenceOutcome,
  resolutionOver,
  type NameResolution,
  type RefResolution,
  type ResolutionOutcome,
} from "./reference-resolution.js";
export {
  completeAssignment,
  graphConfigurationsOf,
  type GraphConfigurations,
  type GraphDimension,
} from "./graph-configurations.js";
export {
  mergeConditionedDiagnostics,
  mergeConfigurationDiagnostics,
  type ConditionedFinding,
  type ConfigurationRun,
} from "./configuration-merge.js";
export {
  refSentinelRefusal,
  refSentinelTarget,
  type RefSentinelTarget,
} from "./ref-sentinel-target.js";
// What a load's declarations read of one another, for a host replacing some of them.
export type { EarlyBinding, EarlyBoundEdge, LoadReads } from "./load-reads.js";
export type { RefFieldEntry, ValueBranchValidator } from "./reference-field-map.js";
export { namedShapeReading } from "./named-shape-reading.js";
export { isDeclarationReadSite, isDispatchOnlySite, reachPositions, reachSites, type ReachPosition } from "./reach-sites.js";
export {
  computedRefSlots,
  evaluatedCelSource,
  evaluatedField,
  refSlotComputedReason,
  type ComputedRefSlot,
} from "./ref-slot-computed.js";
export type { SchemaFromResolver } from "./reference-reach.js";
export type { DeclaredReach, DeclaredReference } from "./declared-reach.js";
export type { ReachRef, ReachSite } from "./reach-sites.js";
export { scopeOpenedByProblems, scopeSlotProblems } from "./validate-scope-slots.js";
export { readScopeAnnotation, type ScopeAnnotation } from "./scope-annotation.js";
export type { ScopeSlotProblem } from "./validate-scope-slots.js";
export {
  namedContractShape,
  slotKindResolverOf,
  valueSchemaFromProblems,
  type SlotKindResolver,
} from "./validate-value-schema-location.js";
export type {
  NamedContractShape,
  ValueSchemaFromProblem,
} from "./validate-value-schema-location.js";
export {
  askedForSentence,
  placesAskingFor,
  resolveContractValueSchemas,
  synthesisOf,
  valueSchemaSlots,
} from "./value-schema-slot.js";
export type { ValueSchemaHost } from "./value-schema-slot.js";
export {
  PROPERTY_NAME_OF,
  PROPERTY_NAME_OF_INVALID,
  PROPERTY_NAME_UNDECLARED,
  propertyNameFindings,
  schemaExpressionAnnotationProblems,
} from "./property-name-of.js";
export { SchemaSynthesis, SYNTHESIZED_SCHEMA, SYNTHESIZED_SCHEMA_INVALID } from "./synthesized-schema.js";
export type { SynthesisHost } from "./synthesized-schema.js";
export {
  hasDeclaredUse,
  isDispatchOnlySlot,
  isNeedConstraint,
  isRefSlot,
  isSchemaOnlySlot,
  NEED_CONSTRAINTS,
  isRefUse,
  possibleUses,
  readRefSlot,
  REF_USES,
  refSlotAnnotation,
  transfersControl,
  withRefSlotKinds,
} from "./ref-slot.js";
export type { CoReferrerCall, NeedConstraint, RefSlot, RefUse, RefUseCases, RestInputs } from "./ref-slot.js";
export { freshStepName, INVOKE_STEP_FRAGMENT, isStepSlot, readStepSlot, STEP_FRAGMENT } from "./step-slot.js";
export type { StepSlot } from "./step-slot.js";
// The built-in text vocabulary: the fragments' and annotations' one reader, the
// judgement both halves share, and where a manifest holds schemas.
export {
  declaredTextValuesOf,
  expressionsWithin,
  catalogsComputedAbove,
  fragmentAdmits,
  isTextRecordSchema,
  isTextSchema,
  MESSAGE_FRAGMENT,
  pointerSegments,
  renderValuePath,
  siteValueOf,
  TEXT_ANNOTATION_VALUE_SCHEMAS,
  TEXT_CATALOG_FRAGMENT,
  TEXT_CONTEXT_ANNOTATION,
  TEXT_FRAGMENT,
  TEXT_RECORD_FRAGMENT,
  TEXT_VALUES_ANNOTATION,
  TEXT_VALUES_FOR_ANNOTATION,
  TEXT_VALUES_FROM_ANNOTATION,
  isTextOrRecordUnion,
  producesTextRecord,
  relativePointerOf,
  textValuesSourcesOf,
  textFragmentOf,
  textParameterFragment,
  textSites,
  UNDETERMINED_LANGUAGE,
} from "./text-slot.js";
export {
  moduleInputBlock,
  recordsDifferOnlyInLang,
  textOrRecordSchema,
  textParametersOf,
  textParametersOfBlock,
  textRecordIdentity,
  textRecordOf,
  textRecordSchema,
} from "./text-parameter.js";
export type { LibraryTextParameter, TextParameterBlock } from "./text-parameter.js";
export type {
  TextExpressionSite,
  TextFragment,
  TextSite,
  TextValuesSource,
  TextValuesSourceSpec,
  TextValuesSite,
  TextWalk,
  TextWalkOptions,
  ValuePath,
} from "./text-slot.js";
export {
  catalogComputedProblem,
  judgeCatalog,
  judgeMessage,
  judgeText,
  judgeValues,
  keyOfText,
  languageProblems,
  runtimeValueKind,
  SOURCE_LANGUAGE_MISSING_MESSAGE,
  textKey,
} from "./text-judgement.js";
export type {
  CatalogEntry,
  KnownValues,
  MessageValueKind,
  TextProblem,
  TextProblemCode,
} from "./text-judgement.js";
export {
  schemaNodes,
  schemaTexts,
  schemaValueSites,
  textAnnotationProblems,
  textContextNodes,
  textParameters,
} from "./text-schemas.js";
export type {
  SchemaRole,
  SchemaText,
  SchemaValueSite,
  TextAnnotationProblem,
  TextParameter,
} from "./text-schemas.js";
export { textSlotAccessorProblems } from "./text-slot-accessor.js";
export { evalModeBranchConflicts } from "./eval-paths.js";
export { removedKindReason, undeclaredKindMessage } from "./undeclared-kind.js";
export { printKind, quoteKind, type KindSpelling } from "./kind-spelling.js";
export type { EvalModeBranchConflict } from "./eval-paths.js";
export { conflictShape, evalModeBranchConflictMessage } from "./eval-mode-branch-conflict.js";
export {
  dataTextValues,
  declaredValueKinds,
  declaredValueRefusal,
  judgeDataValues,
  judgeDeclaredValues,
  judgeSourcedValues,
  scopeSourceValues,
  textValuesProblems,
} from "./text-values.js";
export type { SourcedValues } from "./text-values.js";
export { scopePathSchema } from "./scope-path-schema.js";
export type { ScopePathHost } from "./scope-path-schema.js";
export { ELEMENT_SEGMENT, schemaAtTypePath } from "./type-path.js";
export {
  isKeyedTranslationsDoc,
  judgeKeyedCatalog,
  judgeKeyedDeclaration,
  KEYED_SOURCE_LANGUAGE_MISSING_MESSAGE,
  KEYED_TRANSLATIONS_CONTROLLER_ENTRY,
  KEYED_TRANSLATIONS_KIND,
  keyedTranslationsDefinition,
  keyedTranslationsOf,
  readKeyedTranslations,
} from "./keyed-translations.js";
export type { KeyedTextEntry, KeyedTranslationsProblem, KeyedTranslationsShape } from "./keyed-translations.js";
export { hasTextKeys, misplacedTextKeys, TEXT_KEYS_ANNOTATION, textKeysOf, textKeysProblems } from "./text-keys.js";
export type { TextKeysProblem } from "./text-keys.js";
export type { TextSlotAccessorProblem } from "./text-slot-accessor.js";
export { moduleLangOf, moduleLangs, recordLangOf } from "./module-lang.js";
export { TextLanguageScope } from "./validate-texts.js";
export {
  entryListsOf,
  rootMatchersOf,
  roledProperties,
  topologyRoleOf,
  TOPOLOGY_ROLES,
} from "./topology-role.js";
export type {
  EntryListDeclaration,
  RoledProperty,
  TopologyRole,
} from "./topology-role.js";
export { topologyRoleProblems } from "./validate-topology-roles.js";
export type { TopologyRoleProblem } from "./validate-topology-roles.js";
export { isWithinSlot, stepValueSlotPaths, stepValueSlots } from "./step-bodies.js";
export { readDeprecation } from "./deprecation.js";
export type { Deprecation } from "./deprecation.js";
export { ARRAY_APPLICATOR_KEYWORDS_VERSION } from "./array-applicator-keywords.js";
export { SCHEMA_REFERENCE_COMPILE_VERSION } from "./schema-reference-compile.js";
export {
  ANNOTATION_KEYWORDS,
  hostPathRelativeMessage,
  registerTeloKeywords,
  valueTypeKeyword,
  VALUE_TYPE_KEYWORD_VERSION,
} from "./value-type-keyword.js";
export {
  describeTeloFormatFailure,
  TELO_AJV_FORMATS,
  TELO_FORMATS,
  teloFormatFailure,
  teloFormatOf,
} from "./telo-format.js";
export type { TeloFormatEntry, TeloFormatFailure } from "./telo-format.js";
export { timeZoneRefusalReason } from "./time-zone-format.js";
export {
  applyTextEdits,
  isPlainSafe,
  quoteStyleOf,
  fixSpanStart,
  renderFixReplacement,
} from "./yaml-source-edit.js";
export type { QuoteStyle, TextEdit } from "./yaml-source-edit.js";
export { KNOWN_HOST_AXES, UNRELEASED_FLOOR, readRequires } from "./requires-block.js";
export type {
  HostAxis,
  HostVersions,
  ReadRequiresResult,
  RequiresBlock,
  RequiresIssue,
} from "./requires-block.js";
export { declaringVersion, readRestrictions, restrictionCovers } from "./restrictions.js";
export type { ReadRestrictionsResult, Restriction } from "./restrictions.js";
export {
  REQUIREMENT_KEYS,
  evaluateRange,
  loadRange,
  readModuleRequirements,
  selectionRange,
} from "./runtime-range.js";
export type {
  ModuleRequirements,
  RangeConstraint,
  RangeVerdict,
  RequirementKey,
  RequirementSource,
} from "./runtime-range.js";
export {
  manifestCompatibility,
  readModuleVersion,
  selectionCompatibility,
} from "./module-compatibility.js";
export type {
  ModuleCompatibility,
  ModuleVersionManifest,
  ModuleVersionRequirements,
  SelectionVerdict,
} from "./module-compatibility.js";
export { TELO_RUNNING_SURFACE, TELO_SURFACE_VERSION } from "./telo-version.js";
export { RUNTIME_GATE_CODES, validateRequires } from "./validate-requires.js";
export type { ValidateRequiresOptions } from "./validate-requires.js";
export {
  isUnsatisfiable,
  lowerBound,
  parseVersionRange,
  rangeAccepts,
  rangeInterval,
  rangeWithin,
  upperBound,
} from "./version-range.js";
export type {
  ComparatorOperator,
  VersionComparator,
  VersionInterval,
  VersionIntervalBound,
  VersionRange,
  VersionRangeResult,
} from "./version-range.js";
export {
  hasProvidesZone,
  hasRequiresZone,
  providedZoneAttributes,
  readProvidesZone,
  readRequiresZone,
  kindViolations,
  readViolatesZone,
  readZoneEnlists,
} from "./zone-slot.js";
export type { ProvidesZoneSlot, RequiresZoneSlot } from "./zone-slot.js";
export {
  deriveLibraryExportRequirements,
  projectZoneRequirements,
  runZoneAnalysis,
  zoneDocumentsSignature,
} from "./resolve-zone-requirements.js";
export type {
  ZoneExportCache,
  ZoneExportCacheEntry,
  ZoneExportRequirements,
  ZoneRequirementSpec,
} from "./resolve-zone-requirements.js";
export type { LibraryInstanceDocuments, LibraryInstances, ModuleDocuments } from "./module-documents.js";
export { validateZoneSlotDeclarations, zoneEnlistsHopIssues } from "./validate-zone-slots.js";
export {
  RESOURCE_RULES_ANNOTATION,
  readResourceRules,
  readRawResourceRules,
  resolveRuleSubjects,
  findDynamicLeaf,
  dynamicNode,
  pointerToPath,
  type DynamicLeaf,
  type ResourceRule,
  type ResourceRuleSeverity,
  type RuleSubject,
} from "./resource-rule.js";
export {
  validateResourceRuleDeclarations,
  evaluateResourceRules,
  ruleExercised,
  type ResourceRuleIssue,
  type ResourceRuleFinding,
  type KindSchemas,
  type RuleShapeLookup,
} from "./validate-resource-rules.js";
export {
  REFERRER_RULES_ANNOTATION,
  readReferrerRules,
  readRawReferrerRules,
  hasReferrerRules,
  type ReferrerRule,
} from "./referrer-rule.js";
export {
  validateReferrerRuleDeclarations,
  evaluateReferrerRules,
  referrerRuleExercised,
  reportReferrerRules,
  reportUnexercisedReferrerRule,
  type Referrer,
  type ReferrerRuleIssue,
  type ReferrerRuleFinding,
  type ReferrerRuleDiagnostic,
  type ReferrerRuleContext,
  type ReferrerRuleDeclarationContext,
} from "./validate-referrer-rules.js";
export {
  PeerBinder,
  analyzerPeerBinder,
  analyzerPeersTarget,
  entryBoundary,
  isSilentBindingFailure,
  navigatePath,
  referenceValueOf,
  type DeclarationLookup,
  type RefSite,
  type PeerAliasScope,
  type PeerBinderEnv,
  type PeerBinderRegistry,
  type PeerBinding,
  type PeerBindingFailure,
  type PeerBindingResult,
  type PeersTarget,
} from "./peer-binding.js";
export { RULE_COST_BUDGET, RuleFailureLedger, UNTAGGED_CONDITION } from "./rule-condition.js";
export {
  readSchemaProjection,
  type ProjectionReference,
  readSchemaMap,
  schemaMapBranch,
  readProjectionFrom,
  readProjectionRef,
  projectionScopeOf,
  projectionKeyMap,
  projectEntries,
  resolveSchemaProjections,
  describeProjectionFailure,
  type SchemaProjection,
  type SchemaMap,
  type ProjectionRef,
  type ProjectionLookup,
  type ProjectionScope,
  type ProjectionFailure,
} from "./schema-projection.js";
export { validateSchemaProjection, type SchemaProjectionIssue } from "./validate-schema-projection.js";
export { validateDurableRegions } from "./validate-durable-regions.js";
export { validateZoneViolations } from "./validate-zone-violations.js";
export {
  containmentIndex,
  findZoneRegions,
  regionManifests,
  type ContainedNode,
  type DefinitionLookup,
  type KindSchemaOf,
  type RegionBoundary,
  type ZoneRegion,
} from "./resolve-zone-containment.js";
export type { ZoneSlotIssue } from "./validate-zone-slots.js";
export { atomicRequirements, guardsContents, zonesProvided } from "./guard-slots.js";
export {
  readRetryFor,
  retryForSites,
  type HonorsRetryable,
  type RetryFor,
  type RetryForSite,
  type RetryForSlot,
} from "./retry-for-slot.js";
export { REST_INPUTS_CODE, restInputsProblems, slotRoleProblems, validateDynamicSelectors, validateRefSlotDeclarations } from "./validate-ref-slots.js";
export { restInputsLiveMember, restInputsLiveMessage, restInputsSites } from "./rest-inputs-slot.js";
export type { RestInputsSite } from "./rest-inputs-slot.js";
export { producedOutputContract, referenceOutputRefusal } from "./validate-reference-output.js";
export type { RefSlotIssue } from "./validate-ref-slots.js";
export { validateValueTypeSlots } from "./validate-value-type-slots.js";
export type { ValueTypeSlotIssue } from "./validate-value-type-slots.js";
export {
  celPlaceholderForSchema,
  checkSchemaCompatibility,
  collectProperties,
  producedPlaceholder,
  resolveRefIn,
  selectUnionBranch,
  undeclaredKeySchema,
} from "./schema-compat.js";
export type {
  CompatibilityConflict,
  CompatibilityResult,
  ExternalSchemaResolver,
  StandInOptions,
} from "./schema-compat.js";
export { schemaWithTagsAsText } from "./schema-tag-text.js";
export { readStandIn } from "./stand-in-findings.js";
export type {
  LocatedFinding,
  SchemaNodeFindings,
  StandIn,
  StandInClass,
  StandInIdentity,
  StandInReading,
  StandIns,
} from "./stand-in-findings.js";
export { judgeSchemaFindings, watchUnionBackstop, type UnionBackstop } from "./schema-findings-judge.js";
export type { SchemaJudgment } from "./schema-findings-judge.js";
export { unionOutcome } from "./union-outcome.js";
export type { BranchState, UnionOutcome } from "./union-outcome.js";
export { registeredDocument, SchemaNodeValidator } from "./schema-node-validator.js";
export {
  createAjv,
  finishedValidation,
  isValidationOverflow,
  judgedSchemaIssues,
  SCHEMA_NESTING_EXCEEDED,
  SCHEMA_VALIDATION_CONFIGURATIONS,
  schemaNestingExceededMessage,
  schemaNestingExceededSentence,
  assertValueDepth,
  unfinishedValidationOf,
  unlessOverflow,
  VALIDATION_UNFINISHED,
  validateAgainstSchema,
  validateAgainstSchemaWithDefaults,
  VALUE_DEPTH_EXCEEDED,
  ValueDepthExceededError,
  withinValueDepth,
  judgeWithoutShapes,
} from "./schema-validation.js";
export type {
  ComparisonVerdict,
  ConditionJudge,
  ValueComparison,
} from "./schema-comparison.js";
export { MAX_VALUE_DEPTH, nestsPastValueDepth, type OwnValuePositions } from "./value-depth.js";
export { moduleInputValuePositions, ownValuePositions } from "./own-value-positions.js";
export type {
  CreateAjvOptions,
  SchemaAjv,
  SchemaValidationConfiguration,
  SchemaValidationOutcome,
  ValidationUnfinished,
} from "./schema-validation.js";
export type { NodeValidatingAjv, SchemaNodeValidatorOptions } from "./schema-node-validator.js";
export {
  ajvErrorToPath,
  explainFormatErrors,
  explainValueTypeErrors,
  formatAjvErrors,
  formatSingleError,
  schemaIssues,
  valueTypeRefusalCode,
} from "./schema-error-report.js";
export type { AjvErrorLike, SchemaIssue } from "./schema-error-report.js";
export { visitManifest } from "./manifest-visitor.js";
export type {
    CelSiteEvent,
    ManifestVisitor,
    RefSiteEvent,
    ResourceEnterEvent,
    ResourceExitEvent,
    ScopeBoundaryEvent,
    SchemaFromSiteEvent,
    VisitOptions,
} from "./manifest-visitor.js";
export { loadImportTarget, Loader } from "./manifest-loader.js";
export type { ImportRequest, ImportTargetLoad, ImportTargetPort } from "./manifest-loader.js";
export { isModuleKind, MODULE_KINDS } from "./module-kinds.js";
export { isNeverInstantiated, resolvedPositions } from "./validate-include-placement.js";
export { isAtOrBeneathPath } from "./need-type.js";
export type { ModuleKind } from "./module-kinds.js";
export { copyLoadedFile } from "./loaded-file-copy.js";
export { parseLoadedFile } from "./parse-loaded-file.js";
export type { ParseOptions } from "./parse-loaded-file.js";
export { YAML_PARSE_CACHE_FORMAT } from "./yaml-parse-cache.js";
export type { CachedYamlParse, YamlParseCache } from "./yaml-parse-cache.js";
export {
  CORE_MIGRATIONS,
  migrateFileText,
  migrateManifests,
  NO_MIGRATIONS,
  parseMigrationEntry,
  remapMigratedPaths,
} from "./migrations/index.js";
export type { FileMigrations, MigrationEntry, MigrationRewrite } from "./migrations/index.js";
export {
  isOpaqueMigrationValue,
  migrationMatchHolds,
  migrationValuesEqual,
  type MigrationMatch,
  type MigrationMatchType,
} from "./library-migrations/match.js";
export {
  MIGRATION_CODE_PATTERN,
  migrationPointerSegments,
  parseMigrationSource,
  readLibraryMigrations,
  readMigrationMatch,
  selfTypeName,
  type LibraryMigration,
  type MigrationBinding,
  type MigrationPlacement,
  type MigrationRule,
  type MigrationSeverity,
  type MigrationSource,
} from "./library-migrations/declaration.js";
export { matchOverlap, type MatchOverlap, type OverlapNote, type OverlappingBranch } from "./library-migrations/disjointness.js";
export {
  applyLibraryMigrationRecord,
  migrationRecordMismatches,
  migrationTextDigest,
  type MigrationRecordEntry,
  type MigrationRecordNode,
  type MigrationTreePointer,
  type ModuleMigrationRecord,
} from "./library-migrations/edit-record.js";
export { type LibraryHandOver, type LibraryMigrationFinding, type LibraryMigrationOutcome } from "./library-migrations/stage.js";
export {
  planLibraryWriteBack,
  type LibraryDroppedComment,
  type LibraryRewriteReport,
  type LibraryUnwritableReport,
  type LibraryWriteBack,
  type LibraryWriteBackInput,
} from "./library-migrations/write-back.js";
export { cloneMigrationTree } from "./library-migrations/rule-application.js";
export {
  libraryMigrationDiagnostics,
  withLibraryMigrationsApplied,
  type LibraryMigrationDiagnosticData,
} from "./library-migrations/report.js";
export { desugarLoadedFile, inlineImportManifests } from "./inline-imports.js";
export type { SyntheticImport } from "./inline-imports.js";
export {
  compareModuleVersions,
  compareParsedModuleVersions,
  isNewerModuleVersion,
  isSameModuleVersion,
  newestModuleVersion,
  parseModuleVersion,
} from "./module-version-order.js";
export type { ParsedModuleVersion } from "./module-version-order.js";
export { modulesRead } from "./modules-read.js";
export { reconcileModuleVersions } from "./reconcile-module-versions.js";
export type { ReadModules, VersionReconciliation } from "./reconcile-module-versions.js";
export { inputValueSchema, residualEntrySchema, residualEntrySchemaMap } from "./residual-schema.js";
export {
  ARG_NEGATION_PREFIX,
  describeArgBinding,
  HELP_ARG_FLAG,
  inputValueTypeName,
  readApplicationArguments,
  renderArgumentSynopsis,
  RESERVED_ARG_FLAGS,
} from "./application-arguments.js";
export { renderApplicationUsage } from "./application-usage.js";
export type { ApplicationUsageRequirements } from "./application-usage.js";
export type {
  ApplicationArguments,
  ArgBinding,
  ArgBindingIssue,
  ArgValueType,
  FlagArgBinding,
  PositionalArgBinding,
} from "./application-arguments.js";
export { readApplicationContract } from "./application-contract.js";
export { portBrand, portValueSchema, readApplicationPorts } from "./application-ports.js";
export type { ApplicationContractArg, ApplicationPortDeclaration, PortExposure, PortTransport } from "./application-ports.js";
export type {
  ApplicationContract,
  ApplicationContractPort,
  ApplicationContractSecret,
  ApplicationContractVariable,
  ContractRequirements,
} from "./application-contract.js";
export { sensitiveEnvironmentInputs } from "./sensitive-environment-inputs.js";
export type { SensitiveEnvironmentInput } from "./sensitive-environment-inputs.js";
export {
  decodePlainLiterals,
  mapTextLeaves,
  type RecordMapper,
  type SchemaNodeVisitor,
  type TextLeafMapper,
} from "./plain-literal-decoding.js";
export { decodedSchemaDefault, valueTypeDefaultFiller } from "./value-type-defaults.js";
export { schemaDefaults, type SchemaDefaults, type SchemaDefaultsOptions, type SchemaIfVerdict, type SchemaPart } from "./schema-defaults.js";
export { schemaIfJudgement, shapeNodeValidator, type SchemaIfJudgementOptions } from "./schema-if-judgement.js";
export {
  boundArgumentRefusal,
  composeStoodIn,
  memberSlotSchema,
  memberSlotSchemas,
  membersAuthoringSchema,
  membersRefusalCode,
  membersRefusalMessage,
  membersSlotOf,
  membersValueRefusal,
  readMembersLiteral,
  readMembersValue,
  type MembersSlot,
} from "./members-value-slot.js";
export {
  describeHostEntry,
  holdsHostPath,
  hostAnchorFor,
  hostChildMissingFinding,
  hostContainsAt,
  hostEntryAt,
  hostMediaTypeAt,
  hostMediaTypeFinding,
  hostMediaTypeMismatchAt,
} from "./host-path-slot.js";
export {
  compiledResultSlots,
  formatSlotPath,
  type CompiledResultSlot,
} from "./compiled-result-slots.js";
export { valueSchemaSites } from "./derived-slots.js";
export type { DerivedSlot, DerivedSlotContext } from "./derived-slots.js";
export {
    buildDocumentPositions,
    buildLineOffsets,
    buildPositionIndex,
    documentLineOffsets,
    offsetToPosition,
} from "./position-metadata.js";
export type { DocumentPosition, FilePositions } from "./position-metadata.js";
export { HttpSource, httpManifestUrl } from "./sources/http-source.js";
export { defaultSources } from "./sources/default-sources.js";
export {
  ManifestSourceFailure,
  fileSourceFailure,
  httpSourceFailure,
  sourceFailureOf,
  sourceFailureSentence,
} from "./sources/source-failure.js";
export type { SourceFailureKind, ManifestTextProblem } from "./sources/source-failure.js";
export { manifestTextOf } from "./sources/manifest-text.js";
export {
  splitIntegrity,
  foldIntegrity,
  isCanonicalIntegrity,
  verifyIntegrity,
  verifiedFetch,
  sha256Base64Url,
  IntegrityError,
  ManifestNotFoundError,
} from "./sources/integrity.js";
export type { ManifestNotFoundAttempt } from "./sources/integrity.js";
export {
  OCI_SCHEME,
  artifactPath,
  isOciRef,
  nestedOciRef,
  parseOciRef,
} from "./sources/oci-ref.js";
export type { ParsedOciRef } from "./sources/oci-ref.js";
export { describeModuleSource, nestedModuleOrigin } from "./nested-module-origin.js";
export type { NestedModuleOrigin } from "./nested-module-origin.js";
export { parseVersionedRef, withRefVersion } from "./sources/versioned-ref.js";
export type { ParsedVersionedRef } from "./sources/versioned-ref.js";
export { isLocalPathSource } from "./sources/local-path-ref.js";
export {
  ManifestCacheSource,
  isHttpsModuleRef,
  manifestCacheKey,
  versionDirectoryName,
  manifestCacheUrl,
  ociManifestCacheCoords,
  urlManifestCacheCoords,
} from "./sources/manifest-cache.js";
export type { ManifestCacheCoords } from "./sources/manifest-cache.js";
export {
  ARTIFACT_RECORD_ROLES,
  CODE_LAYER_ROLES,
  LAYER_ROLES,
  PLATFORM_AXES,
  ArtifactSelectorError,
  describeSelector,
  isArtifactRecordRole,
  isLayerRole,
  normalizeAxisValue,
  normalizeSelector,
  roleCarriesSelector,
  selectorContradictions,
  selectorFromQualifiers,
  selectorKey,
  selectorMatches,
  undeterminedAxesBlockingMatch,
} from "./artifact-selector.js";
export type {
  ArtifactSelector,
  LayerRole,
  PlatformAxis,
  PlatformTarget,
  SelectorContradiction,
} from "./artifact-selector.js";
export { collectModuleFileClaims } from "./module-file-claims.js";
export type { LocatedClaim, ModuleFileClaim } from "./module-file-claims.js";
export {
  crossLayerSourceLinks,
  describeClaim,
  nativeClaimConflicts,
  pathsAtOrBeneath,
  readAssetPatterns,
  stageableFiles,
  stagedModuleFiles,
  unclaimedSourceEntries,
} from "./module-named-files.js";
export type {
  CrossLayerLink,
  LocatedSourceEntry,
  NativeClaimConflict,
  StageableFile,
  StagedAssets,
} from "./module-named-files.js";
export { readLibraryCandidates } from "./module-library.js";
export { BROWSER_FORMAT, readBrowserEntries } from "./module-browser.js";
export type { BrowserEntries, BrowserEntry, BrowserEntryProblem } from "./module-browser.js";
export {
  BROWSER_EXPORT_ANNOTATION,
  browserExportAnnotationProblems,
  browserExportProblems,
  browserExportSites,
  type BrowserExportAnnotationProblem,
  type BrowserExportProblem,
  type BrowserExportSite,
} from "./browser-export-slot.js";
export {
  pathParamsAnnotationProblems,
  pathParamsProblems,
  typedPathParamsProblems,
  type PathParamsAnnotationProblem,
  type PathParamsHost,
  type PathParamsProblem,
  type PathParamsSite,
  type PathTemplateReading,
} from "./path-params-slot.js";
export {
  NAMESPACES_FROM_ANNOTATION,
  XPATH_PREFIX_UNDECLARED,
  namespacePrefixProblems,
  type NamespacePrefixProblem,
} from "./namespaces-from-slot.js";
export {
  IDEMPOTENT_INPUT_ANNOTATION,
  idempotentContractOf,
  idempotentInputsOf,
  readIdempotentInput,
  type IdempotentContract,
  type IdempotentInput,
  type IdempotentInputMark,
} from "./idempotent-input.js";
export { callClears, contractOfItsOwn, type KeptConfiguration } from "./repeat-clearing.js";
export {
  KNOWN_VALUES_ANNOTATION,
  VALUE_UNKNOWN,
  knownValueProblems,
  knownValuesAt,
  knownValuesHost,
  knownValuesIn,
  readKnownValues,
  type KnownValue,
  type KnownValueProblem,
  type KnownValuesAnnotation,
  type KnownValuesCall,
  type KnownValuesHost,
} from "./known-values.js";
export {
  XML_PREFIX,
  readXPath,
  readXsltPattern,
  undeclaredPrefixes,
  type XPathPrefixUse,
  type XPathReading,
} from "./xpath-reading.js";
export type {
  LibraryCandidate,
  LibraryCandidateProblem,
  LibraryCandidates,
} from "./module-library.js";
export {
  LayerIndexError,
  browserLayerFor,
  codeLayerFor,
  matchCodeLayers,
  parseLayerIndex,
  singletonLayer,
} from "./artifact-layer-index.js";
export type { ArtifactLayer } from "./artifact-layer-index.js";
export { validateControllerSelectorDocuments, validateModuleDocumentArtifact } from "./validate-module-artifact.js";
export {
  declaredNativeNames,
  nativeDirectoriesOf,
  nativeDirectoryOf,
  nativeDirectoryHolding,
  normalizeNativePath,
  readNativeEntries,
} from "./native-entries.js";
export type {
  DeclaredNativeName,
  NativeDirectory,
  NativeEntries,
  NativeEntry,
  NativeEntryProblem,
} from "./native-entries.js";
export {
  SOURCE_ARCHIVE_FORMATS,
  readModuleSources,
  resolveSourceUrl,
  sourceUrlProblem,
} from "./source-entries.js";
export type {
  ModuleSource,
  ModuleSources,
  SourceArchiveFormat,
  SourceBuild,
  SourceContained,
  SourceDirectoryPin,
  SourceEntry,
  SourcePin,
  SourceProblem,
  SourceProblemCode,
  SourceVcs,
} from "./source-entries.js";
// Warnings everywhere, fatal at `telo publish` — descriptive metadata has no
// runtime failure mode, so it must not stop a manifest running, but it is the
// module's public face the moment it is published.
export { PUBLISH_BLOCKING_CODES } from "./validate-module-metadata.js";
export { withSyntheticPositions } from "./with-synthetic-positions.js";
export { documentToAst, parseToAst } from "./yaml-ast.js";
export type { AstDocument, AstMap, AstNode, AstPair, AstScalar, AstSeq } from "./yaml-ast.js";
export { CelParseError, buildCelSegments, wrapCelAst } from "./cel-ast.js";
export type { CelNode, CelSegment } from "./cel-ast.js";

// The CEL scope rule, and the way into it from outside the analysis pass. What
// completes, what hovers and what type-checks are one answer because they are
// one function.
export { CelScopeResolver } from "./cel-scope.js";
export type { CelScope, CelScopeInputs, CelSiteRef } from "./cel-scope.js";
export type { FunctionParameter, ResolvedFunction } from "./module-function-index.js";
export { renderChain, type CallableFlags } from "./callable-flags.js";
export { CelScopeQuery } from "./cel-scope-query.js";
export { withheldReason } from "./context-withheld.js";
export type { CelScopeQueryContext, ContextDeclarationSite, PlacedSite } from "./cel-scope-query.js";
export type { RootsInScope } from "./context-undeclared-roots.js";
// The pairing of a registry and the manifests it analyzed — the one seam a host
// threads for every question that needs both.
export { ManifestAnalysis } from "./manifest-analysis.js";
export type { ManifestRef } from "./manifest-analysis.js";
export { DeclarationCrossing } from "./declaration-crossing.js";
export { readSettled } from "./open-reads.js";
export type { CrossingAnswer, CrossingScope, Placement, InstanceInputsOf } from "./declaration-crossing.js";
// What a module does, read from its manifest — `ManifestAnalysis.outline`.
export { OUTLINE_VERSION } from "./outline.js";
// A value as written, as the module graph's `match` and the outline carry it.
export { readWrittenValue } from "./written-value.js";
export type {
  TaggedWrittenValue,
  WrittenMap,
  WrittenScalar,
  WrittenValue,
  WrittenValueReading,
} from "./written-value.js";
export type {
  OutlineBootTarget,
  OutlineCatchAnswer,
  OutlineDocument,
  OutlineEdge,
  OutlineEntryPoint,
  OutlineInput,
  OutlineListAnswer,
  OutlineModule,
  OutlineNeedField,
  OutlineRead,
  OutlineResource,
  OutlineRow,
  OutlineScopeRung,
  OutlineUnreached,
} from "./outline.js";
export {
  DEFAULT_MANIFEST_FILENAME,
  DiagnosticSeverity,
  DiagnosticTag,
  diagnosticFix,
} from "./types.js";
export type {
    AnalysisDiagnostic,
    AnalysisOptions,
    DiagnosticData,
    DiagnosticFix,
    DiagnosticFixTag,
    LoaderInitOptions,
    LoadOptions,
    ManifestArtifact,
    ManifestRead,
    ManifestSource,
    Position,
    PositionIndex,
    Range
} from "./types.js";
export * from "./manifest-schemas.js";
// The JSON Schema vocabulary a manifest may write, as data — the source both the
// validating fragments and the IDE's completion are built from.
export * from "./schema-keywords.js";
// The release model — module identity, fragments, the ledger, the edge graph and
// version planning. Pure data in, plan out, so the editor and the CLI release
// from one model.
export {
  DERIVED_METADATA_FIELDS,
  authoredModuleMetadata,
} from "./module-metadata-scope.js";
export * from "./release/index.js";
// The workspace's env files — the walk, the format and the sensitive mark —
// shared by the CLI, a packaged application and Studio.
export * from "./workspace-env/index.js";
export { formatManifestText, isManifestText } from "./manifest-format.js";
export type { ManifestFormatFailure, ManifestFormatResult } from "./manifest-format.js";
export {
  BILL_OF_MATERIALS_FILE,
  BILL_OF_MATERIALS_MEDIA_TYPE,
  BillOfMaterialsError,
  INCOMPLETE_PROPERTY,
  LAYER_PROPERTY,
  buildModuleRecord,
  canonicalBillOfMaterialsText,
  componentRef,
  incompleteLayersOf,
  layerOccurrence,
  licenseChoice,
  npmPackageUrl,
  readBillOfMaterials,
  serializeModuleRecord,
  splitVcsQualifier,
  VCS_URL_QUALIFIER,
} from "./bill-of-materials.js";
export type {
  BillOfMaterials,
  ComponentReport,
  ComponentVcs,
  ContainsEdge,
  CycloneDxComponent,
  CycloneDxDependency,
  CycloneDxProperty,
  LicenseChoice,
  RecordInput,
  RecordSubject,
} from "./bill-of-materials.js";
