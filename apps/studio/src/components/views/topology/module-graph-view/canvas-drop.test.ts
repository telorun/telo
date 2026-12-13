import type { GraphNode, GraphPort, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import type { RefResolver } from "../../../resource-schema-form/ref-candidates";
import { appendSite } from "./append-site";
import { decideDrop, type DropContext, type DropSpot } from "./canvas-drop";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "Acme.Thing", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const step = (name: string, path: string, index: number, over: Partial<GraphRow> = {}): GraphRow =>
  ({
    id: `main#step:${name}`,
    kind: "step",
    name,
    path,
    array: path.slice(0, path.lastIndexOf("[")),
    index,
    depth: path.split("[").length - 2,
    variant: "invoke",
    dispatch: { path: `${path}.invoke`, refs: ["Acme.Callable"], acceptsInline: true },
    ...over,
  }) as GraphRow;

function graphOf(nodes: GraphNode[], root?: GraphNode): ModuleGraph {
  const all = root ? [root, ...nodes] : nodes;
  return {
    ...(root ? { root } : {}),
    nodes: all,
    edges: [],
    regions: [],
    kinds: [],
    nodeById: (id: string) => all.find((n) => n.id === id),
    edgesFrom: () => [],
    edgesTo: () => [],
  } as unknown as ModuleGraph;
}

/** Acme.Job runs, Acme.Request is called, Acme.Shape is neither. */
const resolver = {
  resolveKind: (kind: string) => kind,
  acceptedKindsForRef: (ref: string) =>
    ref === "Telo.Runnable"
      ? new Set(["Acme.Job"])
      : ref === "Telo.Executable" || ref === "Acme.Callable"
        ? new Set(["Acme.Job", "Acme.Request"])
        : new Set<string>(),
} as unknown as RefResolver;

function context(graph: ModuleGraph, over: Partial<DropContext> = {}): DropContext {
  return {
    graph,
    resolver,
    movable: () => true,
    writable: () => true,
    relocatable: true,
    extractable: true,
    slotTitle: (_holder, path) => path,
    ...over,
  };
}

const rowSpot = (row: string, after = false): DropSpot => ({ type: "row", holder: "main", row: `main#step:${row}`, after });

describe("a row dragged by its grip", () => {
  const sequence = node("main", {
    kind: "Acme.Sequence",
    rowArrays: [{ field: "steps", kind: "step" }],
    rows: [
      step("check", "steps[0]", 0, { variant: "if", dispatch: undefined }),
      step("yes", "steps[0].then[0]", 0, { parent: "main#step:check" }),
      step("load", "steps[1]", 1),
      step("save", "steps[2]", 2),
    ],
  });
  const graph = graphOf([sequence]);

  it("moves within its array when dropped above another entry of it", () => {
    expect(decideDrop(context(graph), { type: "row", holder: "main", row: "main#step:save" }, [rowSpot("load")])).toEqual({
      type: "move",
      holder: "main",
      item: "steps[2]",
      toIndex: 1,
      line: { holder: "main", anchor: "steps[1]", after: false },
    });
  });

  it("relocates into another branch of the same body", () => {
    expect(
      decideDrop(context(graph), { type: "row", holder: "main", row: "main#step:save" }, [rowSpot("yes", true)]),
    ).toEqual({
      type: "relocate",
      holder: "main",
      item: "steps[2]",
      toArray: "steps[0].then",
      toIndex: 1,
      line: { holder: "main", anchor: "steps[0].then[0]", after: true },
    });
  });

  it("relocates into the first place of an empty branch, and refuses one inside itself", () => {
    const branching = node("main", {
      kind: "Acme.Sequence",
      rowArrays: [{ field: "steps", kind: "step" }],
      rows: [
        step("check", "steps[0]", 0, {
          variant: "if+then",
          dispatch: undefined,
          branches: [
            { path: "steps[0].then", empty: false },
            { path: "steps[0].else", empty: true },
          ],
        }),
        step("yes", "steps[0].then[0]", 0, { parent: "main#step:check" }),
      ],
    });
    const g = graphOf([branching]);
    const zone = (array: string): DropSpot => ({ type: "branch", holder: "main", array });
    expect(decideDrop(context(g), { type: "row", holder: "main", row: "main#step:yes" }, [zone("steps[0].else")])).toEqual({
      type: "relocate",
      holder: "main",
      item: "steps[0].then[0]",
      toArray: "steps[0].else",
      toIndex: 0,
      line: { holder: "main", anchor: "steps[0].else", after: false },
    });
    expect(decideDrop(context(g), { type: "row", holder: "main", row: "main#step:check" }, [zone("steps[0].else")])).toEqual({
      type: "none",
    });
  });
});

describe("a card dragged by its header", () => {
  const CARD = "main#step:load/invoke";
  const sequence = node("main", {
    kind: "Acme.Sequence",
    rowArrays: [{ field: "steps", kind: "step" }],
    rows: [
      step("first", "steps[0]", 0, { target: "job", targetNode: "job" }),
      step("load", "steps[1]", 1, {
        targetNode: CARD,
        dispatch: { path: "steps[1].invoke", refs: ["Acme.Callable"], inline: true, acceptsInline: true },
      }),
    ],
  });
  const card = (kind: string) =>
    node(CARD, { kind, name: "", ownership: "inline", owner: "main", ownerSite: "steps[1].invoke" });
  const holder = node("holder", {
    ports: [
      { slot: "handler", refs: ["Acme.Callable"], capabilities: [], array: false, class: "flow", slots: [{ path: "handler" }], acceptsInline: true } as GraphPort,
    ],
  });
  const graph = (kind = "Acme.Request") => graphOf([sequence, card(kind), holder, node("job", { kind: "Acme.Job" })]);

  it("moves the row holding it when dropped inside its holder", () => {
    expect(
      decideDrop(context(graph()), { type: "card", card: CARD }, [rowSpot("first"), { type: "box", node: "main" }]),
    ).toMatchObject({ type: "move", item: "steps[1]", toIndex: 0 });
  });

  it("is named on empty canvas, wired into an empty slot that takes it, and refused by one that does not", () => {
    const subject = { type: "card" as const, card: CARD };
    const slot = (filled: boolean): DropSpot => ({ type: "slot", holder: "holder", path: "handler", handle: "handler", filled, after: false });
    expect(decideDrop(context(graph()), subject, [])).toEqual({ type: "extract", card: CARD, words: "Release to name it" });
    expect(decideDrop(context(graph()), subject, [slot(false), { type: "box", node: "holder" }])).toEqual({
      type: "extract",
      card: CARD,
      words: "Release to name it and wire it here",
      fill: { holder: "holder", concretePath: "handler", also: "It also fills holder › handler." },
    });
    expect(decideDrop(context(graph()), subject, [slot(true)])).toEqual({
      type: "refuse",
      words: "handler does not take a Acme.Request",
    });
    expect(decideDrop(context(graph("Acme.Shape")), subject, [slot(false)])).toEqual({
      type: "refuse",
      words: "handler does not take a Acme.Shape",
    });
  });

  it("is appended to Targets in the spelling its kind takes, and refused there when no spelling takes it", () => {
    const root = node("app", {
      kind: "Telo.Application",
      name: "Acme",
      root: true,
      ownership: "root",
      rowArrays: [{ field: "targets", kind: "target" }],
      ports: [
        {
          slot: "targets[]",
          refs: ["Telo.Runnable"],
          capabilities: [],
          array: true,
          class: "flow",
          slots: [],
          rowOwned: true,
          addPath: "targets[1]",
          addAlternatives: [{ path: "targets[1].invoke", refs: ["Telo.Executable"] }],
        },
      ],
    });
    const site = appendSite(root, "targets", { fields: { targets: ["first"] } });
    const drop = (kind: string) =>
      decideDrop(
        context(graphOf([sequence, card(kind)], root), { list: { node: "app", title: "Targets", site } }),
        { type: "card", card: CARD },
        [{ type: "list", node: "app" }],
      );
    expect(drop("Acme.Job")).toEqual({
      type: "extract",
      card: CARD,
      words: "Release to name it and add to Targets",
      fill: { holder: "app", concretePath: "targets[1]", appends: true, also: "It is also added to Targets." },
    });
    expect(drop("Acme.Request")).toMatchObject({ fill: { concretePath: "targets[1].invoke" } });
    expect(drop("Acme.Shape")).toEqual({ type: "refuse", words: "Targets does not take a Acme.Shape" });
  });

  it("fills a new entry of a tagged list with the members the engine states for it", () => {
    const menu = node("menu", {
      ports: [
        {
          slot: "items[].page",
          refs: ["Acme.Callable"],
          capabilities: [],
          array: true,
          class: "shape",
          slots: [],
          addPath: "items[0].page",
          addMembers: [{ path: "items[0].type", value: "page" }],
          acceptsInline: true,
        },
      ],
    });
    const spot: DropSpot = { type: "slot", holder: "menu", path: "items[0].page", handle: "items[0].page", filled: false, after: false };
    expect(
      decideDrop(context(graphOf([sequence, card("Acme.Request"), menu])), { type: "card", card: CARD }, [spot]),
    ).toMatchObject({
      type: "extract",
      fill: { holder: "menu", concretePath: "items[0].page", members: [{ path: "items[0].type", value: "page" }] },
    });
  });
});
