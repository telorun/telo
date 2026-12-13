import { type GraphEdge, type GraphNode, type GraphPort, type ModuleGraph } from "@telorun/analyzer";
import { appendConcreteKey, concretePathBelow, parseFieldPath } from "@telorun/sdk";
import { namesShape, railPorts, within, writtenOrder } from "./box-geometry";
import { exportNames, type ExportNames } from "./exports-node";
import { dockOf } from "./ownership";
import { blankEntryOf } from "./new-entries";
import { isPickerPort } from "./picker-port";

/**
 * What can be collapsed, and what collapsing it hides.
 *
 * **The unit is a PROPERTY, not a box.** Collapsing a whole node said only
 * "show less of this", which on a canvas where every box is already visible
 * bought nothing: the boxes stayed, the edges stayed, and the reader had hidden
 * a list of rows they were probably reading. What a reader actually wants to put
 * away is a BRANCH — the mounts of a server, the steps of a sequence, the
 * not-found handler — and with it everything only that branch reaches.
 *
 * **Collapsible means it can carry a reference.** A property that holds no
 * reference hides nothing when collapsed, so offering the control would be
 * offering a gesture with no effect. `Http.Server` therefore has exactly two:
 * `mounts` and `notFoundHandler`.
 *
 * **A step, boot or entry list is never put away whole.** It is always drawn;
 * one entry at a time can be shut, taking everything written inside it.
 */

/** The property a slot path belongs to: `mounts[].mount` → `mounts`,
 *  `notFoundHandler.invoke` → `notFoundHandler`, `["font.body"]` → itself. The
 *  top-level field is the unit a reader recognises — it is what the schema
 *  names and what the YAML indents under. */
export function propertyOf(slot: string): string {
  const first = parseFieldPath(slot)?.[0];
  if (typeof first !== "string") throw new Error(`'${slot}' is not a slot path`);
  return appendConcreteKey("", first);
}

/**
 * The branch a path belongs to on one node: its declared row array when one
 * covers it, else its top-level property.
 *
 * A declared array IS the grouping unit, and the top-level field is only the
 * fallback for a path that belongs to no array. The two agree everywhere they
 * both apply — `mounts`, `routes`, `steps`, `targets` are all top-level — and
 * differ for a library root, whose lists are `exports.kinds` and
 * `exports.resources`. Truncating those at the first dot merged a library's
 * kinds and its instances into one nameless `exports` list, which is two
 * different things to export drawn as one.
 */
export function branchOf(node: GraphNode, path: string): string {
  for (const array of node.rowArrays) {
    if (
      path === array.field ||
      path.startsWith(`${array.field}[`) ||
      path.startsWith(`${array.field}.`)
    ) {
      return array.field;
    }
  }
  return propertyOf(path);
}

/** The ports of a list's entries: where the engine states what can be appended. */
export function appendPorts(node: GraphNode, array: string): GraphNode["ports"] {
  return node.ports.filter(
    (port) => port.slot === `${array}[]` || concretePathBelow(port.slot, `${array}[]`) !== undefined,
  );
}

/** The array a port's entries are items of (`items[].page` → `items`); undefined
 *  for a single slot. */
export function listOf(port: GraphPort): string | undefined {
  const at = port.array ? port.slot.lastIndexOf("[]") : -1;
  return at < 0 ? undefined : port.slot.slice(0, at);
}

/** The array item a concrete path sits in, the innermost one. */
export function entryOf(path: string): { item: string; array: string; index: number } | undefined {
  const match = /^(.*)\[(\d+)\]/.exec(path);
  return match ? { item: match[0], array: match[1]!, index: Number(match[2]) } : undefined;
}

/** One item of a reference list, with every slot drawn in it. */
export interface RefEntry {
  /** Concrete path of the item (`header[0]`), the concrete array holding it and
   *  its place there. */
  item: string;
  array: string;
  index: number;
  /** Its collapse key: named by what it holds, so a reorder keeps it shut. */
  key: string;
  slots: { port: GraphPort; slot: GraphPort["slots"][number] }[];
}

/** The entries the ports of one list draw, in written order. */
export function refEntries(ports: readonly GraphPort[]): RefEntry[] {
  const byItem = new Map<string, RefEntry>();
  for (const port of ports) {
    const picker = isPickerPort(port);
    for (const slot of port.slots) {
      // A type slot is drawn only for a declaration; a filled entry only.
      if (!picker && !slot.inline && (namesShape(port) || !slot.target)) continue;
      const at = entryOf(slot.path);
      if (!at) continue;
      const entry = byItem.get(at.item) ?? { ...at, key: "", slots: [] };
      entry.slots.push({ port, slot });
      byItem.set(at.item, entry);
    }
  }
  const entries = [...byItem.values()].sort((a, b) => writtenOrder(a.item, b.item));
  const seen = new Map<string, number>();
  for (const entry of entries) {
    const held = `${entry.array}:${entry.slots.map(({ slot }) => slot.target ?? slot.targetNode ?? "").join(",")}`;
    const nth = seen.get(held) ?? 0;
    seen.set(held, nth + 1);
    entry.key = `@@entry:${held}#${nth}`;
  }
  return entries;
}

const entriesByNode = new WeakMap<GraphNode, RefEntry[]>();

/** Every reference-list entry a box draws. */
export function nodeEntries(node: GraphNode): RefEntry[] {
  let entries = entriesByNode.get(node);
  if (!entries) {
    const lists = new Map<string, GraphPort[]>();
    for (const port of railPorts(node)) {
      const array = listOf(port);
      if (array !== undefined) lists.set(array, [...(lists.get(array) ?? []), port]);
    }
    entries = [...lists.values()].flatMap(refEntries);
    entriesByNode.set(node, entries);
  }
  return entries;
}

/** One collapsible branch of a box. */
export interface CollapsibleProp {
  /** The top-level property name — its identity on this node. */
  key: string;
  /** Rows this property draws, in order. Empty for a property whose occupancy
   *  is a port rather than a list. */
  rows: GraphNode["rows"];
  /** Rail ports this property draws. Empty for one drawn entirely as rows. */
  ports: GraphNode["ports"];
  /** It can hold more entries — an ordered array rather than a single slot. */
  ordered: boolean;
  /** An ordered array the engine states an empty entry of (`addEntries`), or
   *  one from an engine that predates stating it: it draws a trailing add row. */
  addsEntry?: true;
  /** A step, boot or entry list, or the module root's list: always shown, each
   *  entry a block of its own, with no toggle and no count on the list. */
  blocks?: true;
  /** An entry list the engine states an entry of that needs no reference. */
  blankEntry?: true;
  /** Some site of the list takes a dropped or picked resource as a new entry. */
  appendable?: true;
  /** An export list: a set rather than a sequence, drawn on a Library's node. */
  exportList?: true;
  /** What the entries of an export list name, when they are plain names. */
  names?: ExportNames;
}

/**
 * The branches of a box, in the order they are drawn: its rail ports first,
 * then its ordered arrays.
 *
 * A property appears once even when it is both — an entry list's handler slot
 * is row-owned, so the rows are what is drawn and the port is not repeated.
 */
export function collapsibleProps(node: GraphNode): CollapsibleProp[] {
  const byKey = new Map<string, CollapsibleProp>();
  const ensure = (key: string): CollapsibleProp => {
    const existing = byKey.get(key);
    if (existing) return existing;
    const created: CollapsibleProp = { key, rows: [], ports: [], ordered: false };
    byKey.set(key, created);
    return created;
  };

  for (const port of railPorts(node)) ensure(branchOf(node, port.slot)).ports.push(port);
  // An export list is a SET, so it is not `ordered` — there is nothing to
  // reorder, and its entries are edited where a module's declarations already
  // are rather than spliced on the canvas.
  for (const array of node.rowArrays) {
    const names = exportNames(array);
    // A list of objects is listed only once it holds entries.
    if (array.kind === "export" && !names && !node.rows.some((row) => row.array === array.field)) continue;
    const prop = ensure(array.field);
    if (array.kind !== "export") {
      prop.ordered = true;
      prop.blocks = true;
      if (array.kind === "entry" && blankEntryOf(array)) prop.blankEntry = true;
      if (appendPorts(node, array.field).some((port) => port.addPath !== undefined || port.addAlternatives?.length)) {
        prop.appendable = true;
      }
      if (blankEntryOf(array) !== null) prop.addsEntry = true;
    } else prop.exportList = true;
    if (names) prop.names = names;
  }
  // A nested row belongs to the branch its BODY hangs off, not to its own
  // array: `steps[1].do` is part of `steps`, and grouping by the concrete array
  // gave a `while`'s contents a branch of their own that no control reached.
  for (const row of node.rows) ensure(branchOf(node, row.array)).rows.push(row);
  if (node.root) {
    for (const prop of byKey.values()) if (!prop.exportList && isList(prop)) prop.blocks = true;
  }
  return [...byKey.values()];
}

/**
 * Is this branch drawn as a LIST of rows?
 *
 * An ordered array is, even when empty — its header is where the first entry is
 * added. So is any branch that HAS rows, which `ordered` alone does not cover:
 * a library's export list has rows and no add affordance, and gating the header
 * on `ordered` drew such a branch nothing at all — no label, no rows, and so no
 * handle for its edges to leave from.
 */
export function isList(prop: CollapsibleProp): boolean {
  return prop.ordered || prop.rows.length > 0 || prop.names !== undefined;
}

/** Is this a Library's node with every export list empty? */
export function exportsAreEmpty(node: GraphNode): boolean {
  const lists = collapsibleProps(node).filter((prop) => prop.exportList);
  return node.root === true && lists.length > 0 && lists.every((prop) => prop.rows.length === 0);
}

/**
 * Does this branch earn a collapse control?
 *
 * Collapsing puts away what a branch REACHES. A branch that reaches nothing —
 * an unset slot, an array with no entries — hides nothing when collapsed, so
 * the chevron is a gesture with no effect, and it is spending the one column of
 * a box that a reader's eye starts at. A PICKED branch reaches nothing to hide
 * either: an ambient hold is drawn as the name it holds, never as an edge, so
 * there is no fan-out below it to put away.
 *
 * An uncollapsible branch is always drawn OPEN — {@link boxLines} and the
 * renderer both ask here, and a branch whose control is gone must not be able
 * to stay shut on a state key nothing can now clear. That also keeps an empty
 * ordered array's "add" affordance reachable, which is the only thing in it.
 */
export function isCollapsible(prop: CollapsibleProp): boolean {
  if (prop.blocks) return false;
  if (prop.rows.length > 0) return true;
  if (prop.ports.length > 0 && prop.ports.every(isPickerPort)) return false;
  return prop.ports.some((port) => port.slots.some((slot) => slot.target || slot.inline));
}

/** Key for one collapsed branch. A node id already contains a NUL, so the
 *  separator only has to distinguish the property from it. */
export const propKey = (nodeId: string, property: string): string => `${nodeId}${property}`;

export interface VisibilityInput {
  graph: ModuleGraph;
  /** The edges the view would otherwise draw. */
  drawn: readonly GraphEdge[];
  /** Whether this box's branch is collapsed. */
  isCollapsed: (nodeId: string, property: string) => boolean;
  /** Declarations are drawn as cards in their slots: an edge leaving one comes
   *  from a shut branch when the slot holding the card sits in one. */
  cards?: boolean;
}

export interface Visibility {
  /** Nodes to draw. */
  nodes: ReadonlySet<string>;
  /** Edges to draw — those from an open branch, between two visible nodes. */
  edges: readonly GraphEdge[];
}

/**
 * What is left visible once branches and entries are shut.
 *
 * A node disappears when no open way leads to it from where the canvas is
 * entered, so shutting one puts away everything only it reached, nodes that
 * refer to each other included — an edge count would keep such a loop alive.
 *
 * A node NOTHING references stays — an unwired declaration, a provider held
 * only through a collapsed chip, the module root. Hiding those would make a
 * collapse elsewhere silently remove a resource the reader never linked to it.
 */
export function resolveVisibility({ graph, drawn, isCollapsed, cards }: VisibilityInput): Visibility {
  // Such a list cannot be shut, whatever an earlier view state says; one entry
  // can, and takes everything written inside it.
  const siteOpen = (nodeId: string, slot: string, path: string): boolean => {
    const from = graph.nodeById(nodeId);
    if (from?.rows.some((row) => within(path, row.path) && isCollapsed(nodeId, row.id))) return false;
    if (cards && from && nodeEntries(from).some((e) => within(path, e.item) && isCollapsed(nodeId, e.key))) return false;
    const branch = from ? branchOf(from, slot) : propertyOf(slot);
    if (!isCollapsed(nodeId, branch)) return true;
    return !!from && !!collapsibleProps(from).find((prop) => prop.key === branch)?.blocks;
  };
  const cardOpen = (nodeId: string, seen: Set<string>): boolean => {
    const node = graph.nodeById(nodeId);
    const dock = cards && node && !seen.has(nodeId) ? dockOf(graph, node) : undefined;
    if (!dock) return true;
    seen.add(nodeId);
    const slot = dock.row ? dock.row.array : dock.path;
    return siteOpen(dock.owner.id, slot, dock.path) && cardOpen(dock.owner.id, seen);
  };
  const fromOpenBranch = (edge: GraphEdge): boolean =>
    siteOpen(edge.from, edge.slot, edge.path) && cardOpen(edge.from, new Set());

  // Every way into a node: its drawn edges, and for a declaration its holder.
  const ways = new Map<string, { to: string; open: boolean }[]>();
  const reached = new Set<string>();
  const way = (from: string, to: string, open: boolean): void => {
    ways.set(from, [...(ways.get(from) ?? []), { to, open }]);
    reached.add(to);
  };
  for (const edge of drawn) if (edge.to) way(edge.from, edge.to, fromOpenBranch(edge));
  for (const node of graph.nodes) if (node.owner) way(node.owner, node.id, cardOpen(node.id, new Set()));

  const walk = (seen: Set<string>, start: string, openOnly: boolean): void => {
    const queue = [start];
    seen.add(start);
    for (const id of queue) {
      for (const next of ways.get(id) ?? []) {
        if ((openOnly && !next.open) || seen.has(next.to)) continue;
        seen.add(next.to);
        queue.push(next.to);
      }
    }
  };
  // Where the canvas is entered: the root, whatever nothing leads to, and one
  // node of each loop nothing leads into.
  const seeds = graph.nodes.filter((node) => node.root || !reached.has(node.id)).map((node) => node.id);
  const full = new Set<string>();
  for (const id of seeds) walk(full, id, false);
  for (const node of graph.nodes) {
    if (full.has(node.id)) continue;
    seeds.push(node.id);
    walk(full, node.id, false);
  }
  const shown = new Set<string>();
  for (const id of seeds) walk(shown, id, true);
  const hidden = new Set(graph.nodes.filter((node) => !shown.has(node.id)).map((node) => node.id));

  const nodes = new Set(graph.nodes.filter((n) => !hidden.has(n.id)).map((n) => n.id));
  return {
    nodes,
    edges: drawn.filter(
      (e) => fromOpenBranch(e) && nodes.has(e.from) && (!e.to || nodes.has(e.to)),
    ),
  };
}
