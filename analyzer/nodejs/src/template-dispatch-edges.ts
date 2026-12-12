import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { nodeIdFor, type CallGraph, type CallGraphEdge } from "./call-graph.js";
import type { ConditionedCallGraph, HeldGraphEdge, HeldGraphNode } from "./conditioned-call-graph.js";
import type { ConditionedDeclaration, ConditionedExpansion, ConditionedView } from "./conditioned-expansion.js";
import { dispatchTargetOf } from "./template-body.js";
import type { TemplateForwardViews } from "./template-forward.js";
import { templateTargetsOf } from "./template-targets.js";

const DISPATCH_SLOTS = ["invoke", "run", "provide"] as const;

/** The dispatch slots of `runner` that forward into its body entry `entryName`. */
export function dispatchSlotsInto(runner: ResourceDefinition, entryName: string): string[] {
  return DISPATCH_SLOTS.filter(
    (slot) => dispatchTargetOf(runner as unknown as Record<string, unknown>, slot)?.name === entryName,
  );
}

/** Where `runner`'s body dispatches its entry `entryName`: each of `invoke:` /
 *  `run:` / `provide:` / `mount:` naming it, then each `targets:` item naming
 *  it — what an instance of the kind runs, mounts or starts. */
export function bodyDispatchPathsInto(runner: ResourceDefinition, entryName: string): string[] {
  const definition = runner as unknown as Record<string, unknown>;
  const out: string[] = [...DISPATCH_SLOTS, "mount"].filter((slot) => dispatchTargetOf(definition, slot)?.name === entryName);
  for (const target of templateTargetsOf(definition)) if (target.name === entryName) out.push(`targets[${target.index}]`);
  return out;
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

/**
 * Each edge from a templated declaration to the view of a body entry its body
 * dispatches ({@link bodyDispatchPathsInto}) — what the start walk follows
 * from a started consumer.
 */
export function bodyDispatchEdges(graph: CallGraph, views: TemplateForwardViews): CallGraphEdge[] {
  const edges: CallGraphEdge[] = [];
  for (const [holder, runner] of views.holders()) {
    const from = nodeIdFor(holder);
    if (!graph.nodes.has(from)) continue;
    const body = (runner as unknown as { resources?: unknown }).resources;
    for (const entry of Array.isArray(body) ? body : []) {
      const name = (entry as { metadata?: { name?: unknown } } | null)?.metadata?.name;
      if (typeof name !== "string") continue;
      const view = views.viewFor(holder, name);
      const to = view && nodeIdFor(view);
      if (!to || !graph.nodes.has(to)) continue;
      for (const path of bodyDispatchPathsInto(runner, name)) edges.push({ from, toName: name, to, slot: path, path, use: ["call"] });
    }
  }
  return edges;
}

/** `graph` with each templated declaration's dispatch edge added. */
export function withTemplateDispatchEdges(graph: CallGraph, views: TemplateForwardViews | undefined): CallGraph {
  return withAddedEdges(graph, views ? templateDispatchEdges(graph, views) : []);
}

/** `graph` with each edge {@link bodyDispatchEdges} finds added. */
export function withBodyDispatchEdges(graph: CallGraph, views: TemplateForwardViews | undefined): CallGraph {
  return withAddedEdges(graph, views ? bodyDispatchEdges(graph, views) : []);
}

function withAddedEdges(graph: CallGraph, added: readonly CallGraphEdge[]): CallGraph {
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
  return withConditionedEdges(graph, union, (view) => view.dispatchedBy, (slot) => [DISPATCH_SLOTS.indexOf(slot as (typeof DISPATCH_SLOTS)[number])]);
}

/** The conditioned twin of {@link withBodyDispatchEdges}: an edge from each
 *  templated declaration to the view of each entry its body dispatches, held
 *  where the view is. */
export function withConditionedBodyDispatchEdges(graph: ConditionedCallGraph, union: ConditionedExpansion): ConditionedCallGraph {
  return withConditionedEdges(graph, union, (view) => view.dispatchPaths, (slot, index) => [index]);
}

function withConditionedEdges(
  graph: ConditionedCallGraph,
  union: ConditionedExpansion,
  pathsOf: (view: ConditionedView) => readonly string[] | undefined,
  rankOf: (path: string, index: number) => number[],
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
    const paths = pathsOf(view);
    if (!paths) continue;
    const holder = holderOf(view.upstream);
    const to = nodeIdFor(view.manifest);
    if (!holder || !graph.node(to)) continue;
    for (const [index, slot] of paths.entries()) {
      added.push({
        edge: { from: holder.id, toName: view.entryName, to, slot, path: slot, use: ["call"] },
        from: holder.id,
        owner: holder.id,
        declaration: holder.declaration,
        keys: holder.keys,
        target: { form: "entry", id: to },
        rank: [Number.MAX_SAFE_INTEGER, ...rankOf(slot, index)],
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
