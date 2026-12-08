import {
  AnalysisRegistry,
  collectFilePositions,
  DiagnosticSeverity,
  FindingOrder,
  flattenLoadedModule,
  importPathOf,
  libraryReexports,
  METADATA_RESERVED_FIELD,
  stampScopedImportsIn,
  withLibraryMigrationsApplied,
  type AnalysisDiagnostic,
  type LibraryReexports,
  type LoadedGraph,
  type LoadedModule,
  type ModuleMigrationRecord,
} from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";
import type { BuiltinControllerContext } from "../../internal-context.js";
import {
  libraryMigrationRecordOf,
  refuseFailedMigrations,
  withLibraryMigrations,
} from "../../library-migration-replay.js";
import { staticDiagnosticToRuntime } from "../../static-analysis-diagnostics.js";
import { rootContextOf } from "./shared-libraries.js";

/**
 * LIBRARY SCOPE — what a `Telo.Import` needs before it can normalize and order
 * its library's manifests, per distinct resolved module URL.
 *
 * The scope is the kernel's ONE analysis registry, read through the library's
 * `forModule` view: the load already registered every module's definitions and
 * alias table into it, and Phase-5 injection and contract binding already read
 * each library's scope from it. Normalizing against a second, private registry
 * would model one library's scope twice in one process, and building it cost a
 * whole analysis pass per library.
 *
 * A library the load did not reach (a programmatic load, an import no graph
 * walk saw) is analyzed once through the same view — validated as the pass's
 * own module and added to the shared registry — against its own flattened
 * graph, which also serves as its cross-module targets.
 *
 * Nothing here reads the importer's alias, `variables`, `secrets`, `runtime` or
 * `logging`, so the target and its scope are cached per URL. `normalize()`
 * still runs once per import site: Phase-5 injection mutates the manifests it
 * registers, so two import sites must never share manifest objects.
 *
 * Scoped like `sharedLibraries`: a `WeakMap` keyed on the kernel's root context,
 * so two in-process kernels never share an entry and the cache dies with its
 * kernel.
 */
export interface LibraryScope {
  /** The library's own manifests, compiled — normalized per import site. */
  readonly rawManifests: ResourceManifest[];
  /** The kernel registry as seen from inside the library. */
  readonly registry: AnalysisRegistry;
  /** Other modules' exported instances, for the library's `!ref Alias.name`,
   *  as the library instance at `instancePath` (its need path) reaches them. */
  targetsAt(instancePath: readonly string[]): ResourceManifest[];
  /** The documents the library instance at `instancePath` decides its choices
   *  over: its own, and — where its kinds read shapes of the modules it imports
   *  — those shapes, with the imports that bind them, as the analysis forwards
   *  them beneath that instance (each of another module, by `metadata.module`). */
  choiceDocumentsAt(instancePath: readonly string[]): ResourceManifest[];
  /** For a library the load did not reach, each stamp its author wrote — on a
   *  top-level document, a scoped `Telo.Import`, or a nested declaration in any
   *  option — which every import of it refuses. */
  readonly writtenStamps: readonly string[];
  /** What the library's `reexport: true` imports bring, read off the graph that
   *  loaded it. */
  readonly reexports: LibraryReexports;
}

interface LibraryEntry {
  target?: Promise<LoadedModule>;
  /** The scope, with the graph whose migration record it was built from: a
   *  scope built under one graph's record is never served under another's. */
  scope?: { graph: LoadedGraph | undefined; pending: Promise<LibraryScope> };
}

const caches = new WeakMap<object, Map<string, LibraryEntry>>();

function libraryEntry(resolvedUrl: string, ctx: BuiltinControllerContext): LibraryEntry {
  const root = rootContextOf(ctx.moduleContext) as unknown as object;
  let cache = caches.get(root);
  if (!cache) caches.set(root, (cache = new Map()));
  let entry = cache.get(resolvedUrl);
  if (!entry) cache.set(resolvedUrl, (entry = {}));
  return entry;
}

/** The import target as the loader reads it, loaded once per URL. A failure is
 *  not cached, so a later import of the URL tries again. */
export function loadLibraryTarget(
  resolvedUrl: string,
  ctx: BuiltinControllerContext,
): Promise<LoadedModule> {
  const entry = libraryEntry(resolvedUrl, ctx);
  if (!entry.target) {
    const pending = ctx.libraryAnalysisHost().loadModule(resolvedUrl, {
      compile: true,
      desugarImports: true,
      migrate: true,
    });
    entry.target = pending;
    pending.catch(() => {
      if (entry.target === pending) entry.target = undefined;
    });
  }
  return entry.target;
}

/** The scope of the library at `resolvedUrl`, an import target already
 *  identified as the library named `module`. */
export function resolveLibraryScope(
  resolvedUrl: string,
  module: string,
  ctx: BuiltinControllerContext,
): Promise<LibraryScope> {
  const entry = libraryEntry(resolvedUrl, ctx);
  const graph = ctx.libraryAnalysisHost().loadedGraph;
  if (!entry.scope || entry.scope.graph !== graph) {
    const pending = computeLibraryScope(resolvedUrl, module, ctx);
    const scope = { graph, pending };
    entry.scope = scope;
    // A validation failure is a hard boot error, not a deferral — but don't
    // let a rejected promise permanently poison the entry for this URL.
    pending.catch(() => {
      if (entry.scope === scope) entry.scope = undefined;
    });
  }
  return entry.scope.pending;
}

async function computeLibraryScope(
  resolvedUrl: string,
  module: string,
  ctx: BuiltinControllerContext,
): Promise<LibraryScope> {
  const host = ctx.libraryAnalysisHost();
  const target = await loadLibraryTarget(resolvedUrl, ctx);
  // The library's trees as the stage migrated them: the record of the load's
  // graph, or — for a library it did not reach — of the library's own graph.
  const manifestsUnder = (record: ModuleMigrationRecord | undefined): ResourceManifest[] => {
    const rawManifests = flattenLoadedModule(withLibraryMigrations(target, record));
    // The library's own scoped `Telo.Import`s carry the identity the load gave them.
    if (host.loadedGraph) stampScopedImportsIn(host.loadedGraph, rawManifests);
    return rawManifests;
  };

  if (module === host.entryModule) {
    return ownRegistryScope(resolvedUrl, module, ctx, target, manifestsUnder);
  }
  const registry = host.registry.forModule(module);
  if (ctx.isImportValidatedAtLoad(resolvedUrl)) {
    const rawManifests = manifestsUnder(libraryMigrationRecordOf(host.loadedGraph, target.owner.source));
    const loaded = host.loadedGraph?.modules.get(target.owner.source);
    if (!host.loadedGraph || !loaded) {
      throw new RuntimeError(
        "ERR_FATAL",
        `Library '${module}' (${resolvedUrl}) was validated at load but is not a module of the loaded graph.`,
      );
    }
    return {
      rawManifests,
      registry,
      reexports: libraryReexports(host.loadedGraph, loaded),
      // The library's own exports are forwarded into the load-time set too; as
      // targets they would turn `!ref <module>.x` into a cross-module reference
      // to the library itself.
      targetsAt: applicationTargets(
        host.loadTimeManifests.filter((m) => (m.metadata as { module?: unknown } | undefined)?.module !== module),
      ),
      choiceDocumentsAt: (instancePath) =>
        withImportedShapes(rawManifests, module, host.loadTimeManifests, instancePath),
      writtenStamps: [],
    };
  }

  const {
    graph,
    registration,
    manifests: graphManifests,
    moduleDocuments,
    applicationSources,
  } = await host.loadLibrary(resolvedUrl, registry);
  const positions = collectFilePositions(graph);
  const writtenStamps = analysedLibrary(
    graph,
    new FindingOrder(graphManifests, positions),
    graph.metadataDiagnostics,
    host.analyzer.analyzeRegistered(graphManifests, { moduleDocuments, applicationSources, positions }, registration),
  );
  const rawManifests = manifestsUnder(libraryMigrationRecordOf(graph, target.owner.source));
  return {
    rawManifests,
    registry,
    targetsAt: () => graphManifests,
    choiceDocumentsAt: () => withImportedShapes(rawManifests, module, graphManifests, []),
    writtenStamps,
    reexports: libraryReexports(graph, graph.entry),
  };
}

/**
 * `own` — the manifests of library `module` — with the named shapes of the
 * modules it reaches through its imports that `analysed` (an analysis's
 * flattened set) forwards beneath the instance at `instancePath`, each import
 * path read relative to it, and the imports of those modules that bind them.
 * The library's own imports carry the identity `analysed` stamps on them, so a
 * forwarded shape's choices read the binding they reach it through. `own` when
 * nothing is forwarded.
 */
function withImportedShapes(
  own: ResourceManifest[],
  module: string,
  analysed: readonly ResourceManifest[],
  instancePath: readonly string[],
): ResourceManifest[] {
  const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: unknown } | undefined)?.module;
  const imports = analysed.filter((m) => m.kind === "Telo.Import");
  const reached = new Set<unknown>([module]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of imports) {
      const target = (m.metadata as { resolvedModuleName?: unknown }).resolvedModuleName;
      if (reached.has(moduleOf(m)) && typeof target === "string" && !reached.has(target)) {
        reached.add(target);
        grew = true;
      }
    }
  }
  const shapes: ResourceManifest[] = [];
  for (const m of analysed) {
    if (moduleOf(m) === module || !reached.has(moduleOf(m))) continue;
    if ((m.metadata as { forwardedShape?: unknown }).forwardedShape !== true) continue;
    const path = importPathOf(m);
    if (path === undefined) shapes.push(m);
    else if (path.length > instancePath.length && instancePath.every((segment, i) => path[i] === segment)) {
      shapes.push({ ...m, metadata: { ...m.metadata, importPath: path.slice(instancePath.length) } as ResourceManifest["metadata"] });
    }
  }
  if (shapes.length === 0) return own;
  const identity = new Map<string, Record<string, unknown>>();
  for (const m of imports) {
    if (moduleOf(m) !== module) continue;
    const { source, name, resolvedModuleName, resolvedNamespace } = m.metadata as Record<string, unknown>;
    identity.set(`${String(source)}\0${String(name)}`, { resolvedModuleName, resolvedNamespace });
  }
  const stamped = own.map((m) => {
    const stamp = m.kind === "Telo.Import" ? identity.get(`${String((m.metadata as { source?: unknown }).source)}\0${String(m.metadata?.name)}`) : undefined;
    return stamp ? ({ ...m, metadata: { ...m.metadata, ...stamp } } as ResourceManifest) : m;
  });
  const bindings = imports.filter((m) => moduleOf(m) !== module && reached.has(moduleOf(m)));
  return [...stamped, ...bindings, ...shapes];
}

/**
 * The stamps an author wrote in a library the load did not reach — the loader's
 * refusal of its top-level documents and scoped imports, and its analysis's of
 * its nested declarations, judged as written, in every option — each import of
 * it refusing them together with the library's other errors; or, with none,
 * its analysis refused.
 */
function analysedLibrary(
  graph: LoadedGraph,
  order: FindingOrder,
  loaderStamps: readonly AnalysisDiagnostic[],
  diagnostics: readonly AnalysisDiagnostic[],
): string[] {
  const stamps = order.sort([...loaderStamps, ...diagnostics.filter((d) => d.code === METADATA_RESERVED_FIELD)]);
  if (stamps.length > 0) {
    const others = withLibraryMigrationsApplied(graph, diagnostics).filter(
      (d) => d.severity === DiagnosticSeverity.Error && d.code !== METADATA_RESERVED_FIELD,
    );
    return [...stamps, ...others].map((d) => d.message);
  }
  refuseLibraryAnalysis(graph, diagnostics);
  return [];
}

/**
 * The load-time set read from one library instance. A dependency imported as
 * several instances is forwarded once per instance, stamped with its import
 * path from the application root, while the library's own documents name an
 * import by its alias alone — so each copy beneath `instancePath` is re-read
 * relative to it, and a copy of another instance is left out.
 */
function applicationTargets(targets: ResourceManifest[]): (instancePath: readonly string[]) => ResourceManifest[] {
  const stamped = targets.some((m) => importPathOf(m) !== undefined);
  return (instancePath) => {
    if (!stamped) return targets;
    const out: ResourceManifest[] = [];
    for (const m of targets) {
      const path = importPathOf(m);
      if (path === undefined) out.push(m);
      else if (path.length > instancePath.length && instancePath.every((segment, i) => path[i] === segment)) {
        out.push({ ...m, metadata: { ...m.metadata, importPath: path.slice(instancePath.length) } as ResourceManifest["metadata"] });
      }
    }
    return out;
  };
}

/**
 * A library named like the application it is imported into. The shared registry
 * keys each module's alias table by module name, so the two cannot both have
 * one there: the application's resources would resolve their kinds through the
 * library's imports, find no definition, and get no reference injection. The
 * library is analyzed into a registry of its own instead.
 */
async function ownRegistryScope(
  resolvedUrl: string,
  module: string,
  ctx: BuiltinControllerContext,
  target: LoadedModule,
  manifestsUnder: (record: ModuleMigrationRecord | undefined) => ResourceManifest[],
): Promise<LibraryScope> {
  const host = ctx.libraryAnalysisHost();
  const registry = new AnalysisRegistry();
  const {
    graph,
    registration,
    manifests: graphManifests,
    moduleDocuments,
    applicationSources,
  } = await host.loadLibrary(resolvedUrl, registry);
  const walked = ctx.isImportValidatedAtLoad(resolvedUrl);
  const positions = collectFilePositions(graph);
  const writtenStamps = analysedLibrary(
    graph,
    new FindingOrder(graphManifests, positions),
    walked ? [] : graph.metadataDiagnostics,
    host.analyzer.analyzeRegistered(
      graphManifests,
      { skipValidation: walked, moduleDocuments, applicationSources, positions },
      registration,
    ),
  );
  const rawManifests = manifestsUnder(libraryMigrationRecordOf(graph, target.owner.source));
  return {
    rawManifests,
    registry,
    targetsAt: () => graphManifests,
    choiceDocumentsAt: () => withImportedShapes(rawManifests, module, graphManifests, []),
    writtenStamps,
    reexports: libraryReexports(graph, graph.entry),
  };
}

/** A library's own analysis refused, each error carried as a structured
 *  diagnostic under its code — so a run renders `[<CODE>] …` for a library the
 *  load did not reach as it does for the entry. A migration that failed in its
 *  closure is `ERR_MIGRATION_FAILED`, the findings beneath its node held back. */
function refuseLibraryAnalysis(graph: LoadedGraph, diagnostics: readonly AnalysisDiagnostic[]): void {
  const errors = withLibraryMigrationsApplied(graph, diagnostics).filter(
    (d) => d.severity === DiagnosticSeverity.Error,
  );
  refuseFailedMigrations(graph, errors);
  if (errors.length === 0) return;
  throw new RuntimeError(
    "ERR_MANIFEST_VALIDATION_FAILED",
    errors.map((d) => d.message).join("\n"),
    errors.map(staticDiagnosticToRuntime),
  );
}
