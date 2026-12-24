import type { ResourceManifest } from "@telorun/sdk";
import { parseExportEntry } from "./export-entries.js";
import { isRefusedImport } from "./loader-expansion-refusals.js";
import type { LoadedFile, LoadedGraph, LoadedModule } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import { injectedNeedDeclarations } from "./need-type.js";
import { injectedDeclarations } from "./resource-input.js";
import { graphReexports, reexportEntryTexts } from "./reexport-selection.js";
import { stampScopedImportIdentity } from "./scoped-import-stamps.js";
import { moduleIdentitiesOf, moduleIdentityOfDocument } from "./module-identity.js";

/**
 * One imported library's FULL document set — what the flattened analysis view
 * no longer holds, since it forwards only each library's export surface and
 * never its internal dispatch chain.
 *
 * Named for what it CARRIES rather than for who asked first: the zone stage's
 * per-library export derivation was the original consumer, and the throws walk
 * is the second — a third should not have to import "zone" to ask about
 * something else again.
 *
 * Plain data in a module of its own, deliberately. It is produced by the
 * loading side (`collectModuleDocuments`), named in `AnalysisOptions`, and
 * consumed by the projection; putting it in any of the three would make the
 * other two import that one, and `types.ts` ↔ the projection is a genuine
 * cycle. A module that imports neither of them breaks it without an inline
 * `import(...)` type expression standing in for the dependency nobody wanted.
 */
export interface ModuleDocuments {
  /** The library's module identity (`module-identity.ts`): its `Telo.Library`
   *  doc's `metadata.name` unless another module of the graph holds it. */
  module: string;
  /** Stable source identity of the library's owner file — the cache key. */
  sourceId: string;
  /** Owner + partial manifests, stamped with `metadata.source` / `.module`. */
  manifests: ResourceManifest[];
  /** Precomputed content signature; derived from the documents when absent. */
  signature?: string;
  /** The library's exported instance and shape names: its `exports.resources`
   *  entries and those its `reexport: true` imports bring (bare names). */
  exportedNames: readonly string[];
  /** The `<Alias>.<name>` instances its `reexport: true` imports bring, read as
   *  a written re-exporting `exports.resources` entry is. Absent: none. */
  reexportedResources?: readonly string[];
  /** Whether the entry's import edges reach this library, version reconciliation
   *  applied. Absent when the producer did not read the graph's edges. */
  reached?: boolean;
}

// `flatten-for-analyzer.ts` re-exports `collectModuleDocuments`. `collectModuleManifests` is shared with the flatten, so it lives here.

/** Collect every imported library's FULL document set for the zone stage's
 *  per-library export derivation (`AnalysisOptions.moduleDocuments`) — the
 *  flattened list deliberately drops library internals, and the zone
 *  projection needs the internal dispatch chain to derive an export's open
 *  requirements. EVERY imported library is included, whatever it exports: each
 *  consumer selects what it reads (the zone stage, the libraries exporting
 *  instances; the need graph, every library's declarations and imports). */
export function collectModuleDocuments(graph: LoadedGraph): ModuleDocuments[] {
  stampScopedImportIdentity(graph);
  const reached = reachedModuleSources(graph);
  const out: ModuleDocuments[] = [];
  const reexports = graphReexports(graph);
  const identities = moduleIdentitiesOf(graph);
  for (const [source, mod] of graph.modules) {
    if (source === graph.rootSource) continue;
    const libDoc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind)) as
      | (ResourceManifest & { exports?: { resources?: unknown[] } })
      | undefined;
    const moduleName = identities.identityOf(source);
    if (!libDoc || !moduleName) continue;
    const exportedNames: string[] = [];
    for (const entry of libDoc.exports?.resources ?? []) {
      if (typeof entry !== "string") continue;
      exportedNames.push(parseExportEntry(entry).name);
    }
    const computed = reexports.get(mod);
    const reexportedResources = computed ? reexportEntryTexts(computed, "resources") : [];
    for (const entry of reexportedResources) exportedNames.push(parseExportEntry(entry).name);
    out.push({
      module: moduleName,
      sourceId: mod.owner.source,
      manifests: collectModuleManifests(mod, moduleName),
      exportedNames,
      ...(reexportedResources.length > 0 ? { reexportedResources } : {}),
      reached: reached.has(mod.owner.source),
    });
  }
  return out;
}

/** The library document of `module` as the application loads it: never the one of a
 *  version reconciliation replaced, whose identity is the winner's. Twin of Rust's
 *  `loaded_libraries`. */
export function loadedLibraryDocument(
  moduleDocuments: readonly ModuleDocuments[],
  module: string,
): ResourceManifest | undefined {
  return moduleDocuments
    .find((library) => library.module === module && library.reached !== false)
    ?.manifests.find((doc) => doc.kind === "Telo.Library");
}

/** The owner source of every module the entry reaches through import edges —
 *  edges reconciliation repointed at their winner, so a replaced version is not
 *  among them. */
function reachedModuleSources(graph: LoadedGraph): Set<string> {
  const reached = new Set<string>();
  const visit = (mod: LoadedModule): void => {
    if (reached.has(mod.owner.source)) return;
    reached.add(mod.owner.source);
    for (const file of [mod.owner, ...mod.partials]) {
      const edges = [
        ...(graph.importEdges.get(file.source)?.values() ?? []),
        ...(graph.scopedImportEdges?.get(file.source) ?? []),
      ];
      for (const edge of edges) {
        const target = graph.modules.get(edge.targetSource);
        if (target) visit(target);
      }
    }
  };
  visit(graph.entry);
  reached.delete(graph.entry.owner.source);
  return reached;
}

/**
 * A module's documents, each stamped with its `metadata.source` and — a
 * non-module document — `metadata.module`: `identity`, the module's identity in
 * the graph holding it, else its name. A module document carries
 * `metadata.module` only where its identity is not its name.
 */
export function collectModuleManifests(mod: LoadedModule, identity?: string): ResourceManifest[] {
  const ownerModule = identity ?? ownerModuleName(mod.owner);
  const owner = stampFile(mod.owner, ownerModule);
  const partials: ResourceManifest[] = [];
  for (const p of mod.partials) {
    partials.push(...stampFile(p, ownerModule));
  }
  const all = [...owner, ...partials];
  // A library's `resources:` block declares the instances it requires from
  // whoever imports it. Standing a kind-only declaration behind each entry is
  // what makes `!ref connection` resolve and `resources.connection.<field>` type
  // in the library's OWN pass — the only pass that sees its internals, since a
  // consumer's flattened analysis drops the library doc. `selectModuleManifests-
  // ForAnalysis` drops them again for a non-root module (they are not exported),
  // and the kernel's import controller filters them out in favour of the
  // borrowed instance itself.
  const moduleDoc = all.find((m) => isModuleKind(m.kind));
  if (moduleDoc) {
    const ownModule = moduleIdentityOfDocument(moduleDoc);
    all.push(...injectedDeclarations(moduleDoc, ownModule));
    // A `needs:` entry is the same kind of stand-in: a declaration in the
    // module's scope, bound at load to whatever fulfils it.
    all.push(...injectedNeedDeclarations(moduleDoc, ownModule));
  }
  return all;
}

function ownerModuleName(file: LoadedFile): string | undefined {
  for (const m of file.manifests) {
    if (m && isModuleKind(m.kind)) {
      const name = m.metadata?.name;
      if (typeof name === "string") return name;
    }
  }
  return undefined;
}

function stampFile(
  file: LoadedFile,
  ownerModule: string | undefined,
): ResourceManifest[] {
  const out: ResourceManifest[] = [];
  for (let i = 0; i < file.manifests.length; i++) {
    const m = file.manifests[i];
    if (m === null || m === undefined) continue;
    // Refused by the loader at its alias, kind, source or integrity.
    if (isRefusedImport(m as unknown as Record<string, unknown>)) continue;
    const { sourceLine } = file.positions[i];

    const metadata: Record<string, unknown> = {
      ...m.metadata,
      source: file.source,
      sourceLine,
    };
    if (ownerModule && !metadata.module && (!isModuleKind(m.kind) || metadata.name !== ownerModule)) {
      metadata.module = ownerModule;
    }

    out.push({ ...m, metadata: metadata as ResourceManifest["metadata"] });
  }
  return out;
}
