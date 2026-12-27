import type { ResourceManifest } from "@telorun/sdk";
import type { AnalysisRegistry } from "./analysis-registry.js";
import { collectApplicationSources } from "./child-application.js";
import { registerDefinitions, type DefinitionRegistration } from "./definition-registration.js";
import { collectModuleDocuments, declarationPlaneOf, flattenForAnalyzer } from "./flatten-for-analyzer.js";
import { runLibraryMigrationStage, takeLibraryMigrationCopies } from "./library-migrations/stage.js";
import type { LoadedGraph } from "./loaded-types.js";
import { refuseDeepShapeSchemas } from "./shape-schema-depth-refusal.js";
import { namedInlineScopeOf } from "./named-inline-declarations.js";
import { namedInlineDocuments } from "./named-inline-documents.js";
import { moduleIdentitiesOf } from "./module-identity.js";
import type { ModuleDocuments } from "./module-documents.js";
import { bindReaderOf } from "./bind-endpoints.js";
import { listenPortInputsOf, type ListenPortGraph, type ListenPortInput } from "./listen-port-inputs.js";
import { forgetReexports, reexportDuplicateDiagnostics, stampEntryReexports } from "./reexport-selection.js";
import { nativePathDiagnostics } from "./validate-native-paths.js";
import { upgradeClausesOf } from "./upgrade-clause.js";

/** A loaded graph ready for {@link StaticAnalyzer.analyzeRegistered}: its
 *  declaration plane registered, then the graph flattened over it. */
export interface RegisteredGraph {
  readonly registration: DefinitionRegistration;
  /** The flattened set, holding the plane's own documents. */
  readonly manifests: ResourceManifest[];
  readonly moduleDocuments: ModuleDocuments[];
  readonly applicationSources: ReturnType<typeof collectApplicationSources>;
}

/**
 * The graph entry point's half before analysis: the declaration plane read off
 * the graph and registered into `registry`, then the graph flattened reusing
 * that plane. Registration runs once here, before flatten, so whatever reads
 * the graph between the two sees the registry every analysis of it will read.
 *
 * Right after registration, each named shape whose schema nests past the depth a
 * validation follows is refused (`refuseDeepShapeSchemas`): the kinds are known
 * and nothing has walked a shape's schema.
 *
 * Between the two runs the library migration stage, when the closure declares
 * `migrations:`, the graph was loaded migrated and has not run it: the graph takes its own copies of
 * the modules reaching such a library before registration, so the plane shares
 * their trees, and the stage rewrites the copies in place. What the stage
 * rewrote can move the plane — a document's kind, the resource inputs a library
 * declares that its importers' imports stamp — so it is read again.
 */
export function registerLoadedGraph(graph: LoadedGraph, registry: AnalysisRegistry): RegisteredGraph {
  for (const [identity, name] of moduleIdentitiesOf(graph).entries()) registry.registerModuleName(identity, name);
  registry.registerUpgradeClauses(upgradeClausesOf(graph));
  registry.registerWrittenModules(graph);
  const pending = graph.migrate ? takeLibraryMigrationCopies(graph) : undefined;
  let moduleDocuments = collectModuleDocuments(graph);
  let plane = declarationPlaneOf(graph);
  const registration = registerDefinitions(plane.manifests, registry, moduleDocuments);
  if (refuseDeepShapeSchemas(graph, registry, registration)) {
    forgetReexports(graph);
    moduleDocuments = collectModuleDocuments(graph);
  }
  if (pending) {
    graph.libraryMigrations = runLibraryMigrationStage(graph, pending, registry._context().definitions!);
    if (graph.libraryMigrations.rewritten.length > 0) {
      forgetReexports(graph);
      moduleDocuments = collectModuleDocuments(graph);
      plane = declarationPlaneOf(graph);
    }
  }
  // Before flatten, which carries what the tags are stamped with.
  const nativePathFindings = nativePathDiagnostics(graph.entry);
  const inlines = registry._context().definitions ? namedInlineScopeOf(registry) : undefined;
  const manifests = flattenForAnalyzer(graph, plane, inlines && ((documents) => namedInlineDocuments(documents, inlines)));
  stampEntryReexports(graph, manifests);
  stampListenPortInputs(graph, registry, registration.rootModules, manifests, moduleDocuments);
  return {
    registration: {
      ...registration,
      reexportDuplicates: reexportDuplicateDiagnostics(graph, graph.entry),
      nativePathFindings,
    },
    manifests,
    moduleDocuments,
    applicationSources: collectApplicationSources(graph),
  };
}

/**
 * Stamp each import — an `imports:` entry and a scoped `Telo.Import` member alike —
 * with the inputs of its library that reach a bind endpoint's port
 * (`metadata.listenPortInputs`), nested imports followed — read here, where the
 * registry resolves each library resource's kind in the library's own scope.
 */
function stampListenPortInputs(
  graph: LoadedGraph,
  registry: AnalysisRegistry,
  rootModules: ReadonlySet<string>,
  manifests: readonly ResourceManifest[],
  moduleDocuments: readonly ModuleDocuments[],
): void {
  if (!registry._context().definitions) return;
  const documents = new Map<string, readonly ResourceManifest[]>();
  for (const library of moduleDocuments) {
    if (!documents.has(library.module)) documents.set(library.module, library.manifests);
  }
  const scopedTargets = new Map<object, string>();
  for (const edges of graph.scopedImportEdges?.values() ?? []) {
    for (const edge of edges) scopedTargets.set(edge.member, edge.targetModule);
  }
  const listenGraph: ListenPortGraph = {
    documentsOf: (module) => documents.get(module),
    targetOf: (importDoc) => {
      const scoped = scopedTargets.get(importDoc);
      if (scoped !== undefined) return scoped;
      const metadata = (importDoc.metadata ?? {}) as { source?: unknown; name?: unknown };
      if (typeof metadata.source !== "string" || typeof metadata.name !== "string") return undefined;
      return graph.importEdges.get(metadata.source)?.get(metadata.name)?.targetModule ?? undefined;
    },
    reader: bindReaderOf(registry, rootModules),
  };
  const memo = new Map<string, ListenPortInput[]>();
  const stamp = (importDoc: Record<string, unknown>): void => {
    const target = listenGraph.targetOf(importDoc as unknown as ResourceManifest);
    const inputs = target === undefined ? [] : listenPortInputsOf(target, listenGraph, memo);
    if (inputs.length === 0) return;
    if (!importDoc.metadata || typeof importDoc.metadata !== "object") importDoc.metadata = {};
    (importDoc.metadata as Record<string, unknown>).listenPortInputs = inputs;
  };
  for (const manifest of manifests) {
    if (manifest.kind === "Telo.Import") stamp(manifest as unknown as Record<string, unknown>);
  }
  for (const member of scopedTargets.keys()) stamp(member as Record<string, unknown>);
}
