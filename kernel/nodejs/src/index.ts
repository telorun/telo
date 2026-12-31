export { ControllerLoader } from "./controller-loader.js";
export { ControllerRegistry } from "./controller-registry.js";
// The controller entries this kernel implements itself — what a
// `{ runtime: kernel, entry }` candidate is hosted by on Node.
export { BUILTIN_CONTROLLER_ENTRIES } from "./builtin-controllers.js";
export { EvaluationContext } from "./evaluation-context.js";
export { LocalFileSource } from "./manifest-sources/local-file-source.js";
export {
  LocalManifestCacheSource,
  cachePathForCanonical,
  isRemoteEntry,
  resolveCacheRoot,
  resolveEntryDir,
  resolveWorkspaceDir,
  writeManifestCache,
} from "./manifest-sources/local-manifest-cache-source.js";
export {
  MANIFEST_INDEX_DIRECTORY,
  originKey,
  readOriginDigests,
  writeOriginDigests,
} from "./manifest-sources/origin-digests.js";
export { platformUserCacheRoot, remoteCacheRoot } from "./user-cache-root.js";
export { MemorySource } from "./manifest-sources/memory-source.js";
export { WORKSPACE_FILENAME, findWorkspaceRoot, realPath } from "./workspace-marker.js";
export type { Transport } from "./transports/transport.js";
export { HttpTransport } from "./transports/http-transport.js";
export { OciTransport } from "./transports/oci/oci-transport.js";
export { OciClient } from "./transports/oci/oci-client.js";
export { isOciRef, parseOciRef, type ParsedOciRef } from "./transports/oci/oci-ref.js";
// The `fetch` every transport sends with, under `TELO_EGRESS`, for a host fetching on its own.
export { EgressDeniedError, transportFetch } from "./transports/egress-guard.js";
export {
  TransportRegistry,
  defaultTransports,
  defaultTransportRegistry,
  type AroundDownload,
} from "./transports/transport-registry.js";
export { makeTarGz, readTarGz, type BundleEntry } from "./bundle/tar.js";
// The version this runtime reports for itself on `Kernel.Starting`: `X` for a
// release, `X+unreleased` for a build made while `X` is still pending.
export { TELO_RUNTIME_VERSION } from "./telo-runtime-version.js";
export {
  computeDirectoryDigest,
  computeFilesIntegrity,
  computeLayerIntegrity,
  injectLayerIndex,
  isPayloadLink,
  isPinnedDirectory,
  isPinnedFile,
  listPayloadFiles,
  readPayloadFile,
  readPayloadFiles,
  type LayerEntry,
  type PayloadFile,
  type PayloadLink,
  type PayloadPinnedDirectory,
  type PayloadPinnedFile,
  type PayloadRegularFile,
} from "./bundle/files-integrity.js";
export {
  describeLayerViolations,
  findLayerViolations,
  type LayerViolation,
} from "./bundle/layer-entry-rules.js";
export { checkStagedEntry, type StagedEntryState } from "./bundle/staged-entry.js";
export {
  ArchiveContentError,
  ArchiveFetchError,
  createArchiveReader,
  describeStagingFailure,
  ensureStagedEntry,
  extractDirectory,
  extractMember,
  fetchSourceBytes,
  type ArchiveReader,
  type EnsuredEntryState,
  type StagingOptions,
} from "./bundle/source-staging.js";
export {
  ModuleArtifact,
  moduleArtifactFor,
  moduleDirectoryFor,
  moduleDirectoriesOf,
  hostPlatformTarget,
  NODE_HOSTED_FORMATS,
  type MaterializedLayer,
  type ResolvedControllerLayer,
} from "./bundle/module-artifact.js";
export {
  readOwnerManifest,
  serializeManifestDocs,
  type OwnerManifest,
} from "./bundle/module-manifest.js";
export {
  buildSiblingLibraries,
  NO_SIBLING_LIBRARIES,
  type SiblingLibraryMap,
  type ResolvedSiblingLibrary,
} from "./controller-loaders/sibling-libraries.js";
export {
  prepareControllers,
  type ControllerToPrepare,
  type PreparedController,
} from "./controller-loaders/prepare-controllers.js";
export { BUNDLE_NOTICES_SUFFIX } from "./controller-loaders/bundle-notices.js";
export {
  buildControllerBundle,
  canBuildFromSource,
  lastBuildInputs,
  type SiblingLibrary,
} from "./controller-loaders/source-bundle-builder.js";
export { type PackageSupply } from "./controller-loaders/package-supply.js";
export { processSourceMirror, type SourceMirror } from "./bundle/source-mirror.js";
export {
  BROWSER_SIBLINGS_SUFFIX,
  buildBrowserEntries,
  readBrowserSiblings,
  type BrowserBuildEntry,
  type BrowserBuildGroup,
  type BuiltBrowserGroup,
} from "./controller-loaders/browser-bundle-builder.js";
export {
  attributeBundleInputs,
  type BundleAttribution,
  type BundledPackage,
} from "./controller-loaders/bundle-attribution.js";
export {
  LAYER_STORE_DIRECTORY,
  materializeStoredLayer,
  readStoredLayer,
  storedLayerDirectory,
  type LayerFetcher,
} from "./bundle/layer-store.js";
export type {
  PayloadLayer,
  PublishBundle,
  PublishBundleNested,
  PublishResult,
  PublishOptions,
} from "./transports/transport.js";
export { ExecutionContext } from "./execution-context.js";
export { Kernel, type KernelLoadOptions, type KernelOptions, type ResolvedPort } from "./kernel.js";
export type { ApplicationFiles } from "./child-application-files.js";
export type { ReconcileOutcome } from "./reconcile.js";
export { isChildProcess, runChildProcess } from "./child-process-entry.js";
export { outliveStreamReaders, type StandardStreamOwner } from "./stream-readers.js";
export { type ChildCommand } from "./child-process-run.js";
export { CHILD_LINK_ADDRESS_ENV, CHILD_LINK_TOKEN_ENV } from "./runtime-link-address.js";
export {
  HostListeners,
  type HostConnection,
  type HostDatagram,
  type HostDatagramPort,
  type HostListenersOptions,
  type HostStreamPort,
  type UnavailableContext,
  type UnavailableResponse,
} from "./host-listeners.js";
export {
  UnresolvedInputsError,
  unresolvedInputsOf,
  type ApplicationInputResolver,
  type UnresolvedApplicationInput,
} from "./unresolved-inputs.js";
export { AssignedPortCarry } from "./assigned-ports.js";
export { enableBigIntJson } from "./bigint-json.js";
export { nodeCelHandlers } from "./cel-handlers.js";
export { ModuleContext } from "./module-context.js";
export { ManifestRegistry as Registry } from "./registry.js";
export { ResourceURI } from "./resource-uri.js";
export type { DiagnosticOrigin, DiagnosticWrittenAt, RuntimeDiagnostic } from "@telorun/sdk";
export { describeBlockedGroup, groupBlockedResources } from "./init-failure-diagnostics.js";

// Structured logging — the runtime half of kernel/specs/logging.md. The record
// model, severity scale, and `Logger` surface live in `@telorun/sdk`; these are
// the pipeline, the encodings, the sinks, and the policies that gate emission.
export {
  BOOTSTRAP_SINK_ID,
  ConsoleSink,
  DEBUG_WIRE_SINK_ID,
  DebugWireSink,
  DEFAULT_ATTRIBUTE_LIMITS,
  DEFAULT_BUFFER_POLICY,
  DEFAULT_CENSOR,
  DropRegistry,
  FileSink,
  LoggingPipeline,
  PIPELINE_SINK_ID,
  RecordBuffer,
  Sampler,
  base64Bytes,
  blockUnsupportedMessage,
  compileRedactionPolicy,
  createBootstrapWriter,
  decideColor,
  encodeJson,
  encodeJsonLine,
  encodePretty,
  encodePrettyLine,
  formatSpanCounter,
  formatSpanId,
  formatTraceParent,
  normalizeAttributes,
  normalizeSpanId,
  normalizeTraceId,
  parseTraceParent,
  redactAttributes,
  redactError,
  saltSpanId,
  toErrorValue,
  toJsonProfile,
} from "./logging/index.js";
export type {
  AttributeLimits,
  ColorSetting,
  DropCause,
  DropReport,
  LogSinkInstance,
  OnFull,
  RedactionPolicy,
  SamplingConfig,
  ScopeConfig,
  SinkBufferPolicy,
  TraceContext,
} from "./logging/index.js";
export { KernelLogging } from "./logging/kernel-logging.js";
export type { LoggingHost } from "./logging/logging-host.js";
export { nodeHostVersions } from "./host-versions.js";
export {
  builtinBrowserEntryFileName,
  checkPlacedBuiltinBrowserEntries,
  placeBuiltinBrowserEntries,
  setBuiltinBrowserEntryProvider,
} from "./builtin-browser-entries.js";
export type { BuiltinBrowserEntryProvider } from "./builtin-browser-entries.js";
export { setEsbuildExecutableProvider } from "./controller-loaders/esbuild-runtime.js";
export type { EsbuildExecutableProvider } from "./controller-loaders/esbuild-runtime.js";
export {
  CARGO_REQUIREMENT,
  isCommandNotFound,
  missingToolMessage,
  packageManagerName,
  packageManagerRequirement,
  toolRequirement,
} from "./controller-loaders/controller-tool-requirements.js";
export type { ToolRequirement } from "./controller-loaders/controller-tool-requirements.js";
export {
  DESKTOP_HELPER_HOST_VALUE,
  DESKTOP_STATE_DIR_HOST_VALUE,
  KERNEL_HOST_VALUES,
  withoutHostValues,
} from "./host-values.js";
