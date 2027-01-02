import { refuseSchemaExpressionAnnotations } from "./controllers/resource-definition/schema-expression-guard.js";
import { registerDerivedShape } from "./derived-shapes.js";
import { randomUUID } from "crypto";
import { judgeCacheRoot } from "./cache-writability.js";
import { reportCacheWriteFailure } from "./cache-write-failure.js";
import {
  acquiresAtInitOf,
  AnalysisRegistry,
  authoredModuleMetadata,
  browserExportAnnotationProblems,
  browserExportProblems,
  browserExportSites,
  pathParamsAnnotationProblems,
  pathParamsProblems,
  typedPathParamsProblems,
  type PathParamsHost,
  valueSchemaSites,
  valueSchemaSlots,
  propertyNameFindings,
  schemaExpressionAnnotationProblems,
  synthesisOf,
  type ValueSchemaHost,
  celEvalSites,
  mergeCelEvalSites,
  NO_CEL_EVAL_SITES,
  evalAnnotationProblem,
  isCelEnvironmentDoc,
  type CelEvalSites,
  removedKindReason,
  undeclaredKindMessage,
  evaluatedField,
  collectFilePositions,
  collectModuleDocuments,
  inputRequirements,
  requirementDimensions,
  requirementDimensionsOf,
  type ApplicationUsageRequirements,
  type InputRequirements,
  declarationSignature,
  flattenForAnalyzer,
  registerLoadedGraph,
  claimModuleIdentities,
  moduleIdentitiesOf,
  moduleIdentityOf,
  formatAjvErrors,
  flattenLoadedModule,
  stampScopedImportsIn,
  valueTypeRefusalCode,
  schemaIssues,
  serializableProblems,
  restInputsLiveMember,
  restInputsLiveMessage,
  restInputsSites,
  implicitEvalSites,
  callableBodyField,
  isCallableKind,
  hasOwnControllerOrTemplate,
  holdsMappingResources,
  isInheritedDelegation,
  controllerBearingAncestor,
  ancestorChain,
  resolveParent,
  isModuleKind,
  moduleLangOf,
  recordLangOf,
  UNDETERMINED_LANGUAGE,
  isInjectedDeclaration,
  readApplicationPorts,
  type ApplicationPortDeclaration,
  type PortTransport,
  kindRole,
  entryPointOf,
  needGraphFromLoadedGraph,
  observationDeadline,
  needGraphScopeOf,
  needTypeOf,
  DURABLE_DIRECTORY_TYPE,
  STATE_DIR_HOST_VALUE,
  nodeIdFor,
  Loader,
  resolveNeedTable,
  resolveSignature,
  type NeedEnvironmentEntry,
  type KindSpelling,
  libraryGraph,
  type NeedTable,
  type NeedTableEntry,
  type NeedTypeShape,
  StaticAnalyzer,
  judgeSchemaFindings,
  unfinishedValidationOf,
  ownValuePositions,
  schemaNestingExceededMessage,
  type ValidationUnfinished,
  type AnalysisDiagnostic,
  type DefResolver,
  type LoadedGraph,
  type LoadedModule,
  type ManifestSource,
  type ModuleSource,
  type SourceEntry,
  type StandIns,
  type DeclarationRequests,
  type RegisteredGraph,
  type JudgedLoad,
  type ManifestAnalysis,
  entryFailureRefusal,
  loadRefusal,
  parseFindingsRefusal,
  undeclaredListenerPortsIn,
  isKindDocument,
  listRequests,
  namedShapeReading,
  describeModuleSource,
  libraryMigrationDiagnostics,
  effectiveContractField,
  contractDeclarer,
  type ReplacingDeclaration,
  declaredCelViewAt,
  declaredViewPaths,
  compilePreparedDocument,
  moduleCallNamesByModule,
  moduleCallNamesOf,
  JudgementRuleCost,
  readPreparedDocument,
  renderPointer,
  resolvedReference,
} from "@telorun/analyzer";
import {
  createArchiveReader,
  ensureStagedEntry,
  type ArchiveReader,
  type EnsuredEntryState,
} from "./bundle/source-staging.js";
import {
  bindContract,
  recordBoundInput,
  recordBoundOutput,
  type BoundContract,
  type ContractValidatorFactory,
  resolveBoundContract,
} from "./invocation-contract-binding.js";
import {
  readProjectionRef,
  reservedModuleNameMessage,
  readScopeAnnotation,
  scopeOpenedByProblems,
  scopeSlotProblems,
  keyedTranslationsOf,
  textKeysDeclarer,
  textKeysOf,
  textKeysProblems,
  conflictShape,
  evalModeBranchConflictMessage,
  evalModeBranchConflicts,
  textSlotAccessorProblems,
  textValuesProblems,
  type NamedContractShape,
  type ProjectionScope,
  judgeWithoutShapes,
  type ReachSite,
  isDeclarationReadSite,
  isResolvedReference,
  registeredCoReferrerCalls,
  type CoReferrerCall,
  stepValueSlots,
  decodePlainLiterals,
} from "@telorun/analyzer";
import { spanRecordOf } from "./span-export.js";
import {
  metricViewProblems,
  moduleIdentityOfDocument,
  printKind,
  canonicalKindName,
  contractOfItsOwn,
  quoteKind,
  selfContainedSchema,
  type NativeEntry,
} from "@telorun/analyzer";
import { bindEntryPoint, refuseMissingEntryPoint } from "./instance-entry-point.js";
import { fileURLToPath } from "node:url";
import { KernelMeter } from "./metrics/kernel-meter.js";
import { MetricExport, metricSinkSettings } from "./metrics/metric-export.js";
import { observeProcess } from "./metrics/process-instruments.js";
import { CoReferrerIndex } from "./co-referrer-index.js";
import { refuseOutlivingCoReferrers, refuseScopedCoReferrers } from "./scoped-co-referrers.js";
import { lingeringLibraries, releaseSharedLibraries, sharedLibraries, type SharedLibrary } from "./controllers/module/shared-libraries.js";
import {
  isInvokeError,
  ControllerContext,
  ControllerPolicy,
  createCancellationSource,
  HOST_CLOCK,
  Kernel as IKernel,
  navigateConcretePath,
  nowUnixNano,
  unixNanoFromMillis,
  ResourceContext,
  ResourceDefinition,
  ResourceInstance,
  ResourceManifest,
  stampRefIdentity,
  RuntimeError,
  type RuntimeErrorCode,
  RuntimeEvent,
  type BootTarget,
  type CancellationSource,
  type VirtualClock,
  type EvaluationContext as IEvaluationContext,
  type InvokeContext,
  type InvokeOptions,
  type ModuleContext as IModuleContext,
  type LoadOptions,
  type TraceSinkInstance,
  type Meter,
  type MetricSinkInstance,
  type BrowserEntryFiles,
  type ApplicationTranslations,
} from "@telorun/sdk";
import type {
  ClaimedDatagramListener,
  ClaimedListener,
  HandedConnection,
  HandedDatagram,
  ListenerSupplier,
  Logger,
  PrepareDeclarationOptions,
  PreparedDeclaration,
  PreparedDeclarationDiagnostic,
  PreparedDeclarationResult,
  DeclarationKind,
  ReferenceContract,
  ResolvedPort as SdkResolvedPort,
  RuntimeDiagnostic,
  TextRecord,
  TimeZoneCandidate,
  TraceCarrier,
  RuntimeIsolation,
  RuntimeFailure,
} from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { buildCelEnvironment, type CelProgramSite } from "@telorun/templating";
import {
  callerRecord,
  type CallerRecord,
  documentDiagnostic,
  judgedDiagnostic,
  mappedReferences,
  mappedDeclarations,
  keysOfExpression,
  mappedTargets,
  plainJsonProblem,
  PreparedDeclarations,
  readReferenceMapping,
  readStandIns,
  storedText,
  valueAt,
} from "./prepared-declarations.js";
import { ERR_EVALUATION_FAILED, ERR_EVALUATION_LIMIT_EXCEEDED, evaluationBudget, EvaluationMeter } from "./evaluation-meter.js";
import { applicationTimeZone, DEFAULT_TIME_ZONE, resolveTimeZone } from "./time-zone-resolution.js";
import { TELO_RUNTIME_VERSION } from "./telo-runtime-version.js";
import type { ControllerRegistry } from "./controller-registry.js";
import type { RegisteredDefinitions } from "./controllers/resource-definition/registered-definitions.js";
import { registeredKindOf } from "./controllers/resource-definition/resource-definition-controller.js";
import { LoadedStates, type LoadedState } from "./loaded-state.js";
import { EarlyControllerLoads } from "./early-controller-loads.js";
import { BUILTIN_CONTROLLER_ENTRIES, loadBuiltinControllers } from "./builtin-controllers.js";
import type { SlotHolder } from "./dispatch-handle.js";
import { EventBus } from "./events.js";
import { enableBigIntJson } from "./bigint-json.js";
import { normalizeModuleInputs } from "./declared-module-inputs.js";
import { createLockedEnv, hostEnv, lockControllerEnv } from "./host-env.js";
import { setEnvironmentNeeds } from "./controllers/module/environment-needs.js";
import { needFulfilment, needFulfilmentController, type RedactionHost } from "./need-fulfilment.js";
import { publicUrlsByPort, resolveAddresses, type ResolvedAddress } from "./public-urls.js";
import {
  environmentDirectories,
  refuseUnusableDirectories,
  scanStateDirectory,
  createApplicationDirectories,
  stateDirectoryAnswers,
} from "./durable-directories.js";
import { KERNEL_HOST_VALUES } from "./host-values.js";
import { installLocalhostResolution } from "./localhost-resolution.js";
import { clockOf, kernelClock, KernelTimers, type KernelClock } from "./kernel-clock.js";
import { ReadinessListener } from "./readiness-listener.js";
import { processSourceMirror } from "./bundle/source-mirror.js";
import { processOciMirrors } from "./transports/oci/oci-mirrors.js";
import { attachListeners, heldHostSockets, type HostListeners } from "./host-listeners.js";
import { HeldListenerTable, type HeldSocket, type InheritedListeners, type KernelListeners } from "./held-listeners.js";
import type { ChildCommand } from "./child-process-run.js";
import { ChildApplications, withChildNames, type AppliedChildren, type ChildHolder } from "./child-applications.js";
import { runtimeFailureOf, writtenLocation, type ChildRun, type ChildRuntime } from "./child-runtime.js";
import type { ReconcileGate } from "./reconciled-child.js";
import { readApplicationFiles, type ApplicationFiles } from "./child-application-files.js";
import { declaringModule, placedDiagnostics } from "./refusal-location.js";
import { InProcessRuntime } from "./in-process-runtime.js";
import { ProcessRuntime } from "./process-runtime.js";
import type { ManifestChecker } from "./runtime-checkers.js";
import { ASSIGNED_PORT_ADDRESS, assignPortSocket, reserveFreePortNumber, type AssignedPortCarry, type ReservedPortNumber } from "./assigned-ports.js";
import { isPortInUse } from "./port-probe.js";
import { undeclaredListenerRefusal } from "./undeclared-listeners.js";

/** Why a dispatch through a handle of an instance a reconcile unwound is cancelled. */
const WITHDRAWN = "its resource was unwound while the runtime reconciled";

/** One resolved inbound port of the root Application, as a runner is told it. */
export type ResolvedPort = SdkResolvedPort & { name: string };
import { acceptsBy, buildMembersValues, redactedTextsWithin } from "./members-values.js";
import { KernelTracer } from "./tracing.js";
import { KernelLogging, type LoggingManifestBlock } from "./logging/kernel-logging.js";
import type { ScopeConfig } from "./logging/scope-config.js";
import type { LibraryAnalysisHost } from "./internal-context.js";
import { UnitsOfWork } from "./unit-of-work.js";
import { callIdentityOf } from "./logging/call-identity.js";
import { explicitRecordTraceIdentity } from "./logging/span-record-identity.js";
import {
  graphFileSources,
  resourceName,
  type ReconcileOutcome,
} from "./reconcile.js";
import { ambientInvokeContext, EvaluationContext, failedExpressionOf } from "./evaluation-context.js";
import { KindNotExportedError, ModuleContext } from "./module-context.js";
import { bindModuleFunctions, type FunctionResolutionHost } from "./module-functions.js";
import { refuseInvalidCallableInstance } from "./controllers/resource-definition/callable-guard.js";
import {
  refuseInPlaceCycleDefinition,
  refuseInPlaceCycleInstance,
} from "./controllers/resource-definition/in-place-cycle-guard.js";
import { refuseUndeclarableExtends } from "./controllers/resource-definition/kind-document-guard.js";
import { decodeResourceLiterals, type LiteralDecodingHost } from "./resource-literal-decoding.js";
import { bindFunction, functionContextOf } from "./function-binding.js";
import { refuseNonShapeReferences } from "./refuse-non-shape-references.js";
import { registerModuleInputShapes } from "./module-input-shapes.js";
import { ResourceContextImpl } from "./resource-context.js";
import { WatchGenerations } from "./watch-generation.js";
import { mintResourceHandle } from "./resource-handle.js";
import { bindEffectOwner, EffectScope, type RecoveryFailure } from "./effect-scope.js";
import {
  authoredDeclarationOf,
  declarationScopeOf,
  recordDeclarationScope,
} from "./declaration-scope.js";
import {
  declarationOfInstance,
  instanceDeclaration,
  outermostDeclarationOf,
  recordInstanceDeclaration,
  recordOutermostDeclaration,
} from "./instance-declaration.js";
import { repointHandles, withdrawHandles } from "./dispatch-handle.js";
import { askingBuild, BesideBuild } from "./beside-build.js";
import { lastTargetOf } from "./live-instance.js";
import { placesReplaced, samePlan, type PlaceEdge, type ReplacementPlan } from "./replacement-parts.js";
import { byPlace, holderOf, placeOfStart, starterStands, type Holder } from "./holder.js";
import { OutgoingGeneration } from "./outgoing-generation.js";
import { mayBeReplaced } from "./in-flight.js";
import { Retirements } from "./retirements.js";
import { declaredByModule, instancesOf, instancesUnder } from "./standing-instances.js";
import { kindNode, placeKey, StandingModules } from "./standing-modules.js";
import { declarationsOf, LibraryLoads, signaturesOf, type ModuleDeclarations } from "./library-loads.js";
import { importedSource, loadChanges, type LoadChanges, type ReadLoad } from "./load-changes.js";
import { ReplacementSearch, type SearchedLoad, type SearchHost, type Started } from "./reconcile-search.js";
import { kindsWritten } from "./kind-reach.js";
import { controllerResolver, type ControlledKind, type ControllerSources } from "./controllers/resource-definition/controller-resolution.js";
import { buildLibraryExports, libraryInstanceOf } from "./controllers/module/library-instance.js";
import type { LibraryHost } from "./controllers/module/library-scope.js";
import { recordPayloadView, recordSensitivePaths, REDACTED } from "./instance-sensitive-paths.js";
import { recordSpanAttributes } from "./instance-span-attributes.js";
import {
  assertSinkContract,
  readListedSinks,
  type AttachableSink,
  type ListedSink,
} from "./listed-sinks.js";
import type { LogSinkInstance } from "./logging/log-sink.js";
import { nodeHostVersions } from "./host-versions.js";
import { nodeCelHandlers } from "./cel-handlers.js";
import { CelEmittedModules } from "./cel-emitted-modules.js";
import { failureDiagnostics, markWrittenDeclaration, writtenPositionOf } from "./failure-location.js";
import { parseRef, seedInvokeSource } from "./invoke-dispatch.js";
import { stripCompiledValues } from "./schema-compiled-values.js";
import { injectAtSite, resolveReference } from "./dependency-injection.js";
import { holdForwarded, releaseForwarded } from "./forwarded-resources.js";
import { declarationOnlyNames, recordDeclarationReads } from "./declaration-reads.js";
import {
  BUILTIN_CATALOGS,
  readListedCatalogs,
  TranslationSet,
  type KeyedSource,
  type ListedCatalog,
} from "./application-translations.js";
import { canonicalKindOf, keyedSetOf, refuseKeyedTexts, refuseMisplacedTextKeys } from "./keyed-translations.js";
import {
  deliverDataSites,
  receivedConfigurationOf,
  recordReceivedConfiguration,
  type DataViewHost,
} from "./callable-data-views.js";
import { NeedObservations, trackNeedObservations } from "./need-observation.js";
import { observingPointers } from "./need-resolution.js";
import { resolveIncludeSentinels } from "./resolve-include-sentinels.js";
import { resolveNeedParameterPaths } from "./need-parameter-paths.js";
import { refuseMismatchedHostPaths, refuseRelativeHostPaths } from "./host-paths.js";
import { refuseMalformedFormats } from "./telo-format-results.js";
import { refuseComputedRefSlots } from "./refuse-computed-ref-slots.js";
import { stepBodyCompilePlaces, stepBodyPatterns } from "./step-body-compile-places.js";
import { resolveTypeFieldSchema } from "./type-field-schema.js";
import {
  controllerBrowserEntryModule,
  directImportSources,
  resolveBrowserEntryFiles,
} from "./browser-entry-resolution.js";
import { resolveBuiltinBrowserEntryFiles } from "./builtin-browser-entries.js";
import { refuseNonChainAccessors, withAccessorBindings } from "./accessor-bindings.js";
import {
  deliverDelegated,
  forwardDelegated,
  judgeDelegatedFields,
  refuseMisplacedPaths,
  type DelegatedHost,
} from "./delegated-bindings.js";
import { refuseMistypedResults } from "./compiled-results.js";
import {
  prepareResourceTexts,
  recordControllerCopy,
  mappingProvenance,
  recordTextProvenance,
  settleResourceTexts,
  WrittenFields,
  type LateTexts,
  syncInjectedReferences,
  textProvenanceOf,
} from "./text-records.js";
import {
  bindDispatchMapping,
  expandMapping,
  inheritedMapper,
  mappingOwner,
  withValueAt,
  type InheritedLayer,
  type SelfForward,
} from "./inherited-mapping.js";
import { createMappedDeclarations, undoMappedDeclarations } from "./mapped-declarations.js";
import { recordMappedBodies, type MappedConsumer } from "./template-body-contexts.js";
import { attemptSlotsOf, clearingReader, type AttemptedCall, type ConfigurationLevel } from "./attempt-dispatch.js";
import {
  declaringContextOf,
  definitionScopeOf,
  recordKindScope,
} from "./controllers/resource-definition/declaring-context.js";
import { forwardedValue, type WrittenScope } from "./reference-crossing.js";
import { declarationIdOf, rootDeclarationId, runningIdOf } from "./running-declaration.js";
import { NO_READS, RuntimeReads } from "./runtime-reads.js";
import { earlyBoundEdges, type EarlyBoundEdges, type HeldLoad } from "./early-bound-edges.js";
import { withListenerQuery } from "./resource-timing.js";
import {
  computeAnalysisSignature,
  hasAnalysisStamp,
  writeAnalysisStamp,
} from "./manifest-sources/analysis-stamp.js";
import { createParsedYamlCache } from "./manifest-sources/parsed-yaml-cache.js";
import {
  legacyManifestsDirFallback,
  isRemoteEntry,
  resolveCacheRoot,
  resolveEntryDir,
  writeManifestCache,
} from "./manifest-sources/local-manifest-cache-source.js";
import { ownerManifestOf, type OwnerManifest } from "./bundle/module-manifest.js";
import {
  resolveModuleFileUri,
  resolveNativeEntry,
  describeNativeLoadFailure,
  type HandedOutNativeFile,
  type NativeFileModule,
  type ResolvedNativeEntry,
} from "./module-file-resolution.js";
import * as path from "path";
import { type RemoteModuleFiles, remoteManifestUrl, remoteModuleScratchDirectory } from "./remote-module-files.js";
import { contentDigest } from "./manifest-sources/origin-digests.js";
import {
  moduleArtifactFor,
  moduleDirectoriesOf,
  type ModuleArtifact,
} from "./bundle/module-artifact.js";
import {
  NO_SIBLING_LIBRARIES,
  buildSiblingLibraries,
  type SiblingLibraryMap,
} from "./controller-loaders/sibling-libraries.js";
import type { BundlePreparations } from "./controller-loaders/bundle-preparations.js";
import { defaultTransportRegistry } from "./transports/transport-registry.js";
import {
  childInputRefusal,
  collectDeclaredEnvKeys,
  type ApplicationInputs,
  inputSupplier,
  precompileApplicationEnvSchemas,
  precompileDefinitionSchemas,
  precompileTypeSchemas,
  resolveApplicationInputs,
  suppliedNeedEntries,
} from "./application-env.js";
import type { ApplicationInputResolver } from "./unresolved-inputs.js";
import {
  applicationChoices,
  decideRunningConfiguration,
  expandForConfiguration,
  withDimensionInputs,
  withDimensions,
  type DimensionInputNames,
  type DimensionInputs,
  type RunningConfiguration,
} from "./running-configuration.js";
import { normalizeRuntime, policyFingerprint } from "./runtime-registry.js";
import { describeValue, SchemaValidationError, SchemaValidator } from "./schema-validator.js";
import { declaredDisplayMessageOf, errorDataRefusal, errorDataValidatorOver } from "./declared-display-messages.js";
import { loadRefusalError, staticDiagnosticToRuntime } from "./static-analysis-diagnostics.js";
import { libraryMigrationRecordOf, withLibraryMigrations } from "./library-migration-replay.js";
import { importLoadFailure } from "./import-load-failure.js";
import { refuseReservedKindPrefix } from "./reserved-kind-prefix.js";

/** Walks up the EvaluationContext parent chain to the nearest enclosing
 *  ModuleContext and returns its controller policy (or undefined). Used to
 *  pick the right cache entry when a kind has been loaded under multiple
 *  runtime selections. */
function findEnclosingModule(ctx: IEvaluationContext): ModuleContext | undefined {
  let cur: IEvaluationContext | undefined = ctx;
  while (cur) {
    if (cur instanceof ModuleContext) return cur;
    cur = cur.parent;
  }
  return undefined;
}

function findEnclosingPolicy(ctx: IEvaluationContext): ControllerPolicy | undefined {
  return findEnclosingModule(ctx)?.getControllerPolicy();
}

/** The inverses of the load's assigned sockets that refused, as one error. */
function assignedPortsRecoveryError(refused: readonly RecoveryFailure[]): RuntimeError {
  const text = (error: unknown) => (error instanceof Error ? error.message : String(error));
  return new RuntimeError(
    "ERR_EFFECT_RECOVERY_FAILED",
    `closing ${refused.length} assigned port socket(s) failed: ` +
      refused.map((failure) => `'${failure.reason}' (${text(failure.error)})`).join(", "),
  );
}

/** How long a stopping kernel waits for the reload it interrupts: less than a
 *  parent application gives a child to stop. */
export const RECONCILE_SETTLE_TIMEOUT_MS = 15_000;

/** What `declared` holds of `names`. */
function declaredOf(names: ReadonlySet<string>, declared: ModuleDeclarations): ResourceManifest[] {
  return [...names].flatMap((name) => declared.kinds.get(name) ?? declared.resources.get(name) ?? []);
}

function throwInvalidState(operation: string, reason: string): never {
  throw new RuntimeError(
    "ERR_KERNEL_STATE_INVALID",
    `Cannot ${operation}(): ${reason}`,
  );
}


export interface KernelOptions {
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  env?: Record<string, string | undefined>;
  /** The root Application's own command line — every token after the manifest
   *  path — read against the `arg:` bindings it declares. */
  argv?: string[];
  /** Manifest sources the kernel uses to resolve URLs passed to `load()`.
   *  Required: pass an explicit list (`[]` is allowed but means every URL
   *  fails to dispatch). Order matters — later entries take priority over
   *  earlier ones (sources are unshifted onto the dispatch chain). */
  sources: ManifestSource[];
  /** Values for the root Application's declared `variables` / `secrets` /
   *  `ports` / `needs`, supplied by whoever started this kernel instead of read
   *  from `env`. Set when one application runs another as a resource; see
   *  {@link ApplicationInputs}. */
  inputs?: ApplicationInputs;
  /** The host's open-url hook: handed the text of every URL a `Telo.OpenUrl`
   *  call requests, after the kernel has logged it. Fire-and-forget — the kernel
   *  never awaits it, and a throw or rejection is logged as a warning. A
   *  constructor option, not a `load()` one, so a host rebuilding its kernel
   *  (`--watch`) keeps its own once-per-session memory behind the one function. */
  openUrl?: (url: string) => void | Promise<void>;
  /** An opaque string naming this kernel as one generation of a `--watch`
   *  session cycle (`ctx.watchGeneration`); absent in every other run. A child
   *  this kernel starts through `ctx.runtime` inherits it, and a reconcile that
   *  rebuilt something moves the kernel to the next one. */
  watchGeneration?: string;
  /** Sockets the host owns and supplies per `tcp` port number: a server
   *  configured with a held number serves the host's socket and binds nothing.
   *  A child application this kernel starts claims through the same set. */
  listeners?: HostListeners;
  /** The sockets the kernels starting this one assigned for ports supplied `0`,
   *  nearest first: a server claims from them after this kernel's own. Handed to
   *  a child application by the kernel starting it. */
  inheritedListeners?: readonly InheritedListeners[];
  /** Assigned sockets a host keeps between the kernels it starts one after the
   *  other (`--watch`): this kernel takes the socket of a port it finds there
   *  instead of binding a new one, and hands its own over at teardown instead of
   *  closing them, so a port supplied `0` keeps its number. The host closes the
   *  carry when its session ends. */
  carriedPorts?: AssignedPortCarry;
  /** Secrets the host holds itself (a desktop host's control token and admission
   *  secret), redacted from every log record of the application as its own
   *  `secrets:` are. They never enter the manifest's scope. */
  redactedValues?: readonly string[];
  /** When the process started, in epoch milliseconds — where the `startup <name>`
   *  span begins. Without it the span begins at this kernel's creation. */
  processStartedAt?: number;
  /** The clock of the kernel starting this one, as its offset in milliseconds from the
   *  host's real time, which this kernel then reads: a child application reads its
   *  parent's clock, unless the environment it is handed names `TELO_HOST_CLOCK_START`. */
  clockOffsetMs?: number;
  /** Where the kernel reads the time — `clock.now`, `ctx.now()`, metric points — and arms
   *  and measures every timer and duration it owns: step timeouts and retry backoff, a
   *  minted cancellation source's deadline, metric export and log flush intervals, the
   *  runtime seam's bounds. The host's real time without it; a host steering an
   *  application's time passes its own, such as a `ManualClock`. Log records and spans
   *  keep the host's real time. It is a {@link VirtualClock} because a child process
   *  reads it through a mirror its parent updates on every announced move, which is
   *  exact only for a clock that stands still between them. */
  clock?: VirtualClock;
  /** The command line that restarts the host's own program, which a child
   *  application (`ctx.runtime.run`) and a static check (`ctx.runtime.check`)
   *  asked with `isolation: process` run in: the kernel spawns `command ...args`
   *  with `TELO_CHILD_LINK_ADDRESS` in its environment, and the host hands the
   *  process to `runChildProcess`. Without it, `isolation: process` is refused
   *  with `ERR_CONTROLLER_HOST_INCOMPATIBLE`; `isolation: none` never needs it. A
   *  child kernel is given its parent's, so its own children run too. */
  childCommand?: ChildCommand;
  /** Set on a kernel started over a runtime link, or in another kernel's process
   *  by its runtime seam: its parent, which answers its `isolation: process`
   *  checks, so only the root kernel keeps checker processes. */
  parentChecker?: ManifestChecker;
  /** The span of whoever started this application, as a W3C carrier: the
   *  application's boot run continues it rather than rooting a new trace. */
  traceParent?: TraceCarrier;
}

/** What `Kernel.load` is told beyond the manifest's URL. */
export interface KernelLoadOptions {
  analyzeOnly?: boolean;
  cacheDir?: string | null;
  writeCache?: boolean;
  /** The identity a PACKAGED application's analysis verdict is filed and
   *  signed under — a digest of its payload — in place of the entry URL and
   *  the absolute source paths of the files it covers, neither of which
   *  survives the payload being unpacked somewhere other than where it was
   *  built. See `computeAnalysisSignature`. */
  analysisKey?: string;
  /** Asked for the root Application's inputs no channel supplies — the
   *  fifth source (`kernel/specs/application-arguments.md` §4.1). Without
   *  one, a missing value is refused as it always was. */
  inputResolver?: ApplicationInputResolver;
}

/**
 * Kernel: Central orchestrator managing lifecycle and message bus
 * Handles resource loading, initialization, and execution through controllers
 */
export class Kernel implements IKernel {
  private readonly loader: Loader;
  private readonly analyzer = new StaticAnalyzer({ celHandlers: nodeCelHandlers });
  private readonly loads = new LoadedStates(() => this.rootContext);
  /** What the load whoever asks works for made of the application's files. */
  private get loaded(): LoadedState {
    return this.loads.current;
  }
  private get registry(): AnalysisRegistry {
    return this.loaded.registry;
  }
  private get kindNames(): KindSpelling {
    return this.loaded.kindNames;
  }
  private get controllers(): ControllerRegistry {
    return this.loaded.controllers;
  }
  private get sharedSchemaValidator(): SchemaValidator {
    return this.loaded.validator;
  }
  /** What a module's files not on disk are read from (`ModuleFileLookup`). */
  get remoteModuleFiles(): RemoteModuleFiles {
    return this.loaded.remoteModuleFiles;
  }
  get bundlePreparations(): BundlePreparations {
    return this.loaded.bundlePreparations;
  }
  get registeredDefinitions(): RegisteredDefinitions {
    return this.loaded.definitions;
  }
  /** The controllers this load's declared resources need, loaded ahead of the init loop. */
  private readonly earlyControllerLoads = new EarlyControllerLoads(() => this.controllers, () => this.logging.kernelLogger());
  private eventBus: EventBus = new EventBus();
  private readonly tracer = new KernelTracer();
  /** The metrics signal (`kernel/specs/metrics.md`): on while `metrics.sinks` lists a sink. */
  private readonly meter = new KernelMeter(() => this.clock);
  /** The export each attached metric sink is collected by, until it detaches. */
  private readonly metricExports = new Map<AttachableSink, MetricExport>();
  /** Where the `startup <name>` span begins; only a time is kept until a trace
   *  sink is attached. */
  private readonly startedAt: bigint;

  private holdCount = 0;
  private idleResolvers: Array<() => void> = [];
  /** Keeps the process up while `waitForIdle()` waits on a hold. */
  private idleKeepAlive: ReturnType<typeof setInterval> | undefined;
  private idleForced = false;
  private _exitCode = 0;
  private rootContext!: ModuleContext;
  /** The co-referrers every `callsCoReferrers` slot reaches, built once the
   *  application has initialized and again after each reconcile; absent while
   *  either is under way. */
  private coReferrers: CoReferrerIndex | undefined;
  /** Why the co-referrer index is absent while a reconcile has withdrawn it —
   *  undefined before the application first initialized. */
  private coReferrersWithdrawn: string | undefined;
  private _entryUrl?: string;
  /** What the entry is read by: a remote entry's ref as requested, since a copy the manifest
   *  cache serves reads as a local file; any other entry's canonical URL. */
  private _entryRef?: string;
  /** Root Application `ports:` resolved in `load()` — integer + declared protocol,
   *  transport and exposure per name. Surfaced via {@link getResolvedPorts} so a host can advertise where
   *  the running app is reachable. */
  private _resolvedPorts: ResolvedPort[] = [];
  private _declaredPortNames: string[] = [];
  /** The root's address needs, resolved at load. */
  private _addresses: ResolvedAddress[] = [];
  // Host env-var names the root Application binds via `variables`/`secrets`/
  // `ports`; the denied set for the `process.env` guardrail installed at boot.
  private _declaredEnvKeys: string[] = [];
  /** The environment names of every need reaching the root — hidden, like a
   *  declared binding, from `process.env`, and from `ctx.env` too: a need is
   *  delivered to the module that declared it and is read nowhere else. */
  private _needEnvKeys = new Set<string>();
  /** The `.telo` cache root for this load, resolved once in `load()` and
   *  threaded to the validator, analysis stamp, and npm install root. */
  private _cacheRoot?: string | null;
  private celModules?: CelEmittedModules;
  /** Each native file a controller was handed, by path, with the entry it was chosen by. */
  private readonly nativeFilesHandedOut = new Map<string, { module: string; name: string; entry: NativeEntry }>();
  /** The paths of those files each resource was handed, by the context that owns it and its name. */
  private readonly nativeFilesOfResource = new WeakMap<object, Map<string, Set<string>>>();
  /** The one archive reader of every on-demand staging this kernel runs, so the
   *  files a module stages from one archive fetch it once; it drops an archive
   *  idle for a minute. */
  readonly archiveReader: ArchiveReader = createArchiveReader({ idleReleaseMs: 60_000 });

  /** Values a parent supplied for this application's declared inputs, replacing
   *  the env read for each name it covers. Undefined for a kernel started by a
   *  host rather than by another application. */
  private readonly _inputs?: ApplicationInputs;
  private readonly hostRedactedValues: readonly string[];
  private _applicationHelp?: string;

  /** Set while a reconciliation is in flight, settling with it. Two overlapping
   *  calls would interleave unwind, deregister and re-initialize on one context,
   *  and a watch loop with fast saves is exactly the caller that would do it. */
  private reconciling: Promise<void> | undefined;
  /** Where the reconcile in flight waits for the kernel that started this one. */
  private reconcileGate: ReconcileGate | undefined;
  /** Whether a reconcile may replace what is created here: in a watch run, and
   *  from its first reconcile on in any other. */
  private replaces = false;
  /** What a reconcile took out of service and has not unwound yet. */
  private readonly retirements = new Retirements();

  /** The directories and cache policy `load()` produced with, replayed by
   *  {@link reconcile} so a second production cannot differ from the first. */
  private _produceOptions?: {
    manifestsDir: string | undefined;
    analysisDir: string | undefined;
    writeCache: boolean;
    analyzeOnly: boolean;
    analysisKey?: string;
  };
  /** The configuration the process started in: its dimensions' values and the
   *  documents' expansion decided by them. A reconciliation reuses it — a
   *  dimension comes from the process's inputs, so changing one is a restart. */
  private _runningConfiguration?: RunningConfiguration;
  // Lifecycle state — guards boot/runTargets/teardown/invoke transitions.
  // teardown() is the only idempotent method; everything else throws on misuse.
  private _bootCalled = false;
  private _isBooted = false;
  private _targetsRan = false;
  private _isTornDown = false;
  // Cancellation scope for the boot `targets` run. Created lazily so an early
  // SIGINT (before runTargets) still has a source to cancel, which the run then
  // observes via the pre-dispatch gate.
  private _bootCancellation?: CancellationSource;
  // Root application name — labels the boot `targets` trace span so the app
  // appears as the trace root with its targets nested beneath.
  private _appName?: string;

  /** The root Application's name, once its manifests are installed. */
  get applicationName(): string | undefined {
    return this._appName;
  }

  /** This kernel instance's identity, read by controllers as
   *  `ctx.kernelInstanceId`: minted at construction, kept across `reconcile()`,
   *  never reused. A child manifest runs as a kernel of its own, so it has
   *  another. */
  readonly kernelInstanceId: string = randomUUID();
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  readonly env: Record<string, string | undefined>;
  /** What a controller reads as `ctx.env`: the host environment with every need's
   *  environment name hidden. Set once the needs are read at load. */
  private controllerEnv: Record<string, string | undefined>;
  /** The root Application's own command line, read against the `arg:` bindings
   *  it declares (`kernel/specs/application-arguments.md`). */
  readonly argv: string[];
  /** See {@link KernelOptions.openUrl}. */
  readonly openUrl?: (url: string) => void | Promise<void>;
  /** The watch generation this kernel serves now (see {@link KernelOptions.watchGeneration}). */
  get watchGeneration(): string | undefined {
    return this.watchGenerations.current;
  }
  /** The generation and its listeners; `ctx.onWatchGenerationChanged` subscribes here. */
  readonly watchGenerations: WatchGenerations;
  /**
   * Moves a kernel built under a watch generation to the one its host supplied
   * with a reconcile, once that rebuilt something, and tells every listener, then
   * every child application still running.
   * Does nothing for a kernel built outside a watch run, for no candidate, or for
   * the current value.
   */
  adoptWatchGeneration(generation: string | undefined): void {
    if (this.watchGenerations.move(generation)) this.childApplications.moveWatchGeneration(this.watchGeneration!);
  }
  /** The sources this kernel was constructed with, kept so `ctx.runtime` can
   *  give a child manifest — or a static check of one — the same resolution
   *  chain this kernel runs on. The transports come from the registry and are
   *  rebuilt per loader; these are the host's own additions. */
  readonly injectedSources: readonly ManifestSource[];
  /** Structured logging for this kernel — the pipeline, its sinks, and the
   *  scoped loggers handed to controllers as `ctx.log`. Live from construction
   *  so loader and parse diagnostics have somewhere to go (§12.3); a nested
   *  kernel inherits the parent's sink configuration through the injected
   *  streams, so a test harness can capture child output (§13.1). */
  readonly logging: KernelLogging;
  /** The units of work inbound transports have open. */
  readonly units: UnitsOfWork;
  /** The host's sockets, handed on to a child application this kernel starts. */
  readonly hostListeners?: HostListeners;
  /** The offset a starting kernel handed this one; read only when the environment
   *  names no clock start. */
  private readonly inheritedClockOffsetMs: number | undefined;
  /** The application tree's clock, fixed by the first `load()` and kept across a reconcile. */
  private _clock: KernelClock | undefined;
  private readonly listenerClaims?: KernelListeners;
  /** The sockets this kernel assigned for ports supplied `0`; a connection no
   *  server can take is closed, since the kernel names no protocol. */
  private readonly assignedListeners = new HeldListenerTable("kernel", (port, { socket }) => socket.destroy());
  private readonly assignedClaims: KernelListeners;
  /** The ancestors' assigned sockets, nearest first. */
  private readonly inheritedListeners: readonly InheritedListeners[];
  private readonly inheritedClaims: KernelListeners[];
  /** The number each port supplied `0` was assigned, by port name. */
  private readonly assignedPorts = new Map<string, number>();
  /** Numbers given to `0` ports no listen endpoint reads; no socket is held for them. */
  private readonly freePorts = new Map<string, number>();
  /** Probe sockets of the free numbers handed out, open until every `0` port of the load has its number. */
  private freeProbes: ReservedPortNumber[] = [];
  private readonly carriedPorts: AssignedPortCarry | undefined;
  /** What the load did that outlives it — each assigned socket — undone at
   *  teardown, or at once when the load fails. */
  private readonly loadEffects = new EffectScope("kernel load");
  /** The `GET /readyz` listener a host asked for, opened by the first `load()`. */
  private readinessListener: ReadinessListener | undefined;

  constructor(options: KernelOptions) {
    // Before the load fetches anything: a `*.localhost` name is loopback for every connection in the process.
    installLocalhostResolution();
    this.startedAt =
      options.processStartedAt === undefined
        ? nowUnixNano()
        : unixNanoFromMillis(options.processStartedAt);
    this.stdin = options.stdin ?? process.stdin;
    this.stdout = options.stdout ?? process.stdout;
    this.stderr = options.stderr ?? process.stderr;
    this.env = options.env ?? hostEnv();
    this.controllerEnv = this.env;
    this.givenClock = options.clock;
    this.clockSource = new KernelTimers(options.clock ?? HOST_CLOCK);
    this.logging = new KernelLogging({
      clock: this.clockSource,
      env: this.env,
      stdout: this.stdout,
      stderr: this.stderr,
    });
    this.units = new UnitsOfWork(this.logging);
    // The validator is constructed outside the kernel's stdio scope, so it is
    // handed the kernel logger explicitly rather than writing to process.stderr.
    this.sharedSchemaValidator.setLogger(this.logging.kernelLogger());
    // A trace sink that throws from `write` is reported, never propagated into
    // the dispatch whose span it was handed.
    this.tracer.onSinkError = (sinkId, error) =>
      this.logging
        .kernelLogger()
        .error(`trace sink "${sinkId}" failed to accept a span`, { "telo.sink.id": sinkId }, { error });
    // A failure's `stack` names files relative to the entry module's directory.
    this.logging.setEntryDirectoryProvider(() =>
      this._entryUrl === undefined ? undefined : (resolveEntryDir(this._entryUrl) ?? undefined),
    );
    this.meter.log = this.logging.kernelLogger();
    // An exemplar names the dispatch span a measurement was made in.
    this.meter.spanProvider = () => callIdentityOf(ambientInvokeContext())?.span;
    this.meter.setResource({ "service.instance.id": this.kernelInstanceId });
    this.logging.pipeline.onDrop = (sinkId, cause, count) => this.meter.sinkDropped(sinkId, cause, count);
    observeProcess(this.meter);
    // §7.2, §7.6: a record belongs to the context its call names, else to the ambient
    // dispatch — a controller logging inside one passes nothing.
    this.logging.setCallIdentityProvider((context) => {
      const explicit = explicitRecordTraceIdentity();
      return explicit ? { span: explicit } : callIdentityOf(context ?? ambientInvokeContext());
    });
    this.argv = options.argv ?? [];
    this.openUrl = options.openUrl;
    this.watchGenerations = new WatchGenerations(options.watchGeneration);
    this.replaces = options.watchGeneration !== undefined;
    // Resolution sources come from the transport registry, so a scheme-owning
    // transport (OCI, later S3) joins the loader's dispatch chain by being
    // registered — no source-chain edits here.
    this.loader = new Loader(defaultTransportRegistry().sources(), {
      celHandlers: nodeCelHandlers,
    });
    this.childApplications = new ChildApplications({
      loader: this.loader,
      cacheRoot: () => this.getCacheRoot(),
      watched: () => this.replaces,
      placeOf: (holder) => {
        const modules = new StandingModules(this.rootContext);
        const place = modules.placeOf(holder);
        return place === undefined || !modules.isPlace(place) ? undefined : { place, depth: modules.at(place).context.needPath.length + 1 };
      },
    });
    this.injectedSources = [...options.sources];
    for (const source of options.sources) {
      this.loader.register(source);
    }
    this._inputs = options.inputs;
    this.hostRedactedValues = options.redactedValues ?? [];
    this.hostListeners = options.listeners;
    this.listenerClaims = options.listeners && attachListeners(options.listeners, this.kernelInstanceId);
    this.assignedClaims = this.assignedListeners.attach(this.kernelInstanceId);
    this.carriedPorts = options.carriedPorts;
    this.inheritedListeners = options.inheritedListeners ?? [];
    this.inheritedClaims = this.inheritedListeners.map((table) => table.attach(this.kernelInstanceId));
    this.inheritedClockOffsetMs = options.clockOffsetMs;
    this.childCommand = options.childCommand;
    this.traceParent = options.traceParent;
    this.processRuntime = options.childCommand && new ProcessRuntime(this, options.childCommand, options.parentChecker);
    this.childRuntimes = new Map<RuntimeIsolation, ChildRuntime>([
      ["none", new InProcessRuntime(this)],
      ...(this.processRuntime ? [["process", this.processRuntime] as const] : []),
    ]);
  }

  /** See {@link KernelOptions.childCommand}. */
  readonly childCommand?: ChildCommand;
  /** See {@link KernelOptions.clock}. */
  private readonly givenClock: VirtualClock | undefined;
  /** The given clock, else the host's real time, tracking the pending timers this kernel
   *  arms so its stop demotes them. */
  private readonly clockSource: KernelTimers;
  /** See {@link KernelOptions.traceParent}. */
  private readonly traceParent?: TraceCarrier;
  /** The runtime `ctx.runtime` serves each isolation through; `process` only
   *  with a {@link KernelOptions.childCommand}. */
  readonly childRuntimes: ReadonlyMap<RuntimeIsolation, ChildRuntime>;
  private readonly processRuntime: ProcessRuntime | undefined;
  /** The child applications this kernel started. */
  private readonly childApplications: ChildApplications;

  /** Keeps `child` until it finishes, so teardown can end it should its owner not
   *  have, and a watch cycle reaches it through `by`, the resource running it. */
  adoptChildRun(child: ChildRun, source: string, by?: ChildHolder): void {
    this.childApplications.adopt(child, source, by);
    // The tree may have moved while the child was being built.
    if (this.watchGeneration !== undefined) child.port.moveWatchGeneration(this.watchGeneration);
  }

  /** Where a child this kernel builds in its own process sends its
   *  `isolation: process` checks; none when this kernel cannot start a process. */
  get processChecker(): ManifestChecker | undefined {
    return this.processRuntime;
  }

  /** The clock every expansion, `ctx.now()` and every child application of this
   *  kernel reads. Before the first `load()` it is the one the starter handed over. */
  get clock(): KernelClock {
    return this._clock ?? kernelClock(this.inheritedClockOffsetMs ?? 0, this.givenClock, this.clockSource);
  }

  async registerController(
    moduleName: string,
    kindName: string,
    controllerInstance: any,
    fingerprint?: string,
  ): Promise<void> {
    this.controllers.registerController(
      `${moduleName}.${kindName}`,
      controllerInstance,
      fingerprint,
    );
    await controllerInstance.register?.(this.createControllerContext(`${moduleName}.${kindName}`));
  }

  /**
   * Register a deferred controller. The definition is already registered; the
   * controller module is imported (and `register()` fired, via the `load` thunk
   * calling back into `registerController`) by an early load when a declaration
   * of the load creates a resource of the kind, else on its first instantiation
   * — see `EarlyControllerLoads` / `ControllerRegistry.takeLazyController`.
   */
  registerLazyController(
    moduleName: string,
    kindName: string,
    fingerprint: string,
    load: () => Promise<void>,
  ): void {
    this.controllers.registerLazyController(`${moduleName}.${kindName}`, fingerprint, load);
    this.earlyControllerLoads.registered(`${moduleName}.${kindName}`, fingerprint);
  }

  /**
   * Load the controllers of the kinds `declarations` create in `context` ahead
   * of the init loop. Each kind resolves through `registry`, the declaring
   * scope's alias table, first; a spelling it does not resolve is taken as written.
   */
  loadControllersEarly(
    declarations: readonly ResourceManifest[],
    registry: AnalysisRegistry,
    context: IEvaluationContext,
  ): void {
    // A reload may yet be refused, and nothing of it is loaded before it is needed.
    if (this.loaded !== this.loads.running) return;
    const fingerprint = policyFingerprint(findEnclosingPolicy(context));
    const kinds = new Set<string>();
    for (const declaration of declarations) {
      const written = String(declaration.kind);
      kinds.add(registry.resolveKind(written) ?? written);
    }
    for (const kind of kinds) {
      if (!this.controllers.getControllerOrUndefined(kind, fingerprint)) this.earlyControllerLoads.want(kind, fingerprint);
    }
  }

  /**
   * Register a resource definition with the controller registry. A definition
   * placing `x-telo-scope` anywhere but on a named top-level property is refused
   * here — the kernel stands a scope up at one top-level field — so a
   * dependency's kind is refused too (`telo check`'s twin: `SCOPE_SLOT_MISPLACED`).
   * So is one typing an accessor field's value by a text fragment, which its
   * controller would receive as a binding (`TEXT_SLOT_ACCESSOR`), and one whose
   * `x-telo-browser-export` is malformed (`BROWSER_EXPORT_ANNOTATION_INVALID`),
   * one whose eval-site walk meets a union giving a property two eval
   * meanings (`EVAL_MODE_BRANCH_CONFLICT`), and one whose own schemas recurse
   * in place (`SCHEMA_IN_PLACE_CYCLE`), first, since nothing validates against
   * such a schema.
   *
   * The analysis registry records the definition with `canonicalExtends` — the
   * kind its `extends:` names, resolved in the declaring module's scope — which
   * is what its effective-kind answer folds through; the definition itself, as
   * the controller registry holds it, stays as written.
   *
   * The named shapes its schema reaches are read through `view`, the running
   * configuration of the module instance registering it: each instance of a
   * library registers its kinds, so a shape some configuration varies is judged
   * in every class an instance holds.
   */
  registerResourceDefinition(definition: ResourceDefinition, canonicalExtends?: string, view: AnalysisRegistry = this.registry): void {
    refuseInPlaceCycleDefinition(definition);
    const misplaced = scopeSlotProblems(definition);
    if (misplaced.length > 0) {
      throw new RuntimeError(
        "ERR_SCOPE_SLOT_MISPLACED",
        misplaced.map((problem) => `${definition.kind} ${problem.message}`).join("\n"),
      );
    }
    const openedBy = scopeOpenedByProblems(
      definition,
      kindRole(definition, this.scopedDefResolver()),
    );
    if (openedBy.length > 0) {
      throw new RuntimeError(
        "ERR_SCOPE_OPENED_BY_INVALID",
        openedBy.map((problem) => `${definition.kind} ${problem.message}`).join("\n"),
      );
    }
    const shapeOf = (ref: string) => this.shapeIn(view, ref);
    const [textUnderAccessor] = textSlotAccessorProblems(String(definition.metadata?.name), definition.schema, shapeOf);
    if (textUnderAccessor) {
      throw new RuntimeError("ERR_TEXT_SLOT_ACCESSOR", `${definition.kind} ${textUnderAccessor.message}`);
    }
    const [textValues] = textValuesProblems(String(definition.metadata?.name), definition.schema, shapeOf);
    if (textValues) {
      throw new RuntimeError("ERR_TEXT_VALUES_INVALID", `${definition.kind} ${textValues.message}`);
    }
    const [textKeys] = textKeysProblems(String(definition.metadata?.name), definition.schema, (kind) =>
      this.registry.resolveDefinitionIn(kind, definition.metadata?.module),
    );
    if (textKeys) {
      throw new RuntimeError("ERR_TEXT_KEYS_INVALID", `${definition.kind} ${textKeys.message}`);
    }
    const [branchConflict] = evalModeBranchConflicts(definition.schema, shapeOf);
    if (branchConflict) {
      const shape = conflictShape(branchConflict);
      const name = `${definition.kind} '${String(definition.metadata?.name)}'`;
      throw new RuntimeError(
        "ERR_EVAL_MODE_BRANCH_CONFLICT",
        evalModeBranchConflictMessage(
          branchConflict,
          shape ? `${name} reaches the named shape '${shape.name}' (${shape.id}), which` : name,
          (shape && shapeOf(shape.id)) || branchConflict.document,
        ),
      );
    }
    const [annotation] = this.evalAnnotationProblems(definition);
    if (annotation) {
      throw new RuntimeError(
        annotation.code === "SCHEMA_VIOLATION" ? "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED" : `ERR_${annotation.code}`,
        `${definition.kind} ${annotation.message}`,
      );
    }
    const [browserExport] = browserExportAnnotationProblems(String(definition.metadata?.name), definition.schema);
    if (browserExport) {
      throw new RuntimeError(
        "ERR_BROWSER_EXPORT_ANNOTATION_INVALID",
        `${definition.kind} ${browserExport.message}`,
      );
    }
    const [pathParams] = pathParamsAnnotationProblems(String(definition.metadata?.name), definition.schema, shapeOf);
    if (pathParams) {
      throw new RuntimeError("ERR_PATH_PARAMS_FOR_INVALID", `${definition.kind} ${pathParams.message}`);
    }
    refuseSchemaExpressionAnnotations(definition.kind, String(definition.metadata?.name), definition.schema, shapeOf, true);
    this.controllers.registerDefinition(definition);
    this.registry.registerDefinition(definition, canonicalExtends);
  }

  async loadModule(url: string, options?: LoadOptions): Promise<ResourceManifest[]> {
    return flattenLoadedModule(await this.loadAdoptedModule(url, options));
  }

  private async loadAdoptedModule(url: string, options?: LoadOptions): Promise<LoadedModule> {
    const lm = await this.loader.loadModule(url, options);
    await this.celModules?.adopt(lm);
    return lm;
  }

  async loadManifests(url: string): Promise<ResourceManifest[]> {
    const graph = await this.loader.loadGraph(url, { desugarImports: true, migrate: true });
    if (graph.errors.length > 0) throw importLoadFailure(graph);
    return flattenForAnalyzer(graph);
  }

  /** Returns the live analysis registry backed by this kernel's known definitions and aliases.
   *  Pass to StaticAnalyzer.analyze() for incremental validation of new manifests against
   *  already-registered types (e.g. front-end editor validating a manifest before submitting). */
  getAnalysisRegistry(): AnalysisRegistry {
    return this.registry;
  }

  /** The co-referrer index the running application answers
   *  `ctx.resolveCoReferrers` from. Asked before the application has
   *  initialized, the set is not known yet: a deferral, which an init loop
   *  retries. Asked while a reconcile has withdrawn it, the dispatch is
   *  cancelled, as one reaching a resource the reconcile unwound is. */
  coReferrerIndex(asking: string): CoReferrerIndex {
    if (this.coReferrers) return this.coReferrers;
    if (this.coReferrersWithdrawn) {
      throw new RuntimeError(
        "ERR_INVOKE_CANCELLED",
        `${asking} was cancelled: ${this.coReferrersWithdrawn}, so its co-referrers are not ` +
          `known until the reconcile has rebuilt them.`,
      );
    }
    throw new RuntimeError(
      "ERR_LOCAL_REF_PENDING",
      `${asking}: its co-referrers are known once the application has initialized, so they ` +
        `cannot be asked for yet. Dispatch it from a boot target or a request rather than from ` +
        `another resource's initialization.`,
    );
  }

  private indexCoReferrers(): void {
    this.coReferrersWithdrawn = undefined;
    // A `shared` library is the root's wherever first reached, a scoped
    // import's included, so it is in the application's tree.
    this.indexedSharedLibraries = this.sharedContexts();
    this.coReferrers = new CoReferrerIndex(
      this.rootContext,
      this.loaded.staticManifests,
      this.coReferrerDefinitions(),
      this.indexedSharedLibraries,
    );
  }

  /** The `shared` libraries the application's index holds. */
  private indexedSharedLibraries: readonly ModuleContext[] = [];

  /** Every `shared` library that stands, one an open scope run alone holds included. */
  private sharedContexts(): ModuleContext[] {
    return [...sharedLibraries(this.rootContext).values(), ...lingeringLibraries(this.rootContext)].map((entry) => entry.context);
  }

  /** Rebuild the application's index when a scope run has instantiated a
   *  `shared` library it does not hold yet, or ended one it was the last to
   *  hold — nothing before the first index. */
  reindexCoReferrers(): void {
    const standing = this.sharedContexts();
    const indexed = new Set(this.indexedSharedLibraries);
    if (this.coReferrers && (standing.length !== indexed.size || standing.some((context) => !indexed.has(context)))) {
      this.indexCoReferrers();
    }
  }

  /** The index each scoped `Telo.Import` builds for its library instance, by
   *  every declaration that instance's tree holds. */
  private readonly scopedCoReferrers = new WeakMap<ResourceManifest, CoReferrerIndex>();

  /**
   * Index the library instance a scoped `Telo.Import` reached, for one run of
   * its scope: the instance, then its imports depth-first. A co-referrer in it
   * whose target lives outside it — in an instance that outlives the run — is
   * refused (`ERR_CO_REFERRER_SCOPED`). The inverse withdraws the index, so a
   * request after the run unwound is cancelled.
   */
  indexScopedLibrary(
    library: ModuleContext,
    scope: { alias: string; holder: string; field: string },
  ): () => void {
    const resolve = this.coReferrerDefinitions();
    // A `shared` library beneath it is the root's, in the application's tree.
    const shared = new Set(this.sharedContexts());
    const index = new CoReferrerIndex(library, [], resolve, [], shared);
    refuseOutlivingCoReferrers(index, {
      ...scope,
      calls: this.registeredCoReferrerCalls(),
      resolve,
      kindOf: (d) => d.context.kindResolver?.(d.manifest.kind as string) ?? (d.manifest.kind as string),
      sitesOf: (d) => this.referenceSitesIn(d.context as EvaluationContext, d.manifest),
    });
    for (const d of index.declarations) {
      this.scopedCoReferrers.set(authoredDeclarationOf(d.manifest) ?? d.manifest, index);
    }
    return () => {
      index.withdrawn = true;
    };
  }

  /** The index answering for `target`'s tree: a scoped import's, else the
   *  application's. */
  coReferrerIndexFor(target: ResourceManifest, asking: string): CoReferrerIndex {
    const scoped = this.scopedCoReferrers.get(target);
    if (!scoped) return this.coReferrerIndex(asking);
    if (scoped.withdrawn) {
      throw new RuntimeError(
        "ERR_INVOKE_CANCELLED",
        `${asking} was cancelled: the scope run holding its target has ended, so its co-referrers ` +
          `are gone with it.`,
      );
    }
    return scoped;
  }

  /** Registered definitions as the co-referrer readers compare them: the
   *  registry's copy, whose slot kinds are canonical in the module that wrote
   *  each, with its effective schema, so an inherited slot is the kind's own. */
  private coReferrerDefinitions(): DefResolver {
    const views = new WeakMap<ResourceDefinition, ResourceDefinition>();
    return (kind, from) => {
      const definition = this.registry.resolveDefinitionIn(kind, from?.metadata?.module);
      if (!definition) return undefined;
      let view = views.get(definition);
      if (!view) {
        const schema = this.registry.effectiveKindOf(definition)?.schema;
        view = schema === undefined ? definition : ({ ...definition, schema } as ResourceDefinition);
        views.set(definition, view);
      }
      return view;
    };
  }

  /** Every `callsCoReferrers` the registered kinds declare — what makes a scope
   *  member a co-referrer whether or not anything calling it is loaded. */
  private registeredCoReferrerCalls(): CoReferrerCall[] {
    const generation = this.registry.definitionGeneration;
    if (this.loaded.coReferrerCalls?.generation !== generation) {
      const resolve = this.coReferrerDefinitions();
      this.loaded.coReferrerCalls = {
        generation,
        calls: registeredCoReferrerCalls(
          this.registry.allKinds().flatMap((kind) => {
            const definition = resolve(kind);
            return definition ? [definition] : [];
          }),
          resolve,
        ),
      };
    }
    return this.loaded.coReferrerCalls.calls;
  }

  /** The need table of the last load — what a need's outermost constraints and
   *  source are read from when a controller resolves or verifies one. */
  get needTable(): NeedTable | undefined {
    return this.loaded.needTable;
  }

  /** What an import normalizes, orders and — for a library the load did not
   *  reach — analyzes its library with: this kernel's analyzer, its one
   *  analysis registry, and the load-time flattened set as cross-module targets. */
  libraryAnalysisHost(state: LoadedState = this.loaded): LibraryAnalysisHost {
    return {
      analyzer: this.analyzer,
      registry: state.registry,
      loadTimeManifests: state.loadTimeManifests,
      loadTimeDocuments: state.loadTimeDocuments,
      loadedGraph: state.graph,
      libraries: state.libraries,
      libraryInstances: state.libraryInstances,
      settleInstance: (module, context, needs) => state.settleInstance(module, context, needs),
      loadModule: (url, options) => this.loadAdoptedModule(url, options),
      loadLibrary: async (url) => {
        const graph = await this.loader.loadGraph(url, { desugarImports: true, migrate: true });
        if (graph.errors.length > 0) throw importLoadFailure(graph);
        // Read after the load: its modules claim after everything the load holds.
        if (state.graph) await claimModuleIdentities(graph, moduleIdentitiesOf(state.graph));
        const identity = moduleIdentitiesOf(graph).identityOf(graph.rootSource);
        if (identity === undefined) {
          throw new RuntimeError("ERR_FATAL", `Library '${url}' was assigned no module identity.`);
        }
        const registry = state.registry.forModule(identity);
        const registered = registerLoadedGraph(graph, registry);
        const refusal = parseFindingsRefusal(graph);
        if (refusal) throw loadRefusalError(refusal);
        return { graph, identity, registry, ...registered };
      },
    };
  }

  /** The full LoadedGraph captured during `load()`. Undefined before `load()`
   *  has been called or if it threw before the graph was captured. */
  getLoadedGraph(): LoadedGraph | undefined {
    return this.loaded.graph;
  }

  /** True when `url` resolves (via the loader's URL → canonical-source map)
   *  to a module that was already part of the entry graph successfully
   *  analyzed during `load()`. The import-controller uses it to skip its
   *  per-import `analyze()` pass when the kernel's load-time validation
   *  already covered the same subtree. */
  isImportValidatedAtLoad(url: string, { graph }: LoadedState = this.loaded): boolean {
    if (!graph) return false;
    const canonical = this.loader.canonicalize(url);
    if (!canonical) return false;
    return graph.modules.has(canonical);
  }

  /** Resolve a `Telo.Import.source` against the importing file's URL
   *  through the same source-chain `resolveRelative` the loader used at
   *  graph-walk time. The import-controller routes through here so its
   *  `resolveImportSource` no longer second-guesses the loader for
   *  custom `ManifestSource`s — `isImportValidatedAtLoad` etc. only hit
   *  when both sides agree on the canonical URL. */
  async resolveImportUrl(fromSource: string, importSource: string): Promise<string> {
    const resolved = await this.loader.resolveImportUrl(fromSource, importSource);
    // Apply version-reconciliation overrides captured during `load()`: when the
    // entry graph hoisted this module identity to a higher version, redirect the
    // import-controller's independent re-resolution onto the winning source so a
    // sub-library importing a lower version loads the same controller/definition
    // the analyzer registered — never a second, colliding copy. Keyed by
    // canonical URL; `canonicalize` maps a ref returned verbatim by the loader
    // to the URL the graph walk already resolved it to.
    const overrides = this.loaded.graph?.overrides;
    if (overrides && overrides.size > 0) {
      const canonical = this.loader.canonicalize(resolved) ?? resolved;
      const winner = overrides.get(canonical);
      if (winner) return winner;
    }
    return resolved;
  }

  /**
   * Load built-in Runtime definitions (e.g., Telo.Application, Telo.Library).
   * Also declares all known module namespaces upfront so that resources can be
   * registered to them. User-defined modules are declared explicitly by
   * Telo.Application or Telo.Library resources during the initialization phase.
   */
  private async loadBuiltinDefinitions(): Promise<void> {
    // Declare built-in module namespaces upfront so getContext() can distinguish
    // "not yet populated" from a completely unknown module name.
    this.rootContext.registerUngatedAlias("Telo", "Telo"); // built-ins — no import boundary

    // Register built-in definitions with the controller registry.
    // AnalysisRegistry's underlying DefinitionRegistry already seeds KERNEL_BUILTINS on construction.
    for (const def of this.registry.builtinDefinitions()) this.controllers.registerDefinition(def);

    for (const [entry, controller] of await loadBuiltinControllers()) {
      this.controllers.registerController(entry, controller);
    }
    // The need types the kernel declares itself (`Telo.PublicUrl`, …) are served
    // by the need-type controller, registered here rather than by a document.
    for (const def of this.registry.builtinDefinitions()) {
      const shape = needTypeOf(def);
      if (!shape) continue;
      const kind = `${def.metadata.module}.${def.metadata.name}`;
      this.controllers.registerController(kind, needFulfilmentController(kind, shape));
    }
  }

  /**
   * Load a manifest by URL. The URL is dispatched through the registered
   * `ManifestSource` chain (file://, http://, pkg:, memory://, …); URL-shape
   * normalization is each source's responsibility.
   *
   * `analyzeOnly` runs the static-analysis pre-flight and persists its
   * caches (the `.validated.json` analysis stamp and the compiled
   * `__validators/` schema cache) but stops before module instantiation,
   * target wiring, and application-env/secret resolution. Build steps
   * (`telo install`) use it to bake those caches into a prebuilt image on a
   * writable filesystem, so the runtime `load()` — which runs on a read-only
   * session rootfs — hits the stamp and skips the validation walk entirely
   * instead of failing to write the caches on every boot.
   */
  async load(url: string, options?: KernelLoadOptions): Promise<void> {
    processOciMirrors();
    processSourceMirror();
    // Before anything else: a host learns the application is starting, and a bad
    // address is refused before any work.
    this.readinessListener ??= await ReadinessListener.open(this.env);
    try {
      await this.loadManifest(url, options);
    } catch (err) {
      this.letGoOfLoading();
      this.listenerClaims?.startupFailed(err);
      this.assignedClaims.startupFailed(err);
      const refused = await this.loadEffects.unwindAll();
      if (refused.length > 0) {
        throw new AggregateError([err, assignedPortsRecoveryError(refused)], "the load failed, and so did closing the ports it assigned");
      }
      throw err;
    }
  }

  /** The one place that lets go of what only loading reads. Called wherever a
   *  load settles: at the end of `boot()`, before any target runs; when `load()`
   *  fails; and when a reconcile is done with its load, its failure located. What
   *  is let go must be derived again for whoever still asks: the lines a failure
   *  is written at, a library a scope imports late, the validator cache's writer. */
  private letGoOfLoading(): void {
    this.loader.releaseParses();
    this.sharedSchemaValidator.settle();
  }

  /** The held sockets a child application this kernel starts claims from after
   *  its own: this kernel's assigned ones, then its ancestors'. */
  get listenersForChild(): readonly InheritedListeners[] {
    return [this.assignedListeners, ...this.inheritedListeners];
  }

  /** Every socket a child application this kernel starts may claim, in the
   *  order it is looked up: this kernel's assigned ones, its ancestors', the host's. */
  heldSocketsForChild(): HeldSocket[] {
    return [
      ...this.listenersForChild.flatMap((listeners) => listeners.held()),
      ...(this.hostListeners ? heldHostSockets(this.hostListeners) : []),
    ];
  }

  /** The claim chain a child application identified by `childId` claims through. */
  claimSourcesForChild(childId: string): KernelListeners[] {
    return [
      ...this.listenersForChild.map((listeners) => listeners.attach(childId)),
      ...(this.hostListeners ? [attachListeners(this.hostListeners, childId)] : []),
    ];
  }

  /** Closes the probes of the free numbers handed out, all of them even when one refuses. */
  private async releaseFreePorts(): Promise<void> {
    const probes = this.freeProbes.splice(0);
    const refused = (await Promise.allSettled(probes.map((probe) => probe.release()))).flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []));
    if (refused.length > 0) throw new AggregateError(refused, "closing the sockets that probed free port numbers failed");
  }

  /** The number the OS assigned a port supplied `0`: held as a socket on `127.0.0.1`,
   *  as an effect of the load whose inverse closes it, when a listen endpoint reads the
   *  port; otherwise only a free number, left for whoever reads the port to bind. */
  private async assignPort(port: ApplicationPortDeclaration): Promise<number> {
    if (this.loaded.undeclaredListeners.has(port.name)) {
      const known = this.freePorts.get(port.name);
      if (known !== undefined) return known;
      const reserved = await reserveFreePortNumber(port);
      this.freeProbes.push(reserved);
      this.freePorts.set(port.name, reserved.port);
      return reserved.port;
    }
    const held = this.assignedPorts.get(port.name);
    if (held !== undefined) return held;
    const carry = this.carriedPorts;
    const { result } = await this.loadEffects
      .chain(`assigned socket for ports.${port.name}`, async () => {
        const carried = carry?.take(port.name, port.transport);
        const log = this.logging.kernelLogger();
        const socket = carried ?? (await assignPortSocket(port, this.assignedListeners, log));
        if (carried) carried.attach(this.assignedListeners, log);
        // A carried socket is handed to the next generation, never released.
        return { result: socket.port, inverse: carry ? async () => carry.keep(port.name, socket) : socket.close };
      })
      .perform();
    this.assignedPorts.set(port.name, result);
    return result;
  }

  /** Where every held socket a server may claim is looked up: this kernel's
   *  assigned ones, its ancestors', then the host's. */
  private get claimSources(): KernelListeners[] {
    return [this.assignedClaims, ...this.inheritedClaims, ...(this.listenerClaims ? [this.listenerClaims] : [])];
  }

  private async loadManifest(url: string, options?: KernelLoadOptions): Promise<void> {
    // The clock is read before anything else of the load, once for the kernel's life.
    this._clock ??= clockOf(this.env, this.inheritedClockOffsetMs, this.givenClock, this.clockSource);
    // `writeCache: false` (`telo run --no-cache-write`) keeps the cache
    // READ-only: compiled validators, parsed YAML and the analysis stamp are
    // still loaded from disk, but never written back — so an ephemeral,
    // read-only session rootfs validates in-memory without touching the baked
    // cache.
    let writeCache = options?.writeCache !== false;
    // Resolving the entry parses it, so a cache root the caller names is
    // attached before that.
    if (options?.cacheDir !== undefined) {
      writeCache &&= judgeCacheRoot(options.cacheDir, this.logging.kernelLogger());
      this.attachParseCache(options.cacheDir, writeCache);
    }
    const sourceUrl = await this.readEntry(() => this.loader.resolveEntryPoint(url));
    this._entryUrl = sourceUrl;
    const entryRef = isRemoteEntry(url) ? url : sourceUrl;
    this._entryRef = entryRef;
    // Resolve the `.telo` cache root ONCE and thread it to every consumer
    // (validators, analysis stamp, npm install root) — no consumer re-derives
    // it or reads the env independently. A caller (the CLI) may pass `cacheDir`
    // so the env is read exactly once per invocation; otherwise resolve here.
    const cacheRoot =
      options?.cacheDir !== undefined
        ? options.cacheDir
        : resolveCacheRoot(entryRef);
    if (options?.cacheDir === undefined) {
      writeCache &&= judgeCacheRoot(cacheRoot, this.logging.kernelLogger());
      this.attachParseCache(cacheRoot, writeCache);
    }
    this._cacheRoot = cacheRoot;
    this.celModules = new CelEmittedModules(cacheRoot ?? undefined, {
      write: writeCache,
      log: this.logging.kernelLogger(),
    });
    const manifestsDir = cacheRoot ? `${cacheRoot}/manifests` : undefined;
    const analysisDir = cacheRoot ? `${cacheRoot}/analysis` : undefined;
    // Point the shared schema validator at the cache so compiled AJV validators
    // are loaded (and, when writable, persisted) under `<cache-root>/validators/`.
    // Beside `manifests/` rather than inside it: a compiled validator is not a
    // cached module manifest. Memory-/HTTP-rooted entries skip the cache; their
    // schema compiles stay in-process only.
    this.sharedSchemaValidator.setCacheDir(cacheRoot ? `${cacheRoot}/validators` : undefined, {
      write: writeCache,
    });
    this.rootContext = new ModuleContext(
      sourceUrl,
      {},
      {},
      {},
      [],
      this._createInstance.bind(this),
      withListenerQuery(
        (event, payload, metadata) => {
          // Nothing hears of a replacement before it stands, nor of a discarded one.
          const build = askingBuild();
          if (!build) return this.eventBus.emit(event, payload, metadata);
          build.hold(() => this.eventBus.emit(event, payload, metadata));
          return Promise.resolve();
        },
        (event) => this.eventBus.hasHandlers(event),
      ),
    );
    this.rootContext.tracer = this.tracer;
    this.rootContext.meter = this.meter;
    this.rootContext.clock = this._clock;
    // Initialize built-in Runtime definitions first
    await this.loadBuiltinDefinitions();

    // Phase 5: attach injection hook — fires between create() and init() for every resource
    this.rootContext.preInitHook = (resource, getInstance, isPending, owner) =>
      this._injectDependencies(resource, getInstance, isPending, owner);

    // Expose definition lookup so invoke()/invokeResolved() can check thrown
    // InvokeError.code against the declared throw union (rule 9). Propagates
    // through spawnChild() to module imports and scoped handles.
    this.rootContext.getDefinition = (kind) => this.controllers.getDefinition(kind);
    this.rootContext.effectiveKind = (kind) => this.registry.effectiveKind(kind);
    this.rootContext.errorDataValidator = (schema, data) => errorDataValidatorOver(this.sharedSchemaValidator)(schema, data);
    this.rootContext.failureGraph = () => this.loaded.graph;
    this.rootContext.byNameRead = (reader, context, name) => {
      const target = context.declaredManifestFor(name);
      if (target && reader.holder) this.recordReached(reader.holder, target);
    };
    this.rootContext.bootLog = () => this.logging.kernelLogger();
    this.rootContext.explainFailure = (error, owner, resource) =>
      describeNativeLoadFailure(error, this.nativeFilesHandedTo(owner, resource));

    // Kept so `reconcile()` re-produces against the same directories and cache
    // policy this load used — a second load resolving them again could differ.
    this._produceOptions = {
      manifestsDir,
      analysisDir,
      writeCache,
      analyzeOnly: false,
      ...(options?.analysisKey !== undefined ? { analysisKey: options.analysisKey } : {}),
    };
    const produced = await this.produceManifests(entryRef, sourceUrl, {
      manifestsDir,
      analysisDir,
      writeCache,
      analyzeOnly: options?.analyzeOnly === true,
      ...(options?.analysisKey !== undefined ? { analysisKey: options.analysisKey } : {}),
      ...(options?.inputResolver ? { inputResolver: options.inputResolver } : {}),
    });
    // `analyzeOnly` stops before instantiation, so there is nothing to install.
    if (!produced) return;
    this.loaded.declarations = declarationsOf(produced.manifests, []);
    this.rootContext.setAnalysisView(this.loaded.view);
    await this.installManifests(produced.manifests, options?.inputResolver);
  }

  /** What `read` reads of the entry module, its failure raised as the load refusal
   *  rule decides, the original its cause. */
  private async readEntry<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      // Without `diagnostics`: an empty list would have a child report the one failure twice.
      const { code, message } = entryFailureRefusal(error);
      const refused = new RuntimeError(code as RuntimeErrorCode, message);
      refused.cause = error;
      throw refused;
    }
  }

  /** Keep every manifest `graph` was read from in the manifest cache, so the next
   *  load — of this application, of another or of a child of either — reads them
   *  from disk. One that cannot be kept is reported and fails nothing: what the
   *  load read is in memory. */
  private async saveManifests(graph: LoadedGraph, manifestsDir: string): Promise<void> {
    try {
      await writeManifestCache(graph, "", manifestsDir);
    } catch (cause) {
      reportCacheWriteFailure(
        {
          cacheRoot: path.dirname(manifestsDir),
          what: "The manifests this load read",
          instead: "They are used from memory and the next load downloads them again.",
          cause,
        },
        this.logging.kernelLogger(),
      );
    }
  }

  /** Parsed YAML is restored from `<cache-root>/yaml-parses/`; a memory- or
   *  HTTP-rooted entry has no cache root and parses every time. */
  private attachParseCache(cacheRoot: string | null, write: boolean): void {
    this.loader.setParseCache(
      cacheRoot
        ? createParsedYamlCache(`${cacheRoot}/yaml-parses`, { write, log: this.logging.kernelLogger() })
        : undefined,
    );
  }

  /**
   * Re-read the entry and all it imports and bring the running kernel into line
   * with it, replacing only what changed, in whichever module it stands, and what
   * is bound early to it (`reconcile-search.ts`).
   *
   *  1. **The static half.** Load, analysis, the comparison and the order, in a
   *     state of its own a refusal drops (`loaded-state.ts`).
   *  2. **The build.** What can stand beside the instance it replaces is created
   *     and initialized there, seen by nobody; a failure discards it and is
   *     thrown with nothing touched.
   *  3. **The swap.** At once: handles, names, readings and functions move to the
   *     replacements. What was replaced finishes the dispatches it serves and is
   *     then unwound, which nobody waits for.
   *  4. **The restarts.** What cannot stand twice — it acquires as it
   *     initializes, or it was started — is unwound with everything bound early
   *     to it, rebuilt and started again.
   *
   * `restartRequired` is a REPORT, not a failure: the caller rebuilds the
   * kernel. Nothing has been touched when it is set. A failure in the fourth
   * step is `ERR_RECONCILE_FAILED`, the one that cannot be undone.
   *
   * What an instance serves is counted only where a reconcile may replace it:
   * from the start of a watch run (`KernelOptions.watchGeneration`), and in any
   * other from its first reconcile on.
   *
   * A watch run's `watchGeneration` is adopted once everything stands again, and
   * only when something was rebuilt or removed: a page need not reload for less.
   */
  async reconcile(options?: { readonly watchGeneration?: string }): Promise<ReconcileOutcome> {
    const outcome = await this.reconcileThrough();
    if (outcome.restartRequired !== undefined) return outcome;
    if (outcome.reinitialized.length + outcome.removed.length > 0) this.adoptWatchGeneration(options?.watchGeneration);
    await this.eventBus.emit("Kernel.Reconciled", { reinitialized: outcome.reinitialized, removed: outcome.removed });
    return outcome;
  }

  /** {@link reconcile}, which in a child application waits at `gate` between its
   *  build and its swap until the kernel that started it says to go on. */
  async reconcileThrough(gate?: ReconcileGate): Promise<ReconcileOutcome> {
    if (this._isTornDown) throwInvalidState("reconcile", "kernel has been torn down");
    if (!this._isBooted) throwInvalidState("reconcile", "boot() has not completed");
    const entryUrl = this._entryUrl;
    const entryRef = this._entryRef;
    const previousGraph = this.loaded.graph;
    const produceOptions = this._produceOptions;
    if (!entryUrl || !entryRef || !previousGraph || !produceOptions) {
      throwInvalidState("reconcile", "load() has not been called");
    }
    if (this.reconciling) {
      throwInvalidState("reconcile", "a reconciliation is already in progress");
    }
    if (!this.replaces) {
      this.replaces = true;
      for (const context of new StandingModules(this.rootContext).contexts) {
        for (const { instance } of instancesOf(context)) mayBeReplaced(instance);
      }
    }
    this.reconcileGate = gate;
    this.loader.holdParses();
    const validator = this.sharedSchemaValidator;
    validator.hold();
    const outcome = this.loads.replacing(() => this.reconcileLocked(entryRef, entryUrl, previousGraph, produceOptions, gate));
    this.reconciling = outcome.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await outcome;
    } finally {
      this.reconciling = undefined;
      this.reconcileGate = undefined;
      // An adopted load may hold a validator of its own.
      validator.settle();
      this.letGoOfLoading();
    }
  }

  private assertNotStopping(): void {
    if (this._isTornDown) throwInvalidState("reconcile", "kernel has been torn down");
  }

  /** Whether {@link teardown} has begun. */
  get stopping(): boolean {
    return this._isTornDown;
  }

  /** What each refused reconcile had loaded, which its failure is located against:
   *  the graph the kernel holds again is the one that runs. */
  private readonly refusedGraphs = new WeakMap<object, LoadedGraph>();

  /** The graph `error`, thrown by {@link reconcile} or a load, is located against. */
  failureGraph(error: unknown): LoadedGraph | undefined {
    return (error !== null && typeof error === "object" ? this.refusedGraphs.get(error) : undefined) ?? this.loaded.graph;
  }

  /** What a reconcile threw as the failure a child application answers with, every
   *  entry whose place is known located there. */
  reconcileFailure(error: unknown): RuntimeFailure {
    const graph = this.failureGraph(error);
    return runtimeFailureOf(error, this.failureDiagnostics(error), graph && ((d) => writtenLocation(graph, d)), true);
  }

  /** What the module declares whose init loop raised each error, by whose names
   *  the error tells its resources. */
  private readonly failedAmong = new WeakMap<object, readonly ResourceManifest[]>();

  /** Keeps where the failures of `error`, raised for `cause`, are written, while
   *  what was loaded is at hand. */
  private settleReconcileFailure(error: unknown, cause: unknown = error): void {
    const graph = this.loaded.graph;
    if (error === null || typeof error !== "object" || !graph) return;
    this.refusedGraphs.set(error, graph);
    const among = cause !== null && typeof cause === "object" ? this.failedAmong.get(cause) : undefined;
    const diagnostics = failureDiagnostics(error, graph);
    this.settledFailures.set(
      error,
      among ? placedDiagnostics(diagnostics, graph, among, declaringModule(graph, among)) : placedDiagnostics(diagnostics, graph, this.loaded.staticManifests),
    );
  }

  /** The libraries of each load, read again as an import reads them. */
  private readonly libraryLoads = new WeakMap<LoadedState, LibraryLoads>();

  private librariesOf(state: LoadedState): LibraryLoads {
    let loads = this.libraryLoads.get(state);
    if (!loads) {
      const host: LibraryHost = {
        isImportValidatedAtLoad: (url) => this.isImportValidatedAtLoad(url, state),
        libraryAnalysisHost: () => this.libraryAnalysisHost(state),
      };
      this.libraryLoads.set(state, (loads = new LibraryLoads(host, this.analyzer)));
    }
    return loads;
  }

  private async reconcileLocked(
    entryRef: string,
    entryUrl: string,
    previousGraph: LoadedGraph,
    produceOptions: NonNullable<Kernel["_produceOptions"]>,
    gate: ReconcileGate | undefined,
  ): Promise<ReconcileOutcome> {
    const { running } = this.loads;
    const next = this.loaded;
    /** What was replaced or unwound, by place: from the first of it on nothing is undone. */
    const touched = new Map<string, { readonly name: string; readonly removed: boolean }>();
    let nameOf: ((place: string) => { readonly name: string; readonly removed: boolean }) | undefined;
    let swapped = false;
    /** The child applications that stand, and what this cycle has each prepare. */
    const children = this.childApplications.cycle();
    let applied: AppliedChildren | undefined;
    /** What only a load that is not adopted read is read again by the next. */
    const dropped = () => {
      if (next.graph) for (const source of graphFileSources(next.graph)) this.filesReadBeside.add(source);
    };
    const outcome = (): ReconcileOutcome => {
      const names = [...touched.values()];
      const own = {
        reinitialized: names.flatMap(({ name, removed }) => (removed ? [] : [name])),
        removed: names.flatMap(({ name, removed }) => (removed ? [name] : [])),
      };
      const { reinitialized, removed } = withChildNames(own, applied, new Set(touched.keys()), (place) => nameOf!(place).name);
      return { reinitialized: [...new Set(reinitialized)].sort(), removed: [...new Set(removed)].sort() };
    };
    try {
      // The loader memoizes a file's parse on the assumption its contents do not
      // change underneath one Loader — precisely what a reload breaks — so every
      // file the previous graph read is dropped before it is asked for again.
      for (const source of [...graphFileSources(previousGraph), ...this.childApplications.filesRead, ...this.filesReadBeside]) this.loader.forget(source);
      this.filesReadBeside.clear();
      const produced = await this.produceManifests(entryRef, entryUrl, produceOptions);
      if (!produced) throwInvalidState("reconcile", "produced no manifests");
      const halted = async (reason: string): Promise<ReconcileOutcome> => {
        dropped();
        await children.discard();
        return { reinitialized: [], removed: [], restartRequired: reason };
      };
      // A remote entry's moving ref reached another copy: the root context and everything keyed
      // by its source are of the copy that runs. The source alone also differs once a first load
      // has been cached, holding the same text.
      const [was, is] = [previousGraph.entry.owner, produced.graph.entry.owner];
      if (was.source !== is.source && was.text !== is.text) return halted("the application document changed");

      const { order: prepared, diagnostics, cycleError } = this.analyzer.prepare(produced.manifests, this.registry);
      if (diagnostics.length > 0) {
        throw new RuntimeError(
          "ERR_MANIFEST_VALIDATION_FAILED",
          "Manifest validation failed",
          diagnostics.map(staticDiagnosticToRuntime),
        );
      }
      if (cycleError) throw new RuntimeError("ERR_CIRCULAR_DEPENDENCY", cycleError);
      next.declarations = declarationsOf(produced.manifests, prepared ?? []);

      const modules = new StandingModules(this.rootContext);
      const changes = await loadChanges(
        { state: running, libraries: this.librariesOf(running), held: this.heldLoad(running) },
        { state: next, libraries: this.librariesOf(next), held: this.heldLoad(next) },
        modules,
        (from, source) => this.resolveImportUrl(from, source),
        (holder) => this.childApplications.sourcesOf(holder),
      );
      if (changes.document) return halted("the application document changed");
      nameOf = (place) => this.outcomeName(place, modules, changes);
      const { changed } = changes;
      for (const kind of await this.changedControllers(modules, changes.next)) changed.add(kindNode(kind));

      const search = (standing = modules, previous = changes.previous, started?: readonly Started[]) =>
        new ReplacementSearch(this.searchHost(standing), { modules: standing, previous, next: changes.next, targets: changes.targets }, started);
      const found = search();
      const plan = (build?: BesideBuild): ReplacementPlan | { readonly halted: string } => {
        const looking = build ? search() : found;
        if (build) for (const edge of this.earlyBoundInBuild(build, looking)) bound.push(edge);
        for (const edge of bound) looking.bind(...edge);
        return looking.plan(changed);
      };
      /** Early-bound edges no declaration tells, collected as builds make them. */
      const bound: PlaceEdge[] = [];
      let planned = plan();
      if ("halted" in planned) return halted(planned.halted);
      // Every child prepares before anything here is built, so a refusal anywhere
      // in the tree finds nothing touched; one that cannot has its holder rebuilt.
      const restarted = await children.prepare(this.gone(planned, modules));
      if (restarted.size > 0) {
        for (const place of restarted) changed.add(place);
        planned = plan();
        if ("halted" in planned) return halted(planned.halted);
      }
      for (;;) {
        await children.release(this.gone(planned, modules));
        await this.loadForRestart(planned, modules, changes.next);
        const build: BesideBuild = await this.buildBeside(planned, modules, changes.next);
        try {
          await gate?.hold();
        } catch (error) {
          await this.discardBeside(build);
          throw error;
        }
        // A read made while the replacements were built may bind more to what
        // changes. From here until the swap is made nothing is awaited, so
        // nothing can be read in between.
        const again = plan(build);
        if (!this._isTornDown && !("halted" in again) && samePlan(planned, again)) {
          swapped = true;
          for (const place of placesReplaced(planned)) touched.set(place, nameOf(place));
          for (const event of this.swap(planned, build, modules, changes.next)) await event();
          break;
        }
        await this.discardBeside(build);
        this.assertNotStopping();
        if ("halted" in again) return halted(again.halted);
        planned = again;
      }

      applied = await children.apply();
      if (planned.inPlace.size + applied.restart.size > 0) {
        const standing = new StandingModules(this.rootContext);
        await changes.next.cover(standing);
        await this.restartInPlace([...planned.inPlace, ...[...planned.kinds.inPlace].map(kindNode), ...applied.restart], {
          modules: standing,
          next: changes.next,
          search: (started) => search(standing, changes.next, started),
          touched: (place) => {
            if (!touched.has(place)) touched.set(place, this.outcomeName(place, standing, changes));
          },
        });
      }
      return outcome();
    } catch (error) {
      if (!swapped) {
        this.settleReconcileFailure(error);
        dropped();
        await children.discard();
        throw error;
      }
      // The application ending is an ending, not a degraded kernel: the caller runs it again with the edit.
      if (this._isTornDown && (error as { code?: unknown })?.code === "ERR_KERNEL_STATE_INVALID") {
        this.settleReconcileFailure(error);
        throw error;
      }
      // What is unwound cannot be put back: say so, rather than letting the
      // caller read the failure as though nothing had happened.
      const { reinitialized, removed } = outcome();
      const replaced = [...reinitialized, ...removed].join(", ");
      const failed = new RuntimeError(
        "ERR_RECONCILE_FAILED",
        `reconciliation failed${replaced && ` after replacing ${replaced}`} — the kernel is ` +
          `degraded and must be rebuilt: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof RuntimeError ? error.diagnostics : undefined,
      );
      this.settleReconcileFailure(failed, error);
      throw failed;
    }
  }

  /** `place` as an outcome names it: the kind as its declaration writes it, and
   *  the resource beneath the aliases leading to its module. A kind registered by
   *  one of several instances of its library is named by the first of them. */
  private outcomeName(place: string, modules: StandingModules, { previous, next }: LoadChanges): { readonly name: string; readonly removed: boolean } {
    const { context, name } = modules.at(place);
    const after = next.declared(context);
    const removed = !after.resources.has(name) && !after.kinds.has(name);
    const { resources, kinds } = removed ? previous.declared(context) : after;
    const isKind = kinds.has(name);
    const first = isKind ? modules.firstOf(context) : context;
    const [kind, at] = resourceName(isKind ? kinds : resources, name);
    return { name: `${kind}/${modules.label(first, at)}`, removed };
  }

  /** Every place `plan` takes something from: what it replaces, and all of a
   *  library that goes whole. */
  private gone(plan: ReplacementPlan, modules: StandingModules): ReadonlySet<string> {
    const beneath = [...plan.whole].flatMap((context) => context.ownDeclarations().map(([name]) => modules.key(context, name)));
    return new Set([...placesReplaced(plan), ...beneath]);
  }

  private searchHost(modules: StandingModules): SearchHost {
    return {
      boundEdges: (context, previous, next) => this.boundEdgesIn(context, next, previous, context === modules.root),
      readers: () => [...this.runtimeReads.entries()].map(({ holder }) => holder),
      acquiresAtInit: (manifest) => {
        const definition = this.registry.resolveDefinitionIn(manifest.kind, manifest.metadata.module as string | undefined);
        return acquiresAtInitOf(this.registry.effectiveKindOf(definition)?.role) === true;
      },
    };
  }

  /**
   * The kinds whose controller the next load reads another of: the one it would
   * load for a kind a resource of it runs through is not the one that runs. A
   * source that builds to the bytes it built to before is the module that runs.
   * One that fails to load refuses the edit, as it would fail a boot.
   */
  private async changedControllers(modules: StandingModules, next: SearchedLoad): Promise<string[]> {
    const { controllers } = this.loads.running;
    const used = new Set<string>();
    for (const context of modules.contexts) {
      for (const declaration of next.declared(context).resources.values()) {
        for (const kind of next.kinds.of(kindsWritten(declaration), context.ownModule())) used.add(kind);
      }
    }
    const changed: string[] = [];
    for (const kind of used) {
      for (const [selection, exported] of controllers.exportedOf(kind)) {
        const definition = next.kinds.definition(kind);
        if (!this.isBuiltHere(definition)) continue;
        const policy = modules.contexts.map((context) => context.getControllerPolicy()).find((each) => policyFingerprint(each) === selection);
        if ((await this.controllerExport(definition!, policy)) !== exported) changed.push(kind);
      }
    }
    return changed;
  }

  /** Whether the controller of `definition` is read off a module's own files here,
   *  which an edit may change. */
  private isBuiltHere(definition: ResourceDefinition | undefined): boolean {
    const { controllers, metadata } = (definition ?? {}) as { controllers?: unknown[]; metadata?: { source?: string } };
    return controllers?.some((candidate) => typeof candidate === "string") === true && this.getModuleArtifact(metadata?.source) === undefined;
  }

  /** The controller the load whoever asks works for reads for `definition`. */
  private async controllerExport(definition: ResourceDefinition, policy: ControllerPolicy | undefined): Promise<unknown> {
    const resolved = await controllerResolver(definition as unknown as ControlledKind, policy, this.controllerSources(), { log: this.logging.kernelLogger() })();
    return resolved.importInstance();
  }

  /** Load every controller `plan` first needs once something is unwound, so one
   *  that fails refuses the edit instead. */
  private async loadForRestart(plan: ReplacementPlan, modules: StandingModules, next: SearchedLoad): Promise<void> {
    if (plan.inPlace.size === 0) return;
    const graph = this.loaded.graph!;
    const identities = moduleIdentitiesOf(graph);
    const created = new Map<string, ControllerPolicy | undefined>();
    const creates = (kind: string, module: string | undefined, policy: ControllerPolicy | undefined) => {
      for (let at = next.kinds.canonical(kind, module); at !== undefined; at = next.kinds.parentOf(at)) created.set(at, policy);
    };
    for (const place of plan.inPlace) {
      const { context, name } = modules.at(place);
      const declaration = next.declared(context).resources.get(name);
      if (!declaration) continue;
      creates(declaration.kind, context.ownModule(), context.getControllerPolicy());
      const target = declaration.kind === "Telo.Import" ? importedSource(graph, declaration) : undefined;
      if (target === undefined) continue;
      const runtime = (declaration as { runtime?: string | string[] }).runtime;
      const policy = runtime === undefined ? undefined : normalizeRuntime(runtime);
      for (const [source, module] of libraryGraph(graph, target).modules) {
        for (const document of flattenLoadedModule(module, identities.identityOf(source))) {
          if (!isKindDocument(document) && !isModuleKind(document.kind)) creates(document.kind, identities.identityOf(source), policy);
        }
      }
    }
    for (const [kind, policy] of created) {
      const definition = next.kinds.definition(kind);
      const loaded = this.loads.running.controllers.hasLoaded(kind) && !plan.kinds.inPlace.has(kind) && !plan.kinds.beside.has(kind);
      if (!loaded && this.isBuiltHere(definition)) await this.controllerExport(definition!, policy);
    }
  }

  /** What the resources `build` made read of others beside what they declare. */
  private earlyBoundInBuild(build: BesideBuild, search: ReplacementSearch): PlaceEdge[] {
    const read: PlaceEdge[] = [];
    const { modules } = search.search;
    const bind = (from: string | undefined, targets: readonly string[]) => {
      if (from !== undefined) for (const target of targets) if (target !== from) read.push([from, target]);
    };
    for (const { holder, contracts, declarations, reached } of build.reads.entries()) {
      const from = modules.placeOf(holder);
      for (const target of [...declarations, ...reached, ...[...contracts].map((each) => each.target)]) bind(from, search.places.get(target));
    }
    for (const context of modules.contexts) {
      for (const [name, { resource }] of context.resourceInstances.openEntries()) {
        for (const { target } of build.run(() => this.undeclaredReadsBy(context, resource))) {
          bind(modules.key(context, name), search.places.get(target));
        }
      }
    }
    return read;
  }

  /** What each build was opened over: the contexts it has a layer in, a library
   *  before each importing it, and the shared libraries that stood. */
  private readonly openedBeside = new WeakMap<BesideBuild, { readonly contexts: readonly ModuleContext[]; readonly shared: ReadonlySet<SharedLibrary> }>();

  /**
   * Create and initialize the replacements of `plan` beside what runs, in every
   * module context at once. A failure discards them and is thrown with nothing
   * touched.
   */
  private async buildBeside(plan: ReplacementPlan, modules: StandingModules, next: ReadLoad): Promise<BesideBuild> {
    const { running } = this.loads;
    const state = this.loaded;
    // A kind registered again is registered in the next load alone.
    state.controllers = running.controllers.fork(plan.kinds.beside);
    const registered = new Set(
      [...plan.kinds.beside].flatMap((kind) => {
        const definition = state.registry.resolveDefinition(kind) ?? running.registry.resolveDefinition(kind);
        const { source, name } = (definition?.metadata ?? {}) as { source?: string; name?: string };
        return [`${source}\0${name}`];
      }),
    );
    state.definitions.carry(running.definitions, ({ source, name }) => registered.has(`${source}\0${name}`));

    const build = new BesideBuild();
    const standing = modules.contexts.filter((context) => !plan.whole.has(context));
    this.openedBeside.set(build, { contexts: standing, shared: new Set(sharedLibraries(this.rootContext).values()) });
    build.onSettled(() => this.openedBeside.delete(build));
    const names = modules.byContext(plan.beside);
    for (const context of standing) {
      const replaced = names.get(context) ?? new Set();
      context.openBeside(build, replaced, next.viewOf(context), modules.callsInto(context, plan.beside));
    }
    if (plan.beside.size === 0) return build;
    try {
      await build.run(async () => {
        await this.makeAgain(modules, { whole: plan.whole, names, replaced: plan.beside }, next);
      });
    } catch (error) {
      await this.discardBeside(build);
      throw error;
    }
    return build;
  }

  /** Publish again each import of `context` whose library, or one it re-exports
   *  from, holds one of `replaced`: a reading of an import is of what it exports. */
  private async publishImports(context: ModuleContext, modules: StandingModules, replaced: ReadonlySet<string>): Promise<void> {
    for (const { alias, library } of modules.importsBy(context)) {
      if (replaced.has(modules.key(context, alias))) continue;
      const beneath = modules.beneath(library);
      if ([...replaced].some((place) => beneath.has(modules.at(place).context))) await context.publishSnapshot(alias);
    }
  }

  /**
   * Make what `next` declares of `names`, by context, and call `made` with each
   * context it stands in; `replaced` is every place replaced. One of several
   * instances of a library that register kinds of it may wait for a kind another
   * registers, so there one that failed is asked again once another came up.
   */
  private async makeAgain(
    modules: StandingModules,
    { whole, names, replaced }: {
      readonly whole: ReadonlySet<ModuleContext>;
      readonly names: ReadonlyMap<ModuleContext, ReadonlySet<string>>;
      readonly replaced: ReadonlySet<string>;
    },
    next: SearchedLoad,
    made?: (context: ModuleContext) => void,
  ): Promise<void> {
    const namesOf = (context: ModuleContext) => names.get(context) ?? new Set<string>();
    const registers = (context: ModuleContext) => [...namesOf(context)].some((name) => next.declared(context).kinds.has(name));
    for (const group of modules.makingOrder(registers)) {
      let waiting = group.filter((context) => !whole.has(context));
      const mayWait = waiting.filter(registers).length > 1;
      for (const context of waiting) this.registerAgain(context, namesOf(context), next.declared(context));
      while (waiting.length > 0) {
        const failed: { readonly context: ModuleContext; readonly error: unknown }[] = [];
        for (const context of waiting) {
          try {
            await this.publishImports(context, modules, replaced);
            await this.initializeAgain(context, namesOf(context), next.declared(context));
            made?.(context);
          } catch (error) {
            if (!mayWait) throw error;
            failed.push({ context, error });
          }
        }
        if (failed.length === waiting.length) throw failed[0]!.error;
        waiting = failed.map(({ context }) => context);
      }
    }
  }

  /** Register what `declared` holds of `names` in `context`, in creation order. */
  private registerAgain(context: ModuleContext, names: ReadonlySet<string>, declared: ModuleDeclarations): void {
    for (const manifest of declaredOf(names, declared)) {
      markWrittenDeclaration(manifest);
      context.registerManifest(manifest);
    }
    context.setInitOrder([...declared.order]);
  }

  /** Run the init loop over what {@link registerAgain} registered. A resource
   *  resolving a sibling not rebuilt yet gets the deferral the loop retries on;
   *  the context closes again whatever happens, or every later lookup would
   *  defer with no pass coming. */
  private async initializeAgain(context: ModuleContext, names: ReadonlySet<string>, declared: ModuleDeclarations): Promise<void> {
    this.assertNotStopping();
    if (declaredOf(names, declared).length === 0) return;
    context.reopenForInitialization();
    try {
      await context.initializeResources();
    } catch (error) {
      if (error !== null && typeof error === "object") this.failedAmong.set(error, [...declared.resources.values(), ...declared.kinds.values()]);
      throw error;
    } finally {
      context.closeInitialization();
    }
  }

  /** Unwind everything `build` made, a holder before what it holds, and forget it. */
  private async discardBeside(build: BesideBuild): Promise<void> {
    const { contexts, shared } = this.openedBeside.get(build)!;
    const opened = [...contexts].reverse();
    await build.run(async () => {
      for (const context of opened) {
        const made = [...context.resourceInstances.openEntries()].reverse().map(([, entry]) => entry);
        for (const { resource, instance } of [...context.createdBeside(), ...made]) {
          this.logUnwindFailures(await context.unwindInstance(resource, instance));
        }
        for (const name of context.registeredBeside()) context.deregisterManifest(name);
      }
    });
    for (const context of opened) context.closeBeside();
    build.settle(false);
    // A shared library an import added here was the first to reach is the root's.
    await releaseSharedLibraries(this.rootContext, [...sharedLibraries(this.rootContext).values()].filter((each) => !shared.has(each)));
  }

  /**
   * Put what `build` made in the place of what it replaces, in one step nothing
   * can come between, in every module context at once. What was replaced, or is
   * no longer declared, finishes what it serves and is unwound in its own time.
   * Returns the events the build held.
   */
  private swap(
    { beside, inPlace, bound, whole }: ReplacementPlan,
    build: BesideBuild,
    modules: StandingModules,
    next: ReadLoad,
  ): (() => Promise<void>)[] {
    const instanceAt = (place: string) => {
      const { context, name } = modules.at(place);
      return context.resourceInstances.get(name)?.instance;
    };
    const boundTo = new Map<string, string[]>();
    for (const [holder, target] of bound) boundTo.set(holder, [...(boundTo.get(holder) ?? []), target]);
    const names = modules.byContext(beside);
    const leaving = [...modules.contexts].reverse().flatMap((context) =>
      context.unwindOrderOf(names.get(context) ?? new Set()).map(([name, { resource, instance }]) => ({
        context,
        name,
        id: runningIdOf(context, name),
        resource: resource as ResourceManifest,
        instance: instance as ResourceInstance,
        bound: new Set((boundTo.get(modules.key(context, name)) ?? []).flatMap((target) => (modules.isPlace(target) ? (instanceAt(target) ?? []) : []))),
      })),
    );
    const generation = new OutgoingGeneration(new Set(leaving.map((each) => each.instance)), declaredByModule);
    // What an instance holds of a library stands under the alias of its import.
    const retiring = leaving.map((each) => {
      const holds = new Set<ResourceInstance>();
      for (const held of each.context.createdHolding().get(each.name) ?? []) {
        const instance = each.context.resourceInstances.get(held)?.instance;
        if (instance) holds.add(instance);
        const library = modules.library(each.context, held);
        const beneath = library && modules.beneath(library);
        if (beneath) for (const other of leaving) if (beneath.has(other.context)) holds.add(other.instance);
      }
      return { ...each, holds };
    });

    for (const context of this.openedBeside.get(build)!.contexts) context.closeBeside(generation);
    this.loads.adopt(generation);
    for (const { context, name, id, instance } of leaving) {
      holderOf(instance)?.leave();
      if (id !== undefined) this.runtimeReads.forget(id);
      const replacement = context.resourceInstances.get(name)?.instance;
      if (replacement) repointHandles(instance, replacement, generation);
    }
    const events = build.settle(true);
    this.runtimeReads.adopt(build.reads);
    // Every resource the next load does not replace is what it was, and is
    // located where that load holds it written.
    const replaced = new Set([...beside, ...inPlace]);
    for (const context of modules.contexts) {
      if (whole.has(context)) continue;
      const { resources, kinds } = next.declared(context);
      for (const [name, manifest] of [...resources, ...kinds]) {
        if (!replaced.has(modules.key(context, name))) context.restampManifest(name, manifest);
      }
    }
    // A rebuilt catalog is read again, from its new instance.
    this.translationSet = undefined;
    if (inPlace.size === 0) this.indexCoReferrers();
    else this.withdrawCoReferrers();

    const at = new Map(leaving.map((each) => [each.instance, each]));
    this.retirements.retire(
      retiring,
      async (instance) => this.logUnwindFailures(await at.get(instance)!.context.settlePendingRuns(false, instance)),
      async ({ resource, instance }) => {
        const { context, name } = at.get(instance)!;
        const isReplaced = context.resourceInstances.get(name) !== undefined;
        this.logUnwindFailures(await generation.run(() => context.unwindInstance(resource, instance, isReplaced)));
        withdrawHandles(instance, WITHDRAWN);
        generation.gone(instance);
      },
    );
    return events;
  }

  private withdrawCoReferrers(): void {
    this.coReferrers = undefined;
    this.coReferrersWithdrawn = "the runtime is reconciling";
  }

  private logUnwindFailures(failures: readonly { resource: string; error: unknown }[]): void {
    for (const { resource, error } of failures) {
      this.logging
        .kernelLogger()
        .error("A replaced resource did not unwind cleanly", { "telo.resource": resource }, { error, eventName: "telo.reconcile.unwind_failed" });
    }
  }

  /**
   * Restart `nodes` where they stand, in every module context: unwind them all, a
   * holder before what it holds, rebuild them and start again whichever of them
   * something that stands started, in the order a boot starts them. An import
   * takes its library with it, a shared one when nothing else reaches it. The
   * kernel is held throughout, so it never looks finished; until a member stands
   * again, a dispatch reaching it is cancelled.
   */
  private async restartInPlace(
    nodes: readonly string[],
    {
      modules,
      next,
      search,
      touched,
    }: {
      readonly modules: StandingModules;
      readonly next: SearchedLoad;
      readonly search: (started?: readonly Started[]) => ReplacementSearch;
      readonly touched: (place: string) => void;
    },
  ): Promise<void> {
    const root = this.rootContext;
    const release = this.acquireHold("resources are restarting");
    /** The instances that stood, by where they stand. */
    const stood = new Map<string, ResourceInstance>();
    this.withdrawCoReferrers();
    root.standing = {
      initialized: (context, name, instance) => {
        if (!(context instanceof ModuleContext)) return;
        const previous = stood.get(placeKey(context, name));
        if (previous) repointHandles(previous, instance);
      },
      unwound: (instance) => withdrawHandles(instance, WITHDRAWN),
    };
    try {
      const down = new Set<string>();
      const kinds = new Set<string>();
      const whole = new Set<ModuleContext>();
      const { started } = search();
      const shared = [...sharedLibraries(root).values()];
      for (;;) {
        // A read through a handle while its target was unwinding binds one more.
        const found = search(started).restarts([...nodes, ...down]);
        for (const kind of found.kinds) kinds.add(kind);
        for (const context of found.whole) whole.add(context);
        const going = new Set([...found.places].filter((place) => !down.has(place)));
        if (going.size === 0) break;
        this.assertNotStopping();
        if ([...(modules.byContext(going).get(root) ?? [])].some((name) => isModuleKind(root.declaredManifestFor(name)?.kind ?? ""))) {
          throw new RuntimeError("ERR_EXECUTION_FAILED", "the application document is in the impact set");
        }
        for (const place of going) {
          const { context, name } = modules.at(place);
          for (const each of instancesUnder(context, name)) stood.set(placeKey(each.context, each.name), each.instance);
          touched(place);
        }
        const names = modules.byContext(going);
        // What an earlier swap left finishing cannot outlive what it is bound to.
        await this.retirements.finish(new Set([...going].flatMap((place) => {
          const { context, name } = modules.at(place);
          return context.resourceInstances.get(name)?.instance ?? [];
        })));
        for (const context of [...modules.contexts].reverse()) {
          for (const call of modules.callsInto(context, going)) context.functions.withdraw(call, WITHDRAWN);
          await context.unwindResources(names.get(context) ?? new Set());
        }
        for (const place of going) down.add(place);
      }
      await releaseSharedLibraries(root, shared.filter((library) => whole.has(library.context)));
      this.runtimeReads.forgetGone();
      const names = modules.byContext(down);
      for (const [context, own] of names) for (const name of own) context.deregisterManifest(name);
      this.loaded.controllers = this.loaded.controllers.fork(kinds);

      await this.makeAgain(modules, { whole, names, replaced: down }, next, (context) => {
        // What it re-exports of a library built anew is the new one's.
        const library = libraryInstanceOf(context);
        if (library) buildLibraryExports(library);
        for (const call of modules.callsInto(context, down)) context.functions.restore(call);
      });
      this.translationSet = undefined;
      this.indexCoReferrers();

      const standing = new Map(
        [...down].flatMap((place) => {
          const { context, name } = modules.at(place);
          return instancesUnder(context, name).map((each) => [placeKey(each.context, each.name), each] as const);
        }),
      );
      // What a starter that stands started is started again, in the order a boot
      // starts it; what a rebuilt one did, that one starts as it runs.
      const starts = [...stood].flatMap(([at, before]) => {
        const instance = standing.get(at)?.instance;
        const holder = instance && holderOf(instance);
        const reaches = (holderOf(before)?.reaches ?? []).filter(starterStands);
        if (!holder || instance === before || reaches.length === 0) return [];
        for (const reach of reaches) holder.reachedBy(reach);
        const [first] = reaches.map((reach) => ({ reach, place: placeOfStart(reach) })).sort((a, b) => byPlace(a.place, b.place));
        return [{ ...first!, instance }];
      });
      for (const { reach, instance } of starts.sort((a, b) => byPlace(a.place, b.place))) {
        this.assertNotStopping();
        if (!root.hasStarted(instance)) await reach.context.startAgain(reach, instance);
      }
    } finally {
      root.standing = undefined;
      release();
    }
  }

  /**
   * Everything between a URL and a set of manifests ready to install: load the
   * graph, validate it, flatten it, and normalize inline resources.
   *
   * Split from {@link load} because it is the half that can run AGAIN. A
   * reconciliation re-produces manifests against the same context to find what
   * moved, where `load` also builds the context, the built-in definitions and
   * the injection hooks — all of which exist once per kernel.
   *
   * Returns `undefined` under `analyzeOnly`, which deliberately stops before
   * module instantiation and target wiring.
   */
  private async produceManifests(
    entryRef: string,
    sourceUrl: string,
    opts: {
      manifestsDir: string | undefined;
      analysisDir: string | undefined;
      writeCache: boolean;
      analyzeOnly: boolean;
      analysisKey?: string;
      inputResolver?: ApplicationInputResolver;
    },
  ): Promise<
    | { graph: LoadedGraph; manifests: ResourceManifest[] }
    | undefined
  > {
    const { manifestsDir, analysisDir, writeCache } = opts;
    // Static analysis pre-flight: validates schemas and invocation context compatibility.
    // All errors are fatal — kernel does not start if analysis fails.
    // `desugarImports` expands each module's inline `imports:` map into synthetic
    // Telo.Import manifests before discovery walks the graph, so inline imports
    // resolve identically to authored Telo.Import docs.
    const reading = { desugarImports: true, migrate: true };
    // The entry module on its own first, so nothing the walk throws is refused as an
    // unreadable entry; the walk starts from what was read.
    const entry = await this.readEntry(() => this.loader.loadModule(entryRef, reading));
    const analysisGraph = await this.loader.loadGraph(entry, reading);
    // Recorded before the first refusal below: the graph is what a renderer
    // resolves a static failure's `origin` against, and a parse error or a
    // failed import is exactly the failure that most needs to name a line.
    this.loaded.graph = analysisGraph;
    // Saved before anything of the load can be refused or asked, so a refused load
    // and a run cancelled at a prompt leave the next one warm.
    if (manifestsDir && writeCache) await this.saveManifests(analysisGraph, manifestsDir);
    let staticManifests: ResourceManifest[] = [];
    let rootModuleDoc: ResourceManifest | undefined;
    let skipValidation = false;
    let analysisSignature = "";
    let registered: RegisteredGraph | undefined;
    // The analyzer's load refusal rule decides what the load is refused with,
    // group by group; the kernel builds, registers and analyses between them.
    const refusal = await loadRefusal(analysisGraph, sourceUrl, {
      buildModuleArtifacts: () => this.buildModuleArtifacts(analysisGraph, manifestsDir),
      register: () => {
        for (const d of analysisGraph.versionDiagnostics) {
          if (d.code === "MODULE_VERSION_HOISTED") {
            this.logging.kernelLogger().warn(d.message, { "telo.diagnostic.code": d.code });
          }
        }
        // A migration rewrites the entry module's own manifest silently otherwise:
        // `telo check`, VS Code and the editor all report the deprecation, and
        // `telo run` — the command an author actually uses — would be the only
        // surface that does not. Already scoped to the entry's own files by the
        // loader, so a published dependency's spelling never appears here.
        for (const d of analysisGraph.migrationDiagnostics) this.warnLoadFinding(analysisGraph, d);
        // Registration of the graph's declaration plane, once, before flatten; the
        // analysis below reads it and registers nothing.
          registered = registerLoadedGraph(analysisGraph, this.registry);
        // A library migration that applied rewrote the entry's own spelling, reported
        // like a core one; a failed one is the analysis's to refuse.
        for (const d of libraryMigrationDiagnostics(analysisGraph)) {
          if (d.code !== "MIGRATION_FAILED") this.warnLoadFinding(analysisGraph, d);
        }
        staticManifests = registered.manifests;
        this.loaded.staticManifests = staticManifests;
        this.loaded.loadTimeManifests = staticManifests;
        this.loaded.loadTimeDocuments = staticManifests;
        rootModuleDoc = staticManifests.find((m) => isModuleKind(m.kind));
        return { manifests: staticManifests, rootModuleDocument: rootModuleDoc };
      },
      analyze: async () => {
        // Register legacy module identities so an already-published module version
        // whose `x-telo-ref` slots still name their target as
        // `<namespace>/<module>#<Kind>` keeps resolving. Current manifests declare no
        // namespace and need none — their constraints name an import alias, which
        // the analyzer canonicalizes in the declaring module's scope.
        for (const m of staticManifests) {
          const identity = isModuleKind(m.kind) ? moduleIdentityOfDocument(m) : undefined;
          if (identity && m.metadata?.namespace) {
            this.registry.registerModuleIdentity(m.metadata.namespace as string, identity);
          }
        }
        // Hash-keyed analysis cache: when the entry's full LoadedGraph matches
        // a previously-stamped successful run (same file identities and bytes,
        // same package versions), skip the per-resource validation walk inside
        // `analyzeRegistered`. Registration and inline-resource normalisation
        // still run — only the diagnostic passes are elided. Memory- / HTTP-rooted
        // entries have no local stamp store and always re-validate.
        analysisSignature = computeAnalysisSignature(analysisGraph, {
          ...(opts.analysisKey !== undefined ? { appKey: opts.analysisKey } : {}),
          entryUrl: sourceUrl,
        });
        skipValidation = analysisDir
          ? await hasAnalysisStamp(analysisSignature, analysisDir, this.logging.kernelLogger())
          : false;
        this.loaded.analysis = {
          manifests: staticManifests,
          registration: registered!.registration,
          moduleDocuments: registered!.moduleDocuments,
          applicationSources: registered!.applicationSources,
        };
        const diagnostics = await this.analyzer.analyzeRegistered(
          staticManifests,
          // Imported libraries' full documents, for the zone stage's per-library
          // export derivation: `flattenForAnalyzer` forwards only each library's
          // export surface, never its internal dispatch chain.
          {
            skipValidation,
            moduleDocuments: registered!.moduleDocuments,
            applicationSources: registered!.applicationSources,
            positions: collectFilePositions(analysisGraph),
            hostVersions: nodeHostVersions(),
          },
          registered!.registration,
        );
        return diagnostics;
      },
    });
    if (refusal) throw loadRefusalError(refusal);

    if (analysisDir && writeCache && !skipValidation) {
      // Best-effort: stamp the verdict so subsequent loads hit the fast
      // path. A read-only filesystem (baked Docker image) reports the
      // failure on stderr and keeps running — the lookup above will
      // simply miss next time. Skipped under `--no-cache-write`.
      try {
        await writeAnalysisStamp(analysisSignature, analysisDir, this.logging.kernelLogger());
      } catch (err) {
        this.logging.kernelLogger().warn("analysis stamp write failed", undefined, { error: err });
      }
    }

    // Build-time warm pass: the analysis caches are now on disk. Also bake the
    // application-env residual validators — the runtime `resolveApplicationEnv`
    // (below) compiles these on EVERY boot regardless of the stamp, so without
    // pre-compiling them here an app with `variables`/`secrets`/`ports` would
    // still hit the read-only `__validators` write on a baked image. Then stop
    // before module instantiation / target wiring / application-env value
    // resolution — those need a running environment (e.g. session secrets) the
    // build does not have, and the runtime `load()` performs them anyway.
    if (opts.analyzeOnly) {
      // Every module compiled as the runtime and its imports load it, so the CEL
      // modules it adopts — and the parses behind them — are on disk.
      for (const source of analysisGraph.modules.keys()) {
        try {
          await this.loadAdoptedModule(source, { compile: true, desugarImports: true, migrate: true });
        } catch (error) {
          // A library that does not compile is refused where it is created, which an import in a
          // choice not taken never is; the entry always is.
          if (source === analysisGraph.rootSource) throw error;
          this.logging.kernelLogger().debug(
            "a library's expressions were not warmed",
            { "telo.module.source": source },
            { error },
          );
        }
      }
      if (rootModuleDoc?.kind === "Telo.Application") {
        precompileApplicationEnvSchemas(
          rootModuleDoc as Record<string, any>,
          this.sharedSchemaValidator,
        );
      }
      // Bake the per-kind resource-config validators too. `_createInstance`
      // compiles the definition's `schema` for every resource at runtime — work
      // this analyze-only pass otherwise skips because it stops before
      // instantiation, leaving the runtime to recompile and fail to persist
      // them on a read-only image.
      // Pre-compiling every `Telo.Definition` schema here writes them into the
      // same content-addressed `__validators/` cache the runtime reads. The
      // resolver lets it also bake each `extends` child's inheritance-resolved
      // schema — the form the runtime actually validates against.
      //
      // Named types first: a contract that is a `$ref` to one resolves through
      // the schema registry, which at runtime is populated by the type
      // resources' own init. Without them a `$ref` contract bakes nothing.
      //
      // Fed from the GRAPH, not from `staticManifests`: flatten forwards every
      // module's definitions but only the ENTRY's resource instances, and a
      // named type is a resource instance — so a library that declares its
      // shapes once and `$ref`s them (a library of many kinds) has no
      // type doc in the flattened view at all.
      const graphDocs = [...analysisGraph.modules.values()].flatMap((mod) =>
        flattenLoadedModule(mod, moduleIdentityOf(analysisGraph, mod)),
      );
      // Canonicalize `telo://Self/<type>` to the id the type registers under,
      // on copies: these projections share their fields with the documents as
      // written, and an un-canonicalized `$ref` resolves to nothing here while
      // the runtime resolves it fine — a guaranteed miss on exactly the
      // contracts that reference a named shape.
      const canonical = this.registry.withCanonicalSchemaTypeRefs([...graphDocs, ...staticManifests]);
      await precompileTypeSchemas(canonical.slice(0, graphDocs.length), this.sharedSchemaValidator);
      precompileDefinitionSchemas(canonical.slice(graphDocs.length), this.sharedSchemaValidator, (def) =>
        this.registry.resolverForDefinition(def),
      );
      // Framework/builtin controller schemas (`Telo.Import`, `Telo.Definition`,
      // the module controller, …) aren't in the static manifests but are
      // validated per-resource at runtime just the same. They're registered by
      // `loadBuiltinDefinitions` above, so bake them from the registry.
      precompileDefinitionSchemas(
        this.controllers
          .getControllerSchemas((definition) => this.registry.effectiveKindOf(definition)?.schema)
          .map((schema) => ({
          kind: "Telo.Definition",
          schema,
        })),
        this.sharedSchemaValidator,
      );
      return;
    }

    // Every option of every import's `needs:`: what some configuration may leave
    // to the environment — what `--help` lists and a choice reading a library's
    // need is decided through. Its refusals are the analysis's, raised above.
    const needScope = needGraphScopeOf(this.registry, moduleIdentityOfDocument(rootModuleDoc));
    const acrossConfigurations = resolveNeedTable(needGraphFromLoadedGraph(analysisGraph, needScope));
    this.loaded.needsAcrossConfigurations = acrossConfigurations;

    // The configuration this process starts in: the dimensions' inputs —
    // everything a choice reads, the application's own and a library's through
    // its import binding — resolved and held to their domains first, before
    // anything is registered, so an unchosen branch never exists.
    const libraries = collectModuleDocuments(analysisGraph);
    const choices = applicationChoices(staticManifests, this.registry, acrossConfigurations, libraries);
    let usageRequirements: InputRequirements | undefined;
    const usage = (): ApplicationUsageRequirements => {
      const environment = acrossConfigurations.environment;
      const derived = (usageRequirements ??= inputRequirements(staticManifests, choices, acrossConfigurations, libraries));
      return {
        inputs: derived.inputs,
        dimensions: requirementDimensions(derived, rootModuleDoc, environment),
        needs: environment,
      };
    };
    const readDimensions = async (
      only: DimensionInputNames,
      environment: readonly NeedEnvironmentEntry[],
    ): Promise<DimensionInputs | undefined> => {
      if (rootModuleDoc?.kind !== "Telo.Application") return { variables: {}, secrets: {} };
      // A need a dimension reads is read here, from the environment the full
      // read uses — a partial supply refused before anything exists.
      registerModuleInputShapes(rootModuleDoc as Record<string, unknown>, this.sharedSchemaValidator, (id) =>
        this.registry.schemaForId(id),
      );
      const resolved = await resolveApplicationInputs(
        rootModuleDoc as Record<string, any>,
        this.env,
        this.sharedSchemaValidator,
        {
          // Every dimension is required: it decides the configuration.
          demand: { required: () => true, usage },
          inputs: this._inputs,
          argv: this.argv,
          only,
          needs: { entries: environment, shapeOf: (entry) => this.needShapeOf(entry), kindNames: this.kindNames },
        },
        opts.inputResolver,
      );
      if (resolved.help !== undefined) {
        this._applicationHelp = resolved.help;
        return undefined;
      }
      return {
        variables: resolved.variables,
        secrets: resolved.secrets,
        ...(resolved.needs ? { needs: resolved.needs } : {}),
      };
    };
    // The choices' own dimensions first: they decide the expansion.
    let running =
      this._runningConfiguration ??
      (await decideRunningConfiguration(choices.dimensions, (only) =>
        readDimensions(only, acrossConfigurations.environment),
      ));
    // `--help` answered while deciding the configuration: nothing is installed.
    if (!running) return { graph: analysisGraph, manifests: [] };
    // What the runtime resolves a cross-module reference against is this
    // configuration's: a library's exported choice is the instance it declares.
    const configured = expandForConfiguration(
      staticManifests,
      running.configuration,
      this.registry,
      undefined,
      acrossConfigurations,
      libraries,
    );
    // The need table is this configuration's: a supply a choice writes is one
    // only where the option taken writes it. Its refusals are the analysis's,
    // which judged every configuration and refused this load above.
    // The ports no listen endpoint reaches as this configuration declares its
    // resources, whichever analysis the load made: each is refused once its socket is known held.
    this.loaded.undeclaredListeners = undeclaredListenerPortsIn(configured, registered!.registration.rootModules, this.registry);
    const needTable = resolveNeedTable(needGraphFromLoadedGraph(analysisGraph, needScope, { expanded: configured }));
    this.loaded.needTable = needTable;
    // A need parameter naming a module file is the absolute path of what it
    // names from here on, for every reader of the table.
    const { documentFiles } = this.loaded;
    await resolveNeedParameterPaths(needTable, (entry) => this.needShapeOf(entry), this, (uri, readAt) => documentFiles.file(uri, readAt));
    // Then the presence of each optional need this configuration leaves to the
    // environment, which a library's requirements may turn on.
    if (!this._runningConfiguration) {
      const decided = running;
      const presence = requirementDimensionsOf(choices, needTable).filter((d) => !(d.key in decided.configuration));
      const present = await decideRunningConfiguration(presence, (only) => readDimensions(only, needTable.environment));
      if (!present) return { graph: analysisGraph, manifests: [] };
      running = withDimensions(decided, present);
    }
    const started = running;
    this._runningConfiguration = started;
    let requirements: InputRequirements | undefined;
    this.loaded.inputDemand = {
      required: (block, name) =>
        (requirements ??= inputRequirements(staticManifests, choices, needTable, libraries)).requiredIn(
          { block, name },
          started.configuration,
        ),
      usage,
    };
    this.loaded.staticManifests = configured;
    this.loaded.loadTimeManifests = configured;
    this.loaded.view = this.registry.forConfiguration(configured);
    // A declaration handed in after load is judged in the configuration running.
    if (this.loaded.analysis) this.loaded.analysis = { ...this.loaded.analysis, manifests: configured };

    // Load runtime configuration — root module gets access to host env.
    // Imports are loaded separately via the import-controller; this load is
    // entry-only with compile-time CEL.
    // `desugarImports` so inline `imports:` entries become real Telo.Import
    // manifests in the runtime manifest list — `registerManifest` below then
    // routes them to the import-controller, which actually loads and runs them.
    // Without it (analysis-only desugar) inline imports would pass validation
    // and then never execute.
    // The library migration stage ran over the analysis load; its record for the
    // entry is replayed on a copy of this compiled load.
    const loaded = await this.loader.loadModule(entryRef, { compile: true, desugarImports: true, migrate: true });
    const lm = withLibraryMigrations(loaded, libraryMigrationRecordOf(analysisGraph, loaded.owner.source));
    await this.celModules?.adopt(lm);
    const runtimeManifests = flattenLoadedModule(lm);
    // A scoped `Telo.Import` carries the identity the load resolved it to.
    stampScopedImportsIn(analysisGraph, runtimeManifests);
    const allManifests = expandForConfiguration(
      runtimeManifests,
      started.configuration,
      this.registry,
      staticManifests,
      acrossConfigurations,
      libraries,
    );

    // Phase 2: normalize inline resources — extract inline values from x-telo-ref slots
    // into first-class named manifests and replace them in-place with {kind, name} references.
    // Update staticManifests so Phase 3 (validateReferences) and Phase 4 (DAG) see
    // the same normalized structure.
    // Pass the analyzer-flattened set (entry + forwarded library exports) as cross-module
    // resolution targets so `!ref Alias.name` in the entry-only runtime manifests resolves
    // to imported libraries' exported instances.
    const normalizedManifests = this.analyzer.normalize(allManifests, this.registry, configured);
    this.loaded.staticManifests = normalizedManifests;
    this.loaded.documentSignature = declarationSignature(normalizedManifests.find((manifest) => isModuleKind(manifest.kind))!);
    return { graph: analysisGraph, manifests: normalizedManifests };
  }

  /** The type a need of the load's need table is of. */
  private needShapeOf(entry: NeedTableEntry): NeedTypeShape | undefined {
    return entry.need.type ? needTypeOf(this.registry.resolveDefinition(entry.need.type)) : undefined;
  }

  /** A finding the load reports without refusing (a migration's deprecation),
   *  logged as a warning naming its file. */
  private warnLoadFinding(graph: LoadedGraph, d: AnalysisDiagnostic): void {
    const filePath = (d.data as { filePath?: string } | undefined)?.filePath;
    this.logging
      .kernelLogger()
      .warn(
        filePath ? `${describeModuleSource(graph, filePath)}: ${d.message}` : d.message,
        d.code === undefined ? undefined : { "telo.diagnostic.code": d.code },
      );
  }

  /**
   * Install manifests into the root context: register each one, and apply what
   * a module doc carries — boot targets, module metadata, the application's
   * resolved environment and its logging configuration.
   *
   * The other half of the {@link load} split. A reconciliation registers only
   * the declarations that moved, so it calls {@link EvaluationContext.registerManifest}
   * itself rather than coming through here; what lives here is the whole-set
   * install, which happens once.
   */
  private async installManifests(
    normalizedManifests: ResourceManifest[],
    inputResolver?: ApplicationInputResolver,
  ): Promise<void> {
    let rootApplicationManifest: ResourceManifest | undefined;
    const registered: ResourceManifest[] = [];
    for (const manifest of normalizedManifests) {
      if (isModuleKind(manifest.kind)) {
        // Root is always Telo.Application (Library root rejected above).
        // Application-level `variables` / `secrets` declarations carry an `env:`
        // mapping per field; the kernel populates the root scope from
        // `process.env` after the manifest loop so imports can read
        // `${{ variables.X }}` during their own init.
        //
        // Targets are preserved as their full shape so the boot runner can
        // evaluate `when` guards and inline invoke steps. The analyzer's
        // `resolveRefSentinels` pass already substituted any `!ref <name>` to
        // `{kind, name}` (including inside an inline target's `invoke`).
        // Recognized shapes: bare string ref, resolved `{kind, name}`, gated
        // `{ ref, when? }`, and inline `{ name?, invoke, inputs?, when?, retry? }`.
        // Anything else (e.g. an unresolved sentinel, or a malformed manifest)
        // is a hard error — silently dropping the entry would leave the user
        // staring at a "no targets ran" outcome with no signal.
        const rawTargets = (manifest.targets ?? []) as unknown[];
        rawTargets.forEach((t, index) => {
          const ok =
            typeof t === "string" ||
            (!!t &&
              typeof t === "object" &&
              (isResolvedReference(t) ||
                (t as { ref?: unknown }).ref != null ||
                (t as { invoke?: unknown }).invoke !== undefined));
          if (!ok) {
            throw new RuntimeError(
              "ERR_INVALID_VALUE",
              `Telo.Application '${(manifest.metadata as { name?: string } | undefined)?.name ?? "(unnamed)"}' targets[${index}] is not a recognized target shape. Got: ${JSON.stringify(t)}`,
            );
          }
        });
        markWrittenDeclaration(manifest);
        this.rootContext.setTargets(rawTargets as BootTarget[], manifest);
        this.rootContext.document = manifest;
        // `module.<field>` — the module doc's own metadata, so a manifest reads
        // its version instead of restating it in a second place nothing keeps in
        // sync. Set from the module doc rather than the application specifically:
        // an imported library's context gets its own, which is the only reading
        // that is true of the resources inside it.
        this.rootContext.setModuleMetadata(
          authoredModuleMetadata(manifest.metadata as Record<string, unknown> | undefined),
        );
        if (manifest.kind === "Telo.Application") {
          rootApplicationManifest = manifest;
          const appName = (manifest.metadata as { name?: string } | undefined)?.name;
          this._appName = appName;
          // `Self` names the declaring module's own kinds, ungated — the import
          // controller registers it for every imported library, and the
          // analyzer registers it for a root module too. Without the kernel's
          // half a root Application declaring its own `Telo.Definition` and
          // instantiating it as `kind: Self.<Kind>` passed `telo check` and
          // failed at boot with "no module imported with alias 'Self'".
          //
          // The module's OWN NAME resolves the same kinds, for the same reason
          // it needs no import: `<module>.<Kind>` IS the canonical identity the
          // registry keys on and every diagnostic prints, so an author reading
          // one copies that spelling back into the manifest. The analyzer
          // resolves it (it is canonical, not an alias), the kernel did not, and
          // the gap passed `telo check` and failed at boot with "no module
          // imported with alias '<name>'".
          if (appName) {
            refuseReservedKindPrefix(appName, () => reservedModuleNameMessage(appName));
            // The entry claims its name first, so its identity is its name.
            this.rootContext.registerOwnModule(appName, appName);
          }
        }
      }
      // A `needs:` entry's kind-only stand-in is never created: the need is
      // bound below to what the environment holds for it.
      if (isInjectedDeclaration(manifest)) continue;
      // An evaluation environment is registered by the load's analysis, never
      // created: it declares what an evaluator supplies and holds no instance.
      if (isCelEnvironmentDoc(manifest)) continue;
      markWrittenDeclaration(manifest);
      this.rootContext.registerManifest(manifest);
      registered.push(manifest);
    }
    this.loadControllersEarly(registered, this.registry, this.rootContext);

    if (rootApplicationManifest) {
      const environment = this.loaded.needTable?.environment ?? [];
      // Every name a need of any configuration is read from is hidden, and so
      // are the host values that answer kernel-declared needs: they are the
      // kernel's to read, never a controller's.
      this._needEnvKeys = new Set([
        ...(this.loaded.needsAcrossConfigurations?.environment ?? environment).flatMap((entry) =>
          Object.values(entry.fields ?? {}).map((field) => field.env),
        ),
        ...KERNEL_HOST_VALUES,
      ]);
      this._declaredEnvKeys = [
        ...collectDeclaredEnvKeys(rootApplicationManifest as Record<string, any>),
        ...this._needEnvKeys,
      ];
      const shapeOf = (entry: NeedTableEntry) => this.needShapeOf(entry);
      // An answer the resolver gives is the host's fifth source: it is decoded
      // like the environment's text, and never written to the environment.
      // The dimensions resolved already decided the expansion; they are handed
      // on by name so nothing is read or asked twice.
      registerModuleInputShapes(rootApplicationManifest as Record<string, unknown>, this.sharedSchemaValidator, (id) =>
        this.registry.schemaForId(id),
      );
      const { variables, secrets, ports, help, needs } = await resolveApplicationInputs(
        rootApplicationManifest as Record<string, any>,
        this.env,
        this.sharedSchemaValidator,
        {
          demand: this.loaded.inputDemand!,
          inputs: withDimensionInputs(this._inputs, this._runningConfiguration?.inputs),
          argv: this.argv,
          needs: { entries: environment, shapeOf, kindNames: this.kindNames },
          assignPort: (port) => this.assignPort(port),
          releaseFreePorts: () => this.releaseFreePorts(),
          // Asked about a busy default only where a person can answer: the root, with a resolver.
          ...(inputResolver && !this._inputs?.child
            ? { portInUse: (port: ApplicationPortDeclaration, number: number) => isPortInUse(port, number, this.logging.kernelLogger()) }
            : {}),
        },
        inputResolver,
      ).catch((error: unknown) => {
        throw this._inputs?.child ? childInputRefusal(error, this._inputs.child) : error;
      });
      if (help !== undefined) {
        this._applicationHelp = help;
        return;
      }
      const fromEnvironment = needs ?? new Map<string, Record<string, unknown> | null>();
      // Every durable directory read from the environment is checked before any
      // resource initializes: first that the state directory strands no files a
      // fresh directory would replace, then that each one is usable.
      // A need supplied by name is no host value's to answer.
      const supplied = suppliedNeedEntries(environment, this._inputs);
      const unsupplied = environment.filter((entry) => !supplied.has(entry));
      const stateAnswers = stateDirectoryAnswers(unsupplied, this.env);
      // A directory another configuration's need or application names is no orphan.
      const named = this.loaded.needsAcrossConfigurations ?? this.loaded.needTable;
      const { orphans } = scanStateDirectory(this.env, stateAnswers, named?.entries ?? [], named?.applications ?? []);
      for (const orphan of orphans) {
        this.logging.kernelLogger().warn(
          orphan.startsWith("apps/")
            ? `${STATE_DIR_HOST_VALUE} holds '${orphan}', which no application of this one names — left ` +
                `by a renamed instance or import alias, or by another application sharing the state ` +
                `directory. Nothing is moved or deleted.`
            : `${STATE_DIR_HOST_VALUE} holds '${orphan}', which no ${DURABLE_DIRECTORY_TYPE} need of this ` +
                `application names — left by a renamed need or import alias, or by another application ` +
                `sharing the state directory. Nothing is moved or deleted.`,
          { "telo.diagnostic.code": "NEED_ORPHANED" },
        );
      }
      createApplicationDirectories(this.env, this.loaded.needTable?.applications ?? []);
      refuseUnusableDirectories([
        ...environmentDirectories(unsupplied, fromEnvironment, stateAnswers),
        ...environmentDirectories([...supplied], fromEnvironment, new Map()).map((directory) => ({
          ...directory,
          source: `the value supplied by name by ${inputSupplier(this._inputs)}`,
        })),
      ]);
      // A library's need is bound by the import that reaches it; the root's own
      // are bound here, before anything that could read or forward one exists.
      setEnvironmentNeeds(this.rootContext, fromEnvironment);
      for (const entry of environment) {
        if (entry.via) continue;
        const values = fromEnvironment.get(entry.path.join("."));
        const shape = shapeOf(entry);
        const manifest = normalizedManifests.find(
          (m) => isInjectedDeclaration(m) && m.metadata?.name === entry.need.name,
        );
        // The table refused an unresolved type and the read refused an unmet
        // need, so each of these is there for every need still standing.
        if (values === undefined || !shape || !manifest) {
          throw new Error(
            `Need '${entry.need.name}' of the application reached binding without ` +
              `${values === undefined ? "a value read for it" : !shape ? "a resolved need type" : "its declaration"}.`,
          );
        }
        // A need with nothing set that is not optional is one this
        // configuration does not require: the read refused every other.
        this.rootContext.bindNeed(
          entry.need.name,
          values === null
            ? null
            : { manifest, fulfilment: needFulfilment(entry.need.type!, shape, values) },
          values === null && !entry.need.optional,
        );
      }
      if (this._needEnvKeys.size > 0) {
        this.controllerEnv = createLockedEnv(
          this.env as NodeJS.ProcessEnv,
          this._needEnvKeys,
          this.warnContextEnvRead,
        );
      }
      const declared = rootApplicationManifest as {
        variables?: Record<string, unknown>;
        secrets?: Record<string, unknown>;
      };
      this.rootContext.declaredVariables = new Set(Object.keys(declared.variables ?? {}));
      const rootView = this.rootContext.analysisView ?? this.registry;
      const inputShapeOf = (id: string) => this.shapeIn(rootView, id);
      if (Object.keys(variables).length > 0) {
        const bound = normalizeModuleInputs(variables, declared.variables ?? {}, inputShapeOf);
        this.rootContext.setVariables(bound);
        // A variable is not secret, but a value of a type with sensitive members (a URL
        // carrying a password) holds one, so its text and that member are redacted,
        // wherever it sits inside the variable.
        this.rootContext.addRedactedValues(redactedTextsWithin(bound));
      }
      if (Object.keys(secrets).length > 0) {
        const bound = normalizeModuleInputs(secrets, declared.secrets ?? {}, inputShapeOf);
        this.rootContext.setSecrets(bound);
        // A secret is redacted whole only at its top level; one of such a type nested
        // inside it is redacted by its text and sensitive members.
        this.rootContext.addRedactedValues(redactedTextsWithin(bound));
      }
      if (Object.keys(ports).length > 0) {
        this.rootContext.setPorts(ports);
      }
      this.rootContext.addRedactedValues(this.hostRedactedValues);
      const portDecls = new Map(readApplicationPorts(rootApplicationManifest).map((port) => [port.name, port]));
      this._declaredPortNames = [...portDecls.keys()];
      // Refused here, before anything initializes: an address with no host, and
      // two addresses no host could route apart.
      const addresses = resolveAddresses(environment, (entry) =>
        fromEnvironment.get(entry.path.join(".")),
      );
      this._addresses = addresses;
      const publicUrls = publicUrlsByPort(addresses);
      this._resolvedPorts = Object.entries(ports).map(([name, port]) => {
        const declared = portDecls.get(name)!;
        return {
          name,
          port,
          protocol: declared.protocol,
          transport: declared.transport,
          exposure: declared.exposure,
          ...(publicUrls.has(name) ? { publicUrls: publicUrls.get(name)! } : {}),
          ...this.heldSocketOf(name, port, declared.transport),
        };
      });
      // After assignment, before any controller runs: a held socket nothing can claim.
      const undeclared = undeclaredListenerRefusal(this._resolvedPorts, this.loaded.undeclaredListeners, portDecls);
      if (undeclared) throw undeclared;

      this.applyLoggingConfig(rootApplicationManifest as Record<string, any>);
      this.listSinks(rootApplicationManifest as Record<string, any>);
      this.listCatalogs(rootApplicationManifest as Record<string, any>);
      this.resolveApplicationTimeZone(rootApplicationManifest as Record<string, any>);
      this.expandBootEntries(rootApplicationManifest as Record<string, any>);
    }
  }

  /**
   * The root Application's boot entries with their creation-time fields — an
   * inline entry's `timeout` and retry policy — read as a resource's are: a
   * plain-encoded literal (`timeout: 5s`) decoded, an expression evaluated once,
   * at load, in the root scope, as `logging:` is, each result held to its slot.
   * `when` and `inputs` stay the boot runner's, evaluated per entry.
   */
  private expandBootEntries(rootApplicationManifest: Record<string, any>): void {
    const targets = rootApplicationManifest["targets"];
    const applicationSchema = this.registry.effectiveKind("Telo.Application")?.schema as
      | Record<string, any>
      | undefined;
    if (!Array.isArray(targets) || !applicationSchema) return;
    const schemaForRef = (ref: string) =>
      (this.sharedSchemaValidator.getSchema(ref) as Record<string, any> | undefined) ?? this.registry.schemaForId(ref);
    // In place: the boot runner already holds this list.
    decodePlainLiterals(targets, applicationSchema.properties.targets, schemaForRef, applicationSchema);
    const sites = celEvalSites(applicationSchema, this.registry.shapeLookup);
    const written = { targets };
    if (stepBodyCompilePlaces(written, sites).length === 0) return;
    const expanded = this.rootContext.expandCreationFields(written, sites, []);
    refuseMistypedResults(
      targets,
      expanded.targets,
      applicationSchema.properties.targets,
      this.sharedSchemaValidator,
      (path, problem) => new RuntimeError("ERR_MANIFEST_VALIDATION_FAILED", `${path} ${problem}.`),
      { root: applicationSchema, prefix: "targets" },
    );
    this.rootContext.setTargets(expanded.targets as BootTarget[], rootApplicationManifest as ResourceManifest);
  }

  /** The instances the root Application's sink lists name, by local name. Read
   *  once at load, when every entry's `when` is evaluated with the rest of its
   *  block; a resource is attached right after it is created. */
  private listedSinks = new Map<string, ListedSink[]>();
  /** Listed instances an import exports, attached once the graph is up. */
  private importedListedSinks: ListedSink[] = [];
  /** How to detach an imported sink — run first at teardown, since the library
   *  that owns the instance unwinds it in its own cascade. */
  private importedSinkDetachers: Array<() => Promise<void>> = [];

  private listSinks(rootApplicationManifest: Record<string, any>): void {
    this.listedSinks = new Map();
    this.importedListedSinks = [];
    const logging = rootApplicationManifest["logging"];
    const tracing = rootApplicationManifest["tracing"];
    const metrics = rootApplicationManifest["metrics"];
    const metricsBlock = metrics === undefined ? undefined : this.expandRootBlock("metrics", metrics);
    const listed = [
      ...readListedSinks("logging", logging === undefined ? undefined : this.expandRootBlock("logging", logging)),
      ...readListedSinks("tracing", tracing === undefined ? undefined : this.expandRootBlock("tracing", tracing)),
      ...readListedSinks("metrics", metricsBlock),
    ];
    this.configureMeter(rootApplicationManifest, metricsBlock);
    this.meter.enabled = listed.some((entry) => entry.list === "metrics" && entry.attach);
    for (const sink of listed) {
      if (sink.alias !== undefined) {
        this.importedListedSinks.push(sink);
        continue;
      }
      const forName = this.listedSinks.get(sink.name) ?? [];
      forName.push(sink);
      this.listedSinks.set(sink.name, forName);
    }
  }

  /**
   * The root Application's `metrics.views`, each refused when the kernel cannot
   * apply it (`ERR_METRIC_VIEW_INVALID`, the static `METRIC_VIEW_INVALID`'s
   * reader), and the resource attributes every batch carries.
   */
  private configureMeter(rootApplicationManifest: Record<string, any>, block: unknown): void {
    const views = (block as { views?: unknown } | undefined)?.views;
    const list = Array.isArray(views) ? (views as Record<string, unknown>[]) : [];
    const problems = list.flatMap((view, index) =>
      metricViewProblems(view).map((problem) => `metrics.views[${index}] ${problem.message}`),
    );
    if (problems.length > 0) {
      throw new RuntimeError("ERR_METRIC_VIEW_INVALID", `${problems.join("; ")}.`);
    }
    this.meter.configure(list);
    const metadata = (rootApplicationManifest.metadata ?? {}) as { name?: unknown; version?: unknown };
    this.meter.setResource({
      ...(typeof metadata.name === "string" ? { "service.name": metadata.name } : {}),
      ...(typeof metadata.version === "string" ? { "service.version": metadata.version } : {}),
      "service.instance.id": this.kernelInstanceId,
    });
  }

  /** A meter creating instruments under the scope of the module whose identity
   *  is `module`: its name, at its version when it declares one — OTel's scope
   *  identity, so two modules sharing a name and version share one scope.
   *  `ctx.meter` passes the module declaring the resource, `ctx.controllerMeter`
   *  the one declaring its kind. */
  meterForModule(module: string): Meter {
    const version = (this.loaded.moduleDocuments.get(module)?.metadata as { version?: unknown } | undefined)?.version;
    return this.meter.meterFor({
      name: this.registry.moduleNameOf(module),
      ...(typeof version === "string" ? { version } : {}),
    });
  }

  /** The identity of the module declaring `kind`, read off its registered
   *  definition — never its spelling, which an alias or a re-export changes. */
  moduleIdentityDeclaringKind(kind: string | undefined, registry: AnalysisRegistry = this.registry): string {
    const definition = kind === undefined ? undefined : registry.resolveDefinition(kind);
    const module = (definition?.metadata as { module?: unknown } | undefined)?.module;
    if (typeof module === "string" && module) return module;
    throw new RuntimeError(
      "ERR_FATAL",
      `No registered definition of kind '${kind ?? "(none)"}' names the module declaring it.`,
    );
  }

  /** The root Application's `timeZone:`, resolved at load. */
  private timeZone = DEFAULT_TIME_ZONE;

  private resolveApplicationTimeZone(rootApplicationManifest: Record<string, any>): void {
    const written = rootApplicationManifest["timeZone"];
    this.timeZone = applicationTimeZone(
      String((rootApplicationManifest.metadata as { name?: string } | undefined)?.name ?? "(unnamed)"),
      written,
      written === undefined ? undefined : this.rootContext.expandWith(written, {}),
      rootApplicationManifest["variables"],
    );
  }

  /** `ctx.resolveTimeZone`, logging each rejected candidate on the asking resource's `log`. */
  resolveTimeZone(candidates: readonly TimeZoneCandidate[], log: Logger): string {
    return resolveTimeZone(candidates, this.timeZone, log);
  }

  /** The root Application's `translations.catalogs`, read at load, and its `lang:`. */
  private listedCatalogs: ListedCatalog[] = [];
  private translationFallback = UNDETERMINED_LANGUAGE;
  /** The layered set, built once every listed catalog exists. */
  private translationSet: TranslationSet | undefined;

  private listCatalogs(rootApplicationManifest: Record<string, any>): void {
    this.listedCatalogs = readListedCatalogs(rootApplicationManifest["translations"]);
    this.translationFallback = recordLangOf(moduleLangOf(rootApplicationManifest));
    this.translationSet = undefined;
  }

  /** `ctx.translations` per resolved kind, which decides what `keyed()` answers. */
  private readonly translationViews = new Map<string | undefined, ApplicationTranslations>();

  /** The translations as a caller that is no resource reads them: `keyed()` answers nothing. */
  get translations(): ApplicationTranslations {
    return this.translationsFor(undefined);
  }

  /** `ctx.translations` for a resource of `kind` (canonical; undefined for none). */
  translationsFor(kind: string | undefined): ApplicationTranslations {
    let view = this.translationViews.get(kind);
    if (view) return view;
    const kernel = this;
    view = {
      get fallback(): string {
        return kernel.translationFallback;
      },
      languages: () => kernel.layeredTranslations().languages,
      negotiate: (preferences) => kernel.layeredTranslations().negotiate(preferences),
      translate: (lang, text) => kernel.layeredTranslations().translate(lang, text),
      translateAll: (lang, texts) => {
        const set = kernel.layeredTranslations();
        return texts.map((text) => set.translate(lang, text));
      },
      keyed: () => {
        const sources = kernel.keyedSourcesOf(kind);
        if (sources.length === 0) return Object.freeze({});
        const set = kernel.layeredTranslations();
        return Object.freeze(Object.fromEntries(sources.map((source) => [source.kind, set.keyed(source)])));
      },
    };
    this.translationViews.set(kind, view);
    return view;
  }

  /** The keyed sets `kind` shows — named in `x-telo-text-keys` by its own schema
   *  root or the nearest along `extends` naming any, resolved in the declaring
   *  definition's module — each with its source wording in its module's language. */
  private keyedSourcesOf(kind: string | undefined): KeyedSource[] {
    const definition = kind === undefined ? undefined : this.registry.resolveDefinition(kind);
    const declarer = textKeysDeclarer(definition, this.scopedDefResolver());
    if (!declarer) return [];
    return textKeysOf(declarer.schema).map((named) => {
      const set = this.registry.resolveDefinitionIn(named, declarer.metadata.module);
      const shape = keyedTranslationsOf(set);
      if (!set || !shape) {
        throw new RuntimeError(
          "ERR_TEXT_KEYS_INVALID",
          `${kind} declares 'x-telo-text-keys' naming '${named}', which names no kind a ` +
            `'Telo.KeyedTranslations' document declares.`,
        );
      }
      return {
        kind: canonicalKindOf(set),
        lang: recordLangOf(this.moduleLang((set.metadata as { source?: string }).source)),
        keys: shape.keys,
      };
    });
  }

  /**
   * The layered set over the listed catalogs' instances. A catalog not created
   * yet raises the deferral Phase-5 injection raises for it, so a controller
   * asking during startup is retried once it exists.
   */
  private layeredTranslations(): TranslationSet {
    if (this.translationSet) return this.translationSet;
    const catalogs = this.listedCatalogs.map((listed) => {
      const instance = resolveReference(
        { name: listed.name, ...(listed.alias !== undefined ? { alias: listed.alias } : {}) },
        (name, alias) => this.rootContext.injectionInstance(name, alias),
        (name) => this.rootContext.injectionPending(name),
      );
      const written = `${listed.alias !== undefined ? `${listed.alias}.` : ""}${listed.name}`;
      const declaration = declarationOfInstance(instance);
      if (!instance || !declaration) {
        throw new RuntimeError(
          "ERR_REF_UNRESOLVED",
          `${listed.entry} names '${written}', which is no resource this application declares or imports.`,
        );
      }
      if (!this.extendsTranslations(declaration)) {
        throw new RuntimeError(
          "ERR_REFERENCE_KIND_MISMATCH",
          `${listed.entry} names '${written}', a ${this.printedKindOf(declaration)}: a catalog must be of a kind ` +
            `extending Telo.Translations, such as Telo.TextTranslations.`,
        );
      }
      const configuration = receivedConfigurationOf(declaration);
      const keyedSet = keyedSetOf(
        this.registry.resolveDefinitionIn(
          String(declaration.kind),
          (declaration.metadata as { module?: string } | undefined)?.module,
        ),
        (kind, module) => this.registry.resolveDefinitionIn(kind, module),
      );
      return {
        lang: String(configuration.lang),
        configuration,
        ...(keyedSet ? { keyedSet: canonicalKindOf(keyedSet) } : {}),
      };
    });
    return (this.translationSet = new TranslationSet(this.translationFallback, catalogs, BUILTIN_CATALOGS));
  }

  /** True when a declaration's kind is `Telo.Translations` or reaches it through `extends`. */
  private extendsTranslations(declaration: ResourceManifest): boolean {
    const seen = new Set<string>();
    let definition = this.registry.resolveDefinitionIn(
      String(declaration.kind),
      (declaration.metadata as { module?: string } | undefined)?.module,
    );
    while (definition) {
      const kind = `${definition.metadata.module}.${definition.metadata.name}`;
      if (kind === "Telo.Translations") return true;
      if (seen.has(kind) || typeof definition.extends !== "string") return false;
      seen.add(kind);
      definition = this.registry.resolveDefinitionIn(definition.extends, definition.metadata.module);
    }
    return false;
  }

  /** Attach `sink` to the destination its list feeds; a metric sink is collected
   *  at the `interval` and in the temporality its `configuration` holds. */
  private attachSink(listed: ListedSink, sink: AttachableSink, configuration: Record<string, unknown> | undefined): void {
    if (listed.list === "logging") this.logging.pipeline.attach(sink as unknown as LogSinkInstance);
    else if (listed.list === "tracing") this.tracer.attach(sink as unknown as TraceSinkInstance);
    else if (!this.metricExports.has(sink)) {
      this.metricExports.set(
        sink,
        new MetricExport(this.meter, sink as unknown as MetricSinkInstance, metricSinkSettings(configuration), this.clockSource, (sinkId, error, points) => {
          this.logging
            .kernelLogger()
            .error(`metric sink "${sinkId}" failed to accept a batch`, { "telo.sink.id": sinkId }, { error });
          this.logging.recordDrop(sinkId, "sink_error", points);
        }),
      );
    }
  }

  /**
   * Every metric sink receives the batch of its last interval, flushed, before
   * any resource unwinds: a sink is unwound last, after what it writes into (a
   * store's connection), so its own undo only closes it.
   */
  private async finishMetricExports(): Promise<void> {
    for (const [sink, exported] of [...this.metricExports]) {
      this.metricExports.delete(sink);
      await exported.stop();
      const instance = sink as unknown as MetricSinkInstance;
      try {
        await instance.flush();
      } catch (error) {
        this.logging
          .kernelLogger()
          .error(`metric sink "${instance.sinkId}" failed to flush its last interval`, { "telo.sink.id": instance.sinkId }, { error });
      }
    }
  }

  /** Detach `sink`; a log sink, already flushed, first receives the drop reports owed, a metric sink the
   *  batch of its last interval. */
  private async detachSink(listed: ListedSink, sink: AttachableSink): Promise<void> {
    if (listed.list === "logging") {
      const logSink = sink as unknown as LogSinkInstance;
      this.logging.pipeline.reportDrops(logSink);
      // `close()` is promised to follow the last flush.
      await logSink.flush();
      this.logging.pipeline.detach(logSink);
    } else if (listed.list === "tracing") this.tracer.detach(sink as unknown as TraceSinkInstance);
    else {
      const exported = this.metricExports.get(sink);
      this.metricExports.delete(sink);
      await exported?.stop();
    }
  }

  /**
   * Attach a just-created root resource to every list whose entry names it and
   * holds, as one effect of its create frame: the undo flushes, detaches and
   * closes it. Attaching at creation is what lets a sink receive records from
   * the moment it exists, rather than only once the whole graph is up.
   *
   * A sink nothing attaches — unlisted, or listed with `when: false` — is inert,
   * and its undo only releases what it opened.
   */
  private async attachListedSink(
    evalContext: IEvaluationContext,
    resource: ResourceManifest,
    definition: ResourceDefinition | undefined,
    instance: ResourceInstance,
    ctx: ResourceContext,
  ): Promise<void> {
    const name = resource.metadata?.name as string | undefined;
    const listed =
      evalContext === this.rootContext && name !== undefined ? this.listedSinks.get(name) : undefined;
    const attaching = (listed ?? []).filter((entry) => entry.attach);
    if (attaching.length === 0) {
      const closable = instance as { close?: () => Promise<void> };
      const role = this.registry.effectiveKindOf(definition)?.role;
      if (entryPointOf(role) === "write" && typeof closable.close === "function") {
        await ctx
          .effect("unattached sink", async () => ({ result: undefined, inverse: () => closable.close!() }))
          .perform();
      }
      return;
    }
    const sink = assertSinkContract(instance, attaching[0]!);
    for (const entry of attaching.slice(1)) assertSinkContract(instance, entry);
    await ctx
      .effect("sink", async () => {
        const configuration = receivedConfigurationOf(resource) as Record<string, unknown>;
        for (const entry of attaching) this.attachSink(entry, sink, configuration);
        return {
          result: sink,
          inverse: async () => {
            for (const entry of attaching) if (entry.list === "metrics") await this.detachSink(entry, sink);
            await sink.flush();
            for (const entry of attaching) if (entry.list !== "metrics") await this.detachSink(entry, sink);
            await sink.close();
          },
        };
      })
      .perform();
  }

  /** How many log sinks the root Application attaches. Zero means the runtime
   *  behaves as if a single `Telo.ConsoleSink` were declared, so a runtime never
   *  has zero destinations. */
  private attachedLogSinkCount(): number {
    const all = [...[...this.listedSinks.values()].flat(), ...this.importedListedSinks];
    return all.filter((entry) => entry.list === "logging" && entry.attach).length;
  }

  /** Attach the listed instances an import exports, once the graph is up. */
  private attachImportedSinks(): void {
    for (const entry of this.importedListedSinks) {
      if (!entry.attach) continue;
      const instance = this.rootContext.resolveImportedInstance(entry.alias!, entry.name);
      const sink = assertSinkContract(instance, entry);
      const declaration = declarationOfInstance(instance);
      this.attachSink(entry, sink, declaration ? receivedConfigurationOf(declaration) : undefined);
      this.importedSinkDetachers.push(async () => {
        if (entry.list === "metrics") await this.detachSink(entry, sink);
        await sink.flush();
        if (entry.list !== "metrics") await this.detachSink(entry, sink);
      });
    }
  }

  /**
   * Adopt the manifest's `logging:` block — §12.3's handover from the bootstrap
   * default to the declared configuration.
   *
   * Deliberately runs *after* `variables` / `secrets` resolve, because the only
   * sanctioned way to derive a level from the host environment is a `variables:`
   * entry read with `!cel`: there is no `TELO_LOG_LEVEL`, so the expression must
   * have something to resolve against by the time it is evaluated.
   *
   * Manifest secrets are handed to the pipeline here so they redact with no
   * configuration at all (§14) — the same set, cascading down the same import
   * graph, that supplies the scope threshold.
   */
  private applyLoggingConfig(rootApplicationManifest: Record<string, any>): void {
    const raw = rootApplicationManifest["logging"];
    if (raw === undefined) {
      this.logging.applyRootConfig(undefined, this.rootContext.secretValues);
      return;
    }
    const expanded = this.expandRootBlock("logging", raw) as LoggingManifestBlock;
    this.logging.applyRootConfig(expanded, this.rootContext.secretValues);
  }

  /**
   * One of the root Application's load-time blocks (`logging:`, `tracing:`),
   * expanded, with every expression result held to its slot's schema — before
   * anything the block names is created or attached. A `when` producing the
   * string `"false"` is refused here, never read as "not false".
   */
  private expandRootBlock(key: "logging" | "tracing" | "metrics", raw: unknown): unknown {
    const expanded = this.rootContext.expandWith(raw, {});
    const applicationSchema = this.registry.effectiveKind("Telo.Application")?.schema as
      | Record<string, any>
      | undefined;
    const slot = applicationSchema?.properties?.[key] as Record<string, any> | undefined;
    if (applicationSchema && slot) {
      refuseMistypedResults(
        raw,
        expanded,
        slot,
        this.sharedSchemaValidator,
        (path, problem) => new RuntimeError("ERR_MANIFEST_VALIDATION_FAILED", `${path} ${problem}.`),
        { root: applicationSchema, prefix: key },
      );
    }
    return expanded;
  }

  /**
   * Resolved inbound ports from the root Application's `ports:` block, available
   * after {@link load}. Each carries the resolved integer and its declared
   * protocol, transport and exposure; empty when the root declares no ports (or isn't an Application).
   * Surfaced so a host (e.g. the CLI inspection endpoint) can tell the debug UI
   * where the running app is reachable.
   */
  getResolvedPorts(): ReadonlyArray<ResolvedPort> {
    return this._resolvedPorts;
  }

  /** Every port the root Application declares, by name: its resolved entry, or
   *  `null` for one left unresolved. What a parent learns of a child. */
  portsByName(): Record<string, SdkResolvedPort | null> {
    const out: Record<string, SdkResolvedPort | null> = {};
    for (const name of this._declaredPortNames) out[name] = null;
    for (const { name, ...entry } of this._resolvedPorts) out[name] = entry;
    return out;
  }

  /** The root's address needs (`Telo.PublicUrl`, `Telo.PublicHostPattern`),
   *  resolved at load: each one's port, host or host pattern. */
  get addresses(): readonly ResolvedAddress[] {
    return this._addresses;
  }

  /**
   * Initialize every resource declared in the manifest. Does not run targets
   * and does not wait — returns as soon as the kernel is ready to accept
   * `invoke()` calls.
   *
   * Throws ERR_KERNEL_STATE_INVALID if `load()` was not called first, on
   * second call, or after teardown.
   */
  async boot(): Promise<void> {
    try {
      await this.bootResources();
    } catch (err) {
      this.listenerClaims?.startupFailed(err);
      this.assignedClaims.startupFailed(err);
      throw err;
    } finally {
      this.letGoOfLoading();
    }
  }

  /** Who holds the socket a resolved port is served from, and its address. */
  private heldSocketOf(
    name: string,
    port: number,
    transport: PortTransport,
  ): { address: string; suppliedBy: ListenerSupplier } | Record<string, never> {
    if (this.assignedPorts.get(name) === port) return { address: ASSIGNED_PORT_ADDRESS, suppliedBy: "kernel" };
    for (const source of this.claimSources) {
      const address = source.addressOf(port, transport);
      if (address !== undefined) return { address, suppliedBy: source.supplier };
    }
    return {};
  }

  private async bootResources(): Promise<void> {
    if (this._isTornDown) {
      throwInvalidState("boot", "kernel has been torn down");
    }
    if (this._bootCalled) {
      throwInvalidState("boot", "boot() already called");
    }
    if (this._entryUrl === undefined) {
      throwInvalidState("boot", "load() has not been called");
    }
    if (this._applicationHelp !== undefined) {
      throwInvalidState(
        "boot",
        "load() answered --help and resolved none of the application's inputs — print applicationHelp instead of booting",
      );
    }
    this._bootCalled = true;

    // Make a CEL integer JSON-serializable before any controller runs. CEL
    // models `int` as int64 (a JS BigInt here), and `JSON.stringify` throws on
    // one — so every JSON boundary a manifest can reach, in this kernel and in
    // any module, needs the answer installed before the first value crosses it.
    // Process-global and idempotent, like the env guardrail below.
    enableBigIntJson();

    // Lock the ambient host environment before any controller runs: a key the
    // manifest binds via `variables`/`secrets`/`ports` must be read through
    // `ctx.env` or the declared binding, never the raw `process.env` var. Every
    // other key passes through. Only real runs reach boot() — analyzeOnly loads
    // return earlier — so analysis/editor are unaffected. The denied set is
    // process-global and additive across the kernels a host builds in one
    // process; a child application has a process, and a guardrail, of its own.
    lockControllerEnv(this._declaredEnvKeys, (key) => {
      if (this._needEnvKeys.has(key)) {
        this.warnNeedEnvRead("process.env", key);
        return;
      }
      this.logging
        .kernelLogger()
        .warn(
          `controller read process.env.${key} directly — ${key} is a declared binding; ` +
            `read it through ctx.env or its variable/secret, not raw process.env.`,
          { "telo.env.key": key },
          { eventName: "telo.env.declared_binding_bypassed" },
        );
    });

    // Call register hooks for controllers actually loaded at this point (built-ins).
    // User-module kinds load their controllers during Phase 3 (Telo.Definition.init),
    // and registerController() fires their register hook there.
    for (const kind of this.controllers.getControllerKinds()) {
      const controller = this.controllers.getController(kind);
      if (controller.register) {
        await controller.register(this.createControllerContext(`controller:${kind}`));
      }
    }

    // Phase 3+4: reference validation, cycle detection, and topo sort
    const {
      diagnostics: refErrors,
      order,
      cycleError,
    } = this.analyzer.prepare(this.loaded.staticManifests, this.registry);
    if (refErrors.length > 0) {
      throw new RuntimeError(
        "ERR_MANIFEST_VALIDATION_FAILED",
        "Manifest validation failed",
        refErrors.map(staticDiagnosticToRuntime),
      );
    }
    if (cycleError) {
      throw new RuntimeError("ERR_CIRCULAR_DEPENDENCY", cycleError);
    }

    // Phase 5: sort pending resources into topo order so injection always finds
    // initialized dependencies, then run the init loop.
    if (order) {
      this.rootContext.setInitOrder(order);
    }

    await this.eventBus.emit("Kernel.ResourceInitializationStarting", {});
    await this.rootContext.initializeResources();
    this.attachImportedSinks();
    this.indexCoReferrers();

    // Every declared sink has now attached, so the bootstrap buffer has done its
    // job. A consumer connecting later — the debug wire — wants the live stream,
    // not the whole process history, so replay stops here rather than persisting
    // for the process lifetime. The sink-counting and the tree walk are logging
    // logic, so they live on KernelLogging; the kernel just hands it the graph.
    this.logging.sealBootstrap(this.attachedLogSinkCount());
    this.exportStartupSpan();

    await this.eventBus.emit("Kernel.Initialized", {});

    this._isBooted = true;
  }

  /** The `startup <application name>` span, from the start time to now. Built only
   *  when a trace sink is attached; with none it is never created. */
  private exportStartupSpan(): void {
    if (!this.tracer.exporting) return;
    const record = spanRecordOf({
      name: `startup ${this._appName ?? "application"}`,
      traceId: this.tracer.newTraceId(),
      spanId: this.tracer.next(),
      parentSpanId: undefined,
      startTime: this.startedAt,
      endTime: nowUnixNano(),
      outcome: "ok",
      attributes: {},
    });
    if (record) this.tracer.finish(record);
  }

  /** Every module context's resolved logging configuration, keyed by its dotted
   *  import-alias path. Delegates to {@link KernelLogging.scopesFrom}; see there
   *  for what §12.2 uses it for. */
  loggingScopes(): Map<string, ScopeConfig> {
    return this.logging.scopesFrom(this.rootContext);
  }

  /**
   * Run the manifest's `targets` (services, tasks and operations).
   * Emits Kernel.Starting before, Kernel.Started after.
   *
   * Throws ERR_KERNEL_STATE_INVALID if called before `boot()` completes, after
   * teardown, or a second time.
   */
  async runTargets(): Promise<void> {
    if (this._isTornDown) {
      throwInvalidState("runTargets", "kernel has been torn down");
    }
    if (!this._isBooted) {
      throwInvalidState("runTargets", "boot() has not completed");
    }
    if (this._targetsRan) {
      throwInvalidState("runTargets", "runTargets() already called");
    }
    this._targetsRan = true;

    // The runtime names itself: a runner passes this on, and an editor compares
    // it with the version it asked to run on.
    await this.eventBus.emit("Kernel.Starting", {
      telo: TELO_RUNTIME_VERSION,
      configuration: { ...(this._runningConfiguration?.configuration ?? {}) },
    });
    try {
      await this.rootContext.runTargets(this.bootCancellation.context, this._appName, this.traceParent);
    } catch (err) {
      this.listenerClaims?.startupFailed(err);
      this.assignedClaims.startupFailed(err);
      throw err;
    }
    this.endListenerStartup();
    this.readinessListener?.set("ready");
    await this.eventBus.emit("Kernel.Started", {});
  }

  /** Startup is over: a socket the host or this kernel holds that no server
   *  claimed is refused from now on — a host's answer `503`, an assigned one is
   *  closed — and warned about by its port key. */
  private endListenerStartup(): void {
    for (const source of [this.listenerClaims, this.assignedClaims]) {
      if (!source) continue;
      for (const { port, transport } of source.startupEnded()) {
        const keys = this._resolvedPorts
          .filter((resolved) => resolved.port === port && resolved.transport === transport)
          .map((resolved) => `ports.${resolved.name}`);
        const named = keys.length > 0 ? keys.join(", ") : "no port of the application";
        const kind = transport === "tcp" ? "socket" : "udp socket";
        const [socket, refusal] =
          source.supplier === "host" ? [`the host's ${kind}`, "answered 503"] : [`the ${kind} the kernel assigned`, "closed"];
        const what = transport === "tcp" ? `its connections are ${refusal}` : "its datagrams are dropped";
        this.logging
          .kernelLogger()
          .warn(
            `no server claimed ${socket} for port ${port} (${named}) by the end of startup — ` +
              `configure a server with that port to serve it; until one claims it, ${what}.`,
            {
              "server.port": port,
              "server.socket.supplied_by": source.supplier,
              ...(keys.length > 0 ? { "telo.port.key": keys.join(",") } : {}),
            },
            { eventName: "telo.listener.unclaimed" },
          );
      }
    }
  }

  /** `ctx.claimListener` (`Listener.Claim`): the socket held for `port` — this
   *  kernel's assigned one, an ancestor's, then the host's — or null when none is. */
  async claimListener(
    port: number,
    accept: (connection: HandedConnection) => void,
    holder: string,
  ): Promise<ClaimedListener | null> {
    const log = this.logging.kernelLogger();
    for (const source of this.claimSources) {
      const claim = await source.claim(port, accept, holder, log);
      if (claim) return claim;
    }
    return null;
  }

  /** `ctx.claimDatagramListener` (`Listener.Claim`, datagram form): the `udp`
   *  socket held for `port`, along the same chain, or null when none is; the
   *  socket's refusals to send are logged on `log`, the claiming resource's. */
  async claimDatagramListener(
    port: number,
    receive: (datagram: HandedDatagram) => void,
    holder: string,
    log: Logger,
  ): Promise<ClaimedDatagramListener | null> {
    for (const source of this.claimSources) {
      const claim = await source.claimDatagrams(port, receive, holder, log);
      if (claim) return claim;
    }
    return null;
  }

  /** The boot run's cancellation source, created on first access so a signal
   *  handler can cancel even before `runTargets()` begins. */
  private get bootCancellation(): CancellationSource {
    if (!this._bootCancellation) this._bootCancellation = createCancellationSource(this.clock.shifted);
    return this._bootCancellation;
  }

  /**
   * Cooperatively cancel the boot `targets` run. Not-yet-started targets are
   * refused at the dispatch gate; long-lived runnables and in-flight invoke
   * trees observe the token (`ctx.cancellation`) and stop early. Used by the
   * CLI's SIGINT/SIGTERM handler. Safe to call before or after `runTargets()`.
   */
  cancel(reason = "cancelled"): void {
    this.bootCancellation.cancel(reason);
  }

  /**
   * Wait for the reconcile in flight, which a stopping kernel starts nothing more
   * for, within a bound: a resource that never finishes initializing would keep
   * the application from ever stopping. What outlasts it goes on alone, creates
   * nothing more once its context is torn down, and is undone as it returns.
   */
  private async settleReconcile(reconciling: Promise<void>): Promise<void> {
    void this.childApplications.cancelAsked("the application that started it is stopping");
    this.cancel("the application is stopping");
    let disarm: (() => void) | undefined;
    const abandoned = new Promise<true>((resolve) => {
      disarm = this.clock.shifted.schedule(RECONCILE_SETTLE_TIMEOUT_MS, () => resolve(true));
    });
    if (await Promise.race([reconciling.then(() => false), abandoned])) {
      this.logging.kernelLogger().warn(
        `Stopped waiting for a reload after ${RECONCILE_SETTLE_TIMEOUT_MS} ms: a resource it starts has not finished initializing`,
        undefined,
        { eventName: "telo.reconcile.abandoned" },
      );
    }
    disarm?.();
  }

  /**
   * Tear down every initialized resource. Emits Kernel.Stopping before,
   * Kernel.Stopped after. Idempotent — second call is a no-op (does not
   * re-emit). Tolerates partial state — a boot() that threw mid-init still
   * cleans up whichever resources had initialized.
   */
  async teardown(): Promise<void> {
    if (this._isTornDown) return;
    this._isTornDown = true;
    // A hold nobody released keeps the process up no longer, however the teardown ends.
    this.dropIdleKeepAlive();
    this.readinessListener?.set("stopping");

    const earlyLoadsSettled = this.earlyControllerLoads.close();
    await this.eventBus.emit("Kernel.Stopping", {});
    for (const detach of this.importedSinkDetachers.splice(0)) await detach();
    await this.finishMetricExports();
    let teardownFailure: { error: unknown } | undefined;
    // What a reconcile is replacing settles first, then what it left finishing,
    // which holds resources still running.
    // What it only holds, waiting for the kernel that started this one, is dropped.
    this.reconcileGate?.discard();
    if (this.reconciling) await this.settleReconcile(this.reconciling);
    await this.retirements.finish();
    try {
      if (this.rootContext) {
        await this.rootContext.teardownResources();
      }
    } catch (error) {
      teardownFailure = { error };
    }
    // A child application outliving the resource that started it, and every
    // checker process, ends with this kernel.
    await this.childApplications.cancel("the application that started it is stopping");
    await this.processRuntime?.close();
    await earlyLoadsSettled;
    this.listenerClaims?.stopped();
    this.assignedClaims.stopped();
    // The assigned sockets close once every server serving one has let it go.
    const refused = await this.loadEffects.unwindAll();
    const recovery = refused.length > 0 ? assignedPortsRecoveryError(refused) : undefined;
    if (teardownFailure) {
      throw recovery
        ? new AggregateError([teardownFailure.error, recovery], "teardown failed, and so did closing the ports the load assigned")
        : teardownFailure.error;
    }
    // Sinks tear down last (they are pinned in the teardown order), so by this
    // point their own teardown has already flushed and closed them. This drains
    // anything emitted during teardown itself and reports outstanding drop
    // accounting, so a run that ends while still dropping does not lose its
    // final count (§10.4, §10.5).
    await this.logging.shutdown();
    // Drop the load-time graph so a teardown'd kernel doesn't pin every
    // manifest file's text in memory (LoadedFile retains the parsed
    // documents + the original YAML bytes). Reusing the kernel after
    // teardown is a hard error elsewhere, so this is purely a memory
    // hygiene step.
    this.loaded.graph = undefined;
    this.loaded.staticManifests = [];
    this.loaded.loadTimeManifests = [];
    this.loaded.loadTimeDocuments = [];
    this.loaded.analysis = undefined;
    this.coReferrers = undefined;
    // Work still waiting past the stop (an abandoned detached task's backoff) keeps nothing pending.
    this.clockSource.demote();
    try {
      await this.eventBus.emit("Kernel.Stopped", { exitCode: this._exitCode });
    } finally {
      await this.readinessListener?.close();
    }
    if (recovery) throw recovery;
  }

  /**
   * Convenience: boot → runTargets → waitForIdle → teardown. The try wraps
   * boot() and runTargets() too — init-time failures still drive teardown and
   * still emit Kernel.Stopping / Kernel.Stopped, matching pre-split semantics.
   */
  async start(): Promise<void> {
    try {
      await this.boot();
      await this.runTargets();
      await this.waitForIdle();
    } catch (err) {
      // Located while the declarations and the graph it is located against are
      // still loaded; teardown drops both.
      if (err !== null && typeof err === "object") {
        this.settledFailures.set(err, failureDiagnostics(err, this.loaded.graph));
      }
      throw err;
    } finally {
      await this.teardown();
    }
  }

  private readonly settledFailures = new WeakMap<object, RuntimeDiagnostic[]>();

  /**
   * The diagnostics a failure is reported with — those it carries, else one for
   * itself — each that left a dispatch carrying, beside its `location`, the
   * `origin` `locateDiagnostic` resolves against the loaded graph, when its place
   * is provably the one written. A failure `start()` raised is answered as it was
   * located before teardown.
   */
  failureDiagnostics(err: unknown): RuntimeDiagnostic[] {
    const settled = err !== null && typeof err === "object" ? this.settledFailures.get(err) : undefined;
    return settled ?? failureDiagnostics(err, this.loaded.graph);
  }

  /**
   * Invoke a Telo.Operation resource by `<kind>.<name>` (dot-form) or
   * `{ kind, name }`. Resolves through the root module context, so the same
   * dispatch, error path, and event emission that controller-to-controller
   * invokes use apply here too.
   */
  async invoke<TInputs = any, TOutput = any>(
    ref: string | { kind: string; name: string },
    inputs: TInputs,
    opts?: InvokeOptions,
  ): Promise<TOutput> {
    if (this._isTornDown) {
      throwInvalidState("invoke", "kernel has been torn down");
    }
    if (!this._isBooted) {
      throwInvalidState("invoke", "boot() has not completed");
    }
    const parsed = typeof ref === "string" ? parseRef(ref) : ref;
    const source = seedInvokeSource(this.clockSource, opts);
    try {
      return (await this.rootContext.invoke(
        parsed.kind,
        parsed.name,
        inputs,
        source?.context,
      )) as TOutput;
    } finally {
      source?.dispose();
    }
  }

  async emitRuntimeEvent(event: string, payload?: any): Promise<void> {
    await this.eventBus.emit(event, payload);
  }

  /**
   * URL of the entry manifest passed to `load()`, or `undefined` before
   * `load()` has been called. Used by controllers and the controller-loader
   * to anchor per-manifest install roots so every resource in the process
   * shares a single `node_modules` tree (and therefore one realpath for
   * `@telorun/sdk`).
   */
  getEntryUrl(): string | undefined {
    return this._entryUrl;
  }

  /** Every file the application reads — the modules, their partials and the
   *  local controller sources, those of the applications it runs included at
   *  any depth — as a watching host must watch them. Read through this kernel's
   *  loader, so what a refused load read is found too. */
  async applicationFiles(): Promise<ApplicationFiles> {
    if (this._entryUrl === undefined) throwInvalidState("applicationFiles", "load() has not been called");
    const files = await readApplicationFiles(this._entryUrl, this.loader);
    for (const source of files.texts.keys()) this.filesReadBeside.add(source);
    return files;
  }

  /** The files the loader read since the last reconcile for something other than
   *  what runs: a refused load's, and those a host asked for. */
  private readonly filesReadBeside = new Set<string>();

  /** The npm install BASE for this load (`<cache-root>/npm`), threaded to the
   *  controller loader so it doesn't re-derive it from the entry URL. The base
   *  holds one root per (entry path, host platform); the loader picks which one
   *  this runner uses, so two runners over one workspace — a host and a
   *  bind-mounting container — never share a tree whose `package.json` can only
   *  be true for one of them. */
  getInstallRoot(): string | undefined {
    return this._cacheRoot ? `${this._cacheRoot}/npm` : undefined;
  }

  /** The `.telo` cache root resolved for this load. The bundle loader builds a
   *  local module's controller source under it; `null`/`undefined` when the load
   *  resolved no cache root (a memory-source manifest, an explicit opt-out). */
  getCacheRoot(): string | undefined {
    return this._cacheRoot ?? undefined;
  }

  /** Whether this kernel writes to its cache root (`writeCache`), which a child it starts inherits. */
  get writesCache(): boolean {
    return this._produceOptions?.writeCache ?? true;
  }

  /**
   * Read every loaded module's owner manifest once, and build from it the two
   * things a controller resolution needs: the module's artifact, and the sibling
   * libraries its bundles import by bare specifier.
   *
   * Here, and not inside a controller loader, because this is the only point
   * where both halves are in hand: the **pinned** ref the importer wrote
   * (`requestedUrl`, integrity fragment included) and the manifest text that has
   * already been verified against it. A loader sees only the canonical base URI,
   * which carries no `#sha256-`, so a loader that fetched for itself would have
   * to re-read the index off the cache directory — verification downgraded from
   * "anchored at the importer's pin" to "trust whatever is on disk".
   *
   * Keyed by canonical `source`, which is what a definition's `metadata.source`
   * carries, so a controller resolution can find its module's artifact.
   *
   * The trigger is "this manifest carries a `layers:` index", never "its source
   * maps to a cache path". Those differ the moment the cache is warm:
   * `LocalManifestCacheSource` serves a hit as a `file://` URL into
   * `.telo/cache/manifests/`, which no transport claims, so deriving the directory from
   * `source` yields nothing and every OCI module would silently lose its artifact
   * on the second and every later run — taking lazy asset materialization with it.
   * The **pinned** `requestedUrl` survives a cache hit, so placement is derived
   * from that, with a local `source` resolving to its own directory.
   */
  private buildModuleArtifacts(graph: LoadedGraph, manifestsDir: string | undefined): void {
    const transports = defaultTransportRegistry();
    const entryDir = this._entryUrl ? resolveEntryDir(this._entryUrl) ?? "" : "";
    // The same pre-anchor root `LocalManifestCacheSource` falls back to. Layers
    // live beside the cached manifest, so both halves have to look in the same
    // place or an offline upgrade resolves a manifest from disk and then fetches
    // its controllers.
    const legacyDir = legacyManifestsDirFallback(entryDir, manifestsDir ?? null);
    // Parsed once per module and shared with the sibling-library join below: a
    // `telo.yaml` is a large multi-document file, and re-reading each target's
    // once per import edge put dozens of redundant full-YAML parses on the boot
    // path of every standard-library app.
    const owners = new Map<string, OwnerManifest>();
    const directories = moduleDirectoriesOf(graph, entryDir, manifestsDir, legacyDir, transports);
    for (const [, module] of graph.modules) {
      const file = module.owner;
      if (owners.has(file.source)) continue;
      const owner = ownerManifestOf(file.manifests.find((m) => m && isModuleKind(m.kind)));
      owners.set(file.source, owner);
      const moduleDir = directories.get(file.source) ?? null;
      const artifact = moduleArtifactFor({
        pinnedRef: file.requestedUrl,
        layers: owner.layers,
        nativeDirectories: owner.nativeDirectories,
        moduleDir,
        transports,
        log: this.logging.kernelLogger(),
      });
      if (artifact) this.loaded.moduleArtifacts.set(file.source, artifact);
      else this.registerRemoteModule(file, moduleDir, manifestsDir, legacyDir);
      const native: NativeFileModule = {
        source: file.source,
        ...(owner.name !== undefined ? { name: owner.name } : {}),
        native: owner.native,
        sources: owner.sources,
        assetPatterns: owner.assetPatterns,
        browser: owner.browser,
      };
      const moduleDoc = file.manifests.find((m) => m && isModuleKind(m.kind));
      const identity = moduleIdentityOf(graph, module);
      if (identity !== undefined && moduleDoc) this.loaded.moduleDocuments.set(identity, moduleDoc);
      const lang = moduleLangOf(moduleDoc);
      for (const declaring of [file, ...module.partials]) {
        this.loaded.nativeFileModules.set(declaring.source, native);
        this.loaded.moduleLangs.set(declaring.source, lang);
      }
    }

    for (const [source, targets] of directImportSources(graph)) this.loaded.directImports.set(source, targets);

    // The sibling-library join is a pure function of the graph and these three
    // lookups; it lives beside the model it produces (`sibling-libraries.ts`).
    for (const [source, map] of buildSiblingLibraries(graph, {
      ownerManifests: owners,
      artifactFor: (source) => this.loaded.moduleArtifacts.get(source),
      directoryFor: (source) => directories.get(source),
      log: this.logging.kernelLogger(),
    })) {
      this.loaded.siblingLibraries.set(source, map);
    }
  }

  /** A module read over plain HTTP keeps its files in its home beside its cached
   *  manifest, indexed by that cache, or in a private scratch directory laid out
   *  the same way when there is no cache to live in. */
  private registerRemoteModule(
    file: { source: string; requestedUrl: string; text: string },
    moduleDir: string | null,
    manifestsDir: string | undefined,
    legacyDir: string | null,
  ): void {
    const manifestUrl = remoteManifestUrl(file.requestedUrl);
    if (!manifestUrl) return;
    const scratch = manifestsDir && moduleDir ? undefined : remoteModuleScratchDirectory(manifestUrl);
    const home = scratch ? scratch.directory : path.resolve(moduleDir!);
    const inLegacy = legacyDir !== null && home.startsWith(path.resolve(legacyDir) + path.sep);
    this.loaded.remoteModuleFiles.register(file.source, {
      manifestUrl,
      manifestDigest: contentDigest(file.text),
      home,
      indexRoot: scratch ? scratch.root : inLegacy ? legacyDir : manifestsDir!,
      ...(scratch ? { privateRoot: scratch.root } : {}),
    });
  }

  /** Where the load whoever asks works for finds its modules' controllers. */
  controllerSources(): ControllerSources {
    const state = this.loaded;
    return {
      entryUrl: this.getEntryUrl(),
      installRoot: this.getInstallRoot(),
      cacheRoot: this.getCacheRoot(),
      bundlePreparations: state.bundlePreparations,
      archives: this.archiveReader,
      artifactOf: (source) => (source ? state.moduleArtifacts.get(source) : undefined),
      librariesOf: (source) => (source ? state.siblingLibraries.get(source) : undefined),
      moduleOf: (source) => (source ? state.nativeFileModules.get(source) : undefined),
      moduleNameOf: (identity) => state.registry.moduleNameOf(identity),
    };
  }

  /** The artifact of the module whose manifest resolved from `source`, or
   *  `undefined` for a module with no fetchable payload (already on disk,
   *  manifest-only, or not cacheable). */
  getModuleArtifact(source: string | undefined): ModuleArtifact | undefined {
    return source ? this.loaded.moduleArtifacts.get(source) : undefined;
  }

  /**
   * Resolve a native file by name for a resource of `resolvedKind`, against the
   * module that declared that kind — the module whose controller is asking, and
   * whose artifact ships the file. A resource of a kind that inherits its
   * controller is created through its ancestor's kind, so the ancestor's module
   * answers there without a special case.
   */
  resolveNativeFile(
    resolvedKind: string | undefined,
    name: string,
    requester?: { owner: object; resource: string; holder?: Holder },
  ): Promise<string> {
    const uri = this.handOutNativeFile(resolvedKind, name);
    if (!requester) return uri;
    return uri.then((resolved) => {
      requester.holder?.embeds((files) => files.file(resolved, Date.now()));
      const byName = this.nativeFilesOfResource.get(requester.owner) ?? new Map<string, Set<string>>();
      this.nativeFilesOfResource.set(requester.owner, byName);
      const files = byName.get(requester.resource) ?? new Set<string>();
      byName.set(requester.resource, files);
      files.add(fileURLToPath(resolved));
      return resolved;
    });
  }

  /** The native files `resource`, owned by `owner`, was handed. */
  private nativeFilesHandedTo(owner: object, resource: string): HandedOutNativeFile[] {
    const handed: HandedOutNativeFile[] = [];
    for (const file of this.nativeFilesOfResource.get(owner)?.get(resource) ?? []) {
      const origin = this.nativeFilesHandedOut.get(file);
      if (origin) handed.push({ file, ...origin });
    }
    return handed;
  }

  private handOutNativeFile(resolvedKind: string | undefined, name: string): Promise<string> {
    const module = this.moduleDeclaringKind(resolvedKind);
    if (!module) {
      return Promise.reject(
        new RuntimeError(
          "ERR_NATIVE_FILE_UNAVAILABLE",
          `Cannot resolve native file '${name}': the kind ` +
            `${resolvedKind ? `'${resolvedKind}'` : "of this resource"} has no declaring module ` +
            `loaded from a manifest, so there is no native: block to resolve it against.`,
        ),
      );
    }
    return this.nativeEntryIn(module, name).then(({ uri, entry }) => {
      this.nativeFilesHandedOut.set(fileURLToPath(uri), { module: module.source, name, entry });
      return uri;
    });
  }

  /** As {@link FileTagLookup.resolveNativeEntryOf}: what a `!native-path` written
   *  in the module at `source` is resolved against. */
  resolveNativeEntryOf(source: string, name: string): Promise<ResolvedNativeEntry> {
    const module = this.getDeclaringModule(source);
    if (module) return this.nativeEntryIn(module, name);
    return Promise.reject(
      new RuntimeError(
        "ERR_NATIVE_FILE_UNAVAILABLE",
        `Cannot resolve native file '${name}': the module '${source}' was not loaded from a manifest, ` +
          `so there is no native: block to resolve it against.`,
      ),
    );
  }

  /** The entry `name` of `module` for this host, resolved once per load. */
  private nativeEntryIn(module: NativeFileModule, name: string): Promise<ResolvedNativeEntry> {
    const { nativeEntries } = this.loaded;
    const key = `${module.source}\0${name}`;
    let pending = nativeEntries.get(key);
    if (!pending) {
      pending = resolveNativeEntry(name, module, this).catch((err) => {
        nativeEntries.delete(key);
        throw err;
      });
      nativeEntries.set(key, pending);
    }
    return pending;
  }

  /**
   * Resolve a module-relative reference for a resource of `resolvedKind` against
   * the module that declared that kind — the module whose controller is asking,
   * found as {@link resolveNativeFile} finds it.
   */
  resolveControllerFile(resolvedKind: string | undefined, relative: string, holder?: Holder): Promise<string> {
    const module = this.moduleDeclaringKind(resolvedKind);
    if (!module) {
      return Promise.reject(
        new RuntimeError(
          "ERR_MODULE_FILES_UNAVAILABLE",
          `Cannot resolve '${relative}' against the controller's module: the kind ` +
            `${resolvedKind ? `'${resolvedKind}'` : "of this resource"} has no declaring module ` +
            `loaded from a manifest.`,
        ),
      );
    }
    return this.resolveModuleFile(module.source, relative, holder);
  }

  /** `relative` of the module at `source`, handed to `holder`. */
  resolveModuleFile(source: string, relative: string, holder: Holder | undefined): Promise<string> {
    return resolveModuleFileUri(relative, source, this, (uri, readAt) => holder?.embeds((files) => files.file(uri, readAt)));
  }

  /**
   * Resolve a browser entry by specifier against the module one of whose files
   * resolved from `source` — the module that declared a resource.
   */
  resolveBrowserEntry(source: string | undefined, specifier: string, asked: string): Promise<BrowserEntryFiles> {
    return resolveBrowserEntryFiles(specifier, this.getDeclaringModule(source), this, asked);
  }

  /** A browser entry the running telo release ships (`ctx.resolveBuiltinBrowserEntry`). */
  resolveBuiltinBrowserEntry(specifier: string, asked: string): Promise<BrowserEntryFiles> {
    return resolveBuiltinBrowserEntryFiles(specifier, this.getCacheRoot(), asked, this.cacheLog());
  }

  /** Where the build cache reports what it could not mark or reclaim. */
  cacheLog(): Logger {
    return this.logging.kernelLogger();
  }

  /** As {@link resolveBrowserEntry}, against the module that declared
   *  `resolvedKind` — the module whose controller is asking — and, when it
   *  declares no such entry, the one module it imports directly that does. */
  async resolveControllerBrowserEntry(
    resolvedKind: string | undefined,
    specifier: string,
    asked: string,
  ): Promise<BrowserEntryFiles> {
    const module = this.moduleDeclaringKind(resolvedKind);
    const imports = (module ? this.loaded.directImports.get(module.source) ?? [] : [])
      .map((source) => this.loaded.nativeFileModules.get(source))
      .filter((imported): imported is NativeFileModule => imported !== undefined);
    return resolveBrowserEntryFiles(
      specifier,
      controllerBrowserEntryModule(specifier, module, imports, asked),
      this,
      asked,
    );
  }

  /** The module one of whose files resolved from `source`: its owner manifest's
   *  source and its `native:` and `sources:` blocks. */
  getDeclaringModule(source: string | undefined): NativeFileModule | undefined {
    return source ? this.loaded.nativeFileModules.get(source) : undefined;
  }

  /** `kind` resolved in `module`, a kind the import's module does not declare
   *  refused as undefined before the export gate is consulted. */
  /** A declaration's kind as its file spells it, with its canonical name where they differ. */
  private printedKindOf(declaration: ResourceManifest): string {
    const written = String(declaration.kind);
    const definition = this.registry.resolveDefinitionIn(written, (declaration.metadata as { module?: string } | undefined)?.module);
    return printKind(definition ? `${definition.metadata.module}.${definition.metadata.name}` : written, this.kindNames, written);
  }

  private resolveDeclaredKind(module: ModuleContext, kind: string): string {
    try {
      return module.resolveKind(kind);
    } catch (error) {
      if (!(error instanceof KindNotExportedError) || this.registry.resolveDefinition(`${error.module}.${error.name}`)) throw error;
      const reason = removedKindReason(this.loaded.moduleDocuments.get(error.module), error.name);
      throw new RuntimeError(
        "ERR_UNDEFINED_KIND",
        undeclaredKindMessage(kind, this.registry.moduleNameOf(error.module), error.name, reason),
      );
    }
  }

  /** The `lang:` of the module one of whose files resolved from `source`, `null`
   *  when it declares none. */
  moduleLang(source: string | undefined): string | null {
    return source ? this.loaded.moduleLangs.get(source) ?? null : null;
  }

  /** The display message `resolvedKind` declares for `code` (or the built-in one), its
   *  `data` held to the declared schema — `ctx.declaredDisplayMessage`. */
  declaredDisplayMessage(resolvedKind: string | undefined, code: string, data: unknown, where: string): TextRecord | undefined {
    const entry = declaredDisplayMessageOf(
      resolvedKind ? this.registry.effectiveKind(resolvedKind) : undefined,
      code,
      (kind) => this.controllers.getDefinition(kind),
    );
    if (!entry) return undefined;
    const refusal = errorDataRefusal(entry, code, data, errorDataValidatorOver(this.sharedSchemaValidator), where);
    if (refusal) throw refusal;
    return entry.record;
  }

  /** The module that declared `resolvedKind`, whose files its controller reaches. */
  private moduleDeclaringKind(resolvedKind: string | undefined): NativeFileModule | undefined {
    const declared = resolvedKind ? this.controllers.getDefinition(resolvedKind) : undefined;
    // A kind inheriting its controller asks with its ancestor's files: the files
    // ship with the definition that declares the controller.
    const definition =
      declared && isInheritedDelegation(declared, this.scopedDefResolver())
        ? controllerBearingAncestor(declared, this.scopedDefResolver())
        : declared;
    // Stamped by the loader on every manifest, and not on the SDK's narrower type.
    const source = (definition?.metadata as { source?: unknown } | undefined)?.source;
    return typeof source === "string" ? this.loaded.nativeFileModules.get(source) : undefined;
  }

  /**
   * Bring a staged entry to its pin, fetching it when missing or stale. Memoized
   * per file for the life of this load once it matches; anything short of a match
   * is re-attempted on the next resolution.
   */
  ensureStagedEntry(
    dir: string,
    source: ModuleSource,
    entry: SourceEntry,
  ): Promise<EnsuredEntryState> {
    const key = `${dir}\0${entry.path}`;
    let pending = this.loaded.stagedEntryMatches.get(key);
    if (!pending) {
      pending = ensureStagedEntry(dir, source, entry, { archives: this.archiveReader, log: this.logging.kernelLogger() }).then(
        (verdict) => {
          if (verdict.state !== "match") this.loaded.stagedEntryMatches.delete(key);
          return verdict;
        },
        (err) => {
          this.loaded.stagedEntryMatches.delete(key);
          throw err;
        },
      );
      this.loaded.stagedEntryMatches.set(key, pending);
    }
    return pending;
  }

  /** The module-owned libraries the module at `source` imports by bare
   *  specifier. Empty for a module that imports none. */
  getSiblingLibraries(source: string | undefined): SiblingLibraryMap {
    return (source ? this.loaded.siblingLibraries.get(source) : undefined) ?? NO_SIBLING_LIBRARIES;
  }

  /** Authored `kind` of a declared resource by name, from the static manifest
   *  set. Init-order-independent (unlike `resourceInstances`), so a controller
   *  resolving a `!ref <name>` sentinel before the target initializes can still
   *  recover the kind for invocation-event naming. */
  resourceKindByName(name: string): string | undefined {
    for (const m of this.loaded.staticManifests) {
      if (m.metadata?.name === name && typeof m.kind === "string") return m.kind;
    }
    return undefined;
  }

  get exitCode(): number {
    return this._exitCode;
  }

  /** Set by `load()` when the command line asked for `--help`: the root
   *  Application's usage, built from its `arg:` bindings. Nothing was resolved
   *  and nothing may be started — the host prints this and exits. */
  get applicationHelp(): string | undefined {
    return this._applicationHelp;
  }

  requestExit(code: number): void {
    this._exitCode = Math.max(this._exitCode, code);
  }

  acquireHold(reason?: string): () => void {
    this.holdCount += 1;
    if (this.holdCount === 1) {
      void this.eventBus.emit("Kernel.Blocked", {
        reason,
        count: this.holdCount,
      });
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.holdCount = Math.max(0, this.holdCount - 1);
      if (this.holdCount === 0) {
        this.resolveIdle();
        void this.eventBus.emit("Kernel.Unblocked", { count: this.holdCount });
      }
    };
  }

  waitForIdle(): Promise<void> {
    if (this.holdCount === 0 || this.idleForced) {
      this.idleForced = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      // A pending promise keeps no process alive, and what holds may not either: a server
      // on a socket the kernel or the host holds has none of its own.
      if (!this._isTornDown) this.idleKeepAlive ??= setInterval(() => {}, 2 ** 30);
      this.idleResolvers.push(resolve);
    });
  }

  private resolveIdle(): void {
    this.dropIdleKeepAlive();
    for (const resolve of this.idleResolvers.splice(0)) resolve();
  }

  private dropIdleKeepAlive(): void {
    clearInterval(this.idleKeepAlive);
    this.idleKeepAlive = undefined;
  }

  /**
   * Force-resolve any pending `waitForIdle()` — or, when none is pending, the next one —
   * even when holds are still active.
   * Used by external signal handlers (SIGINT/SIGTERM) to unblock graceful exit
   * so `start()`'s waitForIdle returns and its finally clause runs `teardown()`.
   *
   * Does not tear down on its own — call `teardown()` directly if you're not
   * inside `start()`.
   */
  forceIdle(): void {
    // Nothing waiting yet (a signal between `Kernel.Started` and `start()` reaching its wait):
    // the next wait returns at once, or the stop is lost and the process never exits.
    if (this.idleResolvers.length === 0) this.idleForced = true;
    this.resolveIdle();
  }

  hasEventHandlers(event: string): boolean {
    return this.eventBus.hasHandlers(event);
  }

  /**
   * Hold invocation tracing on/off for a debug consumer (the CLI debug server)
   * while it is attached: invocations then mint monotonic ids and emit
   * `invocationId` / `parentInvocationId` in event metadata, so the consumer can
   * rebuild the call tree. An attached trace sink holds tracing on independently.
   * Off by default — zero overhead when nobody is watching.
   */
  setTracing(enabled: boolean): void {
    this.tracer.setDebug(enabled);
  }

  on(event: string, handler: (event: RuntimeEvent) => void | Promise<void>): void {
    this.eventBus.on(event, handler);
  }

  private readonly warnContextEnvRead = (key: string) => this.warnNeedEnvRead("ctx.env", key);

  /** A controller read a need's environment name directly. A need is delivered
   *  to the module that declared it, through its fields, and to nothing else. */
  private warnNeedEnvRead(through: "process.env" | "ctx.env", key: string): void {
    this.logging
      .kernelLogger()
      .warn(
        KERNEL_HOST_VALUES.includes(key)
          ? `controller read ${through}.${key} — ${key} is a host value the kernel reads itself, ` +
            `hidden from every controller; a need's fields are read as needs.<need>.<field> in ` +
            `the module that declares it, and the current instant as ctx.now().`
          : `controller read ${through}.${key} — ${key} is a need's environment name, hidden from ` +
            `every controller; the need's fields are read as needs.<need>.<field> in the ` +
            `module that declares it.`,
        { "telo.env.key": key },
        { eventName: "telo.env.need_read" },
      );
  }

  private createControllerContext(kind: string): ControllerContext {
    return {
      on: (event: string, handler: (event: RuntimeEvent) => void | Promise<void>) =>
        this.eventBus.on(event, handler),
      emit: (event: string, payload?: any) => {
        const namespaced = event.includes(".") ? event : `${kind}.${event}`;
        void this.eventBus.emit(namespaced, payload);
      },
      acquireHold: (reason?: string) => this.acquireHold(reason),
      expandValue: (value: any, context: Record<string, any>) =>
        this.rootContext.expandWith(value, context),
      bindScope: (bindings, scope) => this.rootContext.bindScope(bindings, scope),
      requestExit: (code: number) => this.requestExit(code),
    };
  }

  /** Why a field's `x-telo-eval` in `definition` is refused — a removed mode, an
   *  environment its module cannot reach, one written beside another mode — the
   *  twin of `telo check`'s judgement, which covers the entry's own modules alone. */
  private evalAnnotationProblems(definition: ResourceDefinition): { code: string; message: string }[] {
    const module = (definition.metadata as { module?: string } | undefined)?.module;
    const entryModule = (this.rootContext as unknown as { ownModule?(): string | undefined } | undefined)?.ownModule?.();
    const scope = module && module !== entryModule ? this.registry.forModule(module) : this.registry;
    const name = String(definition.metadata?.name);
    const found: { code: string; message: string }[] = [];
    const seen = new Set<object>();
    const walk = (node: unknown, at: string): void => {
      if (!node || typeof node !== "object" || seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) {
        node.forEach((item, index) => walk(item, `${at}[${index}]`));
        return;
      }
      for (const [key, child] of Object.entries(node)) {
        if (key === "x-telo-eval") {
          const problem = evalAnnotationProblem(child, `${at}.${key}`, (written) =>
            scope.environmentNamed(written)
              ? undefined
              : `no 'Telo.CelEnvironment' of that name is declared here or exported by an import of this module`,
          );
          if (problem) found.push({ code: problem.code, message: `'${name}': ${problem.message}` });
        } else walk(child, at === "" ? key : `${at}.${key}`);
      }
    };
    walk(definition.schema, "schema");
    return found;
  }

  /** What a delegated field's judgement and writing read of the surroundings of
   *  `resource`, created in the module `moduleContext`. */
  private delegatedHostOf(moduleContext: IModuleContext, resource: ResourceManifest): DelegatedHost {
    const module = moduleContext as unknown as {
      source: string;
      variables: Record<string, unknown>;
      declaredVariables: ReadonlySet<string> | undefined;
      callNames(): ReadonlySet<string>;
      ownModule(): string | undefined;
    };
    const stamped = (resource.metadata as { module?: unknown } | undefined)?.module;
    const identity = typeof stamped === "string" ? stamped : module.ownModule?.();
    return {
      environment: (name) => this.registry.environment(name),
      variables: module.variables ?? {},
      declaredVariables: module.declaredVariables ?? new Set(Object.keys(module.variables ?? {})),
      moduleNames: module.callNames(),
      module: identity === undefined ? "" : this.registry.moduleNameOf(identity),
      moduleSource: module.source,
      position: (pointer) => {
        const graph = this.loaded.graph;
        return graph ? writtenPositionOf(graph, resource, pointer) : undefined;
      },
    };
  }

  /** What this kernel's resources read of declarations as they run. */
  readonly runtimeReads = new RuntimeReads();

  /** Where what `holder` reads is recorded: a replacement being built keeps its
   *  own until it stands. Nowhere for one replaced or unwound, which binds
   *  nothing — least of all what took its place. */
  private readsOf(holder: Holder): RuntimeReads | undefined {
    if (!holder.stands) return undefined;
    return holder.build?.isOpen ? holder.build.reads : this.runtimeReads;
  }

  /** Record that `holder` keeps something derived from `declaration` that
   *  nothing derives again. */
  recordReached(holder: Holder | undefined, declaration: ResourceManifest): void {
    if (holder) this.readsOf(holder)?.addReached(holder, declarationIdOf(declaration));
  }

  /** Record that `holder` was handed `declaration`. */
  recordDeclarationRead(holder: Holder, declaration: ResourceManifest): void {
    this.readsOf(holder)?.addDeclaration(holder, declarationIdOf(declaration));
  }

  /** The load this kernel holds, as the edges of what runs are compared
   *  against it. What its declarations read of one another is answered when
   *  asked for, so a run nobody reconciles never derives it twice. */
  private heldLoad(state: LoadedState): HeldLoad {
    const load = state.analysis;
    if (!load) throwInvalidState("heldLoad", "load() has not been called");
    const analyzer = this.analyzer;
    const analysisOfState = (): ManifestAnalysis =>
      state.manifestAnalysis ?? throwInvalidState("heldLoad", "the load is no longer held");
    return {
      get reads() {
        return analyzer.readsOf(load);
      },
      signatures: signaturesOf(state.declarations),
      contractOf: (read) => {
        const analysis = analysisOfState();
        const record = read.callerIn(analysis.crossing);
        const answer = record && this.contractAt(analysis, record, read.pointer, state.registry);
        return answer && "contract" in answer ? answer.contract : undefined;
      },
      declarationKindsOf: (read) => {
        if (!state.registry.resolveDefinition(read.caller)) return undefined;
        const answer = this.declarationKindsIn(state.registry, read.caller, read.kind);
        return "kinds" in answer ? answer.kinds : undefined;
      },
      surelyStarted: (started) => analysisOfState().surelyStarted(started),
    };
  }

  /** Which edges into what the module `context` runs are early-bound once `next`
   *  replaces `previous`, the load it was built from: a holder of any other edge
   *  outlives its target's replacement. Its own declarations are named by no
   *  import path; what was read at run time is asked `withReads`. */
  private boundEdgesIn(context: ModuleContext, next: HeldLoad, previous: HeldLoad, withReads: boolean): EarlyBoundEdges {
    const held = new Map<string, ReadonlySet<string>>();
    const undeclared: { holder: string; target: string; members: readonly string[] }[] = [];
    const idOf = (name: string): string[] => {
      const declaration = context.declaredManifestFor(name);
      return declaration && !context.isBorrowed(name) ? [rootDeclarationId(declaration)] : [];
    };
    for (const [name, targets] of context.createdHolding()) {
      const [holder] = idOf(name);
      if (holder === undefined) continue;
      held.set(holder, new Set(targets.flatMap(idOf)));
      const resource = context.resourceInstances.get(name)?.resource;
      if (!resource) continue;
      for (const { target, members } of this.undeclaredReadsBy(context, resource)) undeclared.push({ holder, target, members });
    }
    return earlyBoundEdges(previous, next, { reads: withReads ? this.runtimeReads : NO_READS, held, undeclared });
  }

  /** What a resource of `context` holding `resource` read, or anyone else handed
   *  the same handles, of the targets its slots only dispatch. */
  private undeclaredReadsBy(context: ModuleContext, resource: ResourceManifest): { target: string; members: readonly string[] }[] {
    return this.referenceSitesIn(context, resource).flatMap((site) =>
      (Array.isArray(site.data) ? site.data : [site.data]).flatMap((value) => {
        const target = lastTargetOf(value);
        const declaration = target?.undeclaredReads.size ? outermostDeclarationOf(target.instance) : undefined;
        return declaration ? [{ target: declarationIdOf(declaration), members: [...target!.undeclaredReads] }] : [];
      }),
    );
  }

  /** `ctx.registerSchema` of a resource validating with `own`, its load's: what
   *  runs reads the shape too, where another load took over since. */
  registerNamedSchema(name: string, schema: object, own: SchemaValidator): void {
    own.addSchema(name, schema);
    if (own !== this.sharedSchemaValidator) this.sharedSchemaValidator.addSchema(name, schema);
  }

  /** The prepared declarations live in this kernel, each until released. */
  readonly preparedDeclarations = new PreparedDeclarations();

  /** The CEL environment a stored document is compiled in, as the loader
   *  compiles a manifest. */
  private preparationEnvironment: CelEnvironment | undefined;

  /** The module call names per module of a load, for compiling a stored
   *  document as one of the module's own. */
  private readonly preparationNames = new WeakMap<object, ReadonlyMap<string, ReadonlySet<string>>>();

  /**
   * `ctx.prepareDeclaration` of the resource `caller`: the stored document read,
   * its references filled from the caller's mapping, judged by the load's
   * analysis as a declaration of the caller's module — an untrusted one — and,
   * with no error found, evaluated as its creation would evaluate it, in a
   * context holding nothing of the application.
   */
  async prepareDeclaration(
    caller: {
      readonly label: string;
      readonly kind: string;
      readonly context: IEvaluationContext;
      readonly holder: Holder;
      readonly declaration: ResourceManifest | undefined;
      readonly effects: EffectScope;
    },
    text: unknown,
    options: unknown,
  ): Promise<PreparedDeclarationResult> {
    const { label } = caller;
    const written = storedText(label, text);
    // What the caller keeps — a handle, or why it got none — was derived from
    // every declaration this reached, and nothing keeps the document to derive
    // it again.
    const { holder } = caller;
    const reached = (declaration: ResourceManifest): void => this.recordReached(holder, declaration);
    const reachedKind = (kind: string): void => {
      for (const id of this.kindDocumentIds(kind)) this.readsOf(holder)?.addReached(holder, id);
    };
    if (options !== undefined && (options === null || typeof options !== "object" || Array.isArray(options))) {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: the options of a prepared declaration must be a map.`);
    }
    const mapping = readReferenceMapping(label, (options as PrepareDeclarationOptions | undefined)?.references);
    const standIns = readStandIns(label, (options as PrepareDeclarationOptions | undefined)?.standIns, mapping);
    const load = this.loaded.analysis;
    if (!load) throw new RuntimeError("ERR_FATAL", `${label}: no load's analysis is held to judge a declaration against.`);
    const { crossing } = this.loaded.manifestAnalysis!;
    const record = caller.declaration
      ? callerRecord(crossing, caller.context, caller.declaration, (context) => (findEnclosingModule(context) ?? this.rootContext).needPath)
      : undefined;
    const placement = record ? crossing.placementOf(record.start) : undefined;
    if (!record || placement?.module === undefined) {
      throw new RuntimeError("ERR_FATAL", `${label}: its declaration is not one the load's analysis holds.`);
    }
    const { module: kindModule, resolve: resolveKind } = this.storedDocumentScope(caller.kind);
    // A stand-in's kind may also be written canonical, as `ctx.resolveContract` answers it.
    const standInFills = standIns.map(({ at, pointer, kind, inputType, outputType }) => {
      const registered = this.registry.resolveDefinition(kind);
      const resolved =
        registered && `${registered.metadata.module}.${registered.metadata.name}` === kind ? { kind } : resolveKind(kind);
      if (
        "code" in resolved ||
        !this.registry.resolveDefinition(resolved.kind) ||
        this.registry.effectiveKind(resolved.kind)?.role === "Telo.Template"
      ) {
        throw new RuntimeError(
          "ERR_INVALID_VALUE",
          `${label}: stand-in '${pointer}' names kind '${kind}', which is no resource kind module '${kindModule}' declares or imports.`,
        );
      }
      reachedKind(resolved.kind);
      const standIn = { kind: resolved.kind, ...(inputType ? { inputType } : {}), ...(outputType ? { outputType } : {}) };
      return { at, fill: { standIn } };
    });
    const fills = [...mappedReferences(label, caller.kind, crossing, record, mapping), ...standInFills];

    const reading = readPreparedDocument(written, {
      resolveKind,
      references: fills,
      referenceSites: (document) => this.registry.referenceSitesOf(document),
    });
    // Read before the document is judged, so a refusal the caller keeps is held too.
    const mapped = mappedDeclarations(mapping, caller, (declaration) => {
      reached(declaration);
      return this.readAcrossReference(declaration);
    });
    for (const target of mapped.values()) if (target) reached(target);
    if (reading.document) reachedKind(reading.document.kind);
    for (const inline of reading.inlines ?? []) reachedKind(inline.kind);
    if (!reading.document) return { diagnostics: reading.findings.map(documentDiagnostic) };

    this.preparationEnvironment ??= buildCelEnvironment(nodeCelHandlers);
    const module = placement.module;
    const place = { module, ...(placement.importPath ? { importPath: placement.importPath } : {}) };
    const judgement = { untrusted: true, standIns: reading.standIns ?? [], peer: reached, ruleCost: new JudgementRuleCost() };
    const found = this.analyzer.judgeDeclaration(load, reading.document, place, judgement);
    const diagnostics = found.map(judgedDiagnostic);
    if (diagnostics.some((d) => d.severity === "error")) return { diagnostics };

    const programs: CelProgramSite[] = [];
    const compiled = compilePreparedDocument(reading.document, this.preparationEnvironment, this.preparationNamesOf(load, module), programs);
    const meter = new EvaluationMeter();
    meter.meter(programs);
    const isolated = new EvaluationContext(
      caller.context instanceof EvaluationContext ? caller.context.source : this.rootContext.source,
      {},
      async () => null,
      new Set(),
      this.rootContext.emit,
    );
    isolated.clock = this.clock;
    // A call target is the declaration the mapping's reference reaches where
    // it was written; any other reference is the caller's module's.
    const targets = mappedTargets(mapped, compiled);
    // A stand-in's slot reads the declaration of its kind holding its contract.
    for (const standIn of reading.standIns ?? []) {
      const placed = valueAt(compiled, standIn.keys);
      if (!placed || typeof placed !== "object") {
        throw new RuntimeError("ERR_FATAL", `${label}: the judged document holds no reference at stand-in '${renderPointer(standIn.keys)}'.`);
      }
      targets.set(placed, {
        kind: standIn.kind,
        metadata: { name: (placed as { name: string }).name, module },
        ...(standIn.inputType ? { inputType: standIn.inputType } : {}),
        ...(standIn.outputType ? { outputType: standIn.outputType } : {}),
      } as unknown as ResourceManifest);
    }
    const moduleScope = findEnclosingModule(caller.context) ?? this.rootContext;
    const resolveTarget = (ref: Record<string, any>): Record<string, any> => {
      const target = targets.has(ref)
        ? targets.get(ref)
        : isResolvedReference(ref)
          ? moduleScope.resolveDeclaredManifest(ref.name, ref.alias)
          : undefined;
      if (!target) {
        throw new RuntimeError(
          "ERR_FATAL",
          `${label}: the judged document calls '${String(ref.name)}', which resolves to no declaration.`,
        );
      }
      return target;
    };
    // Each inline declaration is prepared by its own kind, with what it holds
    // inline set apart, and put back in place.
    const inlines = reading.inlines ?? [];
    const parts: { keys: readonly string[]; declaration: ResourceManifest }[] = [];
    for (const inline of [...inlines].reverse()) {
      const parent = valueAt(compiled, inline.keys.slice(0, -1)) as Record<string, unknown>;
      const key = inline.keys[inline.keys.length - 1]!;
      const declaration = parent[key] as ResourceManifest;
      parts.unshift({ keys: inline.keys, declaration });
      const placeholder = resolvedReference(inline.kind, renderPointer(inline.keys));
      targets.set(placeholder, declaration);
      parent[key] = placeholder;
    }
    const evaluated: { keys: readonly string[]; manifest: ResourceManifest }[] = [];
    const late: LateTexts[] = [];
    const failures: PreparedDeclarationDiagnostic[] = [];
    const creation = evaluationBudget(label, undefined);
    for (const part of [{ keys: [] as readonly string[], declaration: compiled }, ...parts]) {
      const pointer = renderPointer(part.keys);
      try {
        const prepared = meter.within(creation, () =>
          this.evaluatePrepared(
            pointer ? `${label} ${pointer}` : label,
            part.declaration,
            module,
            caller.context,
            isolated,
            resolveTarget,
          ),
        );
        evaluated.push({ keys: part.keys, manifest: prepared.manifest });
        if (prepared.late) late.push(prepared.late);
      } catch (error) {
        if (error instanceof RuntimeError && error.code === "ERR_FATAL") throw error;
        const finding = (at: string, code: string) => ({ pointer: at, code, message: (error as Error).message, severity: "error" as const });
        if (isInvokeError(error) && error.code === ERR_EVALUATION_LIMIT_EXCEEDED) {
          // The one budget is spent, so nothing after it can be evaluated.
          failures.push({ ...finding(pointer, error.code), data: { limit: "evaluation", maximum: creation.limit } });
          break;
        }
        const expression = failedExpressionOf(error);
        if (expression) {
          const within = keysOfExpression(part.declaration, expression) ?? [];
          failures.push(finding(renderPointer([...part.keys, ...within]), ERR_EVALUATION_FAILED));
        } else if (error instanceof RuntimeError) failures.push(finding(pointer, error.code));
        else throw error;
      }
    }
    if (failures.length > 0) return { diagnostics: [...diagnostics, ...failures] };
    const [{ manifest }, ...placed] = evaluated;
    for (const { keys, manifest: inline } of placed) {
      (valueAt(manifest, keys.slice(0, -1)) as Record<string, unknown>)[keys[keys.length - 1]!] = inline;
    }
    // A rule skipped over a creation-time expression is judged on its value.
    const settled = this.analyzer
      .judgeEvaluatedRules(load, reading.document, place, judgement, found, manifest)
      .map(judgedDiagnostic);
    if (settled.some((d) => d.severity === "error")) return { diagnostics: settled };

    let released = false;
    const name = typeof compiled.metadata?.name === "string" ? ` '${compiled.metadata.name}'` : "";
    const handle: PreparedDeclaration = {
      manifest,
      expandValue: (value, context, budget) => {
        if (released) {
          throw new RuntimeError("ERR_INVALID_VALUE", `${label}: the prepared ${compiled.kind}${name} was released.`);
        }
        return meter.within(evaluationBudget(label, budget), () =>
          late.reduce((expanded, texts) => texts.settle(value, expanded), isolated.expandWith(value, context)),
        );
      },
      release: () => dispose(),
    };
    this.preparedDeclarations.add(handle);
    const dispose = caller.effects.register(`prepared declaration ${compiled.kind}${name}`, () => {
      released = true;
      this.preparedDeclarations.delete(handle);
    });
    return { diagnostics: settled, declaration: handle };
  }

  /** The scope the kinds of a document stored by a resource of `callerKind` are
   *  read in — the module declaring that kind — and how it resolves one. */
  private storedDocumentScope(
    callerKind: string,
    registry: AnalysisRegistry = this.registry,
  ): {
    readonly module: string;
    readonly view: AnalysisRegistry;
    readonly resolve: (written: string) => { readonly kind: string } | { readonly code: string; readonly message: string };
  } {
    const module = this.moduleIdentityDeclaringKind(callerKind, registry);
    const view = module === this.rootContext.ownModule() ? registry : registry.forModule(module);
    const resolve = (written: string) => {
      const canonical =
        view.resolveKind(written) ??
        (written.startsWith(`${module}.`) && view.resolveDefinition(written) ? written : undefined);
      if (!canonical) {
        return { code: "UNDEFINED_KIND", message: `'${written}' names no kind module '${module}' declares or imports.` };
      }
      if (view.effectiveKind(canonical)?.role === "Telo.Template") {
        return { code: "UNDEFINED_KIND", message: `'${written}' is a document kind; a stored declaration declares a resource.` };
      }
      return { kind: canonical };
    };
    return { module, view, resolve };
  }

  /**
   * `ctx.resolveDeclarationKinds` of the resource `caller`: the kinds a document
   * of `kind` it stores may declare inline, as {@link prepareDeclaration} reads
   * one — each as the document writes it, its schema self-contained and plain JSON.
   */
  resolveDeclarationKinds(
    caller: { readonly label: string; readonly kind: string; readonly holder: Holder },
    kind: unknown,
  ): readonly DeclarationKind[] {
    const { label } = caller;
    if (typeof kind !== "string") {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: the kind of a stored declaration must be a string.`);
    }
    const answer = this.declarationKindsIn(this.registry, caller.kind, kind);
    if ("code" in answer) throw new RuntimeError("ERR_INVALID_VALUE", `${label}: ${answer.message}`);
    const { kinds } = answer;
    const problem = plainJsonProblem(kinds);
    if (problem !== undefined) {
      throw new RuntimeError("ERR_FATAL", `${label}: the kinds a stored '${kind}' may hold carry ${problem}.`);
    }
    this.readsOf(caller.holder)?.addKinds(caller.holder, { caller: caller.kind, kind, answer: kinds });
    // The answer is the caller's own: what it does to it changes no record.
    return structuredClone(kinds);
  }

  /** The kinds a document of `kind` stored by a resource of `callerKind` may
   *  declare inline, as the load of `registry` reads them, or why none may. */
  private declarationKindsIn(
    registry: AnalysisRegistry,
    callerKind: string,
    kind: string,
  ): { readonly kinds: readonly DeclarationKind[] } | { readonly code: string; readonly message: string } {
    const { view, resolve } = this.storedDocumentScope(callerKind, registry);
    const resolved = resolve(kind);
    if ("code" in resolved) return resolved;
    const definition = view.resolveDefinition(resolved.kind);
    if (!definition) return { code: "UNDEFINED_KIND", message: `'${kind}' names no kind.` };
    if (definition.kind === "Telo.Abstract") {
      return { code: "ABSTRACT_KIND_INSTANTIATED", message: `'${kind}' is abstract, and no stored declaration is of an abstract kind.` };
    }
    return { kinds: view.preparedDocumentKinds(resolved.kind) };
  }

  /**
   * `ctx.resolveContract` of the resource `caller`: the kind, role and
   * contract of the declaration `pointer` reaches across the caller's
   * declaration of record, as the load's analysis reads them — each schema
   * self-contained and plain JSON.
   */
  resolveReferenceContract(
    caller: {
      readonly label: string;
      readonly context: IEvaluationContext;
      readonly holder: Holder;
      readonly declaration: ResourceManifest;
    },
    pointer: unknown,
  ): ReferenceContract {
    const { label } = caller;
    if (typeof pointer !== "string") {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: a reference site is named by a JSON Pointer string.`);
    }
    const analysis = this.loaded.manifestAnalysis;
    if (!analysis) throw new RuntimeError("ERR_FATAL", `${label}: no load's analysis is held to read a contract from.`);
    const record = callerRecord(analysis.crossing, caller.context, caller.declaration, (context) =>
      (findEnclosingModule(context) ?? this.rootContext).needPath,
    );
    if (!record) throw new RuntimeError("ERR_FATAL", `${label}: its declaration is not one the load's analysis holds.`);
    const answer = this.contractAt(analysis, record, pointer);
    if ("code" in answer) throw new RuntimeError(answer.code, `${label}: ${answer.message}`);
    const { contract, target } = answer;
    this.readsOf(caller.holder)?.addContract(caller.holder, caller.declaration.metadata.name, {
      pointer,
      target: nodeIdFor(target),
      answer: contract,
      callerIn: record.in,
    });
    // The answer is the caller's own: what it does to it changes no record.
    return structuredClone(contract);
  }

  /** The contract of the declaration `pointer` reaches from `record`, as the
   *  analysis whose crossing holds `record` reads it, and that declaration — or
   *  why it has none. */
  private contractAt(
    analysis: ManifestAnalysis,
    record: CallerRecord,
    pointer: string,
    registry: AnalysisRegistry = this.registry,
  ):
    | { readonly contract: ReferenceContract; readonly target: ResourceManifest }
    | { readonly code: string; readonly message: string } {
    const answer = analysis.crossing.crossReceived(record.start, record.prefix, pointer);
    if (answer.kind === "malformed") {
      return { code: "ERR_INVALID_VALUE", message: `'${pointer}': ${answer.reason}.` };
    }
    if (answer.kind === "nothing") {
      return { code: "ERR_REF_UNRESOLVED", message: `'${pointer}' reaches no declaration, so it has no contract.` };
    }
    const target = analysis.targetContract(answer.declaration);
    if (!target?.role) {
      return { code: "ERR_FATAL", message: `'${pointer}' reaches a declaration whose kind resolves to no role.` };
    }
    const contract: { -readonly [K in keyof ReferenceContract]: ReferenceContract[K] } = { kind: target.kind, role: target.role };
    for (const direction of ["inputType", "outputType"] as const) {
      const schema = target[direction];
      if (!schema) continue;
      const { schema: whole, unresolved } = selfContainedSchema(schema, registry.shapeLookup);
      if (unresolved.length > 0) {
        return { code: "ERR_FATAL", message: `the ${direction} of '${pointer}' names ${unresolved.map((id) => `'${id}'`).join(", ")}, which no registered shape answers.` };
      }
      const problem = plainJsonProblem(whole);
      if (problem !== undefined) {
        return { code: "ERR_FATAL", message: `the ${direction} of '${pointer}' holds ${problem}.` };
      }
      contract[direction] = structuredClone(whole);
    }
    return { contract, target: answer.declaration };
  }

  /** The node ids of the documents declaring `kind` and every kind it extends;
   *  a built-in has none. */
  private kindDocumentIds(kind: string): string[] {
    const definition = this.registry.resolveDefinition(kind);
    if (!definition) return [];
    return [definition, ...ancestorChain(definition, this.scopedDefResolver())]
      .filter((each) => each.metadata.module !== undefined && each.metadata.module !== "Telo")
      .map((each) => nodeIdFor((needTypeOf(each) ? { ...each, kind: "Telo.NeedType" } : each) as unknown as ResourceManifest));
  }

  private preparationNamesOf(load: JudgedLoad, module: string): ReadonlySet<string> {
    let byModule = this.preparationNames.get(load.manifests);
    if (!byModule) {
      byModule = moduleCallNamesByModule([...load.manifests, ...load.moduleDocuments.flatMap((d) => d.manifests)]);
      this.preparationNames.set(load.manifests, byModule);
    }
    return byModule.get(module) ?? moduleCallNamesOf(byModule, undefined);
  }

  /**
   * A judged stored document evaluated as `create()` evaluates a resource's
   * configuration for its controller — creation-time fields expanded, accessor
   * and delegated fields delivered, each `Text` its record in the root
   * Application's language — in a context holding no binding of the
   * application, so its per-call fields read only what the caller binds. A
   * call's literals are read against the declaration `resolveTarget` names.
   */
  private evaluatePrepared(
    label: string,
    resource: ResourceManifest,
    module: string,
    caller: IEvaluationContext,
    isolated: EvaluationContext,
    resolveTarget: (ref: Record<string, any>) => Record<string, any>,
  ): { manifest: ResourceManifest; late: LateTexts | undefined } {
    const definition = this.registry.resolveDefinition(resource.kind);
    const effective = this.registry.effectiveKindOf(definition);
    const configSchema = effective?.schema as Record<string, any> | undefined;
    if (!definition || !configSchema) {
      throw new RuntimeError("ERR_FATAL", `${label}: the judged kind '${resource.kind}' has no schema.`);
    }
    const parentDef = effective?.role ? this.controllers.getDefinition(effective.role) : undefined;
    const shapes = this.registry.shapeLookup;
    const sites = mergeCelEvalSites(
      parentDef?.schema ? celEvalSites(parentDef.schema, shapes) : NO_CEL_EVAL_SITES,
      celEvalSites(configSchema, shapes),
      implicitEvalSites(definition),
    );
    const { compile } = sites;
    const accessor = [...(sites.accessor ?? [])];
    const accessorContexts = [...(sites.contexts ?? [])];
    const delegated = [...(sites.delegated ?? [])];
    const deliverySites: CelEvalSites = { compile: [], runtime: [], regions: [], accessor, delegated, contexts: accessorContexts };
    const schemaForRef = (ref: string) =>
      (this.sharedSchemaValidator.getSchema(ref) as Record<string, any> | undefined) ?? this.registry.schemaForId(ref);

    decodeResourceLiterals(resource, configSchema, isolated, this.literalDecodingHost, schemaForRef, resolveTarget);
    const textSite = { label, schema: configSchema, resolveRef: schemaForRef };
    const provenance = prepareResourceTexts(resource, textSite, this.moduleLang(this.rootContext.source), undefined);

    const controlling =
      isInheritedDelegation(definition, this.scopedDefResolver())
        ? controllerBearingAncestor(definition, this.scopedDefResolver())
        : definition;
    const forwardsConfig =
      !!inheritedMapper(definition, this.scopedDefResolver()) ||
      (!!controlling && hasOwnControllerOrTemplate(controlling) && !controlling.controllers?.length);
    const accessorHeld = refuseNonChainAccessors(label, resource, accessor, accessorContexts);
    // A stored document reads no variable of the application.
    const delegatedHeld = judgeDelegatedFields(label, resource as Record<string, unknown>, deliverySites, {
      environment: (name) => this.registry.environment(name),
      variables: {},
      declaredVariables: new Set(),
      moduleNames: new Set(),
      module,
      moduleSource: undefined,
      position: () => undefined,
    });

    const expanded = (
      compile.length
        ? isolated.expandCreationFields(resource as Record<string, unknown>, sites, [
            ...accessor.map((site) => site.path),
            ...delegated.map((site) => site.path),
          ])
        : resource
    ) as ResourceManifest;
    const { redacted, refusals } = buildMembersValues(
      expanded as Record<string, unknown>,
      configSchema,
      acceptsBy(this.sharedSchemaValidator),
      schemaForRef,
    );
    const [unbuilt] = refusals;
    if (unbuilt) {
      throw new RuntimeError(unbuilt.code, `${label}: ${unbuilt.pointer} is not a ${unbuilt.type}: ${unbuilt.reason}`);
    }
    refuseMismatchedHostPaths(expanded as Record<string, unknown>, configSchema, label, schemaForRef);
    if (compile.length) {
      refuseRelativeHostPaths(expanded as Record<string, unknown>, configSchema, label, schemaForRef);
      refuseMalformedFormats(expanded as Record<string, unknown>, configSchema, label, schemaForRef);
      refuseMistypedResults(
        resource,
        expanded,
        configSchema,
        this.sharedSchemaValidator,
        (path, problem) => new RuntimeError("ERR_RESOURCE_SCHEMA_VALIDATION_FAILED", `${label}: ${path} ${problem}.`),
        { external: schemaForRef },
      );
    }
    const processed = forwardsConfig
      ? forwardDelegated(expanded, delegatedHeld.fields, delegatedHeld.writing)
      : deliverDelegated(withAccessorBindings(expanded, accessorHeld), delegatedHeld.fields, delegatedHeld.writing);
    if (redacted.length > 0) (this.findModuleContext(caller) as unknown as RedactionHost).addRedactedValues(redacted);
    const settled = settleResourceTexts(
      processed,
      textSite,
      provenance,
      !forwardsConfig,
      new WrittenFields([...accessorHeld, ...delegatedHeld.fields]),
    );
    return { manifest: settled?.copy?.resource ?? processed, late: settled?.late };
  }

  /**
   * Walk up the parent chain from a given evaluation context to find the nearest
   * ModuleContext ancestor. Falls back to rootContext if none found.
   */
  private findModuleContext(ctx: IEvaluationContext): IModuleContext {
    return findEnclosingModule(ctx) ?? this.rootContext;
  }

  private createResourceContext(
    moduleContext: IModuleContext,
    resource: ResourceManifest,
    ownerPrefix = "",
    owningContext?: IEvaluationContext,
    resolvedKind?: string,
  ): ResourceContext {
    const ctx = new ResourceContextImpl(
      this,
      moduleContext,
      resource.metadata,
      this.sharedSchemaValidator,
      this.controllerEnv,
      this.stdin,
      this.stdout,
      this.stderr,
      ownerPrefix,
      owningContext ?? moduleContext,
      resolvedKind,
    );
    ctx.bindCreationManifest(resource);
    return ctx;
  }

  /**
   * Create phase only: resolves the controller, validates the schema, and calls
   * controller.create(). Returns { instance, ctx } so initializeResources can
   * run init() separately in its second phase. Returns null when the controller
   * is not yet registered (retry signal).
   */
  /** The analysis view of the context declaring `kind` as `evalContext` spells
   *  it; a kind no context declares (a built-in) reads the root's. */
  private analysisViewOf(evalContext: IEvaluationContext, kind: string): AnalysisRegistry {
    const module = findEnclosingModule(evalContext) ?? this.rootContext;
    return (module.resolveKindScope(kind) ?? module).analysisView ?? this.registry;
  }

  /** The named shape at `ref` as a declaration read through `view` reads it:
   *  the view's own answer for a shape some configuration varies first — the
   *  shared validator's copy under that id is one instance's — else the shared
   *  validator's, else the registry's. */
  private shapeIn(view: AnalysisRegistry, ref: string): Record<string, any> | undefined {
    return (
      view.varyingShape(ref) ??
      (this.sharedSchemaValidator.getSchema(ref) as Record<string, any> | undefined) ??
      this.registry.schemaForId(ref)
    );
  }

  /** {@link shapeIn} for what an instance goes on reading once it is made: the
   *  view is asked for each time, so the instance keeps no load it outlives. */
  private standingShapesOf(kindModule: ModuleContext, kind: string): (ref: string) => Record<string, any> | undefined {
    return (ref) => this.shapeIn(this.analysisViewOf(kindModule, kind), ref);
  }

  private readonly viewValidators = new WeakMap<AnalysisRegistry, SchemaValidator>();

  /** The validator a declaration read through `view` is validated with: the
   *  shared one, with the view's varying shapes answered ahead of it. */
  private validatorIn(view: AnalysisRegistry): SchemaValidator {
    let validator = this.viewValidators.get(view);
    if (!validator) {
      validator = this.sharedSchemaValidator.withShapes((id) => view.varyingShape(id));
      this.viewValidators.set(view, validator);
    }
    return validator;
  }

  /** The analysis view of the module that declared `declaration` — `context`'s,
   *  or the one recorded for `declaration`; the root's when neither is known.
   *  Its kind is spelled through that module's aliases, so the view of the
   *  module declaring the kind could not resolve it. */
  private declaringViewOf(context: unknown, declaration: ResourceManifest): AnalysisRegistry {
    const scope = context instanceof EvaluationContext ? context : declarationScopeOf(declaration);
    const module = (scope instanceof EvaluationContext ? findEnclosingModule(scope) : undefined) ?? this.rootContext;
    return module.analysisView ?? this.registry;
  }

  /** The concrete reference sites of `declaration` (over `data`), read through
   *  the view of the module that declared it. */
  private referenceSitesIn(
    context: unknown,
    declaration: ResourceManifest,
    data: unknown = declaration,
  ): ReachSite[] {
    return this.declaringViewOf(context, declaration).referenceSitesOf(declaration, data);
  }

  /** Who holds what the slots of `declaration`, of the kind `definition`
   *  declares, name. */
  slotHolderOf(
    declaration: ResourceManifest,
    definition = this.registry.resolveDefinitionIn(String(declaration.kind), declaration.metadata?.module as string | undefined),
  ): SlotHolder {
    const controlling =
      definition && isInheritedDelegation(definition, this.scopedDefResolver())
        ? controllerBearingAncestor(definition, this.scopedDefResolver())
        : definition;
    return {
      kind: String(declaration.kind),
      kernelOwned:
        !!controlling && BUILTIN_CONTROLLER_ENTRIES.includes(`${controlling.metadata.module}.${controlling.metadata.name}`),
      log: () => this.logging.kernelLogger(),
    };
  }

  private async _createInstance(
    evalContext: IEvaluationContext,
    resource: ResourceManifest,
    /** Set for the configuration an inherited `base:` mapping built: the module
     *  that wrote the mapping, whose aliases spell its kind, and the kind of the
     *  declared resource. Such a configuration is part of the declared
     *  resource's creation, never a resource of its own. `bodies` hold what each
     *  mapping so far writes inline, which the declared resource's teardown
     *  takes down. */
    mappedBy?: { writer: ModuleContext; declaredKind: string; consumer: Omit<MappedConsumer, "mapper">; bodies: readonly EvaluationContext[] },
  ): Promise<{
    instance: ResourceInstance;
    ctx: ResourceContext;
    resource: ResourceManifest;
    received: ResourceManifest;
    /** What the kind received at each level of its chain, outermost first. */
    levels: readonly ConfigurationLevel[];
    bodies: readonly EvaluationContext[];
  } | null> {
    const kind = resource.kind;
    const nested = mappedBy !== undefined;
    const holder =
      evalContext instanceof EvaluationContext
        ? (evalContext.holderNamed(resource.metadata.name) ?? evalContext.openHolder(resource))
        : undefined;

    // Resolve the alias-prefixed kind to its real fully-qualified kind against the
    // scope that spells it — the declaring module's own, or the mapping writer's.
    // resolveKind() walks up the parent chain so root built-ins (like `Telo`)
    // remain visible from inside imported libraries; sibling modules stay
    // isolated because they're not in the chain.
    const kindModule = mappedBy?.writer ?? findEnclosingModule(evalContext) ?? this.rootContext;
    const resolvedKind = this.resolveDeclaredKind(kindModule, kind);

    // A resource the declaration was created with, or an earlier attempt put in
    // it, is checked as the instance it is, and held as its slot says once every
    // check has read the declaration.
    const forwarded = releaseForwarded(resource as Record<string, unknown>, this.referenceSitesIn(kindModule, resource));

    // A kind document extending a parent no module kind may extend is refused
    // before its schema is.
    refuseUndeclarableExtends(resource);

    // A callable instance answers for the signature and determinism claim it
    // declares — the rules `telo check` reports, read rather than restated.
    refuseInvalidCallableInstance(resource, this.scopedDefResolver());
    // Nor may a signature it declares recurse in place.
    refuseInPlaceCycleInstance(resource, this.scopedDefResolver());

    // Every module call the manifest makes is bound NOW, before any of its
    // expressions can evaluate: compile-eval fields expand below, and a call in a
    // branch that never runs must still fail at boot rather than never. A mapped
    // configuration holds values already evaluated, forwarded from a declaration
    // whose calls were bound, or kept by the mapping, whose calls were bound
    // with its definition.
    if (!nested) {
      bindModuleFunctions(kindModule, resource, this.functionResolutionHost);
    }

    // The DEFINITION is the sole resource-config contract — a controller module
    // cannot supply or override one. Keeping the schema on the manifest is what
    // lets `telo check` see it, the validator warm bake it, and the editor render
    // it; a code-side schema was invisible to all three and free to drift.
    const definition = this.controllers.getDefinition(resolvedKind);
    // An inheriting kind whose chain maps its configuration (`base:`) is created
    // through the mapping: the configuration it builds is created by the
    // ancestor's controller below, and that is the one instance.
    const mapper = definition ? inheritedMapper(definition, this.scopedDefResolver()) : undefined;
    // A callable's instance is bound to its signature below — once, by whichever
    // pass hands the configuration to the controller. A native function — its
    // result comes from its controller's code rather than an expression in the
    // manifest — gets a function's context.
    const callable =
      !!definition && !mapper && isCallableKind(definition, this.scopedDefResolver());
    const nativeFunction =
      callable && callableBodyField(definition!, this.scopedDefResolver()) === undefined;
    const resourceLabel = `${printKind(resolvedKind, this.kindNames, kind)}/${(resource.metadata?.name as string | undefined) ?? "<unnamed>"}`;

    const fingerprint = policyFingerprint(findEnclosingPolicy(evalContext));
    let controller = mapper ? undefined : this.controllers.getControllerOrUndefined(resolvedKind, fingerprint);
    if (!controller && !mapper) {
      // Lazy controller loading: the kind's Telo.Definition registered a deferred
      // controller. Join its early load, or import + register it now, then
      // re-resolve. A kind with no lazy entry (abstract, or genuinely unknown)
      // falls through to the error below unchanged.
      const loaded = await this.controllers
        .takeLazyController(resolvedKind, fingerprint)
        .catch((error) => {
          if (nativeFunction && error instanceof RuntimeError && error.code === "ERR_CONTROLLER_INVALID") {
            throw Object.assign(
              new RuntimeError(error.code, `Function '${resourceLabel}': ${error.message}`, error.diagnostics),
              { cause: error },
            );
          }
          throw error;
        });
      if (loaded) {
        controller = this.controllers.getControllerOrUndefined(resolvedKind, fingerprint);
      }
    }
    if (!controller && !mapper) {
      const kindInfo = quoteKind(resolvedKind, kindModule, kind);
      // An abstract kind has no controller by design — it's a contract for
      // `x-telo-ref` slots, not something you instantiate. Point at the concrete
      // implementations instead of the generic "no controller" message.
      if (this.registry.resolveDefinition(resolvedKind)?.kind === "Telo.Abstract") {
        const impls = this.registry.implementationsOf(resolvedKind).map((each) => printKind(each, kindModule));
        const hint = impls.length
          ? `instantiate a concrete implementation: ${impls.join(", ")}`
          : "no concrete implementations are registered — import a module that provides one";
        throw new Error(
          `Kind ${kindInfo} is abstract and cannot be instantiated directly; ${hint}.`,
        );
      }
      throw new Error(
        `No controller registered for kind ${kindInfo} (runtime fingerprint "${fingerprint}"), known controllers are: ${this.controllers.getKinds().join(", ")}`,
      );
    }

    if (controller && !controller.create) {
      throw new RuntimeError(
        "ERR_CONTROLLER_INVALID",
        nativeFunction
          ? `Function '${resourceLabel}': its controller exports no create(resource, ctx), so no instance can be made.`
          : `Controller for ${kind} does not implement create method`,
      );
    }
    // What the kind means along `extends` — the schema an instance is written
    // against, and the role whose schema adds its own eval sites.
    const effective = this.registry.effectiveKindOf(this.registry.resolveDefinition(resolvedKind));
    const configSchema = effective?.schema as Record<string, unknown> | undefined;
    if (!configSchema?.type) {
      throw new Error(`No schema defined for kind ${kind}`);
    }

    // Resolve eval paths from x-telo-eval annotations in the role's and the kind's schema
    const parentDef = effective?.role ? this.controllers.getDefinition(effective.role) : undefined;
    // Named shapes are read through the configuration view of the context that
    // declares the kind, the lookup `telo check` reads them through for that
    // configuration, so both halves see the same sites.
    const view = this.analysisViewOf(kindModule, kind);
    const shapes = view.shapeLookup;
    // Every place the kind evaluates: its role's and its own sites, and a
    // base-form child's own fields, compile-eval without annotation — the rule
    // is the analyzer's, shared so `telo check` and dispatch agree on it.
    // Regions cover what a controller evaluates per call without `x-telo-eval`
    // (a route's per-request fields); a structural kind's bodies are evaluated
    // by rules of their own.
    const kindSites = mergeCelEvalSites(
      parentDef?.schema ? celEvalSites(parentDef.schema, shapes) : NO_CEL_EVAL_SITES,
      celEvalSites(configSchema, shapes),
      implicitEvalSites(definition),
    );
    const sites: CelEvalSites =
      effective?.role === "Telo.Template" ? { ...kindSites, regions: [] } : kindSites;
    const { compile, runtime, regions } = sites;
    // Fields whose value is named, never evaluated: kept out of the compile
    // expansion below and handed to the controller as bindings. The regions
    // beside them say what a chain may start at, per concrete place.
    const accessor = [...(sites.accessor ?? [])];
    const accessorContexts = [...(sites.contexts ?? [])];
    // Fields whose CEL a consumer of the output evaluates: judged and prepared
    // at creation, kept out of every expansion the kernel runs.
    const delegated = [...(sites.delegated ?? [])];
    const deliverySites: CelEvalSites = {
      compile: [],
      runtime: [],
      regions: [],
      accessor,
      delegated,
      contexts: accessorContexts,
    };

    // A kind may describe a slot with a shape declared elsewhere, so the walks
    // below see THROUGH that reference; otherwise the value under it reads as
    // undescribed. Read, and validated, through the view as `shapes` is.
    const schemaForRef = (ref: string) => this.shapeIn(view, ref);
    const standingShapes = this.standingShapesOf(kindModule, kind);
    const validator = this.validatorIn(view);

    // Plain-encoded literals become instances before validation, and before
    // embeds resolve, so a file's contents are never decoded.
    decodeResourceLiterals(
      resource,
      configSchema as Record<string, any>,
      evalContext,
      this.literalDecodingHost,
      schemaForRef,
    );

    // Embedded files are read here, at the single instance-production site, and
    // not at manifest load: `telo.yaml` is its own artifact layer so that reading
    // a manifest cannot pull the payload, and an app loads every imported
    // library's manifest. Before schema validation, so the schema sees the
    // resolved value — bytes arrive at an `x-telo-binary` slot as the
    // `Uint8Array` that annotation demands.
    await resolveIncludeSentinels(
      resource,
      kindModule.source,
      this,
      this.loaded.includeCache,
      (uri, readAt) => holder?.embeds((files) => files.file(uri, readAt)),
    );

    // Schema validation runs before CEL evaluation so it sees the original manifest
    // shape. CompiledValue wrappers (from load-time precompilation) are stripped,
    // restoring the pre-CEL string view that the schema expects.
    const standIns: StandIns = new Map();
    const stripped = stripCompiledValues(resource, configSchema, undefined, schemaForRef, standIns);
    const unvalidated = (unfinished: ValidationUnfinished) =>
      new RuntimeError(
        "ERR_SCHEMA_NESTING_EXCEEDED",
        schemaNestingExceededMessage(resourceLabel, "the resource", unfinished),
      );
    try {
      // Each value validated on its own is a leaf of the resource's depth.
      const ownValues = ownValuePositions(resource as Record<string, unknown>, configSchema, this.referenceSitesIn(kindModule, resource));
      validator.compile(configSchema, { ownValues }).validate(stripped);
    } catch (error) {
      const unfinished = unfinishedValidationOf(error);
      if (unfinished) throw unvalidated(unfinished);
      // A failure may be about a stand-in, which says nothing about what the
      // author wrote — and the first error hides every one after it. Judged
      // again on the whole error set, excusing what the analyzer excuses. The
      // whole schema is asked first: that fills every default into `stripped`,
      // and no branch judged after it fills another.
      const findings =
        error instanceof SchemaValidationError && standIns.size > 0
          ? validator.findingsFor(configSchema)
          : undefined;
      const all = findings?.(configSchema, stripped);
      if (all !== undefined && !Array.isArray(all)) throw unvalidated(all as ValidationUnfinished);
      const judged =
        findings && all
          ? judgeSchemaFindings(all as Exclude<typeof all, { finished: false }>, {
              value: stripped,
              schema: configSchema as Record<string, any>,
              standIns,
              validate: findings,
              reference: (node, ref) => validator.reference(node, ref),
            })
          : undefined;
      if (judged && !judged.finished) throw unvalidated(judged);
      const remaining = judged?.finished ? judged.issues : undefined;
      if (remaining?.length !== 0) {
        // A value type admitting text refuses a literal that does not build under its
        // own code, naming the field and the reason — never the value, which may hold
        // a credential.
        const issues = remaining
          ? schemaIssues(remaining, stripped)
          : error instanceof SchemaValidationError
            ? error.issues
            : [];
        const refusal = issues.find((issue) => valueTypeRefusalCode(issue) !== undefined);
        if (refusal) {
          throw new RuntimeError(`ERR_${valueTypeRefusalCode(refusal)}`, `${resourceLabel}: ${refusal.message}`);
        }
        const reason = remaining
          ? `Invalid value passed: ${describeValue(stripped)}. Error: ${formatAjvErrors(remaining, stripped)}`
          : error instanceof Error
            ? error.message
            : String(error);
        throw new RuntimeError(
          "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED",
          `Resource does not match schema for kind ${printKind(resolvedKind, this.kindNames, kind)}: ${reason}`,
        );
      }
    }

    // A shape whose values are stored or serialized holds no live value — read
    // off the declarations the load holds, as `telo check` reads it, since a named
    // shape registers its schema only once it is created.
    const [unserializable] = serializableProblems(
      configSchema as Record<string, any>,
      resource,
      (value) =>
        this.resolveNamedContractShape(value, resource as unknown as Record<string, any>)?.schema ??
        resolveTypeFieldSchema(value, schemaForRef),
      schemaForRef,
    );
    if (unserializable) {
      throw new RuntimeError("ERR_SCHEMA_NOT_SERIALIZABLE", `${resourceLabel}: ${unserializable.message}`);
    }
    this.refuseLiveRestInputs(configSchema as Record<string, any>, resource, evalContext, resourceLabel, schemaForRef);

    // A map of path variables against the template it fills, judged as written:
    // an expression at the template field is never expanded. A reference there
    // is read off the declaration it names. Same reader as `telo check`.
    const pathParamsHost: PathParamsHost = {
      external: schemaForRef,
      declarationOf: (value, holder) => {
        const injected = declarationOfInstance(value);
        if (injected) return injected as unknown as Record<string, any>;
        if (!isResolvedReference(value)) return undefined;
        const scope = declarationScopeOf(holder) ?? (evalContext instanceof EvaluationContext ? evalContext : undefined);
        return scope?.resolveDeclaredManifest?.(value.name, value.alias) as Record<string, any> | undefined;
      },
    };
    const [pathParams] = pathParamsProblems(configSchema as Record<string, any>, resource as Record<string, any>, pathParamsHost);
    if (pathParams) {
      throw new RuntimeError(`ERR_${pathParams.code}`, `${resourceLabel}: ${pathParams.message}`);
    }

    // Every text the resource holds is judged in the language of the module
    // that wrote it; who wrote what is settled now, while an expression still
    // shows as one. Same readers as `telo check`'s text pass.
    const textSite = {
      label: resourceLabel,
      schema: configSchema as Record<string, any>,
      resolveRef: standingShapes,
    };
    const textProvenance = prepareResourceTexts(
      resource,
      textSite,
      this.moduleLang(kindModule.source),
      textProvenanceOf(resource),
    );
    refuseMisplacedTextKeys(resource);
    refuseKeyedTexts(
      resource,
      resourceLabel,
      this.moduleLang(kindModule.source),
      !!keyedSetOf(definition, (kind, module) => this.registry.resolveDefinitionIn(kind, module)),
    );

    // An expression at or above a reference slot is refused BEFORE it is
    // evaluated: CEL values are data, so expanding it leaves data where the
    // slot's holder expects an instance, and nothing downstream recovers the
    // reference. Compile-eval is a legal eval site — a `Telo.Provider`'s whole
    // root is one implicitly — which is why this had to be stated here rather
    // than being caught by the CEL rules; a runtime-eval field and a field a
    // region covers are too, and the controller's own per-call expansion would
    // leave the same data there. Same reader as `REF_SLOT_COMPUTED`.
    if (compile.length || runtime.length || regions.length) {
      refuseComputedRefSlots(
        resourceLabel,
        this.declaringViewOf(kindModule, resource).referencePositionsOf(resource),
        { isEvaluated: (path) => evaluatedField(sites, path) },
      );
    }
    // A controller that forwards its configuration (a template's, an inherited
    // `base:` mapping's) hands its fields on as written, so an accessor field
    // reaches the kind that reads it as the chain, and becomes a binding there.
    // An inheriting kind with no mapping is created by its ancestor's controller
    // and forwards exactly when that controller does.
    const controlling =
      definition && isInheritedDelegation(definition, this.scopedDefResolver())
        ? controllerBearingAncestor(definition, this.scopedDefResolver())
        : definition;
    const forwardsConfig =
      !!mapper ||
      (!!controlling && hasOwnControllerOrTemplate(controlling) && !controlling.controllers?.length);
    const accessorFieldsHeld = refuseNonChainAccessors(resourceLabel, resource, accessor, accessorContexts);

    // A delegated field is judged as `telo check` judges it, and what the
    // controller receives is written once the evaluated results have been held
    // to their slots.
    const moduleCtxOfResource = this.findModuleContext(evalContext);
    if (!forwardsConfig) refuseMisplacedPaths(resourceLabel, resource as Record<string, unknown>, deliverySites);
    const delegatedHeld = judgeDelegatedFields(
      resourceLabel,
      resource as Record<string, unknown>,
      deliverySites,
      this.delegatedHostOf(moduleCtxOfResource, resource),
    );

    // A startup read of observed state waits for its producer's `init()`.
    if (compile.length && evalContext instanceof EvaluationContext) {
      evalContext.deferPendingStartupReads(resourceLabel, resource, sites);
    }

    // Expand compile-time CEL fields before passing to the controller.
    const holes = [...accessor.map((site) => site.path), ...delegated.map((site) => site.path)];
    const expandedResource = compile.length
      ? ((evalContext instanceof EvaluationContext
          ? evalContext.expandCreationFields(resource as Record<string, unknown>, sites, holes)
          : evalContext.expandPaths(resource as Record<string, unknown>, [...compile], [
              ...holes,
              ...runtime,
              ...stepBodyPatterns(sites),
            ])) as ResourceManifest)
      : resource;
    // A value of a type with members an expression produced — text, or an object of
    // members — is built only now, and every one the resource holds is held to its
    // slot's arguments; its whole text and sensitive members join the redaction set
    // of the context owning the resource.
    const { redacted: redactedMembers, refusals: membersRefused } = buildMembersValues(
      expandedResource as Record<string, unknown>,
      configSchema as Record<string, any>,
      acceptsBy(validator),
      schemaForRef,
    );
    const [unbuilt] = membersRefused;
    if (unbuilt) {
      throw new RuntimeError(
        unbuilt.code,
        `${resourceLabel}: ${unbuilt.pointer} is not a ${unbuilt.type}: ${unbuilt.reason}`,
      );
    }
    // A host path that exists as the other kind of entry than its slot names, or
    // a file of another media type — a module file, an expression's result or a
    // variable's value alike.
    refuseMismatchedHostPaths(
      expandedResource as Record<string, unknown>,
      configSchema as Record<string, any>,
      resourceLabel,
      schemaForRef,
    );
    // Validation saw an expression's placeholder; its result is known only now.
    if (compile.length) {
      refuseRelativeHostPaths(
        expandedResource as Record<string, unknown>,
        configSchema as Record<string, any>,
        resourceLabel,
        schemaForRef,
      );
      refuseMalformedFormats(
        expandedResource as Record<string, unknown>,
        configSchema as Record<string, any>,
        resourceLabel,
        schemaForRef,
      );
      refuseMistypedResults(
        resource,
        expandedResource,
        configSchema as Record<string, any>,
        validator,
        (path, problem) =>
          new RuntimeError(
            "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED",
            `${resourceLabel}: ${path} ${problem}.`,
          ),
        { external: schemaForRef },
      );
    }
    // The checks above read each evaluated result against its slot; a binding
    // is not a result, so it replaces the accessor field only now.
    const processedResource = forwardsConfig
      ? forwardDelegated(expandedResource, delegatedHeld.fields, delegatedHeld.writing)
      : deliverDelegated(
          withAccessorBindings(expandedResource, accessorFieldsHeld),
          delegatedHeld.fields,
          delegatedHeld.writing,
        );

    if (forwarded) {
      holdForwarded(
        processedResource as Record<string, unknown>,
        this.referenceSitesIn(kindModule, processedResource),
        this.slotHolderOf(processedResource, definition),
      );
    }

    const moduleCtx = this.findModuleContext(evalContext);
    if (redactedMembers.length > 0) (moduleCtx as unknown as RedactionHost).addRedactedValues(redactedMembers);
    // A value naming a browser entry's export names one the resource's own
    // module declares. Same reader as `BROWSER_ENTRY_UNKNOWN` / `BROWSER_EXPORT_UNKNOWN`.
    const exportSites = browserExportSites(configSchema as Record<string, any>, processedResource);
    if (exportSites.length > 0) {
      const declared = this.getDeclaringModule(moduleCtx.source)?.browser ?? [];
      for (const problem of browserExportProblems(exportSites, declared)) {
        throw new RuntimeError(`ERR_${problem.code}`, `${resourceLabel}: ${problem.message}`);
      }
    }
    // A forwarding controller receives the text as written too, its provenance
    // recorded for the manifests it hands on; every other receives each `Text`
    // as its record, on a copy, so the declaration keeps what its author wrote —
    // and a text an expression it evaluates later produces is settled when it
    // evaluates it.
    const settledTexts = settleResourceTexts(
      processedResource,
      textSite,
      textProvenance,
      !forwardsConfig,
      new WrittenFields([...accessorFieldsHeld, ...delegatedHeld.fields]),
    );
    recordTextProvenance(processedResource, textProvenance);
    if (settledTexts?.copy) {
      recordControllerCopy(processedResource, settledTexts.copy.resource, settledTexts.copy.textPaths);
    }
    // A native function receives each dependency at a data site as the
    // referent's configuration — on its own copy, kept off Phase-5 injection,
    // while its declaration keeps the reference every edge follows.
    let received = settledTexts?.copy?.resource ?? processedResource;
    if (nativeFunction) {
      if (!(evalContext instanceof EvaluationContext)) {
        throw new RuntimeError(
          "ERR_FATAL",
          `${resourceLabel}: created in a context that cannot resolve references.`,
        );
      }
      const owner = evalContext;
      const delivered = deliverDataSites({
        label: resourceLabel,
        declaration: processedResource,
        base: received,
        sites: this.referenceSitesIn(kindModule, processedResource),
        resolve: (name, alias) =>
          resolveReference(
            { name, ...(alias ? { alias } : {}) },
            (n, a) => owner.injectionInstance(n, a),
            (n) => owner.injectionPending(n),
          ),
        beyondReach: (name, alias) => (!alias || alias === "Self") && owner.declaredBeyondReach(name),
        host: this.dataViewHost,
      });
      if (delivered) {
        for (const reached of delivered.reached) this.recordReached(holder, reached);
        received = delivered.manifest;
        recordControllerCopy(processedResource, received, [
          ...(settledTexts?.copy?.textPaths ?? []),
          ...delivered.paths,
        ]);
      }
    }
    recordReceivedConfiguration(processedResource, received);
    let ctx: ResourceContext;
    let instance: ResourceInstance | null;
    // The layers of the chain whose `inputs:` / `result:` translate the contract
    // the controller understands into this kind's, nearest the controller first.
    let mappingLayers: InheritedLayer[] = [];
    let levels: readonly ConfigurationLevel[] = definition ? [{ definition, configuration: received }] : [];
    let bodies = mappedBy?.bodies ?? [];
    if (mapper) {
      // The mapping builds the configuration the ancestor's controller receives;
      // that pass creates the one instance, in this same owning context.
      const declaredKind = mappedBy?.declaredKind ?? resolvedKind;
      const consumer = mappedBy?.consumer ?? { declaration: processedResource, context: evalContext as EvaluationContext };
      const mapped = await this.mappedConfiguration(evalContext, kindModule, processedResource, definition!, mapper, (self) =>
        createMappedDeclarations(
          mapper,
          self,
          kindModule,
          processedResource,
          this.createResourceContext(moduleCtx, processedResource, evalContext.ownerPrefix, evalContext, declaredKind) as ResourceContextImpl,
          consumer,
        ),
      );
      if (!mapped) return null;
      const own = mapped.drawn ? [mapped.drawn] : [];
      const created = await this._createInstance(evalContext, mapped.resource, {
        writer: mapped.writer,
        declaredKind,
        consumer,
        bodies: [...bodies, ...own],
      }).catch(async (error) => {
        await undoMappedDeclarations(own, error);
        throw error;
      });
      if (!created) {
        await undoMappedDeclarations(own);
        return null;
      }
      ({ ctx, instance, bodies } = created);
      recordReceivedConfiguration(processedResource, created.received);
      levels = [...levels, ...created.levels];
      mappingLayers = mapped.layers;
    } else {
      ctx = this.createResourceContext(
        moduleCtx,
        processedResource,
        evalContext.ownerPrefix,
        // Snapshot publication targets the context that OWNS the instance — for a
        // `with:`-scoped resource that is the per-run scope child, not the module.
        evalContext,
        // The declared resource's kind: what its logs name, and what its
        // controller's own files are found through.
        mappedBy?.declaredKind ?? resolvedKind,
      );
      for (const body of bodies) {
        (ctx as ResourceContextImpl).effects.register("the mapping's own declarations", () => body.teardownResources());
      }
      if (settledTexts?.late) (ctx as ResourceContextImpl).bindLateTexts(settledTexts.late);
      this.bindSynthesizedSchemas(ctx as ResourceContextImpl, processedResource, holder);
      // A mapped configuration spells its kind in the module that wrote the
      // mapping; the copies the pipeline made carry that too, so a template
      // controller receiving one resolves its body's scope from there.
      if (mappedBy) {
        recordKindScope(processedResource, mappedBy.writer);
        recordKindScope(received, mappedBy.writer);
      }
      // Resolved before create(): a deferral here must not orphan a created instance.
      if (controlling !== definition) {
        mappingLayers = this.inheritedLayers(evalContext, kindModule, processedResource, definition!);
      }
      instance = await controller!.create!(
        received,
        nativeFunction ? (functionContextOf(ctx) as unknown as ResourceContext) : ctx,
      );
      if (!instance) return null;
      registerDerivedShape(processedResource, effective, ctx as ResourceContextImpl);
    }
    if (callable) {
      const signature = resolveSignature(processedResource, definition, this.scopedDefResolver());
      const paramsWriter = this.shapeReferenceWriter(processedResource, ctx, definition, "params", signature.params);
      const returnsWriter = this.shapeReferenceWriter(processedResource, ctx, definition, "returns", signature.returns);
      refuseNonShapeReferences(
        resourceLabel,
        [
          ...(paramsWriter
            ? (signature.params ?? []).map((param, index) => ({
                path: `params[${index}].schema`,
                schema: param.schema,
                writer: paramsWriter,
              }))
            : []),
          ...(returnsWriter ? [{ path: "returns.schema", schema: signature.returns?.schema, writer: returnsWriter }] : []),
        ],
        schemaForRef,
        (declaration) => this.printedKindOf(declaration),
      );
      bindFunction(
        instance,
        resourceLabel,
        signature,
        (schema) => validator.compile(schema),
        standingShapes,
        ctx.log,
        nativeFunction,
      );
    }

    // The configuration a mapping built is part of the declared resource's
    // creation: the one handle, declaration record, identity and effect frames
    // below are the declared resource's.
    if (!nested) {
      // Mint the instance's identity here, at the single instance-production
      // site, so an instance is never observable without a handle — the same
      // argument that put contract binding here.
      const handle = mintResourceHandle(
        instance,
        resolvedKind,
        (processedResource.metadata?.name as string | undefined) ?? "<unnamed>",
      );
      recordInstanceDeclaration(instance, processedResource);
      recordOutermostDeclaration(instance, processedResource);
      recordMappedBodies(instance, bodies);
      recordDeclarationScope(processedResource, evalContext, resource);
      // Stamp the DECLARATION SITE here rather than at Phase-5 injection, because
      // this is the only point where the instance and the context that declared it
      // are both in hand: injection sees the consumer's context, not the target's,
      // so a module stamped there would be whoever referenced it. Without it a
      // durable step could not name its target anywhere the instance does not
      // exist — the whole reason `step()` takes an identity at all.
      const originPointer = originPointerOf(processedResource);
      stampRefIdentity(instance, resolvedKind, processedResource.metadata?.name ?? "<unnamed>", {
        ...(moduleCtx?.source ? { module: moduleCtx.source } : {}),
        ...(originPointer === undefined ? {} : { pointer: originPointer }),
      });
      (ctx as ResourceContextImpl).bindResourceIdentity(handle, resolvedKind, processedResource);
      // Dispatch is nominal: the instance is entered only through its role's
      // entry point, which its controller must implement.
      const role = this.registry.effectiveKindOf(definition)?.role;
      const entryPoint = entryPointOf(role);
      if (role !== undefined && entryPoint !== undefined) {
        refuseMissingEntryPoint(
          instance,
          entryPoint,
          role,
          resourceLabel,
          effectiveContractField(definition, this.scopedDefResolver(), "outputType") !== undefined,
        );
        bindEntryPoint(instance, entryPoint, role);
        if (this.replaces) mayBeReplaced(instance);
      }
      // The observations this instance owes the kernel: one per concrete pointer
      // at an observing slot, due by the deadline its role's entry point has.
      const observing = observingPointers(this.referenceSitesIn(kindModule, processedResource));
      if (observing.size > 0) {
        const tracker = new NeedObservations(
          `${printKind(resolvedKind, this.kindNames, String(processedResource.kind))} '${(processedResource.metadata?.name as string | undefined) ?? "<unnamed>"}'`,
          observationDeadline(this.registry.effectiveKindOf(definition)?.role),
          observing,
        );
        (ctx as ResourceContextImpl).bindNeedObservations(tracker);
        trackNeedObservations(instance, tracker);
      }
    }

    // Bind the resolved invocation contract to the instance, here at the kernel's
    // single instance-production site — so every consumer holds an already
    // enforcing instance, including the majority that read a Phase-5-injected ref
    // straight off their own config and never reach a dispatch chokepoint.
    //
    // An inheriting kind binds in nested order: the contract its controller
    // understands innermost (bound by the pass that created a mapped
    // configuration, or here), then each `inputs:` / `result:` mapping nearest
    // that controller first, then its own outermost. One dispatch checks, in
    // order: own inputs → mapping → controller's inputs → controller →
    // controller's result → mapping → own result.
    if (mappingLayers.length > 0 && !mapper && controlling) {
      this.bindInvocationContract(
        instance,
        processedResource,
        `${controlling.metadata.module}.${controlling.metadata.name}`,
        ctx,
        levels,
      );
    }
    for (const layer of mappingLayers) {
      bindDispatchMapping(instance, layer.definition, layer.context, layer.self, layer.forward);
    }
    this.refuseUndeclaredPropertyNames(processedResource, ctx);
    this.refuseTypedPathParams(resource, processedResource, configSchema as Record<string, any>, ctx, resourceLabel, pathParamsHost);
    this.bindInvocationContract(instance, processedResource, resolvedKind, ctx, levels);

    if (!nested) {
      // Record the instance's inverse accumulator here, at the single
      // instance-production site, for the same reason the handle is minted
      // here: the teardown cascade holds an instance and nothing else. The
      // detached drain is NOT folded into teardown — it waits for in-flight
      // work rather than undoing anything, so the teardown cascade calls it
      // directly (see `EvaluationContext.teardownResources`).
      bindEffectOwner(instance, ctx as ResourceContextImpl);
      await this.attachListedSink(evalContext, processedResource, definition, instance, ctx);
    }

    // A runtime field stays compiled for its controller, which evaluates it on
    // each occasion; a kind entered through `invoke` also has the runtime paths
    // of each call's inputs expanded. Read off the role's entry point, which is
    // how the kernel dispatches: a kind entered any other way takes no inputs.
    const runtimeRole = this.registry.effectiveKindOf(definition)?.role;
    if (!runtime.length || entryPointOf(runtimeRole) !== "invoke") {
      return { instance, ctx, resource: processedResource, received, levels, bodies };
    }

    // Override invoke in-place so all lifecycle methods (init/invoke/teardown/snapshot)
    // share the same `this`. A wrapper object would split identity: state mutated by
    // init() on the wrapper would be invisible to the original invoke(), which still
    // runs with `this === instance`. Mutating in place also preserves the prototype
    // chain — class-declared methods remain reachable.
    refuseMissingEntryPoint(instance, "invoke", runtimeRole!, resourceLabel, false);
    expandInvokedInputs(instance, evalContext, runtime);
    return { instance, ctx, resource: processedResource, received, levels, bodies };
  }

  /** What resolving a module call reads from the kernel. */
  private readonly functionResolutionHost: FunctionResolutionHost = {
    getDefinition: (kind) => this.controllers.getDefinition(kind),
    resolveDef: (kind, from) => this.scopedDefResolver()(kind, from),
    shapesOf: (declaration) => {
      const view = declaration ? this.declaringViewOf(undefined, declaration) : (this.rootContext.analysisView ?? this.registry);
      return (ref) => this.shapeIn(view, ref);
    },
    moduleLang: (source) => this.moduleLang(source),
  };

  /** What building a native function's data views reads from the kernel: a
   *  declaration's sites, and a reference it writes resolved in the context that
   *  declared it, as Phase-5 injection resolves it there. */
  private readonly dataViewHost: DataViewHost = {
    sitesOf: (declaration, configuration) => this.referenceSitesIn(undefined, declaration, configuration),
    instanceFor: (declaration, name, alias) => {
      const scope = declarationScopeOf(declaration);
      return scope instanceof EvaluationContext ? scope.injectionInstance(name, alias) : undefined;
    },
    beyondReach: (declaration, name, alias) => {
      const scope = declarationScopeOf(declaration);
      return (
        (!alias || alias === "Self") &&
        scope instanceof EvaluationContext &&
        scope.declaredBeyondReach(name)
      );
    },
  };

  /** What decoding a resource's plain-encoded literals reads from the kernel. */
  private readonly literalDecodingHost: LiteralDecodingHost = {
    registry: () => this.registry,
    rootModules: () => new Set(this._appName ? [this._appName] : []),
    typeRequests: () => this.typeRequests(),
  };

  /**
   * A target's inputs that a `restInputs: data` slot of `resource` leaves to
   * per-call data are serialized, so none holds a live value — the walk
   * `telo check` reads, over the declarations the load holds. A target whose
   * declaration or contract cannot be read gives no verdict.
   */
  private refuseLiveRestInputs(
    configSchema: Record<string, any>,
    resource: ResourceManifest,
    evalContext: unknown,
    resourceLabel: string,
    schemaForRef: (ref: string) => Record<string, any> | undefined,
  ): void {
    for (const site of restInputsSites(configSchema, resource, schemaForRef)) {
      const value = site.value;
      const target =
        (declarationOfInstance(value) as unknown as Record<string, any> | undefined) ??
        (isResolvedReference(value)
          ? ((declarationScopeOf(resource as unknown as Record<string, any>) ??
              (evalContext instanceof EvaluationContext ? evalContext : undefined)
            )?.resolveDeclaredManifest?.(value.name, value.alias) as Record<string, any> | undefined)
          : undefined);
      if (!target || typeof target.kind !== "string") continue;
      const definition = this.registry.resolveDefinitionIn(target.kind, target.metadata?.module);
      const declared = target.inputType ?? effectiveContractField(definition, this.scopedDefResolver(), "inputType");
      if (declared === undefined || declared === null) continue;
      const contract =
        this.resolveNamedContractShape(declared, target)?.schema ?? resolveTypeFieldSchema(declared, schemaForRef);
      const live = contract && restInputsLiveMember(contract, site.passed, schemaForRef);
      if (!live) continue;
      const name = (target.metadata?.name as string | undefined) ?? (isResolvedReference(value) ? value.name : "");
      throw new RuntimeError(
        "ERR_SCHEMA_NOT_SERIALIZABLE",
        `${resourceLabel}: ${restInputsLiveMessage(name, site.pointer.slice(1).replace(/\//g, "."), live)}`,
      );
    }
  }

  /**
   * The named shape a contract field of `holder` names — in whichever module
   * declares it, `extends` parents folded — read from the declarations the load
   * holds, so it answers before any shape is created or any import initialized.
   */
  resolveNamedContractShape(
    typeField: unknown,
    holder: Record<string, any>,
  ): NamedContractShape | undefined {
    return this.registry.namedShapeOf(typeField, holder, {
      rootModules: this.literalDecodingHost.rootModules(),
      types: this.typeRequests(),
    });
  }

  /**
   * A declaration as a read across a reference sees it — a named shape with its
   * `extends` parents folded — by the reading `telo check` takes, over the
   * declarations the load holds, so it answers whether or not the shape exists.
   */
  readAcrossReference<T extends Record<string, any>>(declaration: T): T {
    const requests = this.typeRequests();
    if (this.acrossReading?.requests !== requests) {
      this.acrossReading = { requests, read: namedShapeReading(requests) };
    }
    return this.acrossReading.read(declaration);
  }

  private acrossReading?: {
    requests: DeclarationRequests;
    read: ReturnType<typeof namedShapeReading>;
  };

  /** Requests over {@link typeDeclarations}, a shape the analysis extracted from
   *  a library's export — which no document holds — answered from the registry. */
  private typeRequests(): DeclarationRequests {
    const declarations = this.typeDeclarations();
    const { loaded } = this;
    if (loaded.typeRequests?.declarations !== declarations) {
      loaded.typeRequests = {
        declarations,
        requests: listRequests(declarations as unknown as ResourceManifest[], {
          shapes: (id) => this.registry.shapeLookup(id),
          derivedShapes: (id) => this.registry.derivedShapeLookup(id),
        }),
      };
    }
    return loaded.typeRequests.requests;
  }

  /** Every declaration a named type resolves against: the analyzed set plus each
   *  module's own documents, since a library's internal shapes are not forwarded. */
  private typeDeclarations(): Record<string, any>[] {
    const { loaded } = this;
    const { graph, staticManifests: manifests, typeDeclarations: memo } = loaded;
    if (memo && memo.graph === graph && memo.manifests === manifests) return memo.declarations;
    const graphDocs = graph ? [...graph.modules.values()].flatMap((mod) => flattenLoadedModule(mod, moduleIdentityOf(graph, mod))) : [];
    const declarations = [...manifests, ...graphDocs] as Record<string, any>[];
    loaded.typeDeclarations = { graph, manifests, declarations };
    return declarations;
  }

  /**
   * Resolves a kind in the module that declared the document it is read off —
   * `extends` aliases are lexical, so a chain crossing modules re-scopes at
   * every hop — and answers the definition as its registration settled it. The
   * registry decides which kind a name is: it holds each `extends` canonical,
   * where a written alias may be another library's name.
   */
  private scopedDefResolver(): DefResolver {
    return (kind, from) => {
      const read = from?.extends === kind ? this.registry.resolveDefinition(registeredKindOf(from)!) : undefined;
      return this.settledDefinition(this.registry.resolveDefinitionIn(read?.extends ?? kind, from?.metadata?.module));
    };
  }

  /** `definition`, as the registry of a load holds it, as the kind's registration
   *  settled it: a load that leaves the kind standing holds its document as read. */
  private settledDefinition(definition: ResourceDefinition | undefined): ResourceDefinition | undefined {
    return definition && (this.controllers.getDefinition(registeredKindOf(definition)!) ?? definition);
  }

  /**
   * The module that wrote `held`, the contract or signature half of `resource`
   * in force: the definition along `extends` declaring it when `held` is that
   * definition's, else the resource itself. A `telo:` reference in it names a
   * declaration in that module's reach — an unexported one of a library
   * included. None for a built-in's, which names no module's declarations.
   */
  private shapeReferenceWriter(
    resource: ResourceManifest,
    ctx: ResourceContext,
    definition: ResourceDefinition | undefined,
    half: ReplacingDeclaration,
    held: unknown,
  ): ModuleContext | undefined {
    const declarer = contractDeclarer(definition, this.scopedDefResolver(), half);
    if (!declarer || held === undefined || (declarer as unknown as Record<string, unknown>)[half] !== held) {
      return ctx.moduleContext as unknown as ModuleContext;
    }
    if (declarer.metadata?.module === "Telo") return undefined;
    return declaringContextOf(resource, ctx, declarer);
  }

  /** What a contract and a synthesized schema are resolved through for a
   *  resource created under `ctx`: its type validators, and the projection
   *  scope reading the live declarations. */
  private contractScope(
    ctx: ResourceContext,
    /** Told of each declaration a reference is read through. */
    reading?: (declaration: ResourceManifest) => void,
  ): { factory: ContractValidatorFactory; projections: ProjectionScope } {
    const impl = ctx as ResourceContextImpl;
    const factory = Object.assign((typeRef: unknown) => impl.createTypeValidator(typeRef as any), {
      schemaOf: (typeRef: unknown) => impl.resolveTypeSchema(typeRef),
      resolveRef: (ref: string) => impl.lookupSchema(ref) as Record<string, any> | undefined,
      varies: (ref: string) => impl.shapeVaries(ref),
      withRules: (name: string | undefined, schema: Record<string, any>) =>
        impl.createTypeValidatorWithRules(name, schema),
      accepts: (schema: Record<string, any>, value: unknown) =>
        impl.createSchemaValidator(schema).isValid(value),
    }) as ContractValidatorFactory;

    // A DECLARATION-derived slot resolves each reference in the context that
    // DECLARED the declaration holding it — this resource's own for the first
    // hop, so a bare name means the same thing here as it does to `!ref` and to
    // CEL (scope-local first, enclosing module as the fallback), and the
    // declaring library's past it. An alias routes into that scope's import.
    const projections: ProjectionScope = {
      resolveDefinition: (kind, declaration) => {
        const direct = this.controllers.getDefinition(kind);
        if (direct) return direct as unknown as Record<string, any>;
        const scope = declarationScopeOf(declaration);
        if (scope) {
          const canonical = scope.kindResolver?.(kind);
          return canonical === undefined
            ? undefined
            : (this.controllers.getDefinition(canonical) as unknown as Record<string, any> | undefined);
        }
        // A declaration not registered yet — the one being created, an entry a
        // template body holds — resolves in the module stamped on it.
        const module = declaration?.metadata?.module;
        if (typeof module !== "string") return undefined;
        const found = this.registry.resolveDefinitionIn(kind, module);
        if (!found) return undefined;
        const canonical = `${found.metadata.module}.${found.metadata.name}`;
        return (this.controllers.getDefinition(canonical) ?? found) as unknown as Record<string, any>;
      },
      effectiveKind: (definition) => this.registry.effectiveKindOf(definition as unknown as ResourceDefinition),
      // The slot holds the LIVE INSTANCE by now — Phase-5 injection runs before
      // create — so the declaration is recovered by instance identity. The ref
      // shape is still accepted: a ref slot on a `with:`-scoped resource is not
      // an injection site, and a `use: schema` target a declaration names may
      // not be created yet — declarations are all registered before creation
      // starts, so neither is ever a deferral.
      resolveManifest: (value, holder) => {
        const injected = declarationOfInstance(value);
        if (injected) {
          reading?.(injected);
          return { manifest: injected as unknown as Record<string, any> };
        }
        const ref = readProjectionRef(value);
        if (!ref) return undefined;
        const scope = declarationScopeOf(holder);
        const found = scope ? scope.resolveDeclaredManifest?.(ref.name, ref.alias) : impl.declaredManifest(ref.name, ref.alias);
        if (found) reading?.(found);
        return found ? { manifest: found as unknown as Record<string, any> } : undefined;
      },
      // The sites Phase-5 injection substitutes are the ones that decide where
      // a reference is, with the kind resolved in the declaring module's scope.
      referenceSlots: (declaration, scope) => {
        const module = declaration.metadata?.module ?? scope.metadata?.module;
        const view = { ...declaration, metadata: { ...declaration.metadata, module } };
        if (!this.registry.resolveDefinitionIn(String(declaration.kind), module)) return undefined;
        return this.referenceSitesIn(
          declarationScopeOf(declaration) ?? declarationScopeOf(scope),
          view as ResourceManifest,
          declaration,
        )
          .filter((site) => site.refs.length > 0)
          .map((site) => site.path);
      },
      isLiveReference: (value) => declarationOfInstance(value) !== undefined,
      // A conditional modifier default is decided as `telo check` decides it.
      conditions: judgeWithoutShapes,
      authored: (declaration) =>
        (authoredDeclarationOf(declaration) as unknown as Record<string, any> | undefined) ??
        declaration,
    };

    return { factory, projections };
  }

  private bindSynthesizedSchemas(ctx: ResourceContextImpl, resource: ResourceManifest, holder: Holder | undefined): void {
    ctx.bindSynthesizedSchemas((place) => this.synthesizedSchemaAt(resource, holder, ctx, place));
  }

  /** The JSON Schema the value at `place` in `resource` stands for under
   *  `x-telo-synthesized-schema`, read over the live declarations — what
   *  `ctx.resolveSynthesizedSchema` answers. */
  private synthesizedSchemaAt(
    resource: ResourceManifest,
    holder: Holder | undefined,
    ctx: ResourceContext,
    place: readonly string[],
  ): Record<string, unknown> | undefined {
    const { factory, projections } = this.contractScope(ctx, (declaration) =>
      this.recordReached(holder, declaration),
    );
    const host: ValueSchemaHost = { scope: projections, typeSchemaOf: (value) => factory.schemaOf(value) };
    return synthesisOf(host).schemaAt(resource as unknown as Record<string, any>, place);
  }

  /**
   * Refuses a string naming a property the schema it is held to does not
   * declare (`x-telo-property-name-of`), read over the live declarations — the
   * twin of `telo check`'s `PROPERTY_NAME_UNDECLARED`, which a dependency's
   * resource never reaches.
   */
  private refuseUndeclaredPropertyNames(resource: ResourceManifest, ctx: ResourceContext): void {
    const { factory, projections } = this.contractScope(ctx);
    const host: ValueSchemaHost = { scope: projections, typeSchemaOf: (value) => factory.schemaOf(value) };
    const [finding] = propertyNameFindings(resource as unknown as Record<string, any>, synthesisOf(host));
    if (finding) {
      throw new RuntimeError(
        "ERR_PROPERTY_NAME_UNDECLARED",
        `${resource.kind}/${resource.metadata?.name ?? "<unnamed>"}: field '${finding.path}': ${finding.message}`,
      );
    }
  }

  /**
   * The path-variable check of the values a kind types from elsewhere
   * (`x-telo-value-schema-from`): each value as `written`, against its type read
   * over the live declarations — known only once what `resource` names exists.
   */
  private refuseTypedPathParams(
    written: ResourceManifest,
    resource: ResourceManifest,
    schema: Record<string, any>,
    ctx: ResourceContext,
    label: string,
    host: PathParamsHost,
  ): void {
    if (valueSchemaSlots(schema).length === 0) return;
    const { factory, projections } = this.contractScope(ctx);
    // A type is read off the declaration its author wrote, never off the
    // configuration a `base:` mapping built from it.
    const scope: ProjectionScope = {
      ...projections,
      resolveManifest: (value, holder, trail) => {
        const declared = instanceDeclaration(value);
        return declared
          ? { manifest: declared as unknown as Record<string, any> }
          : projections.resolveManifest(value, holder, trail);
      },
    };
    const valueSchemaHost: ValueSchemaHost = { scope, typeSchemaOf: (value) => factory.schemaOf(value) };
    const [problem] = typedPathParamsProblems(written as Record<string, any>, {
      ...host,
      typedValues: () =>
        valueSchemaSites(resource as Record<string, any>, schema, { types: this.typeRequests(), valueSchemaHost }).map((site) => ({
          path: site.path,
          schema: site.schema,
          value: navigateConcretePath(written as Record<string, any>, site.path),
        })),
    });
    if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${label}: ${problem.message}`);
  }

  /**
   * Resolve and bind both directions of a resource's invocation contract.
   *
   * The declaration is layered instance-manifest → nearest along `extends`;
   * contracts never merge (a call signature is not additive the way construction
   * config is), so a definition that declares one fully replaces its ancestor's.
   * Resolution runs in the scope that DECLARED each definition — an `extends`
   * alias is lexical, and a `telo#Type` reference goes through import aliases, so
   * a chain crossing module boundaries re-scopes at every hop.
   */
  private bindInvocationContract(
    instance: ResourceInstance,
    resource: ResourceManifest,
    resolvedKind: string,
    ctx: ResourceContext,
    levels: readonly ConfigurationLevel[],
  ): void {
    const definition = this.controllers.getDefinition(resolvedKind);
    if (!definition) return;
    const effective = this.registry.effectiveKindOf(definition);

    const impl = ctx as ResourceContextImpl;
    const resolveDef = this.scopedDefResolver();
    const { factory, projections } = this.contractScope(ctx);

    refuseNonShapeReferences(
      `${printKind(resolvedKind, this.kindNames, String(resource.kind))}/${resource.metadata?.name ?? "<unnamed>"}`,
      (["inputType", "outputType"] as const).flatMap((direction) => {
        const schema =
          (resource as unknown as Record<string, unknown>)[direction] ??
          effectiveContractField(definition, resolveDef, direction);
        const writer = this.shapeReferenceWriter(resource, ctx, definition, direction, schema);
        return writer ? [{ path: direction, schema, writer }] : [];
      }),
      (ref) => impl.lookupSchema(ref),
      (declaration) => this.printedKindOf(declaration),
    );
    const input = resolveBoundContract(
      "inputType",
      resource,
      definition,
      resolveDef,
      factory,
      projections,
    );
    const output = resolveBoundContract(
      "outputType",
      resource,
      definition,
      resolveDef,
      factory,
      projections,
    );
    const attempted = this.attemptedCallOf(resource, resolvedKind, impl, levels, input);
    if (!input && !output && !attempted) return;

    // A projection is resolved when the resource is CREATED, so one that cannot
    // resolve fails creation rather than the first call — for the directions an
    // entry point this instance exposes is bound to.
    const invocable = typeof instance.invoke === "function";
    if (input && invocable) input.resolveProjections();
    if (output && (invocable || typeof instance.provide === "function")) {
      output.resolveProjections();
    }

    // Recorded here because this is the only point holding both the instance and
    // its resolved contract — `bindContract` closes over the contract and drops
    // it, and the trace site has only the instance. Lazily, so a contract is
    // still compiled on first dispatch rather than at create time.
    if (input) recordSensitivePaths(instance, "inputType", () => input.sensitivePaths());
    if (input) recordPayloadView(instance, "inputType", (value) => input.payloadView(value, REDACTED));
    if (input) recordSpanAttributes(instance, "inputType", () => input.spanAttributes());
    if (input) impl.setInputScalarPaths(() => input.scalarPaths());
    if (input) recordBoundInput(instance, input);
    if (output) recordSensitivePaths(instance, "outputType", () => output.sensitivePaths());
    if (output) recordPayloadView(instance, "outputType", (value) => output.payloadView(value, REDACTED));
    if (output) recordSpanAttributes(instance, "outputType", () => output.spanAttributes());
    if (output) recordBoundOutput(instance, output);

    bindContract(instance, {
      input,
      output,
      ...(attempted ? { attempted } : {}),
      describeTarget: () => `${printKind(resolvedKind, this.kindNames, String(resource.kind))}/${resource.metadata?.name ?? "<unnamed>"}`,
    });
  }

  /** How a resource's calls are written into the attempt they run under, or
   *  undefined for a kind whose calls are not. */
  private attemptedCallOf(
    resource: ResourceManifest,
    resolvedKind: string,
    ctx: ResourceContextImpl,
    levels: readonly ConfigurationLevel[],
    input: BoundContract | undefined,
  ): AttemptedCall | undefined {
    const definition = this.controllers.getDefinition(resolvedKind);
    const effective = definition && this.registry.effectiveKindOf(definition);
    if (!effective?.schema) return undefined;
    const { retryableCodes: retryable } = effective;
    const slots = attemptSlotsOf(effective.schema);
    if (retryable.size === 0 && !slots.guard && !slots.atomic) return undefined;
    const resolveDef = this.scopedDefResolver();
    const { factory, projections } = this.contractScope(ctx);
    // A contract the resource writes itself replaces the one its kind marks.
    const own = contractOfItsOwn(resource);
    const clears = clearingReader({
      marks: () => (own ? [] : (input?.idempotentContract().inputs ?? [])),
      levels,
      resolveDef,
      schemaOf: (each) => this.registry.effectiveKindOf(each)?.schema,
      external: factory.resolveRef,
    });
    const keyless = (): boolean => {
      const contract = own
        ? resolveBoundContract("inputType", { ...resource, inputType: undefined } as ResourceManifest, definition, resolveDef, factory, projections)
        : input;
      const { inputs, whole } = contract?.idempotentContract() ?? { inputs: [], whole: true };
      return whole && inputs.length === 0;
    };
    let always: boolean | undefined;
    return {
      kind: canonicalKindName(resolvedKind, (identity) => this.registry.moduleNameOf(identity)),
      name: (resource.metadata?.name as string | undefined) ?? "<unnamed>",
      ...(retryable.size > 0 ? { marked: { retryable, clears } } : {}),
      ...(slots.guard
        ? {
            guard: {
              holds: (inputs: unknown) => (always ??= keyless()) || clears(inputs),
              recordedIn: (invokeCtx: InvokeContext) => ctx.guardRecordedIn(invokeCtx),
            },
          }
        : {}),
    };
  }

  /**
   * Register the controller `kindName` inherits — the one of `ancestorKind`,
   * the nearest ancestor that has one — under the inheriting kind itself, loading
   * it first when it is still deferred. A delegating kind's resources are created
   * by that controller directly, so the controller is the ancestor's object; its
   * `register()` already ran for the ancestor.
   */
  async delegateController(
    moduleName: string,
    kindName: string,
    ancestorKind: string,
    fingerprint: string,
  ): Promise<void> {
    let controller = this.controllers.getControllerOrUndefined(ancestorKind, fingerprint);
    if (!controller && (await this.controllers.takeLazyController(ancestorKind, fingerprint))) {
      controller = this.controllers.getControllerOrUndefined(ancestorKind, fingerprint);
    }
    if (!controller) {
      const kind = printKind(`${moduleName}.${kindName}`, this.kindNames);
      const ancestor = printKind(ancestorKind, this.kindNames);
      throw new Error(
        `Kind '${kind}' inherits the controller of '${ancestor}', ` +
          `and no controller is registered for '${ancestor}' (runtime fingerprint "${fingerprint}").`,
      );
    }
    this.controllers.registerController(`${moduleName}.${kindName}`, controller, fingerprint);
  }

  /**
   * The declared resource's configuration as an inheriting kind's resolution
   * reads it — `self` — with every reference site resolved to the live instance
   * it names, through the lookup Phase-5 injection uses. Undefined while one
   * names a resource that does not exist yet.
   */
  private inheritedSelf(
    evalContext: IEvaluationContext,
    kindModule: ModuleContext,
    declared: ResourceManifest,
  ): Record<string, unknown> | undefined {
    const self: Record<string, unknown> = { ...declared };
    if (!(evalContext instanceof EvaluationContext)) return self;
    for (const site of this.referenceSitesIn(kindModule, declared)) {
      if (
        site.refs.length === 0 ||
        site.scopes.length > 0 ||
        isDeclarationReadSite(site) ||
        !isResolvedReference(site.data)
      ) {
        continue;
      }
      const live = resolveReference(
        site.data,
        (name, alias) => evalContext.injectionInstance(name, alias),
        (name) => evalContext.injectionPending(name),
      );
      if (!live) return undefined;
      withValueAt(self, site.keys, live);
    }
    return self;
  }

  /**
   * The configuration `mapper`'s `base:` builds from the declared resource,
   * evaluated in the scope of the module that wrote the mapping: an expression
   * resolves now, a bare `self.<path>` hands on what the declaration holds there,
   * an expression the step engine evaluates later stays bound to that scope, and
   * a reference the mapping writes becomes the live instance it names there, and
   * a declaration it writes inline the one `createDrawn` creates for it.
   * Null while a reference the declared resource holds is not created yet.
   */
  private async mappedConfiguration(
    evalContext: IEvaluationContext,
    kindModule: ModuleContext,
    declared: ResourceManifest,
    definition: ResourceDefinition,
    mapper: ResourceDefinition,
    createDrawn: (self: Record<string, unknown>) => Promise<EvaluationContext>,
  ): Promise<{ resource: ResourceManifest; writer: ModuleContext; layers: InheritedLayer[]; drawn: EvaluationContext | undefined } | null> {
    const self = this.inheritedSelf(evalContext, kindModule, declared);
    if (!self) return null;
    const writer = definitionScopeOf(kindModule, declared.kind, mapper, declared.metadata?.name);
    const forward: SelfForward = (keys) =>
      forwardedValue(self, keys, evalContext as WrittenScope, (d) => this.readAcrossReference(d));
    const resolveDef = this.scopedDefResolver();
    const base = (mapper as { base?: Record<string, unknown> }).base!;
    const parentDef = resolveParent(mapper, resolveDef);
    // A pure step's `value:` the mapping writes is evaluated by the ancestor's
    // step engine at dispatch, which reads a number found there as written, so
    // it stays compiled rather than becoming one `self` computed.
    const parentSchema = this.registry.effectiveKindOf(parentDef)?.schema;
    const kept = parentSchema
      ? stepValueSlots(base, parentSchema, (kind) =>
          this.registry.effectiveKindOf(resolveDef(kind, mapper))?.schema,
        ).map((slot) => `base.${slot}`)
      : [];
    // CEL reads `self` in its declared representation (a declared integer an
    // int, a declared number a double); a bare `self.<path>` forward reads `self`.
    const mapperSchema = this.registry.effectiveKindOf(mapper)?.schema;
    const celSelf = declaredCelViewAt(
      self,
      [],
      declaredViewPaths(mapperSchema, this.analysisViewOf(kindModule, declared.kind).shapeLookup),
    ) as Record<string, unknown>;
    const drawn = holdsMappingResources(mapper) ? await createDrawn(self) : undefined;
    let mapped: Record<string, unknown>;
    try {
      mapped = expandMapping(
        base,
        { context: writer, bindings: { self: celSelf }, forward, owner: mappingOwner(mapper), kept, ...(drawn ? { drawn } : {}) },
        "base",
      ) as Record<string, unknown>;
    } catch (error) {
      if (drawn) await undoMappedDeclarations([drawn], error);
      throw error;
    }
    const resource = {
      kind: (mapper as { extends?: string }).extends!,
      metadata: { ...declared.metadata },
      ...mapped,
    } as ResourceManifest;
    // Who wrote each value the controller receives: what `base:` forwards verbatim
    // is the consumer's, a literal there the mapping module's, anything else computed.
    const provenance = textProvenanceOf(declared);
    if (provenance) recordTextProvenance(resource, mappingProvenance(base, self, provenance));
    recordKindScope(resource, writer);
    return {
      resource,
      writer,
      layers: this.inheritedLayers(evalContext, kindModule, declared, definition, mapper, self),
      drawn,
    };
  }

  /**
   * The definitions of an inheriting kind's chain whose `inputs:` / `result:`
   * translate a replaced contract, nearest the controller first, each with the
   * scope of the module that wrote it — from the kind itself up to `last` (its
   * mapping definition) or to the ancestor whose controller creates it.
   */
  private inheritedLayers(
    evalContext: IEvaluationContext,
    kindModule: ModuleContext,
    declared: ResourceManifest,
    definition: ResourceDefinition,
    last?: ResourceDefinition,
    resolvedSelf?: Record<string, unknown>,
  ): InheritedLayer[] {
    const resolveDef = this.scopedDefResolver();
    const controlling = controllerBearingAncestor(definition, resolveDef);
    const chain: ResourceDefinition[] = [];
    for (const def of [definition, ...ancestorChain(definition, resolveDef)]) {
      if (def === controlling) break;
      chain.push(def);
      if (def === last) break;
    }
    const mapping = chain.filter((def) => {
      const body = def as { inputs?: unknown; result?: unknown };
      return body.inputs != null || body.result != null;
    });
    if (mapping.length === 0) return [];
    const self = resolvedSelf ?? this.inheritedSelf(evalContext, kindModule, declared) ?? { ...declared };
    const forward: SelfForward = (keys) =>
      forwardedValue(self, keys, evalContext as WrittenScope, (d) => this.readAcrossReference(d));
    return mapping.reverse().map((def) => ({
      definition: def,
      context: definitionScopeOf(kindModule, declared.kind, def, declared.metadata?.name),
      self,
      forward,
    }));
  }

  /**
   * Phase 5 — Inject live instances into reference fields of a resource config.
   *
   * Called between create() and init() for every resource. Reads the resource's
   * concrete sites off its kind's reach (`reference-reach.ts`, the enumeration
   * `telo check` reads) and SUBSTITUTES each `{kind, name}` reference with the
   * live ResourceInstance returned by getInstance(name) — behind a local `$ref`,
   * in a root union branch, under a root `additionalProperties` and at every
   * depth of a recursive shape alike. A reference inside a scope array is left
   * as `{kind, name}` — the controller resolves it at runtime.
   *
   * An `x-telo-scope` site is replaced with a scope handle. `owner` is the
   * context the resource belongs to, and the handle hangs off it rather than off
   * the root: a `with:` block's inline declarations name their kinds through the
   * import aliases of the module that DECLARED the resource, so a library's
   * scoped `kind: Acme.Listener` resolves against that library's
   * imports — the root has never heard of the alias.
   */
  private _injectDependencies(
    resource: ResourceManifest,
    getInstance: (name: string, alias?: string) => ResourceInstance | undefined,
    isPending: ((name: string) => boolean) | undefined,
    owner: IEvaluationContext,
  ): void {
    const sites = this.referenceSitesIn(owner, resource);
    const holder = this.slotHolderOf(resource);
    recordDeclarationReads(resource, declarationOnlyNames(sites));
    for (const site of sites) {
      if (site.scopes.length > 0) {
        if (!Array.isArray(site.data) || !site.holder) continue;
        for (const entry of site.data) {
          // A scope field holds inline resource definitions (a `kind:` with
          // its config, named via `metadata.name`). A `!ref` resolves to a
          // `{kind, name}` reference — registering that as a manifest would
          // silently produce a config-less resource, so reject it with an
          // actionable message instead.
          if (isResolvedReference(entry)) {
            const refName = entry.name;
            throw new RuntimeError(
              "ERR_SCOPE_ENTRY_NOT_INLINE",
              `Scope field '${site.path}' on resource '${String(resource.metadata?.name)}' ` +
                `contains a reference (\`!ref ${refName}\`), but scope entries must be inline ` +
                `resource definitions (a \`kind:\` with its config). Declare the resource inline ` +
                `under '${site.path}:', or reference an outer resource from a sibling field ` +
                `such as 'targets:'.`,
            );
          }
        }
        refuseScopedCoReferrers({
          members: site.data,
          field: site.path,
          holder: resource,
          kindOf: (kind) => owner.kindResolver?.(kind) ?? kind,
          sitesOf: (member) => this.referenceSitesIn(owner, member),
          calls: this.registeredCoReferrerCalls(),
          resolve: this.coReferrerDefinitions(),
        });
        (site.holder as Record<string | number, unknown>)[site.key!] = (owner as unknown as EvaluationContext).createScopeHandle(
          site.data as ResourceManifest[],
          resource,
          site.path,
          site.scopes.some(({ scope }) => readScopeAnnotation(scope).openedByDispatch),
        );
        continue;
      }
      // A declaration read is answered from declarations, never injected, so it
      // neither waits for its target nor holds it.
      if (site.refs.length > 0 && !isDeclarationReadSite(site)) injectAtSite(site, holder, getInstance, isPending);
    }
    // The copy a controller received its text records on holds the references
    // the declaration does.
    syncInjectedReferences(resource);
  }
}

/** Make `instance` receive each call's inputs with their `runtime` fields
 *  evaluated. Every argument is forwarded: the second is the InvokeContext. */
function expandInvokedInputs(instance: ResourceInstance, context: IEvaluationContext, runtime: readonly string[]): void {
  const invoke = instance.invoke!.bind(instance) as (inputs: any, ...rest: unknown[]) => Promise<unknown>;
  instance.invoke = async (inputs: any, ...rest: unknown[]) =>
    invoke(context.expandPaths(inputs as Record<string, unknown>, [...runtime]), ...rest);
}

/**
 * The JSON pointer to an inline declaration, from the origin the loader stamped.
 *
 * `xTeloOrigin.keysFromParent` is the place as keys and indices — exact for a
 * key holding a dot, which the dotted `pathFromParent` spelling is not. A pointer
 * is what crosses a boundary, so the conversion happens here rather than being
 * left to each recipient to reinvent.
 */
function originPointerOf(resource: ResourceManifest): string | undefined {
  const origin = resource.metadata?.xTeloOrigin as
    | { parentName?: unknown; keysFromParent?: unknown; stepTarget?: unknown }
    | undefined;
  if (typeof origin?.parentName !== "string" || !Array.isArray(origin.keysFromParent)) {
    return undefined;
  }
  // A step target is identified by its name alone, which already encodes the
  // step's path: that is the identity the step engine minted before extraction
  // moved to load, and a journal compares it without a pointer.
  if (origin.stepTarget === true) return undefined;
  const pointer = (origin.keysFromParent as unknown[])
    .map((key) => String(key).replace(/~/g, "~0").replace(/\//g, "~1"))
    .join("/");
  return `${origin.parentName}#/${pointer}`;
}
