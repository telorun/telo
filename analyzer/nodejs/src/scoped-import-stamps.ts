import type { ResourceManifest } from "@telorun/sdk";
import type { LoadedGraph, ScopedImportEdge } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import { readLibraryLifecycle } from "./resource-input.js";
import { scopedMemberPath } from "./scoped-imports.js";

/**
 * Scoped import stamps: the identity stamped onto a `Telo.Import` declared as a
 * scope member.
 * `flatten-for-analyzer.ts` re-exports every name here.
 */

/**
 * Stamp each scoped `Telo.Import` member, in place, with the identity a
 * top-level import is stamped with — `resolvedModuleName`, `resolvedNamespace`,
 * `resolvedSource`, `sharedLibrary` — plus `scopeHolders`, the holder names from
 * its module's top level down. Its alias is a scope's instance name, never a
 * module alias, so nothing registers it as one.
 */
export function stampScopedImportIdentity(graph: LoadedGraph): void {
  for (const [file, edges] of graph.scopedImportEdges ?? []) {
    for (const edge of edges) stampScopedMember(edge.member, edge, file, graph);
  }
}

/**
 * {@link stampScopedImportIdentity} over another reading of the graph's files —
 * `manifests`, top-level documents carrying `metadata.source` (a compiled load
 * of the same files, which the kernel runs) — each member found by its place.
 */
export function stampScopedImportsIn(graph: LoadedGraph, manifests: readonly ResourceManifest[]): void {
  if (!graph.scopedImportEdges?.size) return;
  for (const m of manifests) {
    const file = (m.metadata as { source?: string } | undefined)?.source;
    const edges = file ? graph.scopedImportEdges.get(file) : undefined;
    if (!edges) continue;
    for (const edge of edges) {
      if (edge.holders[0]!.name !== m.metadata?.name) continue;
      let node: unknown = m;
      for (const key of edge.place) node = (node as Record<string | number, unknown> | undefined)?.[key];
      const member = node as Record<string, unknown> | undefined;
      if (member?.kind === "Telo.Import" && (member === edge.member || sameName(member, edge))) {
        stampScopedMember(member, edge, file!, graph);
      }
    }
  }
}

/** Whether `member`, found at `edge`'s place, is the member it records: named
 *  as it is, or — a branch a choice declares — named by the tag. */
function sameName(member: Record<string, unknown>, edge: ScopedImportEdge): boolean {
  const name = (member.metadata as { name?: unknown } | undefined)?.name;
  return name === undefined ? (edge.member.metadata as { name?: unknown } | undefined)?.name === undefined : name === edge.alias;
}

function stampScopedMember(
  member: Record<string, unknown>,
  edge: ScopedImportEdge,
  file: string,
  graph: LoadedGraph,
): void {
  const target = graph.modules.get(edge.targetSource);
  const libDoc = target?.owner.manifests.find((m) => m && isModuleKind(m.kind));
  const meta = { ...((member.metadata as Record<string, unknown> | undefined) ?? {}) };
  meta.resolvedModuleName = edge.targetModuleName;
  meta.resolvedNamespace = edge.targetNamespace;
  meta.resolvedSource = edge.targetSource;
  meta.scopeHolders = edge.holders.map((h) => h.name);
  meta.scopePath = scopedMemberPath(edge.place);
  meta.scopeField = edge.holders[edge.holders.length - 1]!.field;
  meta.scopeAnchor = {
    filePath: file,
    resource: { kind: edge.holderKind, name: edge.holders[0]!.name },
    path: meta.scopePath,
  };
  if (readLibraryLifecycle(libDoc) === "shared") meta.sharedLibrary = true;
  member.metadata = meta;
}
