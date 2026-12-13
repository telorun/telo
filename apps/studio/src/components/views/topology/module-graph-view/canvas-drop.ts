import { isOrderedRow, type GraphNode, type GraphRow, type ModuleGraph } from "@telorun/analyzer";
import type { RefResolver } from "../../../resource-schema-form/ref-candidates";
import { within } from "./box-geometry";
import { branchOf, entryOf } from "./collapsible";
import { handleId } from "./graph-nodes";
import { dockOf, hostOf } from "./ownership";
import type { WriteMember } from "../ref-write";
import { siteOfHandle, spellingFor, withMembers, type WireSite } from "./wire";

/**
 * What a drag on the canvas writes, decided from what it picked up and what
 * lies under the pointer — apart from the gesture, so the decision is the same
 * whichever input drove it.
 *
 * A row's grip reorders it within its box: within its array a move, into
 * another branch of the same body a relocation; a reference-list entry's grip
 * reorders it within its array. A card dragged inside the box
 * or card holding it moves the row (or list entry) holding it; dragged outside,
 * it is extracted to a named resource, filling the site it was dropped on.
 */

/** What a drag picked up: a row or a list entry by its grip, or a card by its header. */
export type DragSubject =
  | { type: "row"; holder: string; row: string }
  | { type: "entry"; holder: string; item: string }
  | { type: "card"; card: string };

/** What lies under the pointer, innermost first. `after` is the lower half. */
export type DropSpot =
  | { type: "row"; holder: string; row: string; after: boolean }
  | { type: "entry"; holder: string; item: string; after: boolean }
  | { type: "slot"; holder: string; path: string; handle: string; filled: boolean; after: boolean }
  | { type: "list"; node: string }
  /** An empty step branch, written at `array` (which may not exist yet). */
  | { type: "branch"; holder: string; array: string }
  | { type: "box"; node: string };

/** Where the insertion line is drawn: before or after a row's region, or a slot. */
export interface InsertionLine {
  holder: string;
  anchor: string;
  after: boolean;
}

/** The site a dropped card fills once it has a name. */
export interface DropFill {
  /** The node holding the site: the list node, a box or a card. */
  holder: string;
  concretePath: string;
  /** Written as a bare name, as an export list holds one. */
  plain?: true;
  /** The site appends to the module root's list. */
  appends?: true;
  /** What the site is written with before the name, in order. */
  members?: readonly WriteMember[];
  /** What the naming dialog adds about the site. */
  also: string;
}

export type DropOutcome =
  | { type: "none" }
  /** `item` is the concrete path of the entry moved, on `holder`. */
  | { type: "move"; holder: string; item: string; toIndex: number; line: InsertionLine }
  | { type: "relocate"; holder: string; item: string; toArray: string; toIndex: number; line: InsertionLine }
  | { type: "extract"; card: string; words: string; fill?: DropFill }
  | { type: "refuse"; words: string };

export interface DropContext {
  graph: ModuleGraph;
  resolver: RefResolver | undefined;
  /** A node whose entries may be reordered here. */
  movable: (node: GraphNode) => boolean;
  /** A node whose sites may be written here. */
  writable: (node: GraphNode) => boolean;
  /** A row may change branches within its body. */
  relocatable: boolean;
  /** A card may be extracted to a resource from this canvas. */
  extractable: boolean;
  /** The module root's list node, where a dropped card is appended. */
  list?: { node: string; title: string; site: WireSite | null };
  /** What a site is called in a sentence. */
  slotTitle: (holder: GraphNode, concretePath: string) => string;
}

const NONE: DropOutcome = { type: "none" };

/** Whether `holder` has an empty step branch written at `array`. */
function emptyBranchFor(holder: GraphNode, array: string): boolean {
  return holder.rows.some((other) => other.branches?.some((branch) => branch.empty && branch.path === array));
}

/**
 * Whether a row's grip is drawn: it is an ordered entry with somewhere to go —
 * another entry of its array, another branch of the same body, or an empty one.
 */
export function rowMoves(holder: GraphNode, row: GraphRow, relocatable: boolean): boolean {
  if (!isOrderedRow(row)) return false;
  const domain = branchOf(holder, row.array);
  if (
    relocatable &&
    holder.rows.some((other) =>
      other.branches?.some(
        (branch) => branch.empty && branchOf(holder, branch.path) === domain && !within(branch.path, row.path),
      ),
    )
  ) {
    return true;
  }
  return holder.rows.some(
    (other) =>
      other.id !== row.id &&
      isOrderedRow(other) &&
      (other.array === row.array ||
        (relocatable && branchOf(holder, other.array) === domain && !within(other.array, row.path))),
  );
}

export function decideDrop(ctx: DropContext, subject: DragSubject, spots: readonly DropSpot[]): DropOutcome {
  if (subject.type === "row") {
    const holder = ctx.graph.nodeById(subject.holder);
    const row = holder?.rows.find((r) => r.id === subject.row);
    return holder && row ? rowDrop(ctx, holder, row, spots) : NONE;
  }
  if (subject.type === "entry") {
    const holder = ctx.graph.nodeById(subject.holder);
    const spot = spots.find((s): s is Extract<DropSpot, { type: "entry" }> => s.type === "entry" && s.holder === subject.holder);
    return holder && spot && ctx.movable(holder) ? entryMove(holder, subject.item, spot.item, spot.after) : NONE;
  }
  const card = ctx.graph.nodeById(subject.card);
  return card ? cardDrop(ctx, card, spots) : NONE;
}

function rowDrop(ctx: DropContext, holder: GraphNode, row: GraphRow, spots: readonly DropSpot[]): DropOutcome {
  if (!ctx.movable(holder) || !isOrderedRow(row)) return NONE;
  const zone = spots.find((s): s is Extract<DropSpot, { type: "branch" }> => s.type === "branch" && s.holder === holder.id);
  if (zone) {
    if (!ctx.relocatable || !emptyBranchFor(holder, zone.array)) return NONE;
    if (branchOf(holder, zone.array) !== branchOf(holder, row.array) || within(zone.array, row.path)) return NONE;
    const line = { holder: holder.id, anchor: zone.array, after: false };
    return { type: "relocate", holder: holder.id, item: row.path, toArray: zone.array, toIndex: 0, line };
  }
  const spot = spots.find((s): s is Extract<DropSpot, { type: "row" }> => s.type === "row" && s.holder === holder.id);
  const target = spot ? holder.rows.find((r) => r.id === spot.row) : undefined;
  if (!spot || !target || target.id === row.id || !isOrderedRow(target)) return NONE;
  if (branchOf(holder, target.array) !== branchOf(holder, row.array) || within(target.array, row.path)) return NONE;
  const at = spot.after ? target.index + 1 : target.index;
  const line = { holder: holder.id, anchor: target.path, after: spot.after };
  if (target.array === row.array) {
    const toIndex = at > row.index ? at - 1 : at;
    return toIndex === row.index ? NONE : { type: "move", holder: holder.id, item: row.path, toIndex, line };
  }
  if (!ctx.relocatable) return NONE;
  return { type: "relocate", holder: holder.id, item: row.path, toArray: target.array, toIndex: at, line };
}

/** The node is `ancestor`, or a card inside it at any depth. */
function inside(graph: ModuleGraph, id: string, ancestor: string): boolean {
  let node = graph.nodeById(id);
  const seen = new Set<string>();
  while (node && !seen.has(node.id)) {
    if (node.id === ancestor) return true;
    seen.add(node.id);
    node = dockOf(graph, node)?.owner;
  }
  return false;
}

function cardDrop(ctx: DropContext, card: GraphNode, spots: readonly DropSpot[]): DropOutcome {
  const dock = dockOf(ctx.graph, card);
  if (!dock) return NONE;
  const owner = dock.owner;
  if (spots.some((spot) => spot.type === "box" && inside(ctx.graph, spot.node, owner.id))) {
    return dock.row ? rowDrop(ctx, owner, dock.row, spots) : listItemDrop(ctx, owner, dock.path, spots);
  }
  if (!ctx.extractable) return NONE;

  const list = ctx.list && spots.some((spot) => spot.type === "list" && spot.node === ctx.list!.node) ? ctx.list : undefined;
  if (list) {
    const spelling = list.site && ctx.resolver ? spellingFor(list.site, card, ctx.resolver) : undefined;
    if (!spelling) return { type: "refuse", words: `${list.title} does not take a ${card.kind}` };
    return {
      type: "extract",
      card: card.id,
      words: `Release to name it and add to ${list.title}`,
      fill: {
        holder: list.node,
        concretePath: spelling.concretePath,
        ...withMembers(spelling),
        appends: true,
        ...(list.site?.plain ? { plain: true as const } : {}),
        also: `It is also added to ${list.title}.`,
      },
    };
  }

  const slot = spots.find((s): s is Extract<DropSpot, { type: "slot" }> => s.type === "slot");
  if (!slot) return { type: "extract", card: card.id, words: "Release to name it" };
  const holder = ctx.graph.nodeById(slot.holder);
  const title = holder ? ctx.slotTitle(holder, slot.path) : slot.path;
  const refused: DropOutcome = { type: "refuse", words: `${title} does not take a ${card.kind}` };
  if (!holder || slot.filled || !ctx.writable(holder) || !ctx.resolver) return refused;
  const site = siteOfHandle(holder, handleId(slot.handle));
  const spelling = site ? spellingFor(site, card, ctx.resolver) : undefined;
  if (!spelling) return refused;
  const row = holder.rows.find((r) => r.path === slot.handle);
  return {
    type: "extract",
    card: card.id,
    words: "Release to name it and wire it here",
    fill: {
      holder: holder.id,
      concretePath: spelling.concretePath,
      ...withMembers(spelling),
      also: `It also fills ${hostOf(ctx.graph, holder).host.name} › ${row?.name ?? title}.`,
    },
  };
}

/** Move the entry at `item` before or after the one at `target`, in one array. */
function entryMove(holder: GraphNode, item: string, target: string, after: boolean): DropOutcome {
  const from = entryOf(item);
  const to = entryOf(target);
  if (!from || !to || from.array !== to.array) return NONE;
  const at = after ? to.index + 1 : to.index;
  const toIndex = at > from.index ? at - 1 : at;
  if (toIndex === from.index) return NONE;
  return { type: "move", holder: holder.id, item: from.item, toIndex, line: { holder: holder.id, anchor: to.item, after } };
}

/** A card in a list port moves its entry among the port's; one in a single slot stays. */
function listItemDrop(ctx: DropContext, owner: GraphNode, path: string, spots: readonly DropSpot[]): DropOutcome {
  const port = owner.ports.find((p) => p.slots.some((slot) => slot.path === path));
  if (!port?.array || !ctx.movable(owner)) return NONE;
  for (const spot of spots) {
    if (spot.type === "entry" && spot.holder === owner.id) return entryMove(owner, path, spot.item, spot.after);
    if (spot.type === "slot" && spot.holder === owner.id && port.slots.some((slot) => slot.path === spot.path)) {
      return entryMove(owner, path, spot.path, spot.after);
    }
  }
  return NONE;
}
