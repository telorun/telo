import type {
  AnalysisDiagnostic,
  LoadedGraph,
  AnalysisRegistry,
  LibraryInstanceDocuments,
  LoadedModule,
  RegisteredGraph,
  StaticAnalyzer,
} from "@telorun/analyzer";
import type { LoadOptions, ResourceContext, ResourceManifest } from "@telorun/sdk";
import type { ScopeConfig } from "./logging/scope-config.js";
import type { EvaluationContext } from "./evaluation-context.js";
import type { Holder } from "./holder.js";
import type { ModuleContext } from "./module-context.js";
import type { SchemaValidator } from "./schema-validator.js";
import type { LibraryEntry } from "./controllers/module/library-scope.js";
import type { RegisteredDefinitions } from "./controllers/resource-definition/registered-definitions.js";

/** The kernel's analysis state an import reads its library's scope from. */
export interface LibraryAnalysisHost {
  analyzer: StaticAnalyzer;
  /** The kernel's one analysis registry; a library is read through its
   *  `forModule` view. */
  registry: AnalysisRegistry;
  /** The load-time flattened set: every library's forwarded exports, the
   *  cross-module targets a library's `!ref Alias.name` resolves against. */
  loadTimeManifests: ResourceManifest[];
  /** The load-time flattened set as written, before this configuration's
   *  expansion: every library document's choices still in it. */
  loadTimeDocuments: ResourceManifest[];
  /** The graph the load read, whose scoped imports a library's own reading
   *  is stamped from. */
  loadedGraph: LoadedGraph | undefined;
  /** Each library this load read, by its resolved URL. */
  libraries: Map<string, LibraryEntry>;
  /** What each library instance whose choices its inputs decided runs, by module. */
  libraryInstances: Map<string, LibraryInstanceDocuments[]>;
  /** Record what the inputs of the library instance `context` holds settled
   *  to, and its needs are bound to. */
  settleInstance(module: string, context: ModuleContext, needs: Readonly<Record<string, unknown>>): void;
  /** An import target as the loader read it — what the import's identity is
   *  judged on — with its expressions adopted like any loaded module's. */
  loadModule(url: string, options?: LoadOptions): Promise<LoadedModule>;
  /** A library the load did not reach: its graph, each module of it claiming
   *  its identity after everything the load holds, registered into the
   *  registry's view of the library's `identity` and flattened — the graph,
   *  which carries its library migration stage's result, that view, its
   *  registration, its analysis set, the full documents of every library it
   *  imports — what its analysis resolves a projection hop into another
   *  library's internals against — and the child applications its resources run. */
  loadLibrary(
    url: string,
  ): Promise<RegisteredGraph & { graph: LoadedGraph; identity: string; registry: AnalysisRegistry }>;
}

/**
 * Context interface used by built-in kernel controllers (Telo.Application /
 * Telo.Library / Telo.Import / Telo.Definition / Telo.Abstract) that need
 * privileged access to load-time graph identity. These methods are
 * intentionally *not* on the public `ResourceContext` exposed to module
 * authors — they couple the caller to the kernel's load-time view of the
 * world, and the import-controller is the only consumer today.
 *
 * `ResourceContextImpl` in this package implements both interfaces, so a
 * controller authored against this type still works under the generic
 * `controller.create(resource, ctx)` dispatch — the kernel just types it
 * locally as `BuiltinControllerContext` instead of `ResourceContext`.
 */
export interface BuiltinControllerContext extends ResourceContext {
  /** True when `url` resolved (via the loader's URL → canonical-source
   *  map) to a module that was part of the entry graph successfully
   *  analyzed during `Kernel.load()`. */
  isImportValidatedAtLoad(url: string): boolean;
  libraryAnalysisHost(): LibraryAnalysisHost;
  /** The kinds registered so far, each by the resource that registered it. */
  registeredDefinitions(): RegisteredDefinitions;
  /** Load the controllers of the kinds a library's `declarations` create in
   *  `context` ahead of its init loop, each kind resolved through `registry`. */
  loadControllersEarly(
    declarations: readonly ResourceManifest[],
    registry: AnalysisRegistry,
    context: EvaluationContext,
  ): void;
  /** The kernel's schema validator as a table of named schemas — what an import
   *  registers its library's input shapes into before it validates them. */
  registeredSchemas(): Pick<SchemaValidator, "getSchema" | "addSchema" | "compile">;
  /** Resolve `importSource` against `fromSource` through the loader's
   *  source-chain `resolveRelative`. Identical to what `loadGraph` used
   *  internally — so the produced URL agrees with the loader's caches. */
  resolveImportUrl(fromSource: string, importSource: string): Promise<string>;
  /** The root Application's resolved logging configuration — the base an
   *  import's own `logging:` block cascades over (§12.2). */
  kernelLoggingRootScope(): ScopeConfig;
  /** The `lang:` of the module the file `source` belongs to (`null` when it
   *  declares none) — the language an import's text inputs are written in. */
  langOfModuleFile(source: string | undefined): string | null;
  /** The scope run owning the resource, when it is declared in one — where a
   *  scoped `Telo.Import` registers its exports. */
  scopeRunContext(): EvaluationContext | undefined;
  /** Index the library instance a scoped `Telo.Import` built, for this scope
   *  run; the inverse withdraws it. */
  indexScopedLibrary(library: ModuleContext, scope: { alias: string; holder: string; field: string }): () => void;
  /** Rebuild the application's co-referrer index once a `shared` library a
   *  scoped import instantiated has initialized. */
  reindexCoReferrers(): void;
  /** Whom what the resource reads and starts is recorded under — what the
   *  context of a library this import owns is part of. */
  readonly holder: Holder | undefined;
}
