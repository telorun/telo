import { writtenFailureSite, type LoadedGraph, type LoadedModule } from "@telorun/analyzer";
import type { ResourceManifest, RuntimeDiagnostic } from "@telorun/sdk";

/** The module of `graph` one of whose files declares `manifests`. */
export function declaringModule(graph: LoadedGraph, manifests: readonly ResourceManifest[]): LoadedModule | undefined {
  const sources = new Set(manifests.map(({ metadata }) => metadata?.source));
  return [...graph.modules.values()].find(({ owner, partials }) => [owner, ...partials].some(({ source }) => sources.has(source)));
}

/**
 * `diagnostics` of a refused reconcile, each that says no place of its own given
 * the one it is written at. A static one says it; a resource that failed to
 * initialize is placed at its declaration among `manifests`, what the refused
 * load of `graph` declares in the module `within` — an inline one where it stands
 * in the declaration holding it, one of an import's library in that library's
 * module. An entry wrapping others is placed by them.
 */
export function placedDiagnostics(
  diagnostics: readonly RuntimeDiagnostic[],
  graph: LoadedGraph,
  manifests: readonly ResourceManifest[],
  within: LoadedModule = graph.entry,
): RuntimeDiagnostic[] {
  const declared = new Map(manifests.map((manifest) => [manifest.metadata?.name, manifest]));
  return diagnostics.map((diagnostic) => {
    const { resource, children } = diagnostic;
    if (children?.length) {
      const library = resource === undefined ? undefined : importedModule(graph, within, resource);
      if (!library) return diagnostic;
      const documents = [library.owner, ...library.partials].flatMap((file) =>
        file.manifests.flatMap((each) => (each ? [{ ...each, metadata: { ...each.metadata, source: file.source } }] : [])),
      );
      return { ...diagnostic, children: placedDiagnostics(children, graph, documents, library) };
    }
    const declaration = diagnostic.origin || resource === undefined ? undefined : declared.get(resource);
    const site = declaration && writtenFailureSite(graph, declaration, undefined, (child, parent) => declared.get(parent));
    return site ? { ...diagnostic, origin: site } : diagnostic;
  });
}

function importedModule(graph: LoadedGraph, within: LoadedModule, alias: string): LoadedModule | undefined {
  for (const file of [within.owner, ...within.partials]) {
    const edge = graph.importEdges.get(file.source)?.get(alias);
    if (edge) return graph.modules.get(edge.targetSource);
  }
  return undefined;
}
