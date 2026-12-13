import { concretePathBelow } from "@telorun/sdk";
import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import { dockOf } from "./ownership";

/** A site as the graph states it: whether a declaration may be written there,
 *  on which node, under which field. */
export interface InlineSlot {
  node: GraphNode;
  /** The port's slot, or the array a row sits in — what the site is called. */
  field: string;
  /** Absent on a model from an engine that does not say. */
  acceptsInline?: boolean;
}

/**
 * The slot at `concretePath` on `host`: a port slot, a row's dispatch site or
 * one of its alternatives, or — inside a declaration written at a slot — the
 * card's own, to any depth.
 */
export function inlineSlotAt(graph: ModuleGraph, host: GraphNode, concretePath: string): InlineSlot | undefined {
  for (const port of host.ports) {
    if (port.addPath === concretePath || port.slots.some((slot) => slot.path === concretePath)) {
      return { node: host, field: port.slot, acceptsInline: port.acceptsInline };
    }
  }
  for (const row of host.rows) {
    const dispatch = row.dispatch;
    if (!dispatch) continue;
    if (dispatch.path === concretePath || row.path === concretePath) {
      return { node: host, field: row.array, acceptsInline: dispatch.acceptsInline };
    }
    const alternative = dispatch.alternatives?.find((alt) => alt.path === concretePath);
    if (alternative) return { node: host, field: row.array, acceptsInline: alternative.acceptsInline };
  }
  for (const node of graph.nodes) {
    if (node.owner !== host.id) continue;
    const dock = dockOf(graph, node);
    const below = dock && concretePath !== dock.path ? concretePathBelow(concretePath, dock.path) : undefined;
    if (below !== undefined) return inlineSlotAt(graph, node, below);
  }
  return undefined;
}

/**
 * Why `name` may not be moved into the slot at `concretePath` on `host`, or
 * undefined when the slot takes a declaration — the analyzer's own answer,
 * carried on the slot, so no kind is named here.
 */
export function inlineSlotRefusal(
  /** Null where the model carries no graph. */
  graph: ModuleGraph | null,
  host: { kind: string; name: string },
  concretePath: string,
  name: string,
  /** What the slot is called, read from the schema of the node holding it. */
  titleOf: (node: GraphNode, field: string) => string,
  /** The telo version the module is edited against, when known. */
  version: string | undefined,
): string | undefined {
  const node =
    graph?.root && graph.root.kind === host.kind && graph.root.name === host.name
      ? graph.root
      : graph?.nodes.find((n) => n.kind === host.kind && n.name === host.name && !n.owner);
  const slot = graph && node ? inlineSlotAt(graph, node, concretePath) : undefined;
  if (slot?.acceptsInline === undefined) {
    const engine = version ? `Telo ${version}` : "The telo version this module is edited against";
    return `${engine} does not say which slots take a declaration — edit this module in the source view.`;
  }
  if (!slot.acceptsInline) {
    return `${titleOf(slot.node, slot.field)} names a resource — a declaration cannot be written there, so '${name}' stays a document of its own.`;
  }
  return undefined;
}
