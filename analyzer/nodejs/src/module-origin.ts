import { edgesFrom } from "./flatten-for-analyzer.js";
import type { LoadedGraph } from "./loaded-types.js";
import { isLocalPathSource } from "./sources/local-path-ref.js";
import { isOciRef } from "./sources/oci-ref.js";

/**
 * Where a loaded module came from, which decides how its own findings are
 * reported to an application loading it:
 *
 * - `editable` — reached from the entry through filesystem-path imports alone,
 *   so its files are the author's to fix: reported at its own lines;
 * - `artifact` — reached through an `oci://` or `http(s)://` import anywhere on
 *   its authored import chain, or shipped inside an artifact: reported at the
 *   entry's import reaching it.
 *
 * Origin follows the import as WRITTEN (`ImportEdge.targetRef`), never the URL
 * that served it, so an artifact served as a cached file copy stays one.
 * Browser-safe.
 */
export type ModuleOrigin = "editable" | "artifact";

/**
 * The origin of every loaded module, keyed by the module's owner source — the
 * entry included, as `editable`.
 */
export function moduleOrigins(graph: LoadedGraph): Map<string, ModuleOrigin> {
  const origins = new Map<string, ModuleOrigin>([[graph.rootSource, "editable"]]);
  const editable: string[] = [graph.rootSource];
  for (let source = editable.shift(); source !== undefined; source = editable.shift()) {
    for (const edge of edgesFrom(graph, source)) {
      const target = graph.modules.get(edge.targetSource);
      if (!target || origins.has(edge.targetSource)) continue;
      // A path import inside an artifact names a module shipped in it.
      if (!isLocalPathSource(edge.targetRef) || isOciRef(target.owner.requestedUrl)) continue;
      origins.set(edge.targetSource, "editable");
      editable.push(edge.targetSource);
    }
  }
  for (const source of graph.modules.keys()) {
    if (!origins.has(source)) origins.set(source, "artifact");
  }
  return origins;
}

/** The modules of a graph and the edges between them. */
export type ModuleEdges = Pick<LoadedGraph, "modules" | "importEdges" | "scopedImportEdges">;

/**
 * The one walk over a graph's import edges, in the order a load follows them:
 * every module's `imports:` first, then the scoped imports of every module
 * reached, whose targets are walked in turn. Each step names a module and which
 * of its edges are followed next; every module reached, `from` included, has one
 * step of each.
 */
export function* moduleWalk(graph: ModuleEdges, from: string): Generator<{ source: string; edges: "imports" | "scoped" }> {
  const reached = new Set<string>([from]);
  let pending = [from];
  const follow = (edges: Iterable<{ targetSource: string }>): void => {
    for (const { targetSource } of edges) {
      if (reached.has(targetSource) || !graph.modules.has(targetSource)) continue;
      reached.add(targetSource);
      pending.push(targetSource);
    }
  };
  const filesOf = (source: string): string[] => {
    const mod = graph.modules.get(source);
    return mod ? [mod.owner, ...mod.partials].map((file) => file.source) : [];
  };
  while (pending.length > 0) {
    for (const source of pending) {
      yield { source, edges: "imports" };
      for (const file of filesOf(source)) follow(graph.importEdges.get(file)?.values() ?? []);
    }
    const imported = pending;
    pending = [];
    for (const source of imported) {
      yield { source, edges: "scoped" };
      for (const file of filesOf(source)) follow(graph.scopedImportEdges?.get(file) ?? []);
    }
  }
}

/** The owner source of every module reached from `from`, itself included, in the
 *  order a load reaches them. */
export function reachedModuleSources(graph: ModuleEdges, from: string): Set<string> {
  const reached = new Set<string>();
  for (const { source } of moduleWalk(graph, from)) reached.add(source);
  return reached;
}
