import { joinConcretePath } from "../../../../lib/concrete-path";
import type { GraphNode, GraphRow, ModuleGraph } from "@telorun/analyzer";

/**
 * Children each box draws inside itself, in declaration order.
 *
 * An OWNED declaration — one written inline at a slot, or inside a `with:`
 * scope — belongs inside its owner's box because the manifest says so: it
 * exists nowhere but that owner's YAML. Nothing else nests: a box drawn inside
 * another is a claim the manifest has to make.
 *
 * `withoutCards` leaves out the declarations a canvas draws as cards in their
 * slots (see {@link dockOf}): those are placed by the box's own geometry, not
 * as laid-out children.
 */
export function ownershipIndex(graph: ModuleGraph, withoutCards = false): Map<string, GraphNode[]> {
  const owned = new Map<string, GraphNode[]>();
  for (const node of graph.nodes) {
    if (node.ownership !== "inline" && node.ownership !== "scoped") continue;
    if (!node.owner) continue;
    if (withoutCards && dockOf(graph, node)) continue;
    owned.set(node.owner, [...(owned.get(node.owner) ?? []), node]);
  }
  return owned;
}

/** Where a declaration written at a slot is docked on its owner: the row whose
 *  dispatch holds it, or the port slot that does. */
export interface Dock {
  owner: GraphNode;
  /** Concrete path of the site on the owner. */
  path: string;
  row?: GraphRow;
}

/**
 * The slot holding this declaration, read off the owner's own docking marks
 * (`dispatch.inline` / a slot's `inline`, naming it as `targetNode`).
 *
 * A declaration the loader extracted into a document of its own is named by a
 * reference instead, so it has no dock and stays a box.
 */
export function dockOf(graph: ModuleGraph, node: GraphNode): Dock | undefined {
  if (node.ownership !== "inline" || !node.owner) return undefined;
  const owner = graph.nodeById(node.owner);
  if (!owner) return undefined;
  const row = owner.rows.find((r) => r.dispatch?.inline && r.targetNode === node.id);
  if (row) return { owner, path: row.dispatch!.path, row };
  for (const port of owner.ports) {
    const slot = port.slots.find((s) => s.inline && s.targetNode === node.id);
    if (slot) return { owner, path: slot.path };
  }
  return undefined;
}

/**
 * The named box a card belongs to, and the path from it to the card — where a
 * write made on the card lands, since a card has no document of its own.
 * A node that is no card is its own host.
 */
export function hostOf(graph: ModuleGraph, node: GraphNode): { host: GraphNode; prefix: string } {
  let current = node;
  let prefix = "";
  const seen = new Set<string>();
  for (let dock = dockOf(graph, current); dock && !seen.has(current.id); dock = dockOf(graph, current)) {
    seen.add(current.id);
    prefix = joinConcretePath(dock.path, prefix);
    current = dock.owner;
  }
  return { host: current, prefix };
}

/** A path on a card, as a path on its host. */
export const hostPath = (prefix: string, path: string): string => joinConcretePath(prefix, path);

/**
 * Does this graph say where a declaration may be written?
 *
 * An engine that does carries `acceptsInline` on every port and dispatch and
 * emits no `inline` row; the canvas then draws every slot, and each
 * declaration as a card in it. A model from an older engine is drawn as it
 * always was.
 */
export function drawsSlots(graph: ModuleGraph): boolean {
  let answered = false;
  for (const node of graph.nodes) {
    for (const port of node.ports) {
      if (port.acceptsInline === undefined) return false;
      answered = true;
    }
    for (const row of node.rows) {
      if (row.kind === "inline") return false;
      if (!row.dispatch) continue;
      if (row.dispatch.acceptsInline === undefined) return false;
      answered = true;
    }
  }
  return answered;
}
