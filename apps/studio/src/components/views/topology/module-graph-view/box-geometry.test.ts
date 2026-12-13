import type { GraphNode, GraphPort, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import {
  APPEND_HEIGHT,
  contentHeight,
  EMPTY_LIST_HINT_HEIGHT,
  handleOffsets,
  MAX_DRAWN_ROWS,
  MORE_SOCKET,
  slotCanvas,
  HEADER_HEIGHT,
  headerHeightOf,
  PORT_HEIGHT,
  SLOT_LINE_HEIGHT,
  slotLayout,
  type SlotLine,
  ROW_HEIGHT,
  ROW_SUMMARY_HEIGHT,
} from "./box-geometry";

const allOpen = () => true;
const allClosed = () => false;

const port = (slot: string, over: Partial<GraphPort> = {}): GraphPort => ({
  slot,
  refs: [],
  capabilities: [],
  array: false,
  class: "flow",
  slots: [{ path: slot }],
  ...over,
});

const row = (path: string, index: number): GraphRow => ({
  id: path,
  kind: "step",
  path,
  array: "steps",
  index,
  depth: 0,
});

/** A step inside `steps[1].do` — its own array, but part of the `steps` branch. */
const nested = (path: string, index: number, parent: string): GraphRow => ({
  id: path,
  kind: "step",
  path,
  array: "steps[1].do",
  index,
  depth: 1,
  parent,
});

const node = (over: Partial<GraphNode> = {}): GraphNode => ({
  id: "n",
  kind: "k.K",
  name: "n",
  ownership: "named",
  ports: [],
  rows: [],
  rowArrays: [],
  ...over,
});

describe("where a handle sits inside a box", () => {
  it("puts a port row's handle at that row's centre", () => {
    const n = node({ ports: [port("a"), port("b")] });
    const offsets = handleOffsets(n, allOpen);
    expect(offsets.get("a")).toBe(HEADER_HEIGHT + PORT_HEIGHT / 2);
    expect(offsets.get("b")).toBe(HEADER_HEIGHT + PORT_HEIGHT + PORT_HEIGHT / 2);
  });

  it("puts an ordered row's handle below the ports, a step list having no summary line", () => {
    const n = node({
      ports: [port("a")],
      rows: [row("steps[0]", 0), row("steps[1]", 1)],
      rowArrays: [{ field: "steps", kind: "step" }],
    });
    const offsets = handleOffsets(n, allOpen);
    const rowsTop = HEADER_HEIGHT + PORT_HEIGHT;
    expect(offsets.get("steps[0]")).toBe(rowsTop + ROW_HEIGHT / 2);
    expect(offsets.get("steps[1]")).toBe(rowsTop + ROW_HEIGHT + ROW_HEIGHT / 2);
  });

  it("draws a step list's rows whatever the view state says", () => {
    const n = node({
      rows: [row("steps[0]", 0)],
      rowArrays: [{ field: "steps", kind: "step" }],
    });
    expect(handleOffsets(n, allClosed).has("steps[0]")).toBe(true);
  });

  it("collapses one branch and leaves the other alone", () => {
    const n = node({
      ports: [port("notFoundHandler.invoke")],
      rows: [row("mounts[0]", 0)],
      rowArrays: [{ field: "mounts", kind: "entry" }],
    });
    const offsets = handleOffsets(n, (_id, prop) => prop === "notFoundHandler");
    expect(offsets.has("notFoundHandler.invoke")).toBe(true);
    expect(offsets.has("mounts[0]")).toBe(false);
  });

  it("gives an array port's append handle the port's own position", () => {
    const n = node({ ports: [port("mounts[].mount", { slots: [], addPath: "mounts[0].mount" })] });
    expect(handleOffsets(n, allOpen).get("mounts[0].mount")).toBe(HEADER_HEIGHT + PORT_HEIGHT / 2);
  });

  it("keeps every handle inside the box it belongs to", () => {
    const n = node({
      ports: [port("a"), port("b")],
      rows: [row("steps[0]", 0), row("steps[1]", 1)],
      rowArrays: [{ field: "steps", kind: "step" }],
    });
    const height = contentHeight(n, allOpen);
    for (const y of handleOffsets(n, allOpen).values()) {
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(height);
    }
  });

  it("keeps an uncollapsible branch open, so its socket is there whatever the state says", () => {
    const n = node({ ports: [port("notFoundHandler.invoke")] });
    expect(handleOffsets(n, allClosed).has("notFoundHandler.invoke")).toBe(true);
  });
});

describe("the room a picked slot takes", () => {
  const picker = (over: Partial<GraphPort> = {}) =>
    port("connection", { class: "holds", capabilities: ["Telo.Provider"], ...over });

  it("gives a single hold one row and no socket — nothing docks on a select", () => {
    const n = node({ ports: [picker()] });
    expect(contentHeight(n, allOpen)).toBe(contentHeight(node(), allOpen) + PORT_HEIGHT);
    expect(handleOffsets(n, allOpen).has("connection")).toBe(false);
  });

  it("gives an array hold a row per entry plus the next", () => {
    const n = node({
      ports: [
        picker({
          slot: "tables[]",
          array: true,
          slots: [{ path: "tables[0]", target: "users" }, { path: "tables[1]", target: "orders" }],
          addPath: "tables[2]",
        }),
      ],
    });
    expect(contentHeight(n, allOpen)).toBe(contentHeight(node(), allOpen) + PORT_HEIGHT * 3);
  });

  it("keeps its height whether the branch is nominally open or shut", () => {
    const n = node({ ports: [picker()] });
    expect(contentHeight(n, allClosed)).toBe(contentHeight(n, allOpen));
  });
});

describe("the room a nested body takes", () => {
  const loop = node({
    rows: [
      row("steps[0]", 0),
      row("steps[1]", 1),
      nested("steps[1].do[0]", 0, "steps[1]"),
      nested("steps[1].do[1]", 1, "steps[1]"),
    ],
    rowArrays: [{ field: "steps", kind: "step" }],
  });

  it("counts a nested row inside its own branch, not a branch of its own", () => {
    const bare = node({ rowArrays: [{ field: "steps", kind: "step" }] });
    // Summary + four rows + the add line, over the summary + add line alone.
    expect(contentHeight(loop, allOpen)).toBe(contentHeight(bare, allOpen) + ROW_HEIGHT * 4);
  });

  it("draws the whole body whatever the view state says", () => {
    expect(handleOffsets(loop, allClosed).has("steps[1].do[0]")).toBe(true);
    expect(contentHeight(loop, allClosed)).toBe(contentHeight(loop, allOpen));
  });
});

/**
 * A library root draws its exports.
 *
 * The geometry gates a branch's rows on whether it is a LIST, not on whether it
 * is appendable. Gating on `ordered` gave an export list no summary line, no row
 * lines and therefore no handle — so the rows were invisible and the edges that
 * leave them had nothing to dock on, which is two symptoms of one missing line.
 */
describe("a library root's export lists", () => {
  const exportRow = (array: string, index: number): GraphRow => ({
    id: `${array}[${index}]`,
    kind: "export",
    path: `${array}[${index}]`,
    array,
    index,
    depth: 0,
  });

  const library = node({
    root: true,
    rowArrays: [
      { field: "exports.kinds", kind: "export" },
      { field: "exports.resources", kind: "export" },
    ],
    rows: [exportRow("exports.kinds", 0), exportRow("exports.resources", 0)],
  });

  it("gives an exported instance a handle for its edge to leave from", () => {
    const offsets = handleOffsets(library, allOpen);
    expect(offsets.get("exports.resources[0]")).toBeDefined();
    expect(offsets.get("exports.kinds[0]")).toBeDefined();
  });

  it("keeps the two lists on their own lines, in order", () => {
    const offsets = handleOffsets(library, allOpen);
    // kinds summary + its one row, then resources summary + its one row.
    const kindsTop = headerHeightOf(library) + ROW_SUMMARY_HEIGHT;
    expect(offsets.get("exports.kinds[0]")).toBe(kindsTop + ROW_HEIGHT / 2);
    const resourcesTop = kindsTop + ROW_HEIGHT + ROW_SUMMARY_HEIGHT;
    expect(offsets.get("exports.resources[0]")).toBe(resourcesTop + ROW_HEIGHT / 2);
  });

  it("reserves no trailing add line for a list nothing appends to", () => {
    // An export list is a set — `ordered` is false, so the row after the last
    // entry, which is where an appendable array draws its "add", is not there.
    const withAdd = node({
      rowArrays: [{ field: "steps", kind: "step" }],
      rows: [row("steps[0]", 0)],
    });
    expect(contentHeight(library, allOpen)).toBe(
      headerHeightOf(library) + 2 * (ROW_SUMMARY_HEIGHT + ROW_HEIGHT) + (contentHeight(node(), allOpen) - HEADER_HEIGHT),
    );
    expect(contentHeight(withAdd, allOpen)).toBe(
      HEADER_HEIGHT + ROW_HEIGHT + APPEND_HEIGHT + (contentHeight(node(), allOpen) - HEADER_HEIGHT),
    );
  });
});

describe("an empty list on the module root", () => {
  const targets = { rowArrays: [{ field: "targets", kind: "target" as const }] };

  it("reserves the line that says what the list is for, and no other empty list does", () => {
    const empty = contentHeight(node({ ...targets, root: true }), allOpen);
    const plain = contentHeight(node(targets), allOpen);
    // The root's node is titled by its list, so the list has no header line.
    expect(empty - plain).toBe(EMPTY_LIST_HINT_HEIGHT - ROW_SUMMARY_HEIGHT);
  });
});

describe("the line cap on a box drawn with slots", () => {
  it("counts a card's lines, and says how many it holds back where it runs out", () => {
    // A box with one port holding a card of many filled ports, then a port after it.
    const ports = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...port(`p${i}`, { slots: [{ path: `p${i}`, target: "x" }] }),
        acceptsInline: true,
      }));
    const box = node({
      ports: [
        { ...port("inner", { slots: [{ path: "inner", inline: true, targetNode: "card" }] }), acceptsInline: true },
        { ...port("last"), acceptsInline: true },
      ],
    });
    const card = node({ id: "card", name: "", ownership: "inline", owner: "n", ports: ports(30) });
    const nodes = [box, card];
    const graph = {
      nodes,
      edges: [],
      nodeById: (id: string) => nodes.find((n) => n.id === id),
      edgesFrom: () => [],
    } as unknown as ModuleGraph;
    const slots = slotCanvas({ graph, isOpen: allOpen, isSlotOpen: (_key, byDefault) => byDefault });
    const laid = slots.layout(box, 220);
    const inCard = laid.cards[0]!.layout;
    // The box's port line, then the card's header and two lines per port.
    const drawn = 1 + 1 + inCard.lines.filter((l) => l.kind === "port" || l.kind === "slot").length;
    expect(drawn).toBe(MAX_DRAWN_ROWS);
    expect(inCard.lines.find((l) => l.kind === "more")).toMatchObject({ count: 30 * 2 - (MAX_DRAWN_ROWS - 2) });
    expect(laid.lines.find((l) => l.kind === "more")).toMatchObject({ count: 2 });
    // An edge from a port past the cap docks on the line holding it back.
    const edge = { id: "e", from: "card", to: "x", toName: "x", class: "flow", use: ["call"], slot: "p29", path: "p29" };
    expect(slots.socket(edge as never)).toMatchObject({ node: "card", handle: MORE_SOCKET });
  });
});

describe("empty slots on a box drawn with slots", () => {
  const slotted = (slot: string, over: Partial<GraphPort> = {}): GraphPort => ({ ...port(slot, over), acceptsInline: true });
  const box = node({
    ports: [
      slotted("a"),
      slotted("b"),
      slotted("c", { slots: [{ path: "c", target: "x" }] }),
      slotted("d"),
      slotted("required"),
      slotted("f"),
      slotted("g"),
    ],
  });
  const graph = { nodes: [box], edges: [], nodeById: () => undefined, edgesFrom: () => [] } as unknown as ModuleGraph;
  const walk = (opened: string[] = []) =>
    slotLayout(
      {
        graph,
        isOpen: allOpen,
        isSlotOpen: (key, byDefault) => (opened.includes(key) ? true : byDefault),
        isRequired: (_node, slot) => slot === "required",
      },
      box,
      220,
    );
  const drawn = (opened?: string[]) =>
    walk(opened).lines.map((line) =>
      line.kind === "fold" ? `fold ${line.count}` : line.kind === "port" ? line.port.slot : line.kind,
    );

  it("folds a run of empty optional slots into one line, keeping filled, lone and required ones", () => {
    expect(drawn()).toEqual(["header", "fold 2", "c", "slot", "d", "slot", "required", "slot", "fold 2", "tail"]);
    expect(walk().lines.find((line) => line.kind === "fold")?.height).toBe(SLOT_LINE_HEIGHT);
  });

  it("draws a folded run's slots under its line once opened", () => {
    const fold = walk().lines.find((line): line is Extract<SlotLine, { kind: "fold" }> => line.kind === "fold")!;
    expect(drawn([fold.key]).slice(0, 6)).toEqual(["header", "fold 2", "a", "slot", "b", "slot"]);
  });
});

describe("where a box draws the slots written in it", () => {
  const graphOf = (box: GraphNode, cards: GraphNode[] = []) => {
    const nodes = [box, ...cards];
    return {
      nodes,
      edges: [],
      nodeById: (id: string) => nodes.find((n) => n.id === id),
      edgesFrom: () => [],
    } as unknown as ModuleGraph;
  };
  const walk = (box: GraphNode, cards: GraphNode[] = []) =>
    slotLayout({ graph: graphOf(box, cards), isOpen: allOpen, isSlotOpen: () => true }, box, 220).lines.flatMap(
      (line) =>
        line.kind === "port"
          ? [`port ${line.port.slot}`]
          : line.kind === "slot"
            ? [`slot ${line.site.path}`]
            : line.kind === "picker"
              ? [`picker ${line.port.slot} ${line.picker.role}`]
              : [],
    );

  // A recursive shape folds `children[0].content[0].ref` onto the port of
  // `children[].ref`; drawn there, it sat under the page's own children. Ports
  // writing into one array are one list, so `children[].query` has no line of its own.
  it("draws a slot under the place it is written, in the order it is written", () => {
    const card = (id: string) => node({ id, name: "", ownership: "inline", owner: "n" });
    const page = node({
      ports: [
        port("children[].ref", {
          array: true,
          acceptsInline: true,
          slots: [{ path: "children[0].content[0].ref", inline: true, targetNode: "form" }],
          addPath: "children[1].ref",
        }),
        port("children[].query", {
          array: true,
          acceptsInline: true,
          slots: [{ path: "children[0].query", inline: true, targetNode: "query" }],
          addPath: "children[1].query",
        }),
      ],
    });
    expect(walk(page, [card("form"), card("query")])).toEqual([
      "port children[].ref",
      "slot children[0].query",
      "port children[].content[].ref",
      "slot children[0].content[0].ref",
    ]);
  });

  // A page a link opens is held as a schema so pages may open each other; it is
  // still a reference to an instance, and drawn as one. A named shape is not.
  it("draws a schema slot naming an instance, and not one naming a type", () => {
    const navbar = node({
      ports: [
        port("model", { class: "shape", capabilities: ["Telo.Type"], slots: [{ path: "model", target: "Todo" }] }),
        port("items[].page", {
          class: "shape",
          array: true,
          capabilities: ["Telo.Invocable"],
          slots: [
            { path: "items[0].page", target: "home" },
            { path: "items[1].page", target: "status" },
          ],
        }),
      ],
    });
    expect(walk(navbar)).toEqual(["port items[].page", "slot items[0].page", "slot items[1].page"]);
  });
});
