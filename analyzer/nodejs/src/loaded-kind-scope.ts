import type { ResourceManifest } from "@telorun/sdk";
import { isKindDocument } from "./kind-declaration.js";
import type { LoadedGraph, LoadedModule } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import { parseExportEntry } from "./flatten-for-analyzer.js";
import { libraryReexports, markedImports, type LibraryReexports } from "./reexport-selection.js";

/**
 * A written kind resolved over a LOADED graph, before any registry exists: the
 * prefix through the declaring module's own import edges (`Self` and the
 * module's own name naming the module itself), the name to the kind document
 * the target declares — or, for a library re-exporting it
 * (`exports.kinds: [<Alias>.<Kind>]`, or a computed entry of a `reexport: true`
 * import), the one its own import reaches. A built-in `Telo.<Kind>` is in no loaded module and resolves to nothing here.
 *
 * Browser-safe.
 */

export type LoadedKindScope = Pick<LoadedGraph, "modules" | "importEdges"> & {
  /** A reader of a library's computed re-exports; absent, the graph's shared reader answers. */
  readonly reexportsOf?: (library: LoadedModule) => LibraryReexports;
};

const NO_REEXPORTS: LibraryReexports = { entries: [], duplicates: [] };

/** What `mod`'s `reexport: true` imports bring into its export tables. */
export function computedReexportsOf(graph: LoadedKindScope, mod: LoadedModule): LibraryReexports {
  const doc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind));
  if (markedImports(doc).length === 0) return NO_REEXPORTS;
  return graph.reexportsOf ? graph.reexportsOf(mod) : libraryReexports(graph, mod);
}

/** Every file of a module, owner first. */
export const filesOf = (mod: LoadedModule) => [mod.owner, ...mod.partials];

export function moduleNameOf(mod: LoadedModule): string | undefined {
  const doc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind));
  const name = doc?.metadata?.name;
  return typeof name === "string" ? name : undefined;
}

/** The import aliased `alias` in one of `mod`'s files, as the graph resolved it. */
export function importTarget(graph: LoadedKindScope, mod: LoadedModule, alias: string): LoadedModule | undefined {
  for (const file of filesOf(mod)) {
    const edge = graph.importEdges.get(file.source)?.get(alias);
    if (edge) return graph.modules.get(edge.targetSource);
  }
  return undefined;
}

/** The module declaring an instance or named shape, with the import that reached it. */
export interface ReachedOwner {
  readonly module: LoadedModule;
  /** The module whose import `alias` reached it — the last hop. */
  readonly importer: LoadedModule;
  readonly alias: string;
}

/** The module declaring the instance or named shape `name` that `mod` reaches
 *  through its import `alias`: the import's target, or — where its
 *  `exports.resources` re-exports the name (`<Alias>.<name>`) — the module that
 *  entry leads to, followed through every hop. */
export function exportReach(graph: LoadedKindScope, mod: LoadedModule, alias: string, name: string): ReachedOwner | undefined {
  const seen = new Set<LoadedModule>();
  let importer = mod;
  let at = alias;
  let target = importTarget(graph, importer, at);
  while (target && !seen.has(target)) {
    seen.add(target);
    const doc = target.owner.manifests.find((m) => m && isModuleKind(m.kind)) as { exports?: { resources?: unknown } } | undefined;
    const entries = Array.isArray(doc?.exports?.resources) ? (doc!.exports!.resources as unknown[]) : [];
    const written = entries.filter((e): e is string => typeof e === "string").map(parseExportEntry);
    const computed = computedReexportsOf(graph, target).entries.filter((e) => e.list === "resources");
    const entry = written.find((e) => e.name === name) ?? computed.find((e) => e.name === name);
    if (!entry?.alias || entry.alias === "Self") return { module: target, importer, alias: at };
    importer = target;
    at = entry.alias;
    target = importTarget(graph, importer, at);
  }
  return undefined;
}

/** The module a named shape's canonical id names, as `AliasResolver.declaringModule` answers it. */
export function exportOwner(graph: LoadedKindScope, mod: LoadedModule, alias: string, name: string): LoadedModule | undefined {
  return exportReach(graph, mod, alias, name)?.module;
}

function kindDocumentNamed(mod: LoadedModule, name: string): ResourceManifest | undefined {
  for (const file of filesOf(mod)) {
    const doc = file.manifests.find((m) => m && isKindDocument(m) && m.metadata?.name === name);
    if (doc) return doc;
  }
  return undefined;
}

/** A kind document, the module declaring it, and — unless `Self` named it — the
 *  import that reached that module. */
export interface KindDeclaration {
  readonly module: LoadedModule;
  readonly moduleName: string;
  readonly doc: ResourceManifest;
  readonly via?: { readonly importer: LoadedModule; readonly alias: string };
}

/** The kind document `kind`, written in `mod`, names — with the module declaring it. */
export function kindDocumentIn(
  graph: LoadedKindScope,
  mod: LoadedModule,
  kind: string,
  seen: Set<string> = new Set(),
): KindDeclaration | undefined {
  const dot = kind.indexOf(".");
  if (dot <= 0) return undefined;
  const prefix = kind.slice(0, dot);
  const name = kind.slice(dot + 1);
  const own = prefix === "Self" || prefix === moduleNameOf(mod);
  const target = own ? mod : importTarget(graph, mod, prefix);
  const targetName = target ? moduleNameOf(target) : undefined;
  if (!target || !targetName) return undefined;
  const key = `${target.owner.source}\0${name}`;
  if (seen.has(key)) return undefined;
  seen.add(key);
  const doc = kindDocumentNamed(target, name);
  if (doc) return { module: target, moduleName: targetName, doc, ...(own ? {} : { via: { importer: mod, alias: prefix } }) };
  if (own) return undefined;
  const library = target.owner.manifests.find((m) => m && isModuleKind(m.kind)) as
    | { exports?: { kinds?: unknown } }
    | undefined;
  const exported = Array.isArray(library?.exports?.kinds) ? library.exports.kinds : [];
  for (const entry of exported) {
    if (typeof entry !== "string") continue;
    const at = entry.indexOf(".");
    if (at <= 0 || entry.slice(at + 1) !== name) continue;
    return kindDocumentIn(graph, target, entry, seen);
  }
  const computed = computedReexportsOf(graph, target).entries.find((e) => e.list === "kinds" && e.name === name);
  return computed ? kindDocumentIn(graph, target, `${computed.alias}.${name}`, seen) : undefined;
}
