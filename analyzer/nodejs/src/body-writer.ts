/**
 * Who wrote what a forward view holds. A view stands in its consumer's module
 * and mixes two writers: the values the consumer forwarded, and everything the
 * template body wrote itself — the entry, and each declaration written inside
 * it. Asked of a call graph's node, at a place beneath it, whether the graph
 * filed the node as a declaration of its own or as a member of a scope.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { CallGraph, ResourceGraphNode } from "./call-graph.js";
import type { ConditionedCallGraph, HeldGraphNode } from "./conditioned-call-graph.js";
import { isAlternatives, type ConditionedExpansion } from "./conditioned-expansion.js";
import { readOrigin } from "./rewrite-synthetic-origins.js";
import { parseKeys, pathText } from "./template-expansion.js";
import type { TemplateForwardViews } from "./template-forward.js";

type Keys = readonly (string | number)[];

/** The definition whose body wrote what `node` holds at `keys`; none for a
 *  value its consumer forwarded, and for any node no view holds. */
export function bodyWriterIn(
  graph: CallGraph,
  views: TemplateForwardViews | undefined,
): (node: ResourceGraphNode, keys: Keys) => ResourceManifest | undefined {
  if (!views) return () => undefined;
  let named: Map<string, ResourceGraphNode> | undefined;
  /** The node a declaration at module scope was extracted from. */
  const declared = (name: string): ResourceGraphNode | undefined => {
    if (!named) {
      named = new Map();
      for (const node of graph.nodes.values()) if (node.type === "resource" && !node.scoped) named.set(node.name, node);
    }
    return named.get(name);
  };
  const resource = (id: string | undefined): ResourceGraphNode | undefined => {
    const node = id === undefined ? undefined : graph.nodes.get(id);
    return node?.type === "resource" ? node : undefined;
  };
  /** The declaration `node` is written in, and where. */
  const holderOf = (node: ResourceGraphNode): { node: ResourceGraphNode; keys: Keys } | undefined => {
    const origin = readOrigin(node.manifest);
    const owner = resource(node.scopeOwner);
    const at = node.scopeSite === undefined ? [] : parseKeys(node.scopeSite);
    const members = owner && at.reduce<unknown>((value, key) => (value as Record<string | number, unknown> | undefined)?.[key], owner.manifest);
    if (origin) {
      const keys = origin.keysFromParent ?? parseKeys(origin.pathFromParent);
      // One drawn out into a scope was written in the scope's holder or in another member.
      const parent = !owner
        ? declared(origin.parentName)
        : owner.name === origin.parentName
          ? owner
          : [...graph.nodes.values()].find(
              (other): other is ResourceGraphNode =>
                other.type === "resource" && other.scopeOwner === owner.id && other.scopeSite === node.scopeSite && other.name === origin.parentName,
            );
      return parent && parent !== node ? { node: parent, keys } : undefined;
    }
    const index = Array.isArray(members) ? members.indexOf(node.manifest) : -1;
    return owner && index >= 0 ? { node: owner, keys: [...at, index] } : undefined;
  };
  return (node, keys) => {
    let place: { node: ResourceGraphNode; keys: Keys } | undefined = { node, keys };
    while (place) {
      if (views.entryOf(place.node.manifest)) return views.bodyWriterAt(place.node.manifest, pathText(place.keys));
      const holder = holderOf(place.node);
      place = holder && { node: holder.node, keys: [...holder.keys, ...place.keys] };
    }
    return undefined;
  };
}

/** Whether a template body wrote a declaration of `graph`, each answered once. */
export function bodyWritingOf(graph: () => CallGraph, views: TemplateForwardViews | undefined): (node: ResourceGraphNode) => boolean {
  const known = new Map<ResourceGraphNode, boolean>();
  let writerOf: ReturnType<typeof bodyWriterIn> | undefined;
  return (node) => {
    if (!views) return false;
    let wrote = known.get(node);
    if (wrote === undefined) known.set(node, (wrote = (writerOf ??= bodyWriterIn(graph(), views))(node, []) !== undefined));
    return wrote;
  };
}

/** The conditioned twin of {@link bodyWriterIn}: whether a body wrote what
 *  `node` holds at `keys`, the options of the node's own reading taken. */
export function bodyWroteIn(graph: ConditionedCallGraph, union: ConditionedExpansion): (node: HeldGraphNode, keys: Keys) => boolean {
  const views = new Set<object>(union.views);
  return (node, keys) => {
    if (!views.has(node.declaration)) return false;
    const taken = graph.takenOf(node);
    const forwarded = (value: unknown, at: Keys): boolean => {
      if (isAlternatives(value)) {
        const own = taken.get(value);
        return (own === undefined ? value.options : value.options.slice(own, own + 1)).some(
          (option) => option.moved || (option.present && forwarded(option.value, at)),
        );
      }
      if (at.length === 0 || value === null || typeof value !== "object") return false;
      return forwarded((value as Record<string | number, unknown>)[at[0]!], at.slice(1));
    };
    return !forwarded(node.declaration.manifest, [...node.keys, ...keys]);
  };
}
