/**
 * An instance of a templated kind, joined to the entries its body dispatches:
 * the kernel forwards `invoke()` / `run()` / `provide()` to the entry `invoke:` /
 * `run:` / `provide:` names, starts each entry of `targets:` when the instance
 * runs, and hands `mount:`'s entry to the transport. The call graph's written
 * references hold none of these, so each is an edge from the declaration to the
 * view of the entry, read off the body AS THAT DECLARATION EXPANDS IT: an inline
 * target, and one a choice or a repeat emits, held where it is.
 *
 * One reader, two graphs: the zone checks' leaves out `mount:`, whose entry runs
 * on what its transport is handed later; the start walk's holds every one. Every
 * edge is a `call`: a started service's start is awaited inside whatever encloses
 * the instance's run, and what it registers for later leaves through its own
 * `trigger.*` slots.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { nodeIdFor, type CallGraph, type CallGraphEdge } from "./call-graph.js";
import type { ConditionedCallGraph, HeldEdgeInput, HeldGraphNode } from "./conditioned-call-graph.js";
import { meet, type BodyDispatch, type ConditionedDeclaration, type ConditionedExpansion, type ConditionedView } from "./conditioned-expansion.js";
import type { TemplateForwardViews } from "./template-forward.js";

/** Whether the zone checks walk through a dispatch. */
const entersZone = (dispatch: BodyDispatch): boolean => dispatch.key !== "mount";

const everyDispatch = (): boolean => true;

/** `graph` with the edges the zone checks follow into a body added. */
export function withTemplateDispatchEdges(graph: CallGraph, views: TemplateForwardViews | undefined): CallGraph {
  return withDispatchEdges(graph, views, entersZone);
}

/** `graph` with every edge into a body added, which the start walk follows. */
export function withBodyDispatchEdges(graph: CallGraph, views: TemplateForwardViews | undefined): CallGraph {
  return withDispatchEdges(graph, views, everyDispatch);
}

function withDispatchEdges(graph: CallGraph, views: TemplateForwardViews | undefined, admits: (dispatch: BodyDispatch) => boolean): CallGraph {
  const added: { readonly edge: CallGraphEdge; readonly rank: readonly number[] }[] = [];
  const from = new Map<string, CallGraphEdge[]>();
  const to = new Map<string, CallGraphEdge[]>();
  const push = (index: Map<string, CallGraphEdge[]>, id: string, edge: CallGraphEdge) => {
    const known = index.get(id);
    if (known) known.push(edge);
    else index.set(id, [edge]);
  };
  for (const [holder] of views?.holders() ?? []) {
    const id = nodeIdFor(holder);
    if (!graph.nodes.has(id)) continue;
    const own: typeof added = [];
    for (const entry of views!.entriesOf(holder)) {
      const target = nodeIdFor(entry.view);
      if (!graph.nodes.has(target)) continue;
      for (const { key, rank } of entry.dispatches.filter(admits)) {
        own.push({ edge: { from: id, toName: entry.entryName, to: target, slot: key, path: key, use: ["call"] }, rank });
      }
    }
    added.push(...own.sort((a, b) => compareRanks(a.rank, b.rank)));
  }
  if (added.length === 0) return graph;
  for (const { edge } of added) {
    push(from, edge.from, edge);
    push(to, edge.to!, edge);
  }
  return {
    ...graph,
    edges: [...graph.edges, ...added.map(({ edge }) => edge)],
    edgesFrom: (id) => [...graph.edgesFrom(id), ...(from.get(id) ?? [])],
    edgesTo: (id) => [...graph.edgesTo(id), ...(to.get(id) ?? [])],
  };
}

const compareRanks = (a: readonly number[], b: readonly number[]): number => {
  const at = a.findIndex((rank, i) => rank !== b[i]);
  return at < 0 ? 0 : a[at]! - (b[at] ?? 0);
};

/** How a message names a body entry's view: its view name joins the consumer's
 *  name, which may be one the author never wrote. */
export function templateViewShownAs(views: TemplateForwardViews | undefined) {
  return (manifest: ResourceManifest): string | undefined => {
    const entry = views?.entryOf(manifest);
    return entry && `\`${entry.body.holderKind}\` body entry \`${entry.entryName}\``;
  };
}

/** The conditioned twin of {@link withTemplateDispatchEdges}: each edge held
 *  where the view is and the body dispatches it. */
export function withConditionedTemplateDispatchEdges(graph: ConditionedCallGraph, union: ConditionedExpansion): ConditionedCallGraph {
  return withConditionedEdges(graph, union, entersZone);
}

/** The conditioned twin of {@link withBodyDispatchEdges}. */
export function withConditionedBodyDispatchEdges(graph: ConditionedCallGraph, union: ConditionedExpansion): ConditionedCallGraph {
  return withConditionedEdges(graph, union, everyDispatch);
}

function withConditionedEdges(
  graph: ConditionedCallGraph,
  union: ConditionedExpansion,
  admits: (dispatch: BodyDispatch) => boolean,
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
  const added: HeldEdgeInput[] = [];
  for (const view of union.views) {
    const dispatches = view.dispatches.filter(admits);
    if (dispatches.length === 0) continue;
    const holder = holderOf(view.upstream);
    const to = nodeIdFor(view.manifest);
    if (!holder || !graph.node(to)) continue;
    for (const { key, rank, holding } of dispatches) {
      const held = meet(union.space, { condition: view.condition, path: view.path }, holding);
      added.push({
        edge: { from: holder.id, toName: view.entryName, to, slot: key, path: key, use: ["call"] },
        from: holder.id,
        owner: holder.id,
        declaration: holder.declaration,
        keys: holder.keys,
        target: { form: "entry", id: to },
        rank: [Number.MAX_SAFE_INTEGER, ...rank],
        identity: `entry:${[key, ...rank].join(".")}:${to}`,
        condition: held.condition,
        holdings: [held],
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
