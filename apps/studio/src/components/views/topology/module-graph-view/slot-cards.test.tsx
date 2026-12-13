import type { GraphEdge, GraphNode, GraphPort, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData, Selection } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology-view";
import {
  CARD_HEADER_HEIGHT,
  cardKey,
  NEST_PAD,
  NODE_WIDTH,
  slotCanvas,
  slotLayout,
  type SlotContext,
} from "./box-geometry";
import { layoutWithElk } from "./elk-layout";
import { handleId } from "./graph-nodes";
import { ModuleGraphView } from "./ModuleGraphView";
import { getByTooltip } from "../../../../test-support/tooltip-queries";

afterEach(() => {
  cleanup();
});

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "Acme.Thing", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const port = (slot: string, over: Partial<GraphPort> = {}): GraphPort => ({
  slot,
  refs: ["Acme.Callable"],
  capabilities: [],
  array: false,
  class: "flow",
  slots: [{ path: slot }],
  acceptsInline: true,
  ...over,
});

const step = (owner: string, name: string, index: number, over: Partial<GraphRow> = {}): GraphRow =>
  ({
    id: `${owner}#step:${name}`,
    kind: "step",
    name,
    path: `steps[${index}]`,
    array: "steps",
    index,
    depth: 0,
    variant: "invoke",
    variantLabel: "invoke",
    dispatch: { path: `steps[${index}].invoke`, refs: ["Acme.Callable"], acceptsInline: true },
    ...over,
  }) as GraphRow;

const edge = (from: string, to: string, path: string, over: Partial<GraphEdge> = {}): GraphEdge =>
  ({ id: `${from}->${to}@${path}`, from, to, toName: to, class: "flow", use: ["call"], slot: path, path, ...over }) as GraphEdge;

function graphOf(nodes: GraphNode[], edges: GraphEdge[], root?: GraphNode): ModuleGraph {
  return {
    ...(root ? { root } : {}),
    nodes: root ? [root, ...nodes] : nodes,
    edges,
    regions: [],
    kinds: [],
    nodeById: (id: string) => (root?.id === id ? root : nodes.find((n) => n.id === id)),
    edgesFrom: (id: string) => edges.filter((e) => e.from === id),
    edgesTo: (id: string) => edges.filter((e) => e.to === id),
  } as unknown as ModuleGraph;
}

/** A sequence whose second step invokes a declaration written at the site. */
const CARD = "main#step:second/invoke";
function sequence(): ModuleGraph {
  const main = node("main", {
    kind: "Acme.Sequence",
    rowArrays: [{ field: "steps", kind: "step" }],
    rows: [
      step("main", "first", 0, { target: "job", targetNode: "job" }),
      step("main", "second", 1, {
        targetNode: CARD,
        dispatch: { path: "steps[1].invoke", refs: ["Acme.Callable"], inline: true, acceptsInline: true },
      }),
    ],
  });
  const card = node(CARD, {
    kind: "Acme.Request",
    name: "",
    ownership: "inline",
    owner: "main",
    ownerSite: "steps[1].invoke",
    ports: [port("target", { slots: [{ path: "target", target: "api", targetNode: "api" }] })],
  });
  return graphOf(
    [main, card, node("job", { kind: "Acme.Job" }), node("api", { kind: "Acme.Api" })],
    [
      edge("main", "job", "steps[0].invoke", { row: "main#step:first", slot: "steps[].invoke" }),
      edge(CARD, "api", "target"),
    ],
  );
}

const structuredModel = {
  moduleRootSchema: () => undefined,
  userFacingKindsForRef: () => [],
  inputTypeForKind: () => undefined,
  acceptedKindsForRef: () => undefined,
  resolveKind: (kind: string) => kind,
} as unknown as StructuredModel;

const viewData = {
  manifest: { kind: "Application", metadata: { name: "Acme" }, resources: [], targets: [], imports: [] },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

/** The canvas over `graph`, its view state held as the editor holds it. */
function canvas(graph: ModuleGraph, initial?: Record<string, unknown>) {
  const selected: Selection[] = [];
  const resources: { kind: string; name: string }[] = [];
  function Harness() {
    const [state, setState] = useState<unknown>(initial);
    const props = {
      moduleGraph: graph,
      isEditableModule: () => true,
      structuredModel,
      viewData,
      selectedResource: null,
      selection: null,
      resource: { kind: "Telo.Application", name: "Acme", fields: {} },
      state,
      onStateChange: setState,
      onSelect: (selection: Selection) => selected.push(selection),
      onSelectResource: (kind: string, name: string) => resources.push({ kind, name }),
      onUpdateResource: () => undefined,
      onWriteRef: () => undefined,
      resolvedResources: [],
      refResolver: structuredModel,
      onBackgroundClick: () => undefined,
      viewportFor: () => null,
      onViewportChange: () => undefined,
      drawsModuleRoot: true,
    } as unknown as TopologyViewProps;
    return <ModuleGraphView {...props} />;
  }
  render(
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <Harness />
    </DiagnosticsProvider>,
  );
  return { selected, resources };
}

const untouched = (graph: ModuleGraph): SlotContext => ({
  graph,
  isOpen: () => true,
  isSlotOpen: (_key, byDefault) => byDefault,
});

/** A flow node's drawn position on the canvas. */
function positionOf(id: string): { x: number; y: number } {
  const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(screen.getByTestId(`rf__node-${id}`).style.transform);
  return { x: Number(match![1]), y: Number(match![2]) };
}

const flowNode = (id: string) => screen.findByTestId(`rf__node-${id}`);

describe("a declaration drawn as a card in its slot", () => {
  it("sits inside the second step's slot, where the walk the layout read put it", async () => {
    const graph = sequence();
    canvas(graph);
    const card = await flowNode(CARD);
    const walk = slotLayout(untouched(graph), graph.nodeById("main")!, NODE_WIDTH);
    const slot = walk.lines.find((line) => line.kind === "slot" && line.site.row?.name === "second")!;
    const placed = walk.cards[0]!;
    expect(slot.kind === "slot" && slot.site.state).toBe("card");
    expect(placed.y).toBeGreaterThanOrEqual(slot.y);
    expect(placed.y + placed.height).toBeLessThan(slot.y + slot.height);

    const box = positionOf("main");
    expect(positionOf(CARD)).toEqual({ x: box.x + placed.x, y: box.y + placed.y });
    expect(within(card).getByText("Acme.Request")).toBeTruthy();
    expect(within(card).getByText("inline")).toBeTruthy();
    expect(getByTooltip(card, "Drag out to give it a name of its own")).toBeTruthy();
    expect(card.querySelector(`[data-handleid=${handleId("target")}]`)).toBeTruthy();
  });

  it("leaves its edge from the box's port at the y the walk gave the card's socket", async () => {
    const graph = sequence();
    const slots = slotCanvas(untouched(graph));
    const layout = await layoutWithElk({
      graph,
      isOpen: () => true,
      ownedBy: new Map(),
      drawn: graph.edges,
      sourcePathOf: () => undefined,
      slots,
    });
    const placed = slots.index.get(CARD)!;
    const socket = slots.socket(graph.edges[1]!)!;
    expect(socket).toEqual({
      node: CARD,
      handle: "target",
      box: "main",
      y: placed.y + placed.layout.sockets.get("target")!,
    });
    const route = layout.routes.get(graph.edges[1]!.id)!;
    expect(route[0]!.y).toBe(layout.byId.get("main")!.absoluteY + socket.y);
  });

  it("shows an inline sequence's own steps inside a route's slot", async () => {
    const router = node("routes", {
      kind: "Acme.Router",
      rowArrays: [{ field: "routes", kind: "entry" }],
      rows: [
        {
          id: "routes#entry:get",
          kind: "entry",
          path: "routes[0]",
          array: "routes",
          index: 0,
          depth: 0,
          targetNode: "routes#entry:get/handler",
          dispatch: { path: "routes[0].handler", refs: ["Acme.Callable"], inline: true, acceptsInline: true },
        } as GraphRow,
      ],
    });
    const handler = node("routes#entry:get/handler", {
      kind: "Acme.Sequence",
      name: "",
      ownership: "inline",
      owner: "routes",
      ownerSite: "routes[0].handler",
      rowArrays: [{ field: "steps", kind: "step" }],
      rows: [step("h", "load", 0), step("h", "reply", 1)],
    });
    canvas(graphOf([router, handler], []));
    const card = await flowNode(handler.id);
    expect(within(card).getByText("load")).toBeTruthy();
    expect(within(card).getByText("reply")).toBeTruthy();
    expect(card.querySelectorAll("[data-slot=empty]").length).toBe(2);
  });

  it("nests three deep with no card narrower than one padding step under a box", async () => {
    const chain = (id: string, owner: string, inner?: string): GraphNode =>
      node(id, {
        name: "",
        kind: "Acme.Wrap",
        ownership: "inline",
        owner,
        ownerSite: "inner",
        ports: [port("inner", { slots: [{ path: "inner", ...(inner ? { inline: true, targetNode: inner } : {}) }] })],
      });
    const holder = node("holder", {
      ports: [port("inner", { slots: [{ path: "inner", inline: true, targetNode: "c1" }] })],
    });
    const graph = graphOf([holder, chain("c1", "holder", "c2"), chain("c2", "c1", "c3"), chain("c3", "c2")], []);
    // A second-level card starts shut; open it, so the third is drawn.
    canvas(graph, { expanded: [cardKey("c2")] });
    for (const id of ["c1", "c2", "c3"]) {
      const width = parseFloat((await flowNode(id)).style.width);
      expect(width).toBeGreaterThanOrEqual(NODE_WIDTH - NEST_PAD);
    }
    expect(parseFloat(screen.getByTestId("rf__node-holder").style.width)).toBeGreaterThan(NODE_WIDTH);
  });

  it("shuts to its header and opens again", async () => {
    canvas(sequence());
    const card = await flowNode(CARD);
    const open = parseFloat(card.style.height);
    fireEvent.click(getByTooltip(card, "Show only its header"));
    await waitFor(() => expect(parseFloat(screen.getByTestId(`rf__node-${CARD}`).style.height)).toBe(CARD_HEADER_HEIGHT));
    expect(screen.getByTestId(`rf__node-${CARD}`).querySelector(`[data-handleid=${handleId("target")}]`)).toBeNull();
    fireEvent.click(getByTooltip(screen.getByTestId(`rf__node-${CARD}`), "Show what it holds"));
    await waitFor(() => expect(parseFloat(screen.getByTestId(`rf__node-${CARD}`).style.height)).toBe(open));
  });

  it("selects the declaration at its place in its box from its header", async () => {
    const { selected } = canvas(sequence());
    fireEvent.click(within(await flowNode(CARD)).getByText("Acme.Request"));
    expect(selected.at(-1)).toMatchObject({ resource: { kind: "Acme.Sequence", name: "main" }, pointer: "/steps/1/invoke" });
  });
});

describe("a slot holding a reference or nothing", () => {
  it("names a reference in its slot, its edge leaving the slot's socket", async () => {
    const { resources } = canvas(sequence());
    const main = await flowNode("main");
    const slot = main.querySelector("[data-slot=reference]")!;
    expect(within(slot as HTMLElement).getByText("job")).toBeTruthy();
    expect(slot.querySelector(`[data-handleid=${handleId("steps[0]")}]`)).toBeTruthy();
    // jsdom measures no handle, so xyflow draws no edge: where it leaves is
    // read from the walk the canvas drew the slot by.
    const graph = sequence();
    const slots = slotCanvas(untouched(graph));
    const walk = slots.layout(graph.nodeById("main")!, NODE_WIDTH);
    const line = walk.lines.find((l) => l.kind === "slot" && l.site.handle === "steps[0]")!;
    expect(slots.socket(graph.edges[0]!)).toEqual({
      node: "main",
      handle: "steps[0]",
      box: "main",
      y: line.y + line.height / 2,
    });
    fireEvent.click(within(slot as HTMLElement).getByText("job"));
    expect(resources).toEqual([{ kind: "Acme.Job", name: "job" }]);
  });

  it("draws an unfilled slot as an empty well with a create button and a socket", async () => {
    canvas(graphOf([node("holder", { ports: [port("handler")] })], []));
    const slot = (await flowNode("holder")).querySelector("[data-slot=empty]") as HTMLElement;
    expect(slot.hasAttribute("data-well")).toBe(true);
    expect(within(slot).getByText("empty")).toBeTruthy();
    expect(getByTooltip(slot, "Create a resource and wire it here")).toBeTruthy();
    expect(slot.querySelector(`[data-handleid=${handleId("handler")}]`)).toBeTruthy();
  });

  it("shows an Application's targets as references, an empty one never a dashed well", async () => {
    const target = (index: number, over: Partial<GraphRow>): GraphRow =>
      ({
        id: `app#target:${index}`,
        kind: "target",
        path: `targets[${index}]`,
        array: "targets",
        index,
        depth: 0,
        variant: "invoke",
        variantLabel: "invoke",
        dispatch: {
          path: `targets[${index}]`,
          refs: ["Telo.Runnable"],
          acceptsInline: false,
          alternatives: [{ path: `targets[${index}].invoke`, refs: ["Telo.Executable"], acceptsInline: false }],
        },
        ...over,
      }) as GraphRow;
    const root = node("app", {
      kind: "Telo.Application",
      name: "Acme",
      root: true,
      ownership: "root",
      rowArrays: [{ field: "targets", kind: "target" }],
      ports: [port("targets[]", { array: true, rowOwned: true, slots: [], acceptsInline: false })],
      rows: [target(0, { target: "Console.writeLine", targetNode: "job" }), target(1, {})],
    });
    canvas(
      graphOf([node("job", { kind: "Acme.Job" })], [
        edge("app", "job", "targets[0].invoke", { row: "app#target:0", slot: "targets[]", boot: true, toName: "Console.writeLine" }),
      ], root),
    );
    const targets = await flowNode("app");
    expect(within(targets.querySelector("[data-slot=reference]") as HTMLElement).getByText("Console.writeLine")).toBeTruthy();
    expect(targets.querySelectorAll("[data-slot=empty]").length).toBe(1);
    expect(targets.querySelector("[data-well]")).toBeNull();
    expect(targets.querySelector("[data-slot=card]")).toBeNull();
  });
});

describe("a model from an engine that does not say where a declaration may be written", () => {
  it("is drawn as before, with no slots", async () => {
    const legacy: GraphPort = { ...port("handler") };
    delete legacy.acceptsInline;
    canvas(graphOf([node("holder", { ports: [legacy] })], []));
    const holder = await flowNode("holder");
    expect(holder.querySelector("[data-slot]")).toBeNull();
    expect(within(holder).getByLabelText("unset — drag from the socket, or set it in the panel")).toBeTruthy();
  });
});
