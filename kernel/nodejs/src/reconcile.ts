/**
 * The pure half of reconciliation: which modules a second load of the same entry
 * read differently, and how an outcome names a resource.
 */
import { isGeneratedDeclaration, modulesRead, type LoadedGraph, type LoadedModule } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";

/** What one {@link reconcile} pass did, or why it could not narrow. */
export interface ReconcileOutcome {
  /** Resources rebuilt — the declarations that moved, plus everything bound
   *  early to one of them — each `<Kind>/<name>`, the
   *  resource beneath the aliases of the imports leading to it, in alphabetical
   *  order. */
  readonly reinitialized: readonly string[];
  /** Resources whose declaration is gone. Unwound, not replaced. */
  readonly removed: readonly string[];
  /** Set when the change had no bounded impact set and the caller must rebuild
   *  the kernel. Nothing has been unwound when this is present. */
  readonly restartRequired?: string;
}

/**
 * What `declared` holds under `name`, as an outcome names it: the kind as its
 * declaration writes it and the name, one written inline without a name where
 * it stands, `<holder>.<field>`.
 */
export function resourceName(declared: ReadonlyMap<string, ResourceManifest>, name: string): [kind: string, place: string] {
  const placeOf = (each: string): string => {
    const manifest = declared.get(each);
    const origin = (manifest?.metadata as { xTeloOrigin?: { parentName?: string; pathFromParent?: string } } | undefined)?.xTeloOrigin;
    return !manifest || !isGeneratedDeclaration(manifest) || origin?.parentName === undefined || origin.pathFromParent === undefined
      ? each
      : `${placeOf(origin.parentName)}.${origin.pathFromParent}`;
  };
  return [declared.get(name)?.kind ?? "<unknown kind>", placeOf(name)];
}

/** Every file the graph read, so a caller can drop them from the loader's cache
 *  before asking for them again. `Loader.loadFile` assumes a file's contents do
 *  not change under one Loader, which is exactly the assumption a reload
 *  breaks. */
export function graphFileSources(graph: LoadedGraph): string[] {
  const sources = new Set<string>();
  // The analysis reads what a child application declares, so its files are the
  // graph's too.
  for (const loads of [...(graph.applicationSources?.values() ?? []), ...(graph.moduleApplicationSources?.values() ?? [])]) {
    for (const load of loads.values()) {
      if ("failure" in load) sources.add(load.failure.url);
      else for (const source of graphFileSources(load.graph)) sources.add(source);
    }
  }
  for (const module of modulesRead(graph).values()) {
    sources.add(module.owner.source);
    for (const partial of module.partials) sources.add(partial.source);
  }
  // One that could not be read may be written by then.
  for (const { url } of graph.errors) sources.add(url);
  sources.add(graph.entry.owner.source);
  for (const partial of graph.entry.partials) sources.add(partial.source);
  return [...sources];
}

/** A module's content: every file it is made of, as text.
 *
 *  Compared as a string rather than hashed — there is no collision to reason
 *  about, and a missed change here is a library that silently keeps running
 *  against source it no longer matches. */
function moduleSignature(module: LoadedModule): string {
  return [module.owner, ...module.partials]
    .map((file) => `${file.source}\u0000${file.text}`)
    .join("\u0000\u0000");
}

/**
 * Modules whose content moved between two loads, including ones that appeared or
 * disappeared.
 */
export function modulesThatMoved(previous: LoadedGraph, next: LoadedGraph): string[] {
  const before = new Map<string, string>();
  for (const [source, module] of previous.modules) {
    before.set(source, moduleSignature(module));
  }

  const moved: string[] = [];
  const seen = new Set<string>();
  for (const [source, module] of next.modules) {
    seen.add(source);
    const was = before.get(source);
    if (was === undefined || was !== moduleSignature(module)) moved.push(source);
  }
  for (const source of before.keys()) {
    if (!seen.has(source)) moved.push(source);
  }
  return moved;
}
