import { isOrderedRow, type GraphEdge, type GraphNode, type GraphPort, type GraphRow, type ModuleGraph } from "@telorun/analyzer";
import { concretePathBelow } from "@telorun/sdk";
import { parseConcretePath, placeOfPath } from "../../../../lib/concrete-path";
import { rowMoves } from "./canvas-drop";
import {
  branchOf,
  collapsibleProps,
  exportsAreEmpty,
  isCollapsible,
  isList,
  listOf,
  nodeEntries,
  propKey,
  refEntries,
  type CollapsibleProp,
} from "./collapsible";
import type { InsertionLine } from "./canvas-drop";
import { kindAsWritten } from "./drawer-groups";
import { dockOf } from "./ownership";
import { isPickerPort, pickerRows, type PickerRow } from "./picker-port";
import { referenceName } from "./wire";

/**
 * Where things sit inside a box.
 *
 * The renderer stacks a header, then a port row per declared slot, then the
 * ordered rows — so the y of any handle is arithmetic over those constants. It
 * lives here, apart from both the renderer and the layout, because BOTH need
 * it and they must agree: the layout tells the routing engine where an edge
 * leaves a box, and the renderer puts the socket there. A drift between the two
 * is an edge that visibly starts somewhere other than its own row, which is the
 * defect this file exists to make impossible.
 */

export const NODE_WIDTH = 220;
export const HEADER_HEIGHT = 46;
/** A module root's node is its list's title alone, with no line beneath it. */
export const ROOT_HEADER_HEIGHT = 28;

/** The height of a box's own header. */
export const headerHeightOf = (node: GraphNode): number => (node.root ? ROOT_HEADER_HEIGHT : HEADER_HEIGHT);
export const PORT_HEIGHT = 20;
export const ROW_HEIGHT = 20;
/** The rows region's top border + padding. */
export const ROWS_LEAD = 8;
/** The one-line summary a closed box shows instead of its rows. */
export const ROW_SUMMARY_HEIGHT = 18;
export const BOX_TAIL = 6;
/** What an empty list node says to do, set under its header. */
export const EMPTY_LIST_HINT_HEIGHT = 44;
/** The placeholder over an empty list's add button, and the space under it. */
export const EMPTY_LIST_WELL_HEIGHT = 28;
/** Padding inside a box that holds children, and the gap between them. */
export const NEST_PAD = 8;
/** How deep `with:` scope members nest before the layout stops descending.
 *  Three is past anything in the standard library; the cap exists so a cycle in
 *  the ownership stamps cannot hang the editor. Cards have no such limit. */
export const NEST_DEPTH_LIMIT = 3;
/**
 * A MIRROR is one line, because it holds one: a name and a kind.
 *
 * Sized apart from a box because it is not one — given a box's header and tail
 * it stood four times taller than the row it answers to, so eleven of them ran
 * three screens past the eleven rows that called them. What makes a mirror
 * readable is sitting near its call site, and it cannot if it is bigger than
 * the whole body it came from.
 */
export const MIRROR_HEIGHT = 28;
export const MIRROR_WIDTH = 150;

/** Rows past this are not drawn — a body of hundreds is a source file, not a
 *  picture — so the geometry stops counting there too. Raised with the tree: a
 *  step whose dispatch is a declaration written at the site now costs two or
 *  three lines rather than one, and the cap is about how much picture a body is
 *  worth, not about how many rows the model happens to produce. */
export const MAX_DRAWN_ROWS = 40;

/** The ports a box renders as its own rail: not the ones drawn as rows, and not
 *  the type references, which name a shape rather than wiring anything — unless
 *  one holds a declaration written in place, which is drawn in its slot. */
export function railPorts(node: GraphNode): GraphNode["ports"] {
  // A module root is drawn as its list's node alone (`module-root.ts`).
  if (node.root) return [];
  let ports = railPortsByNode.get(node);
  if (!ports) {
    const drawn = (p: GraphPort) => !namesShape(p) || p.slots.some((slot) => slot.inline);
    ports = inWrittenOrder(node.ports.filter((p) => !p.rowOwned && drawn(p)).flatMap(byWrittenPlace).filter(drawn));
    railPortsByNode.set(node, ports);
  }
  return ports;
}

const railPortsByNode = new WeakMap<GraphNode, GraphNode["ports"]>();

/** A slot pattern with its indexes erased: `children[0].content[0].ref` → `children[].content[].ref`. */
const placeOf = placeOfPath;

/**
 * A port split by where its slots are written. A recursive shape folds a slot
 * deeper in onto the port of its first level (`children[].ref` holds the
 * `ref` written at `children[0].content[0].ref`), so each written place is a
 * port of its own, titled and ordered by that place; the append site stays
 * with the port's own pattern.
 */
function byWrittenPlace(port: GraphPort): GraphPort[] {
  const places = new Map<string, GraphPort["slots"]>();
  for (const slot of port.slots) {
    const place = placeOf(slot.path);
    places.set(place, [...(places.get(place) ?? []), slot]);
  }
  if (places.size === 0 || (places.size === 1 && places.has(port.slot))) return [port];
  const out: GraphPort[] = [];
  if (!places.has(port.slot) && port.addPath) out.push({ ...port, slots: [] });
  for (const [place, slots] of places) {
    if (place === port.slot) out.push({ ...port, slots });
    else {
      const split: GraphPort = { ...port, slot: place, slots };
      delete split.addPath;
      out.push(split);
    }
  }
  return out;
}

/** The tokens of a concrete path: names, and array indexes as numbers. */
const tokensOf = (path: string): (string | number)[] =>
  path.split(/[.[\]]+/).filter((token) => token !== "").map((token) => (/^\d+$/.test(token) ? Number(token) : token));

/** Two written places in the order they are written: by index, and the
 *  shallower first where they part at a key. */
export function writtenOrder(a: string, b: string): number {
  const left = tokensOf(a);
  const right = tokensOf(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    if (typeof left[i] === "number" && typeof right[i] === "number") return (left[i] as number) - (right[i] as number);
    return left.length - right.length;
  }
  return left.length - right.length;
}

/** Within each top-level property, the written ports in written order; an
 *  empty port keeps its place. */
function inWrittenOrder(ports: GraphPort[]): GraphPort[] {
  const out = [...ports];
  const byProperty = new Map<string, number[]>();
  ports.forEach((port, index) => {
    if (port.slots.length === 0) return;
    const property = port.slot.split(/[.[{]/)[0]!;
    byProperty.set(property, [...(byProperty.get(property) ?? []), index]);
  });
  for (const positions of byProperty.values()) {
    const sorted = positions
      .map((index) => ports[index]!)
      .sort((a, b) => writtenOrder(a.slots[0]!.path, b.slots[0]!.path));
    positions.forEach((position, i) => (out[position] = sorted[i]!));
  }
  return out;
}

const TYPE_CAPABILITY = "Telo.Type";

/** A `schema` slot that names a type. One that names an instance held as a
 *  schema (a page a link opens) is wiring like any other reference. */
export function namesShape(port: GraphPort): boolean {
  return port.class === "shape" && port.capabilities.every((capability) => capability === TYPE_CAPABILITY);
}

/** An edge the canvas does not draw because it names a type: the edge of a
 *  slot {@link namesShape} answers for. */
export function isShapeEdge(graph: ModuleGraph, edge: GraphEdge): boolean {
  if (edge.class !== "shape") return false;
  const port = edge.row
    ? undefined
    : graph
        .nodeById(edge.from)
        ?.ports.find((p) => p.slots.some((slot) => slot.path === edge.path) || p.addPath === edge.path);
  return port ? namesShape(port) : true;
}

/**
 * The rows a box actually draws: all of them, capped. ONE list, read by the
 * geometry and by the renderer, because a box whose height was computed over a
 * different list than it draws runs past its own border.
 */
export function drawnRows(node: GraphNode): GraphNode["rows"] {
  return node.rows.slice(0, MAX_DRAWN_ROWS);
}

/** Whether a box's branch is open. One predicate, so the geometry and the
 *  renderer walk the box the same way. */
export type IsOpen = (nodeId: string, property: string) => boolean;

/**
 * The lines a box draws, in order, each with its height.
 *
 * ONE walk, shared by the height, the handle offsets and the renderer. Three
 * separate versions of "what does this box contain, in what order" is how a
 * handle ends up drawn somewhere other than where the layout put its port.
 */
export interface BoxLine {
  /** The concrete path this line carries a handle for, when it has one. */
  path?: string;
  height: number;
}

/** A list drawn as blocks carries no header: it is added to from below. */
export function hasListHeader(prop: CollapsibleProp): boolean {
  return !prop.blocks;
}

/** Whether a list ends in the button that adds to it. */
export function hasAppendButton(node: GraphNode, prop: CollapsibleProp): boolean {
  return !!prop.blocks && prop.ordered && !node.external && !!(prop.appendable || prop.addsEntry);
}

export function boxLines(node: GraphNode, isOpen: IsOpen): BoxLine[] {
  const lines: BoxLine[] = [{ height: headerHeightOf(node) }];
  const drawn = drawnRows(node);
  for (const prop of collapsibleProps(node)) {
    // A branch with no collapse control cannot be shut — see `isCollapsible`.
    const open = !isCollapsible(prop) || isOpen(node.id, prop.key);
    // The branch's header line: for a rail port it IS the port row, for an
    // ordered list it is the summary the rows sit under.
    if (prop.ports.length > 0) {
      for (const port of prop.ports) {
        // A picker draws a select per occupancy and one for the next entry, and
        // no socket at all — nothing docks on a slot that never draws an edge.
        if (isPickerPort(port)) {
          lines.push({ height: PORT_HEIGHT * pickerRows(port).length });
          continue;
        }
        const line: BoxLine = { height: PORT_HEIGHT };
        // A collapsed branch keeps its socket — it is the control that reopens
        // it, and a slot with nowhere to drag is the defect we already fixed.
        if (open) {
          for (const slot of port.slots) lines.push({ path: slot.path, height: 0 });
          if (port.addPath) lines.push({ path: port.addPath, height: 0 });
        }
        lines.push(line);
      }
    }
    if (!isList(prop)) continue;
    // Every row of the body, at every depth — a nested row's own array is
    // `steps[1].do`, and the branch it belongs to is `steps`.
    const rows = drawn.filter((r) => branchOf(node, r.array) === prop.key);
    if (hasListHeader(prop)) lines.push({ height: ROW_SUMMARY_HEIGHT });
    if (!open) continue;
    for (const row of rows) lines.push({ path: row.path, height: ROW_HEIGHT });
    // The module root is drawn only as its list's node, which says what an empty list is for.
    if (node.root && prop.ordered && prop.rows.length === 0) lines.push({ height: EMPTY_LIST_HINT_HEIGHT });
    // The trailing "add" line: a step list's button, else a list with an empty entry.
    if (hasAppendButton(node, prop)) lines.push({ height: APPEND_HEIGHT });
    else if (prop.addsEntry) lines.push({ height: ROW_HEIGHT });
  }
  // A Library's node says what an empty set of exports is for.
  if (exportsAreEmpty(node)) lines.push({ height: EMPTY_LIST_HINT_HEIGHT });
  for (const port of railPorts(node)) {
    // A port belonging to no collapsible branch (there are none today, but a
    // kind may declare a ref slot the property walk does not group) still draws.
    if (collapsibleProps(node).some((p) => p.key === branchOf(node, port.slot))) continue;
    lines.push({ path: port.slots[0]?.path, height: PORT_HEIGHT });
  }
  // An imported box with nothing to show is its header alone, no empty body.
  if (lines.length > 1 || !node.external) lines.push({ height: BOX_TAIL });
  return lines;
}

/** Height of what the box itself shows, before anything nested inside it. */
export function contentHeight(node: GraphNode, isOpen: IsOpen): number {
  return boxLines(node, isOpen).reduce((sum, line) => sum + line.height, 0);
}

/**
 * The y of every handle a box renders, relative to the box's own top.
 *
 * Keyed by the CONCRETE PATH the handle stands for — a port slot's write site
 * or a row's path — which is exactly what an edge carries, so a caller joins the
 * two without knowing how either was rendered. A zero-height line is a handle
 * that rides the line after it (a port's socket sits on its own row).
 */
export function handleOffsets(node: GraphNode, isOpen: IsOpen): Map<string, number> {
  const out = new Map<string, number>();
  let y = 0;
  const lines = boxLines(node, isOpen);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.path !== undefined) {
      const carrier = line.height > 0 ? line : (lines[i + 1] ?? line);
      out.set(line.path, y + carrier.height / 2);
    }
    y += line.height;
  }
  return out;
}

// --- slots and cards -------------------------------------------------------
//
// On a graph that says where a declaration may be written (`drawsSlots`), every
// row with a dispatch site and every rail port is drawn as a SLOT: a well from
// its row's indent to the holder's right edge holding nothing, the reference
// (its name and kind) or a CARD — the declaration written there, drawn inside
// the slot with its own slots, to any depth. ELK sees each box as
// one leaf whose height includes its cards, so everything below is decided
// here, once, and read by the layout and the renderer alike. A run of two or
// more empty optional ports folds into one line, "N empty slots".

/** One card's header: its kind, the "inline" note and its chevron. */
export const CARD_HEADER_HEIGHT = 24;
export const CARD_TAIL = 6;
/** An open empty slot. */
export const SLOT_HEIGHT = 26;
/** A reference held in a slot: its name over its kind. */
export const REFERENCE_HEIGHT = 30;
/** A collapsed slot: one line naming what it holds. */
export const SLOT_LINE_HEIGHT = 20;
/** A row's left padding, and how much further each depth of a body indents it. */
export const ROW_PAD = 8;
export const ROW_DEPTH_INDENT = 10;
/** What a slot holds stands this far inside its holder, on both sides — where
 *  the holder's title and labels stand. */
export const SLOT_MARGIN = 8;
/** A card's or a reference's margin inside its slot, on the left. */
export const SLOT_INSET = 6;
/** A card's or a reference's margin above and below it inside its slot. */
export const CARD_GAP = 4;
/** An open slot holding a reference. */
export const REFERENCE_SLOT_HEIGHT = REFERENCE_HEIGHT + 2 * CARD_GAP;
/** Where a slot of depth 0 starts; every slot ends at the holder's right edge. */
export const SLOT_INDENT = SLOT_MARGIN - 6;
/** Where the slot of a row at `depth` starts: under its row, indented as the row is. */
export const slotLeftAt = (depth: number): number => SLOT_INDENT + depth * ROW_DEPTH_INDENT;
/** A step or an entry is one gray block: its row, what it holds and its nested steps. */
export const STEP_MARGIN = 8;
export const STEP_PAD = 4;
export const STEP_GAP = 4;
/** The full-width button under a step list or a boot list, with the space below it. */
export const APPEND_HEIGHT = 26;
/** The drag handle's strip down the left of a block that can be moved. */
export const GRIP_WIDTH = 14;
/** How far a block's content, or a line inside it, stands from its holder's edges. */
export interface Insets {
  left: number;
  right: number;
}
/** A step's block: its distance from the holder's edges, and whether it has a handle. */
export interface StepBlockInsets extends Insets {
  grip: boolean;
}
/** A step's or a list entry's block as drawn. */
export interface StepBlock extends StepBlockInsets {
  id: string;
  /** The step's row, or the list entry's item path. */
  row?: GraphRow;
  item?: string;
  y: number;
  height: number;
}
const contentOf = (block: StepBlockInsets): Insets => ({
  left: block.left + (block.grip ? GRIP_WIDTH : STEP_PAD),
  right: block.right + STEP_PAD,
});
/** "+N more": what a box says in place of the lines past {@link MAX_DRAWN_ROWS}. */
export const MORE_HEIGHT = 20;
/** The thin drop zone of an empty step branch. */
export const BRANCH_HEIGHT = 18;
/** The socket of a card's header, where a closed card's edges dock. */
export const HEADER_SOCKET = "@@header";
/** The socket of a "+N more" line, where the edges of what it holds back dock. */
export const MORE_SOCKET = "@@more";

/** What a slot holds. */
export type SlotState = "empty" | "reference" | "card";

export interface SlotSite {
  /** The slot's collapse key: a card's own, else the holder's and the site's. */
  key: string;
  /** Concrete path of the site on its holder — where a write lands. */
  path: string;
  /** The handle its edge leaves from: the row's path for a row's dispatch, the
   *  slot's own for a port. */
  handle: string;
  acceptsInline: boolean;
  state: SlotState;
  open: boolean;
  /** The slot's left edge inside its holder; it ends at the holder's right edge. */
  left: number;
  /** A slot inside a step's or an entry's block: always open, with no toggle. */
  step?: { right: number };
  /** The reference as written. */
  target?: string;
  targetNode?: string;
  /** The kind of what the reference names, as this module writes it. */
  targetKind?: string;
  card?: CardPlacement;
  row?: GraphRow;
  port?: GraphPort;
}

/** What one line of a box or a card draws. */
type SlotLineBody =
  | { kind: "header" }
  /** A port's label; `list` where its entries are blocks with the add button under them. */
  | { kind: "port"; port: GraphPort; prop: CollapsibleProp; list?: true }
  | {
      kind: "picker";
      port: GraphPort;
      prop: CollapsibleProp;
      picker: PickerRow;
      first: boolean;
      inside?: Insets;
      /** A list's add control; `member` names it where the list has several,
       *  `listed` the names it no longer offers. */
      add?: { member?: string; listed?: string[] };
    }
  /** The top line of a list entry's block. */
  | {
      kind: "entry";
      item: string;
      key: string;
      block: StepBlockInsets;
      open: boolean;
      /** What it holds, as written. */
      held: string;
      /** An entry that only picks a name is its select, on this line. */
      picker?: { port: GraphPort; row: PickerRow };
      /** The places of the drawn entries before and after it in its array. */
      prev?: number;
      next?: number;
    }
  /** Which member of the entry the slot below is, where a list has several. */
  | { kind: "member"; text: string; left: number; right: number }
  /** The full-width button that adds an entry to a reference list. */
  | { kind: "append-port"; port: GraphPort; prop: CollapsibleProp; member?: string }
  | { kind: "list"; prop: CollapsibleProp }
  | {
      kind: "row";
      row: GraphRow;
      prop: CollapsibleProp;
      slotted: boolean;
      block?: StepBlockInsets;
      /** A step holding something to put away, and whether it is shown. */
      fold?: { open: boolean };
    }
  /** The space closing a step's block. */
  | { kind: "step-end"; id: string }
  /** An empty step branch of `row`, written at `path` (or not yet), where a row
   *  may be dropped; drawn from `left` to the holder's right edge. */
  | { kind: "branch"; row: GraphRow; path: string; left: number; right: number }
  /** The header of a step list nested in a step (`steps[0].then`), above its first row. */
  | { kind: "sublist"; array: string; label: string; left: number; right: number }
  | { kind: "slot"; site: SlotSite }
  | { kind: "add"; prop: CollapsibleProp }
  | { kind: "append"; prop: CollapsibleProp }
  /** The dashed placeholder above the add button of a list holding no entry. */
  | { kind: "empty-list"; prop: CollapsibleProp }
  | { kind: "hint"; prop?: CollapsibleProp }
  | { kind: "more"; count: number }
  /** A run of empty optional slots, folded to one line; open, its slots follow. */
  | { kind: "fold"; key: string; count: number; open: boolean }
  | { kind: "tail" };

/** One line of a box or a card, top to bottom. */
export type SlotLine = SlotLineBody & { y: number; height: number };

/** A card, placed inside its holder. */
export interface CardPlacement {
  node: GraphNode;
  /** Where its holder writes it: the slot's path, below the holder's own. */
  path: string;
  /** Relative to the holder — what xyflow's `parentId` expects. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 1 for a card in a box, +1 per card it sits in. */
  depth: number;
  layout: SlotLayout;
}

/** A box or a card, as the one walk lays it out. */
export interface SlotLayout {
  node: GraphNode;
  card: boolean;
  /** A card shut to its header. */
  open: boolean;
  width: number;
  height: number;
  lines: SlotLine[];
  /** From its right edge to the laid-out box's, where every socket is drawn. */
  toEdge: number;
  /** The gray blocks behind its steps, outermost first. */
  blocks: StepBlock[];
  /** The cards directly inside it. */
  cards: CardPlacement[];
  /** Socket handle → its y, relative to this box or card. */
  sockets: Map<string, number>;
  /** What the line cap held back here: handles, and cards by node id. */
  cut: { handles: Set<string>; cards: Set<string> };
}

export interface SlotContext {
  graph: ModuleGraph;
  /** A branch or a row's subtree — the property collapse every box has. */
  isOpen: IsOpen;
  /** Whether one slot or card is open, given what it is when untouched. */
  isSlotOpen: (key: string, byDefault: boolean) => boolean;
  /** Whether a port's slot must be written — such a slot is never folded away. */
  isRequired?: (node: GraphNode, slot: string) => boolean;
  /** The kind's property keys in the order its schema declares them, which is
   *  the order its slots and lists are drawn in. */
  propertyOrder?: (node: GraphNode) => readonly string[] | undefined;
}

/** A box's branches in its schema's property order — so a fallback declared last
 *  reads last — each one under its top-level property; any the schema does not
 *  name keep their place after the rest. */
function inSchemaOrder<T extends { key: string }>(props: T[], order: readonly string[] | undefined): T[] {
  if (!order) return props;
  const rank = (prop: T): number => {
    const at = order.indexOf(String(parseConcretePath(prop.key)[0] ?? ""));
    return at < 0 ? order.length : at;
  };
  return props.map((prop, at) => ({ prop, at })).sort((a, b) => rank(a.prop) - rank(b.prop) || a.at - b.at).map((x) => x.prop);
}

/** The collapse key of a card. */
export const cardKey = (cardId: string): string => propKey(cardId, "@@card");
/** The collapse key of a slot holding a reference or nothing. */
const siteKey = (holderId: string, site: string): string => propKey(holderId, `@@slot:${site}`);
/** The collapse key of a run of empty slots, named by its first port. */
const foldKey = (holderId: string, firstSlot: string): string => propKey(holderId, `@@empty:${firstSlot}`);

/** The card docked at a site, when the owner's mark names one. */
function cardAt(ctx: SlotContext, holder: GraphNode, inline: boolean | undefined, targetNode: string | undefined) {
  if (!inline || !targetNode) return undefined;
  const card = ctx.graph.nodeById(targetNode);
  return card && card.owner === holder.id ? card : undefined;
}

const cardsByGraph = new WeakMap<ModuleGraph, Map<string, GraphNode[]>>();

/** The cards docked on each node, by owner id. */
function cardsByOwner(graph: ModuleGraph): Map<string, GraphNode[]> {
  let byOwner = cardsByGraph.get(graph);
  if (!byOwner) {
    byOwner = new Map();
    for (const node of graph.nodes) {
      if (!node.owner || !dockOf(graph, node)) continue;
      byOwner.set(node.owner, [...(byOwner.get(node.owner) ?? []), node]);
    }
    cardsByGraph.set(graph, byOwner);
  }
  return byOwner;
}

/** The width the widest chain of cards under a node takes from it: one padding
 *  step a side per card, and a step block's chrome for a card inside a step. */
function cardChrome(ctx: SlotContext, node: GraphNode, seen: Set<string>): number {
  if (seen.has(node.id)) return 0;
  seen.add(node.id);
  let widest = 0;
  for (const card of cardsByOwner(ctx.graph).get(node.id) ?? []) {
    const dock = dockOf(ctx.graph, card);
    const inBlock = !!dock?.row || /\[\d+\]/.test(dock?.path ?? "");
    const chrome = 2 * NEST_PAD + (inBlock ? GRIP_WIDTH + STEP_PAD : 0);
    widest = Math.max(widest, chrome + cardChrome(ctx, card, seen));
  }
  return widest;
}

/**
 * A box's width: the standard width at its depth, widened with its deepest
 * card so that card is never more than one padding step under the standard.
 */
export function slotBoxWidth(ctx: SlotContext, node: GraphNode, base: number): number {
  const chrome = cardChrome(ctx, node, new Set());
  return base + (chrome > 0 ? chrome - NEST_PAD : 0);
}

/** A line before it is placed: a card slot carries its card's draft. */
type DraftLine = SlotLineBody & { height: number; counts: boolean; card?: Draft };
interface Draft {
  node: GraphNode;
  card: boolean;
  open: boolean;
  depth: number;
  lines: DraftLine[];
}

/**
 * The drop zones of a body's empty step branches, placed where the branch would
 * be: rows arrive pre-order, so a zone is emitted just before the first row of
 * a later branch of its step, or when its step's subtree ends.
 */
function emptyBranchZones(
  all: readonly GraphRow[],
  emit: (row: GraphRow, path: string) => void,
): { open: (row: GraphRow) => void; before: (row: GraphRow) => void; end: () => void } {
  const byId = new Map(all.map((row) => [row.id, row] as const));
  const frames: { row: GraphRow; next: number }[] = [];
  const flush = (frame: { row: GraphRow; next: number }, until?: string): void => {
    const branches = frame.row.branches ?? [];
    while (frame.next < branches.length && branches[frame.next]!.path !== until) {
      const branch = branches[frame.next++]!;
      if (branch.empty) emit(frame.row, branch.path);
    }
    if (until !== undefined && frame.next < branches.length) frame.next++;
  };
  const ancestor = (frame: GraphRow, row: GraphRow): GraphRow | undefined => {
    for (let at: GraphRow | undefined = row; at?.parent; at = byId.get(at.parent)) {
      if (at.parent === frame.id) return at;
    }
    return undefined;
  };
  return {
    open: (row) => {
      if (row.branches?.some((branch) => branch.empty)) frames.push({ row, next: 0 });
    },
    before: (row) => {
      for (let top = frames.at(-1); top; top = frames.at(-1)) {
        const child = ancestor(top.row, row);
        if (child) {
          flush(top, child.array);
          return;
        }
        flush(top);
        frames.pop();
      }
    },
    end: () => {
      for (let top = frames.pop(); top; top = frames.pop()) flush(top);
    },
  };
}

/**
 * The declarations an entry holds at a slot other than its call (a mount's
 * guard, a verifier of its authentication), by the deepest row whose entry
 * they are written in: each is drawn as a card under that row.
 */
function entryCardsByRow(
  ctx: SlotContext,
  node: GraphNode,
): Map<string, { port: GraphPort; slot: GraphPort["slots"][number]; card: GraphNode }[]> {
  const out = new Map<string, { port: GraphPort; slot: GraphPort["slots"][number]; card: GraphNode }[]>();
  const calls = new Set(node.rows.flatMap((row) => (row.dispatch ? [row.dispatch.path] : [])));
  for (const port of node.ports) {
    if (!port.rowOwned) continue;
    for (const slot of port.slots) {
      const card = cardAt(ctx, node, slot.inline, slot.targetNode);
      if (!card || calls.has(slot.path)) continue;
      let holder: GraphRow | undefined;
      for (const row of node.rows) {
        if (within(slot.path, row.path) && (!holder || row.path.length > holder.path.length)) holder = row;
      }
      if (holder) out.set(holder.id, [...(out.get(holder.id) ?? []), { port, slot, card }]);
    }
  }
  return out;
}

function draft(ctx: SlotContext, node: GraphNode, depth: number, seen: Set<string>): Draft {
  seen.add(node.id);
  const card = depth > 0;
  const open = card ? ctx.isSlotOpen(cardKey(node.id), depth === 1) : true;
  const lines: DraftLine[] = [{ kind: "header", height: card ? CARD_HEADER_HEIGHT : headerHeightOf(node), counts: card }];
  if (!open) return { node, card, open, depth, lines };

  const slotLine = (
    site: Omit<SlotSite, "key" | "state" | "open" | "card" | "left" | "targetKind">,
    cardNode: GraphNode | undefined,
    rowDepth = site.row?.depth ?? 0,
    inside?: Insets,
  ): DraftLine => {
    const left = inside ? inside.left - SLOT_INSET : slotLeftAt(rowDepth);
    const step = inside ? { step: { right: inside.right } } : {};
    if (cardNode && !seen.has(cardNode.id)) {
      const inner = draft(ctx, cardNode, depth + 1, seen);
      return {
        kind: "slot",
        site: { ...site, ...step, key: cardKey(cardNode.id), state: "card", open: inner.open, left },
        height: 0,
        counts: false,
        card: inner,
      };
    }
    const key = siteKey(node.id, site.row ? site.row.id : site.path);
    const state = site.target || site.targetNode ? "reference" : "empty";
    const slotOpen = !!inside || ctx.isSlotOpen(key, true);
    const named = site.targetNode ? ctx.graph.nodeById(site.targetNode) : undefined;
    return {
      kind: "slot",
      site: {
        ...site,
        ...step,
        key,
        state,
        open: slotOpen,
        left,
        ...(named ? { targetKind: kindAsWritten(ctx.graph, named) } : {}),
      },
      height: slotOpen ? (state === "reference" ? REFERENCE_SLOT_HEIGHT : SLOT_HEIGHT) : SLOT_LINE_HEIGHT,
      counts: true,
    };
  };

  // A reference is named as written (`Console.writeLine`): the edge's own name.
  const written = (match: (edge: GraphEdge) => boolean): string | undefined =>
    ctx.graph.edgesFrom(node.id).find(match)?.toName;
  const entryCards = entryCardsByRow(ctx, node);
  /** A rail port's lines: its label or pickers, then its slots. */
  const portLines = (port: GraphPort, prop: CollapsibleProp): DraftLine[] => {
    const out: DraftLine[] = [];
    const inlineSlots = port.slots.filter((slot) => cardAt(ctx, node, slot.inline, slot.targetNode));
    if (isPickerPort(port)) {
      const inlinePaths = new Set(inlineSlots.map((slot) => slot.path));
      const pickers = pickerRows(port).filter((row) => !row.path || !inlinePaths.has(row.path));
      if (pickers.length === 0) out.push({ kind: "port", port, prop, height: PORT_HEIGHT, counts: true });
      pickers.forEach((picker, index) =>
        out.push({ kind: "picker", port, prop, picker, first: index === 0, height: PORT_HEIGHT, counts: true }),
      );
      for (const slot of inlineSlots) {
        out.push(
          slotLine(
            { path: slot.path, handle: slot.path, acceptsInline: !!port.acceptsInline, port },
            cardAt(ctx, node, slot.inline, slot.targetNode),
          ),
        );
      }
      return out;
    }
    out.push({ kind: "port", port, prop, height: PORT_HEIGHT, counts: true });
    // A type slot is drawn only for the declaration written in it.
    const shape = namesShape(port);
    for (const slot of port.slots) {
      if (shape && !slot.inline) continue;
      // An entry of a list exists, so it is never empty: one holding neither
      // a reference nor a declaration holds a value the canvas does not draw.
      if (port.array && !slot.target && !slot.inline) continue;
      out.push(portSlot(port, slot));
    }
    return out;
  };
  /** What a port's slot names, as written, and the node it resolves to. */
  const slotTarget = (slot: GraphPort["slots"][number]) => {
    const edge = slot.target
      ? ctx.graph.edgesFrom(node.id).find((candidate) => !candidate.row && candidate.path === slot.path)
      : undefined;
    const target = slot.target ? (edge?.toName ?? slot.target) : undefined;
    // The slot names what the edge resolves to, so its kind is read from there.
    return { target, resolved: slot.targetNode ?? edge?.to };
  };
  const portSlot = (port: GraphPort, slot: GraphPort["slots"][number], inside?: Insets): DraftLine => {
    const { target, resolved } = slotTarget(slot);
    return slotLine(
      {
        path: slot.path,
        handle: slot.path,
        acceptsInline: !!port.acceptsInline,
        port,
        ...(target ? { target } : {}),
        ...(resolved && !slot.inline ? { targetNode: resolved } : {}),
      },
      cardAt(ctx, node, slot.inline, slot.targetNode),
      0,
      inside,
    );
  };
  /** A reference list: its label, one block per array item, and what adds one. */
  // Spelled as a picker offers them: an imported instance with its alias.
  const heldNames = (port: GraphPort): string[] =>
    port.slots.flatMap((slot) => {
      const held = slot.targetNode ? ctx.graph.nodeById(slot.targetNode) : undefined;
      const name = held ? referenceName(held) : slot.target;
      return name ? [name] : [];
    });
  const listLines = (ports: GraphPort[], prop: CollapsibleProp): DraftLine[] => {
    const out: DraftLine[] = [{ kind: "port", port: ports[0]!, prop, list: true, height: PORT_HEIGHT, counts: true }];
    const entries = refEntries(ports);
    // A list written inside a shut entry is put away with it.
    const shut = nodeEntries(node).filter((each) => !ctx.isOpen(node.id, each.key));
    for (const entry of entries) {
      if (shut.some((each) => each.item !== entry.item && within(entry.item, each.item))) continue;
      const open = ctx.isOpen(node.id, entry.key);
      const siblings = entries.filter((each) => each.array === entry.array);
      const at = siblings.indexOf(entry);
      const block: StepBlockInsets = {
        left: STEP_MARGIN,
        right: STEP_MARGIN,
        grip: !node.external && siblings.length > 1,
      };
      const held = entry.slots.map(({ slot }) => {
        const card = cardAt(ctx, node, slot.inline, slot.targetNode);
        return card ? kindAsWritten(ctx.graph, card) : (slotTarget(slot).target ?? "");
      });
      const only = entry.slots.length === 1 ? entry.slots[0]! : undefined;
      const picked =
        only && isPickerPort(only.port) && !cardAt(ctx, node, only.slot.inline, only.slot.targetNode)
          ? {
              port: only.port,
              row: { path: only.slot.path, role: "item" as const, ...(only.slot.target ? { target: only.slot.target } : {}) },
            }
          : undefined;
      out.push({
        kind: "entry",
        item: entry.item,
        key: entry.key,
        block,
        open,
        held: held.filter(Boolean).join(", "),
        ...(picked ? { picker: picked } : {}),
        ...(at > 0 ? { prev: siblings[at - 1]!.index } : {}),
        ...(at < siblings.length - 1 ? { next: siblings[at + 1]!.index } : {}),
        height: ROW_HEIGHT,
        counts: true,
      });
      const content = contentOf(block);
      for (const { port, slot } of open && !picked ? entry.slots : []) {
        if (ports.length > 1) {
          const text = concretePathBelow(slot.path, entry.item) ?? slot.path;
          out.push({ kind: "member", text, ...content, height: ROW_SUMMARY_HEIGHT, counts: true });
        }
        if (isPickerPort(port) && !cardAt(ctx, node, slot.inline, slot.targetNode)) {
          const picker: PickerRow = { path: slot.path, role: "item", ...(slot.target ? { target: slot.target } : {}) };
          out.push({ kind: "picker", port, prop, picker, first: false, inside: content, height: PORT_HEIGHT, counts: true });
        } else out.push(portSlot(port, slot, content));
      }
      out.push({ kind: "step-end", id: entry.item, height: STEP_GAP, counts: false });
    }
    for (const port of ports) {
      const member = ports.length > 1 ? concretePathBelow(port.slot, `${listOf(port)}[]`) : undefined;
      const named = member ? { member } : {};
      if (isPickerPort(port)) {
        // A picker adds by choosing: its empty select is the next entry.
        const next = pickerRows(port).find((row) => row.role === "add" || !row.path);
        if (next) {
          // A list of references holds each name once; a reference inside an
          // entry's object may repeat from one entry to the next.
          const add = port.slot.endsWith("[]") ? { ...named, listed: heldNames(port) } : named;
          out.push({ kind: "picker", port, prop, picker: next, first: false, add, height: APPEND_HEIGHT, counts: false });
        }
      } else if (port.addPath) {
        out.push({ kind: "append-port", port, prop, ...named, height: APPEND_HEIGHT, counts: false });
      }
    }
    return out;
  };
  // Consecutive empty optional ports, waiting to fold into one line.
  let pending: { port: GraphPort; lines: DraftLine[] }[] = [];
  const flush = (): void => {
    if (pending.length >= 2) {
      const key = foldKey(node.id, pending[0]!.port.slot);
      const foldOpen = ctx.isSlotOpen(key, false);
      lines.push({ kind: "fold", key, count: pending.length, open: foldOpen, height: SLOT_LINE_HEIGHT, counts: true });
      if (foldOpen) for (const unit of pending) lines.push(...unit.lines);
    } else {
      for (const unit of pending) lines.push(...unit.lines);
    }
    pending = [];
  };
  for (const prop of inSchemaOrder(collapsibleProps(node), ctx.propertyOrder?.(node))) {
    // Ports writing into one array are one list.
    const units = new Map<string, GraphPort[]>();
    for (const port of prop.ports) {
      const key = listOf(port) ?? port.slot;
      units.set(key, [...(units.get(key) ?? []), port]);
    }
    for (const ports of units.values()) {
      const port = ports[0]!;
      const list = listOf(port) !== undefined;
      const own = list ? listLines(ports, prop) : ports.flatMap((each) => portLines(each, prop));
      const empty = ports.every((each) =>
        each.slots.every((slot) => !slot.target && !slot.targetNode && !slot.inline),
      );
      const required = ports.some((each) => ctx.isRequired?.(node, each.slot));
      // Beside a step list, an optional list of references shows once it holds one.
      if (empty && list && !required && node.rowArrays.some((array) => array.kind === "step")) continue;
      if (empty && !required) {
        pending.push({ port, lines: own });
      } else {
        flush();
        lines.push(...own);
      }
    }
    if (!isList(prop)) continue;
    flush();
    if (hasListHeader(prop)) lines.push({ kind: "list", prop, height: ROW_SUMMARY_HEIGHT, counts: true });
    if (isCollapsible(prop) && !ctx.isOpen(node.id, prop.key)) continue;
    const open: { row: GraphRow; block: StepBlockInsets }[] = [];
    const closeDeeperThan = (depth: number): void => {
      while (open.length > 0 && open.at(-1)!.row.depth > depth) {
        lines.push({ kind: "step-end", id: open.pop()!.row.id, height: STEP_GAP, counts: false });
      }
    };
    const inside = (): Insets | undefined => (open.length > 0 ? contentOf(open.at(-1)!.block) : undefined);
    const zones = emptyBranchZones(node.rows, (row, path) => {
      closeDeeperThan(row.depth);
      const box = inside() ?? { left: slotLeftAt(row.depth + 1), right: 0 };
      lines.push({ kind: "branch", row, path, ...box, height: BRANCH_HEIGHT, counts: true });
    });
    // Shut steps, and the steps nested in them.
    const putAway = new Set<string>();
    for (const row of node.rows) {
      if (branchOf(node, row.array) !== prop.key) continue;
      if (row.parent && putAway.has(row.parent)) {
        putAway.add(row.id);
        continue;
      }
      const shut = !!prop.blocks && !ctx.isOpen(node.id, row.id);
      if (shut) putAway.add(row.id);
      zones.before(row);
      closeDeeperThan(row.depth - 1);
      if (row.parent && row.index === 0 && isOrderedRow(row)) {
        const owner = node.rows.find((candidate) => candidate.id === row.parent);
        lines.push({
          kind: "sublist",
          array: row.array,
          label: (owner && concretePathBelow(row.array, owner.path)) ?? row.array,
          ...(inside() ?? { left: slotLeftAt(row.depth), right: 0 }),
          height: ROW_SUMMARY_HEIGHT,
          counts: true,
        });
      }
      const slotted = rowHasSlot(row);
      let block: StepBlockInsets | undefined;
      if (prop.blocks) {
        const around = inside() ?? { left: STEP_MARGIN, right: STEP_MARGIN };
        block = { ...around, grip: !node.external && rowMoves(node, row, true) };
        open.push({ row, block });
      }
      const content = block && contentOf(block);
      const sites = new Set(
        row.dispatch ? [row.dispatch.path, ...(row.dispatch.alternatives ?? []).map((alt) => alt.path)] : [],
      );
      const target = row.target
        ? (written((edge) => edge.row === row.id && sites.has(edge.path)) ?? row.target)
        : undefined;
      const foldable =
        !!prop.blocks &&
        (slotted || !!row.branches?.length || entryCards.has(row.id) || node.rows.some((each) => each.parent === row.id));
      // A shut step has no slot, so its line names what it runs.
      lines.push({
        kind: "row",
        row: shut && target ? { ...row, target } : row,
        prop,
        slotted: slotted && !shut,
        ...(block ? { block } : {}),
        ...(foldable ? { fold: { open: !shut } } : {}),
        height: ROW_HEIGHT,
        counts: true,
      });
      if (shut) continue;
      zones.open(row);
      if (slotted && row.dispatch) {
        const cardNode = cardAt(ctx, node, row.dispatch.inline, row.targetNode);
        lines.push(
          slotLine(
            {
              path: row.dispatch.path,
              handle: row.path,
              acceptsInline: !!row.dispatch.acceptsInline,
              row,
              ...(target ? { target } : {}),
              ...(row.targetNode && !cardNode ? { targetNode: row.targetNode } : {}),
            },
            cardNode,
            row.depth,
            content,
          ),
        );
      }
      for (const { port, slot, card: held } of entryCards.get(row.id) ?? []) {
        lines.push(
          slotLine(
            { path: slot.path, handle: slot.path, acceptsInline: !!port.acceptsInline, port },
            held,
            row.depth,
            content,
          ),
        );
      }
    }
    zones.end();
    closeDeeperThan(-1);
    if (node.root && prop.ordered && prop.rows.length === 0) {
      lines.push({ kind: "hint", prop, height: EMPTY_LIST_HINT_HEIGHT, counts: false });
    }
    // The root's own list says what an empty list is for, in its hint.
    if (!node.root && prop.ordered && prop.rows.length === 0 && hasAppendButton(node, prop)) {
      lines.push({ kind: "empty-list", prop, height: EMPTY_LIST_WELL_HEIGHT, counts: false });
    }
    if (hasAppendButton(node, prop)) {
      lines.push({ kind: "append", prop, height: APPEND_HEIGHT, counts: false });
    } else if (prop.addsEntry) lines.push({ kind: "add", prop, height: ROW_HEIGHT, counts: true });
  }
  flush();
  if (exportsAreEmpty(node)) lines.push({ kind: "hint", height: EMPTY_LIST_HINT_HEIGHT, counts: false });
  if (card) lines.push({ kind: "tail", height: CARD_TAIL, counts: false });
  else if (lines.length > 1 || !node.external) lines.push({ kind: "tail", height: BOX_TAIL, counts: false });
  return { node, card, open, depth, lines };
}

/** Lines a draft would draw, the cards inside it included. */
function countOf(d: Draft): number {
  return d.lines.reduce((sum, line) => sum + (line.card ? countOf(line.card) : line.counts ? 1 : 0), 0);
}

/**
 * The line cap, applied top to bottom across a box and every card in it. Where
 * it runs out, each box or card still holding lines back ends with one line
 * saying how many.
 */
function capped(d: Draft, budget: { left: number }): Draft & { cut: SlotLayout["cut"] } {
  const cut = { handles: new Set<string>(), cards: new Set<string>() };
  const lines: DraftLine[] = [];
  let held = 0;
  for (const line of d.lines) {
    const adds = line.kind === "append" || line.kind === "append-port" || (line.kind === "picker" && line.add);
    if (line.kind === "header" || line.kind === "tail" || adds) {
      if (line.counts) budget.left -= 1;
      lines.push(line);
      continue;
    }
    if (line.card) {
      if (held > 0 || budget.left <= 0) {
        held += countOf(line.card);
        cut.cards.add(line.card.node.id);
        continue;
      }
      lines.push({ ...line, card: capped(line.card, budget) });
      continue;
    }
    if (!line.counts) {
      if (held === 0) lines.push(line);
      continue;
    }
    if (held > 0 || budget.left <= 0) {
      held += 1;
      const handle = handleOfLine(line);
      if (handle !== undefined) cut.handles.add(handle);
      continue;
    }
    budget.left -= 1;
    lines.push(line);
  }
  if (held > 0) {
    const tail = lines.at(-1)?.kind === "tail" ? lines.pop() : undefined;
    lines.push({ kind: "more", count: held, height: MORE_HEIGHT, counts: false });
    if (tail) lines.push(tail);
  }
  return { ...d, lines, cut };
}

/** The socket a line carries, if any. */
function handleOfLine(line: SlotLineBody): string | undefined {
  switch (line.kind) {
    case "slot":
      return line.site.state === "card" ? undefined : line.site.handle;
    case "row":
      // A row whose call is a slot leaves from the slot; one with a site its
      // branch cannot hold offers nothing to wire.
      return line.row.dispatch || !rowDrawsSocket(line.row) ? undefined : line.row.path;
    case "port":
      return line.list ? undefined : line.port.addPath;
    case "append-port":
      return line.port.addPath;
    case "more":
      return MORE_SOCKET;
    default:
      return undefined;
  }
}

/**
 * Whether a row's call is a slot: it has a dispatch site, and that site belongs
 * to the branch the row matched — a key of its `variant`, or the row itself (a
 * bare reference). A loop or a `throw` is reported with the grammar's call site
 * too, which it cannot hold.
 */
export function rowHasSlot(row: GraphRow): boolean {
  const dispatch = row.dispatch;
  if (!dispatch) return false;
  if (!row.variant) return true;
  const keys = new Set(row.variant.split("+"));
  return [dispatch.path, ...(dispatch.alternatives ?? []).map((alt) => alt.path)].some(
    (site) =>
      site === row.path ||
      keys.has(String(parseConcretePath(concretePathBelow(site, row.path) ?? "")[0] ?? "")),
  );
}

/** Whether a row with no slot carries a socket of its own: a declaration row
 *  dispatches nothing, and an export row naming nothing has nothing to point at. */
export function rowDrawsSocket(row: GraphRow): boolean {
  return row.kind !== "inline" && !row.dispatch?.inline && !(row.kind === "export" && !row.target);
}

function place(d: Draft & { cut?: SlotLayout["cut"] }, width: number, depth: number, toEdge = 0): SlotLayout {
  const lines: SlotLine[] = [];
  const cards: CardPlacement[] = [];
  const sockets = new Map<string, number>();
  const blocks: StepBlock[] = [];
  const openBlocks = new Map<string, StepBlock>();
  let y = 0;
  for (const draftLine of d.lines) {
    const { counts, card: inner, ...line } = draftLine;
    if (line.kind === "slot" && inner) {
      // The card fills its slot inside the holder's margins.
      const x = line.site.left + SLOT_INSET;
      const right = line.site.step?.right ?? SLOT_MARGIN;
      const cardWidth = width - right - x;
      const layout = place(inner, cardWidth, depth + 1, toEdge + right);
      const gap = line.site.step ? 0 : CARD_GAP;
      const placement: CardPlacement = {
        node: inner.node,
        path: line.site.path,
        x,
        y: y + gap,
        width: cardWidth,
        height: layout.height,
        depth: depth + 1,
        layout,
      };
      cards.push(placement);
      const height = layout.height + gap + CARD_GAP;
      lines.push({ ...line, site: { ...line.site, card: placement }, y, height } as SlotLine);
      y += height;
      continue;
    }
    const placed = { ...line, y } as SlotLine;
    lines.push(placed);
    const opened: StepBlock | undefined =
      placed.kind === "row" && placed.block
        ? { ...placed.block, id: placed.row.id, row: placed.row, y, height: 0 }
        : placed.kind === "entry"
          ? { ...placed.block, id: placed.item, item: placed.item, y, height: 0 }
          : undefined;
    if (opened) {
      blocks.push(opened);
      openBlocks.set(opened.id, opened);
    }
    // A block the line cap cut ends where the cap's own line starts.
    if (placed.kind === "step-end" || placed.kind === "more") {
      for (const [id, block] of openBlocks) {
        if (placed.kind === "step-end" && id !== placed.id) continue;
        block.height = y - block.y;
        openBlocks.delete(id);
      }
    }
    const handle = handleOfLine(placed);
    if (handle !== undefined) sockets.set(handle, y + placed.height / 2);
    y += placed.height;
  }
  for (const block of openBlocks.values()) block.height = y - block.y;
  if (d.card) sockets.set(HEADER_SOCKET, CARD_HEADER_HEIGHT / 2);
  return {
    node: d.node,
    card: d.card,
    open: d.open,
    width,
    height: y,
    lines,
    toEdge,
    blocks,
    cards,
    sockets,
    cut: d.cut ?? { handles: new Set(), cards: new Set() },
  };
}

/**
 * The one walk over a box drawn with slots: its lines, its cards and theirs,
 * and the y of every socket. `base` is the box's standard width at its depth.
 */
export function slotLayout(ctx: SlotContext, node: GraphNode, base: number): SlotLayout {
  const whole = draft(ctx, node, 0, new Set());
  return place(capped(whole, { left: MAX_DRAWN_ROWS }), slotBoxWidth(ctx, node, base), 0);
}

/** Where a box or card sits inside the laid-out box that holds it. */
export interface PlacedLayout {
  layout: SlotLayout;
  /** The laid-out box it belongs to. */
  box: string;
  /** Offset within that box. */
  x: number;
  y: number;
}

/** Every box and card of one laid-out box, by node id. */
export function slotIndex(box: SlotLayout, into = new Map<string, PlacedLayout>()): Map<string, PlacedLayout> {
  const walk = (layout: SlotLayout, x: number, y: number): void => {
    into.set(layout.node.id, { layout, box: box.node.id, x, y });
    for (const card of layout.cards) walk(card.layout, x + card.x, y + card.y);
  };
  walk(box, 0, 0);
  return into;
}

/** A socket an edge leaves from: the node drawing it, its handle, and its y
 *  inside the laid-out box. */
export interface EdgeSocket {
  node: string;
  handle: string;
  box: string;
  y: number;
}

/**
 * Where an edge leaves, on a canvas drawn with slots — or undefined when it
 * docks on its box.
 *
 * A row's edge leaves its row's socket and a port's edge its slot's; a site
 * the line cap held back docks on the "+N more" line holding it, and one inside
 * a closed card on that card's header. A data read leaves no slot.
 */
export function edgeSocket(
  graph: ModuleGraph,
  index: ReadonlyMap<string, PlacedLayout>,
  edge: GraphEdge,
): EdgeSocket | undefined {
  if (edge.class === "data") return undefined;
  const node = graph.nodeById(edge.from);
  if (!node) return undefined;
  let handle: string | undefined;
  if (edge.row) {
    handle = node.rows.find((row) => row.id === edge.row)?.path;
  } else {
    const port = node.ports.find(
      (p) => p.slots.some((slot) => slot.path === edge.path) || p.addPath === edge.path,
    );
    if (port && !port.rowOwned && !namesShape(port) && !isPickerPort(port)) handle = edge.path;
  }
  const at = (id: string, socket: string): EdgeSocket | undefined => {
    const placed = index.get(id)!;
    const y = placed.layout.sockets.get(socket);
    return y === undefined ? undefined : { node: id, handle: socket, box: placed.box, y: placed.y + y };
  };
  const fallback = (id: string, held: boolean): EdgeSocket | undefined => {
    const placed = index.get(id)!;
    if (held) return at(id, MORE_SOCKET);
    return placed.layout.card ? at(id, HEADER_SOCKET) : undefined;
  };

  const placed = index.get(node.id);
  if (placed) {
    if (handle !== undefined && placed.layout.sockets.has(handle)) return at(node.id, handle);
    return fallback(node.id, handle !== undefined && placed.layout.cut.handles.has(handle));
  }
  // Not drawn: a card the cap held back, or one inside a closed card.
  let child = node;
  for (let dock = dockOf(graph, child); dock; dock = dockOf(graph, child)) {
    if (index.has(dock.owner.id)) {
      return fallback(dock.owner.id, index.get(dock.owner.id)!.layout.cut.cards.has(child.id));
    }
    child = dock.owner;
  }
  return undefined;
}

/** Slot layouts for one canvas: computed per box when the layout asks, and
 *  read back by the renderer from the same object, so the two cannot drift. */
export interface SlotCanvas {
  graph: ModuleGraph;
  /** Lays a box out at its standard width `base`, and indexes its cards. */
  layout(node: GraphNode, base: number): SlotLayout;
  /** Every laid-out box and card, by node id. */
  index: ReadonlyMap<string, PlacedLayout>;
  /** Where an edge leaves — see {@link edgeSocket}. */
  socket(edge: GraphEdge): EdgeSocket | undefined;
  /** The box a node is drawn in: itself, or the box holding its card. */
  boxOf(id: string): string;
}

export function slotCanvas(ctx: SlotContext): SlotCanvas {
  const index = new Map<string, PlacedLayout>();
  return {
    graph: ctx.graph,
    layout(node, base) {
      const layout = slotLayout(ctx, node, base);
      slotIndex(layout, index);
      return layout;
    },
    index,
    socket: (edge) => edgeSocket(ctx.graph, index, edge),
    boxOf(id) {
      let node = ctx.graph.nodeById(id);
      for (let dock = node && dockOf(ctx.graph, node); dock; dock = dockOf(ctx.graph, node!)) node = dock.owner;
      return node?.id ?? id;
    },
  };
}

/** `path` is the entry at `item`, or lies inside it. */
export const within = (path: string, item: string): boolean =>
  path === item || path.startsWith(`${item}.`) || path.startsWith(`${item}[`);

/** The y of an insertion line inside the box or card drawn by `layout`. */
export function insertionY(layout: SlotLayout, line: InsertionLine): number | undefined {
  let top: number | undefined;
  let bottom: number | undefined;
  for (const drawn of layout.lines) {
    const path =
      drawn.kind === "row"
        ? drawn.row.path
        : drawn.kind === "slot"
          ? (drawn.site.row?.path ?? drawn.site.path)
          : drawn.kind === "picker"
            ? drawn.picker.path
            : drawn.kind === "entry"
              ? drawn.item
            : drawn.kind === "branch"
              ? drawn.path
              : undefined;
    if (path === undefined) continue;
    const own = path === line.anchor;
    if (own && top === undefined) top = drawn.y;
    if (own || (line.after && within(path, line.anchor))) bottom = drawn.y + drawn.height;
  }
  return line.after ? bottom : top;
}
