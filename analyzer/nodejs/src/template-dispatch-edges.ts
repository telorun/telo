import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { nodeIdFor, type CallGraph, type CallGraphEdge } from "./call-graph.js";
import type { ConditionedCallGraph, HeldGraphEdge, HeldGraphNode } from "./conditioned-call-graph.js";
import type { ConditionedDeclaration, ConditionedExpansion, ConditionedView } from "./conditioned-expansion.js";
import { dispatchTargetOf } from "./template-body.js";
import type { TemplateForwardViews } from "./template-forward.js";

const DISPATCH_SLOTS = ["invoke", "run", "provide"] as const;

/** The dispatch slots of `runner` that forward into its body entry `entryName`. */
export function dispatchSlotsInto(runner: ResourceDefinition, entryName: string): string[] {
  return DISPATCH_SLOTS.filter(
    (slot) => dispatchTargetOf(runner as unknown as Record<string, unknown>, slot)?.name === entryName,
  );
}

/**
 * Calling a templated declaration calls its body's dispatch entry: the kernel
 * forwards `invoke()` / `run()` / `provide()` to the entry `invoke:` / `run:` /
 * `provide:` names. Each is an edge from the declaration to the view of that
 * entry it forwards into, which the call graph's written references cannot hold.
 */
export function templateDispatchEdges(graph: CallGraph, views: TemplateForwardViews): CallGraphEdge[] {
  const edges: CallGraphEdge[] = [];
  for (const [holder, runner] of views.holders()) {
    const from = nodeIdFor(holder);
    if (!graph.nodes.has(from)) continue;
    for (const slot of DISPATCH_SLOTS) {
      const target = dispatchTargetOf(runner as unknown as Record<string, unknown>, slot);
      const view = target && views.viewFor(holder, target.name);
      if (!view) continue;
      const to = nodeIdFor(view);
      if (!graph.nodes.has(to)) continue;
      edges.push({ from, toName: target.name, to, slot, path: slot, use: ["call"] });
    }
  }
  return edges;
}

/** `graph` with each templated declaration's dispatch edge added. */
export function withTemplateDispatchEdges(graph: CallGraph, views: TemplateForwardViews | undefined): CallGraph {
  const added = views ? templateDispatchEdges(graph, views) : [];
  if (added.length === 0) return graph;
  const from = new Map<string, CallGraphEdge[]>();
  const to = new Map<string, CallGraphEdge[]>();
  for (const edge of added) {
    from.set(edge.from, [...(from.get(edge.from) ?? []), edge]);
    to.set(edge.to!, [...(to.get(edge.to!) ?? []), edge]);
  }
  return {
    ...graph,
    edges: [...graph.edges, ...added],
    edgesFrom: (id) => [...graph.edgesFrom(id), ...(from.get(id) ?? [])],
    edgesTo: (id) => [...graph.edgesTo(id), ...(to.get(id) ?? [])],
  };
}

/** How a message names a body entry's view: its view name joins the consumer's
 *  name, which may be one the author never wrote. */
export function templateViewShownAs(views: TemplateForwardViews | undefined) {
  return (manifest: ResourceManifest): string | undefined => {
    const entry = views?.entryOf(manifest);
    return entry && `\`${entry.body.holderKind}\` body entry \`${entry.entryName}\``;
  };
}

/**
 * The conditioned twin of {@link withTemplateDispatchEdges}: `graph` with an
 * edge from each templated declaration to the view of each entry its dispatch
 * forwards into, held where the view is.
 */
export function withConditionedTemplateDispatchEdges(
  graph: ConditionedCallGraph,
  union: ConditionedExpansion,
): ConditionedCallGraph {
  const nodesOf = new Map<ConditionedDeclaration, HeldGraphNode[]>();
  for (const node of graph.nodes) {
    if (node.node.type !== "resource") continue;
    const list = nodesOf.get(node.declaration) ?? [];
    list.push(node);
    nodesOf.set(node.declaration, list);
  }
  /** The node a view's upstream is: a declaration of the union's own, or one
   *  written inside one under the name its run gives it. */
  const holderOf = (upstream: ConditionedDeclaration): HeldGraphNode | undefined => {
    if (!upstream.declaredIn) return nodesOf.get(upstream)?.find((node) => node.keys.length === 0);
    const name = upstream.manifest.metadata?.name;
    return nodesOf.get(upstream.declaredIn)?.find((node) => node.keys.length > 0 && (node.node as { name?: unknown }).name === name);
  };
  const added: HeldGraphEdge[] = [];
  for (const view of union.views) {
    if (!view.dispatchedBy) continue;
    const holder = holderOf(view.upstream);
    const to = nodeIdFor(view.manifest);
    if (!holder || !graph.node(to)) continue;
    for (const slot of view.dispatchedBy) {
      added.push({
        edge: { from: holder.id, toName: view.entryName, to, slot, path: slot, use: ["call"] },
        from: holder.id,
        owner: holder.id,
        declaration: holder.declaration,
        keys: holder.keys,
        target: { form: "entry", id: to },
        rank: [Number.MAX_SAFE_INTEGER, DISPATCH_SLOTS.indexOf(slot as (typeof DISPATCH_SLOTS)[number])],
        identity: `entry:${slot}:${to}`,
        condition: view.condition,
        holdings: [{ condition: view.condition, path: view.path }],
      });
    }
  }
  return graph.withEdges(added);
}

/** How a message names a view of the union: as {@link templateViewShownAs}
 *  names a view of one configuration. */
export function conditionedViewShownAs(union: ConditionedExpansion) {
  const views = new Set<ConditionedDeclaration>(union.views);
  return (declaration: ConditionedDeclaration): string | undefined => {
    if (!views.has(declaration)) return undefined;
    const view = declaration as ConditionedView;
    return view.body && `\`${view.body.holderKind}\` body entry \`${view.entryName}\``;
  };
}
