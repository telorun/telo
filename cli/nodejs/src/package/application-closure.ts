import { moduleOrigins, type LoadedGraph, type LoadedModule, type Loader } from "@telorun/analyzer";
import { isRemoteEntry } from "@telorun/kernel";
import { fileURLToPath } from "node:url";

/** An on-disk path for a loader source URL, or `null` for a remote one. */
export function localPathOf(source: string | undefined): string | null {
  if (!source) return null;
  if (source.startsWith("file://")) return fileURLToPath(source);
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? null : source;
}

export interface ApplicationClosure {
  /** The entry's graph with every child application's modules merged in. */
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
  const merged: LoadedGraph = {
    ...entryGraph,
    modules: new Map(entryGraph.modules),
    importEdges: new Map(entryGraph.importEdges),
    scopedImportEdges: new Map(entryGraph.scopedImportEdges ?? []),
    overrides: new Map(entryGraph.overrides),
  };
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
        for (const [key, module] of child.modules) if (!merged.modules.has(key)) merged.modules.set(key, module);
        for (const [key, edges] of child.importEdges) if (!merged.importEdges.has(key)) merged.importEdges.set(key, edges);
        for (const [key, edges] of child.scopedImportEdges ?? []) {
          if (!merged.scopedImportEdges!.has(key)) merged.scopedImportEdges!.set(key, edges);
        }
        for (const [key, target] of child.overrides) if (!merged.overrides.has(key)) merged.overrides.set(key, target);
      }
    }
  }
  return { graph: merged, entry: entryGraph, children };
}
