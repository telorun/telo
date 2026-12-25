import {
  ModuleIdentities,
  claimModuleIdentities,
  moduleOrigins,
  type LoadedGraph,
  type LoadedModule,
  type Loader,
} from "@telorun/analyzer";
import { isRemoteEntry } from "@telorun/kernel";
import { fileURLToPath } from "node:url";

/** An on-disk path for a loader source URL, or `null` for a remote one. */
export function localPathOf(source: string | undefined): string | null {
  if (!source) return null;
  if (source.startsWith("file://")) return fileURLToPath(source);
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? null : source;
}

export interface ApplicationClosure {
  /** Every application's graph as one: what any of them loads, and as `unloaded`
   *  what was read and none does. */
  readonly graph: LoadedGraph;
  /** The entry's own graph. */
  readonly entry: LoadedGraph;
  /** Each child application's own graph. */
  readonly children: readonly LoadedGraph[];
}

/** One module read from a directory of the author's, never from an artifact — a cached copy of one included. */
export interface LocalModuleSource {
  readonly module: LoadedModule;
  readonly manifestPath: string;
}

/** The reference an application's entry is loaded by: the author's path, or the remote reference. */
export function applicationReference(graph: LoadedGraph): string {
  const requested = graph.entry.owner.requestedUrl;
  return isRemoteEntry(requested) ? requested : (localPathOf(graph.rootSource) ?? graph.rootSource);
}

/** The closure's local modules: an application read from a directory and whatever it reaches by relative imports alone. */
export function localModuleSources(closure: ApplicationClosure): LocalModuleSource[] {
  const local = new Map<string, LocalModuleSource>();
  for (const application of [closure.entry, ...closure.children]) {
    if (isRemoteEntry(application.entry.owner.requestedUrl)) continue;
    for (const [source, origin] of moduleOrigins(application)) {
      const module = application.modules.get(source);
      const manifestPath = origin === "editable" ? localPathOf(source) : null;
      if (module && manifestPath && !local.has(source)) local.set(source, { module, manifestPath });
    }
  }
  return [...local.values()];
}

/** A graph of the closure that could not be loaded. */
export class ApplicationLoadError extends Error {}

function refuseLoadErrors(graph: LoadedGraph, label: string): void {
  if (graph.errors.length === 0) return;
  // Every one of them: `telo check` reports the whole set, and refusing on the
  // first would send an author round the loop once per broken import.
  throw new ApplicationLoadError(
    [
      `${label} could not be loaded:`,
      ...graph.errors.map(
        (entry) => `  ${entry.error instanceof Error ? entry.error.message : String(entry.error)}`,
      ),
    ].join("\n"),
  );
}

/**
 * Follow every `x-telo-application-source` edge, the entry's own and its
 * libraries': a child application is part of the closure — its manifest, files,
 * imports and local modules travel like the entry's. The loader hands over each
 * child without following ITS children, so each is loaded again to see its own
 * edges.
 */
export async function loadChildApplications(
  loader: Loader,
  entryGraph: LoadedGraph,
  label: string,
): Promise<ApplicationClosure> {
  refuseLoadErrors(entryGraph, label);
  const seen = new Set<string>([entryGraph.rootSource]);
  const children: LoadedGraph[] = [];
  const queue: LoadedGraph[] = [entryGraph];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const [file, loads] of [...(current.applicationSources ?? []), ...(current.moduleApplicationSources ?? [])]) {
      for (const [source, load] of loads) {
        if ("failure" in load) {
          throw new ApplicationLoadError(
            `${label}: the child application '${source}' named in ${file} could not be loaded: ${load.failure.error instanceof Error ? load.failure.error.message : String(load.failure.error)}`,
          );
        }
        if (seen.has(load.graph.rootSource)) continue;
        seen.add(load.graph.rootSource);
        const child = await loader.loadGraph(applicationReference(load.graph), {
          desugarImports: true,
          migrate: true,
        });
        refuseLoadErrors(child, `the child application '${source}'`);
        children.push(child);
        queue.push(child);
      }
    }
  }
  return { graph: await unionOf(entryGraph, children), entry: entryGraph, children };
}

/**
 * The applications' graphs as one. A version one application replaced and another
 * loads is loaded, so it is neither unloaded nor overridden here; and since two
 * versions of one module may then stand side by side, the union names its modules
 * itself instead of reading the entry's record.
 */
async function unionOf(entry: LoadedGraph, children: readonly LoadedGraph[]): Promise<LoadedGraph> {
  const applications = [entry, ...children];
  const modules = firstOfEach(applications.map((graph) => graph.modules));
  const loadedFiles = new Set([...modules.values()].flatMap(({ owner, partials }) => [owner, ...partials].map((file) => file.source)));
  const unloaded = applications.flatMap((graph) => graph.unloaded ?? []);
  const isUnloaded = (source: string): boolean => !modules.has(source);
  const isUnloadedFile = (file: string): boolean => !loadedFiles.has(file);
  const union: LoadedGraph = {
    ...entry,
    modules,
    importEdges: copiedEdges(firstOfEach(applications.map((graph) => graph.importEdges))),
    scopedImportEdges: copiedScopedEdges(firstOfEach(applications.map((graph) => graph.scopedImportEdges ?? new Map()))),
    unloaded: {
      modules: firstOfEach(unloaded.map((each) => each.modules), isUnloaded),
      importEdges: firstOfEach(unloaded.map((each) => each.importEdges), isUnloadedFile),
      scopedImportEdges: firstOfEach(unloaded.map((each) => each.scopedImportEdges), isUnloadedFile),
    },
    overrides: firstOfEach(applications.map((graph) => graph.overrides), isUnloaded),
  };
  await claimModuleIdentities(union, new ModuleIdentities(union.rootSource));
  return union;
}

/** Every entry of `maps` whose key is kept, the first map holding a key answering for it. */
function firstOfEach<V>(maps: Iterable<ReadonlyMap<string, V>>, keep: (key: string) => boolean = () => true): Map<string, V> {
  const first = new Map<string, V>();
  for (const map of maps) for (const [key, value] of map) if (keep(key) && !first.has(key)) first.set(key, value);
  return first;
}

type ImportEdges = LoadedGraph["importEdges"];
type ScopedImportEdges = NonNullable<LoadedGraph["scopedImportEdges"]>;

/** Claiming identities stamps each edge, which its own application's graph keeps as it is. */
function copiedEdges(byFile: ImportEdges): ImportEdges {
  return new Map([...byFile].map(([file, edges]) => [file, new Map([...edges].map(([alias, edge]) => [alias, { ...edge }]))]));
}

function copiedScopedEdges(byFile: ScopedImportEdges): ScopedImportEdges {
  return new Map([...byFile].map(([file, edges]) => [file, edges.map((edge) => ({ ...edge }))]));
}
