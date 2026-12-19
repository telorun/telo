import type { ResourceManifest } from "@telorun/sdk";
import { expansionTagLabel } from "@telorun/templating";
import { scopedImportMembers } from "./flatten-for-analyzer.js";
import { instancesOf, moduleInstanceTree, ROOT_INSTANCE, type ModuleInstance } from "./module-instance-tree.js";
import type { ModuleDocuments } from "./module-documents.js";
import { writtenAt, type WrittenAt } from "./diagnostic-identity.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedModuleName, upgradeClauseAt } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/** An `imports:` entry of the entry's own modules — or a `Telo.Import` one of
 *  them declares as a scope member — as a diagnostic anchor. */
export interface ReachingImport {
  alias: string;
  filePath?: string;
  /** `imports.<alias>` — the entry's line in its module doc; for a scope
   *  member, its place in its top-level holder (`with[0]`). */
  path: string;
  /** The top-level holder of a scope member's import. */
  resource?: { kind: string; name: string };
}

/** Which of the entry's imports reaches each dependency, over the flattened
 *  `Telo.Import` documents. */
export interface ImportReach {
  /** The entry's import through which `module` is first reached — the entry's
   *  imports in declaration order, each followed through every library it
   *  reaches, however deep. Undefined for the entry's own modules and for a
   *  module no import reaches. */
  of(module: string): ReachingImport | undefined;
  /** The aliases leading from the entry to `module` along the import edges
   *  that first reach it (the instance path of an isolated library). */
  pathOf(module: string): readonly string[] | undefined;
  /** Whether these are the documents the application loads under their module
   *  name: an import reaches them by source, never a version reconciliation
   *  replaced. An import carrying no resolved source accepts any. */
  loads(documents: Pick<ModuleDocuments, "module" | "sourceId">): boolean;
}

interface ImportEdge {
  manifest: ResourceManifest;
  alias: string;
  target: string;
  source?: string;
}

/**
 * Where a dependency's refusal is reported: at the entry's `imports:` entry
 * through which the dependency is first reached, since the kernel refuses the
 * consumer all the same and that is the line the consumer can act on.
 */
export function importReach(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
): ImportReach {
  const edges = topLevelImportEdges(manifests);
  const byOwner = edgesByOwner(edges);
  const entries = entryImports(manifests, rootModules);
  for (const { manifest, holders } of entries) if (holders.length > 0) edges.push(importEdgeOf(manifest)!);

  const first = new Map<string, ReachingImport>();
  const paths = new Map<string, string[]>();
  for (const { manifest, anchor, holders } of entries) {
    const entry = importEdgeOf(manifest)!;
    const seen = new Set<string>();
    const queue: { module: string; path: string[] }[] = [{ module: entry.target, path: [...holders, entry.alias] }];
    while (queue.length > 0) {
      const { module, path } = queue.shift()!;
      if (seen.has(module) || rootModules.has(module)) continue;
      seen.add(module);
      if (!first.has(module)) {
        first.set(module, anchor);
        paths.set(module, path);
      }
      for (const next of byOwner.get(module) ?? []) queue.push({ module: next.target, path: [...path, next.alias] });
    }
  }

  const sources = new Map<string, Set<string | undefined>>();
  for (const edge of edges) {
    const set = sources.get(edge.target);
    if (set) set.add(edge.source);
    else sources.set(edge.target, new Set([edge.source]));
  }

  return {
    of: (module) => first.get(module),
    pathOf: (module) => paths.get(module),
    loads: ({ module, sourceId }) => {
      const reaching = sources.get(module);
      return !!reaching && (reaching.has(sourceId) || reaching.has(undefined));
    },
  };
}

/** An import of the entry's own modules: an `imports:` entry, or a
 *  `Telo.Import` one of them declares as a scope member. */
export interface EntryImport {
  /** The `Telo.Import`, stamped with the module it reaches. */
  readonly manifest: ResourceManifest;
  readonly anchor: ReachingImport;
  /** A scope member's holders, from its module's top level down; empty for an
   *  `imports:` entry. */
  readonly holders: readonly string[];
}

/** The entry's `imports:` entries, then the imports its declarations hold as
 *  scope members, each anchored at the member inside its holder. */
export function entryImports(manifests: readonly ResourceManifest[], rootModules: ReadonlySet<string>): EntryImport[] {
  const isEntry = (module: string | undefined) => !module || rootModules.has(module);
  const out: EntryImport[] = [];
  for (const m of manifests) {
    const edge = importEdgeOf(m);
    if (!edge || !isEntry(ownerOf(m))) continue;
    out.push({
      manifest: m,
      anchor: { alias: edge.alias, filePath: (m.metadata as { source?: string } | undefined)?.source, path: `imports.${edge.alias}` },
      holders: [],
    });
  }
  for (const { member, top, path } of scopedImportMembers(manifests)) {
    const topMeta = top.metadata as { name?: string; source?: string; module?: string } | undefined;
    const meta = member.metadata as { name?: unknown; resolvedModule?: string; scopeHolders?: string[] };
    if (!isEntry(topMeta?.module) || typeof meta.name !== "string" || !meta.resolvedModule) continue;
    out.push({
      manifest: member,
      anchor: {
        alias: meta.name,
        filePath: topMeta?.source,
        path,
        resource: { kind: (top.kind as string | undefined) ?? expansionTagLabel(top)!, name: topMeta?.name as string },
      },
      holders: meta.scopeHolders ?? [],
    });
  }
  return out;
}

/** One library instance an entry import reaches, directly or through the
 *  libraries it reaches. */
export interface ReachedInstance<E extends EntryImport> {
  readonly module: string;
  /** Its instance path: the aliases from the entry down, a scoped import's
   *  holders before its name; `[<LibraryName>]` for a shared library. */
  readonly path: readonly string[];
  /** The entry imports it is loaded through, in `entries` order: the one
   *  reaching it, or — for a shared library and an instance beneath one —
   *  every entry import reaching that shared library, which is loaded through
   *  the first of them present. */
  readonly entries: readonly E[];
}

/** Every library instance `entries` reach — an isolated library once per
 *  import declaration on the way, a shared one once — in load order, through
 *  the libraries' own `Telo.Import` documents among `manifests`. */
export function reachedInstances<E extends EntryImport>(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
  entries: readonly E[],
): ReachedInstance<E>[] {
  const byOwner = edgesByOwner(topLevelImportEdges(manifests));
  const shared = new Set<string>();
  const sharedMark = (m: ResourceManifest, target: string) => {
    if ((m.metadata as { sharedLibrary?: unknown } | undefined)?.sharedLibrary === true) shared.add(target);
  };
  for (const edges of byOwner.values()) for (const edge of edges) sharedMark(edge.manifest, edge.target);
  type Step = { readonly edge: ImportEdge; readonly holders: readonly string[]; readonly entry?: E };
  const top: Step[] = [];
  for (const entry of entries) {
    const edge = importEdgeOf(entry.manifest);
    if (!edge) continue;
    sharedMark(entry.manifest, edge.target);
    top.push({ edge, holders: entry.holders, entry });
  }
  const tree = moduleInstanceTree<Step>(ROOT_INSTANCE, {
    importsOf: (module) =>
      module === ROOT_INSTANCE ? top : (byOwner.get(module) ?? []).map((edge) => ({ edge, holders: [] })),
    targetOf: (step) => (rootModules.has(step.edge.target) ? undefined : step.edge.target),
    aliasOf: (step) => step.edge.alias,
    holdersOf: (step) => step.holders,
    isShared: (module) => shared.has(module),
    nameOf: (module) => module,
  });
  // The entry imports each shared library is reached from, in `entries` order.
  const reaching = new Map<string, E[]>();
  for (const { edge, entry } of top) {
    const seen = new Set<string>();
    const queue = [edge.target];
    while (queue.length > 0) {
      const module = queue.shift()!;
      if (seen.has(module) || rootModules.has(module)) continue;
      seen.add(module);
      if (shared.has(module)) {
        const list = reaching.get(module);
        if (!list) reaching.set(module, [entry!]);
        else if (list.at(-1) !== entry) list.push(entry!);
      }
      for (const next of byOwner.get(module) ?? []) queue.push(next.target);
    }
  }
  const entriesOf = (instance: ModuleInstance<Step>): readonly E[] => {
    for (let at: ModuleInstance<Step> | undefined = instance; at?.importer; at = at.importer) {
      if (shared.has(at.module)) return reaching.get(at.module)!;
    }
    return [instance.reachedVia!.entry!];
  };
  return instancesOf(tree)
    .slice(1)
    .map((instance) => ({ module: instance.module, path: instance.path, entries: entriesOf(instance) }));
}

/** A `Telo.Import` stamped with the module it reaches, as an edge. */
function importEdgeOf(m: ResourceManifest): ImportEdge | undefined {
  if (m.kind !== "Telo.Import") return undefined;
  const meta = m.metadata as { name?: unknown; resolvedModule?: string; resolvedSource?: string };
  if (typeof meta?.name !== "string" || !meta.resolvedModule) return undefined;
  return { manifest: m, alias: meta.name, target: meta.resolvedModule, ...(meta.resolvedSource ? { source: meta.resolvedSource } : {}) };
}

const ownerOf = (m: ResourceManifest) => (m.metadata as { module?: string } | undefined)?.module;

/** Every top-level `Telo.Import` of `manifests`, the entry's own included. */
function topLevelImportEdges(manifests: readonly ResourceManifest[]): ImportEdge[] {
  return manifests.flatMap((m) => {
    const edge = importEdgeOf(m);
    return edge ? [edge] : [];
  });
}

function edgesByOwner(edges: readonly ImportEdge[]): Map<string, ImportEdge[]> {
  const byOwner = new Map<string, ImportEdge[]>();
  for (const edge of edges) {
    const owner = ownerOf(edge.manifest);
    if (owner === undefined) continue;
    const list = byOwner.get(owner);
    if (list) list.push(edge);
    else byOwner.set(owner, [edge]);
  }
  return byOwner;
}

/**
 * A dependency's refusal, at the entry's import reaching it. `written` is where
 * the defect is written in the dependency — the place the dependency's own
 * check reports it at, carried as `data.writtenAt` so that finding covers this
 * one — or `null` for a refusal the import's context makes, which no
 * dependency's own check reports and nothing covers. `module` is the
 * dependency's identity, printed by its name. A defect written in an artifact
 * whose files carried core migrations ends naming their codes and the upgrade
 * that may replace it (`upgradeClausesOf`).
 */
export function importAnchoredDiagnostic(
  code: string,
  module: string,
  via: ReachingImport,
  message: string,
  written: WrittenAt | null,
): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code,
    source: SOURCE,
    message: `Imported library '${printedModuleName(module)}', reached through import '${via.alias}': ${message}${written?.filePath === undefined ? "" : upgradeClauseAt(written.filePath)}`,
    data: {
      filePath: via.filePath,
      path: via.path,
      ...(via.resource ? { resource: via.resource } : {}),
      ...(written ? { writtenAt: writtenAt(written) } : {}),
    },
  };
}
