import type { GraphNode, GraphPort, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology-view";
import { propKey } from "./collapsible";
import { ModuleGraphView } from "./ModuleGraphView";

afterEach(cleanup);

// jsdom has no pointer events; a mouse event with a pointer's two members stands in.
class TestPointerEvent extends MouseEvent {
  isPrimary: boolean;
  pointerId: number;
  constructor(type: string, init: MouseEventInit & { isPrimary?: boolean; pointerId?: number } = {}) {
    super(type, init);
    this.isPrimary = init.isPrimary ?? true;
    this.pointerId = init.pointerId ?? 1;
  }
}
Object.defineProperty(window, "PointerEvent", { value: TestPointerEvent, configurable: true });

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

const step = (name: string, index: number, over: Partial<GraphRow> = {}): GraphRow =>
  ({
    id: `main#step:${name}`,
    kind: "step",
    name,
    path: `steps[${index}]`,
    array: "steps",
    index,
    depth: 0,
    variant: "invoke",
    dispatch: { path: `steps[${index}].invoke`, refs: ["Acme.Callable"], acceptsInline: true },
    ...over,
  }) as GraphRow;

const target = (index: number): GraphRow =>
  ({
    id: `app#target:${index}`,
    kind: "target",
    path: `targets[${index}]`,
    array: "targets",
    index,
    depth: 0,
    dispatch: { path: `targets[${index}]`, refs: ["Telo.Runnable"], acceptsInline: false },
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

const CARD = "main#step:load/invoke";
/** A sequence of two steps, the second invoking a declaration written at the site. */
function sequence(): GraphNode[] {
  return [
    node("main", {
      kind: "Acme.Sequence",
      rowArrays: [{ field: "steps", kind: "step" }],
      rows: [
        step("first", 0),
        step("load", 1, {
          targetNode: CARD,
          dispatch: { path: "steps[1].invoke", refs: ["Acme.Callable"], inline: true, acceptsInline: true },
        }),
      ],
    }),
    node(CARD, { kind: "Acme.Request", name: "", ownership: "inline", owner: "main", ownerSite: "steps[1].invoke" }),
  ];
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

/** The canvas over `graph`, recording what it asks the editor to write. */
function canvas(graph: ModuleGraph) {
  const moves: unknown[][] = [];
  const extractions: unknown[][] = [];
  const states: unknown[] = [];
  function Harness() {
    const [state, setState] = useState<unknown>(undefined);
    const props = {
      moduleGraph: graph,
      isEditableModule: () => true,
      structuredModel,
      viewData,
      selectedResource: null,
      selection: null,
      resource: { kind: "Telo.Application", name: "Acme", fields: { targets: ["job"] } },
      state,
      onStateChange: (next: unknown) => {
        states.push(next);
        setState(next);
      },
      onSelect: () => undefined,
      onSelectResource: () => undefined,
      onUpdateResource: () => undefined,
      onWriteRef: () => undefined,
      onMoveField: (...args: unknown[]) => moves.push(args),
      onRelocateField: (...args: unknown[]) => moves.push(args),
      onExtractInline: (...args: unknown[]) => extractions.push(args),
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
  return { moves, extractions, states };
}

const flowNode = (id: string) => screen.findByTestId(`rf__node-${id}`);

describe("reordering on the canvas", () => {
  it("draws a grip only on an entry with somewhere to go", async () => {
    const root = node("app", {
      kind: "Telo.Application",
      name: "Acme",
      root: true,
      ownership: "root",
      rowArrays: [{ field: "targets", kind: "target" }],
      rows: [target(0)],
    });
    canvas(graphOf(sequence(), root));
    expect((await flowNode("app")).querySelectorAll("[data-grip]").length).toBe(0);
    expect((await flowNode("main")).querySelectorAll("[data-grip]").length).toBe(2);
  });

  it("starts a reorder only from a grip or a card's header, never from a socket that starts a wire", async () => {
    canvas(graphOf([...sequence(), node("holder", { ports: [port("handler")] })]));
    const main = await flowNode("main");
    await flowNode(CARD);
    const sockets = document.querySelectorAll(".react-flow__handle.connectable");
    expect(sockets.length).toBeGreaterThan(0);
    for (const socket of sockets) {
      expect(socket.closest("[aria-roledescription=draggable]")).toBeNull();
    }
    const activators = [...document.querySelectorAll("[aria-roledescription=draggable]")];
    expect(activators.filter((el) => el.hasAttribute("data-grip")).length).toBe(2);
    expect(activators.filter((el) => el.hasAttribute("data-card-header")).length).toBe(1);
    for (const activator of activators) expect(activator.querySelector(".react-flow__handle.connectable")).toBeNull();
    expect(main.querySelector("[data-grip]")?.classList.contains("nopan")).toBe(true);
  });
});

describe("a card's header menu", () => {
  it("names the card through the dialog, and Cancel writes nothing", async () => {
    const { extractions } = canvas(graphOf(sequence()));
    const card = await flowNode(CARD);
    fireEvent.keyDown(within(card).getByLabelText("More for this Acme.Request"), { key: "Enter" });
    fireEvent.click(await screen.findByText("Extract to a resource…"));
    expect(await screen.findByText("Extract Acme.Request to a resource")).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.queryByText("Extract Acme.Request to a resource")).toBeNull());
    expect(extractions).toEqual([]);
  });
});

describe("empty slots", () => {
  it("fold into one line that opens on click, the choice kept in the view state", async () => {
    const { states } = canvas(graphOf([node("holder", { ports: [port("a"), port("b"), port("c")] })]));
    const holder = await flowNode("holder");
    expect(holder.querySelectorAll("[data-slot=empty]").length).toBe(0);
    fireEvent.click(within(holder).getByText("3 empty slots"));
    await waitFor(() => expect(screen.getByTestId("rf__node-holder").querySelectorAll("[data-slot=empty]").length).toBe(3));
    expect(states.at(-1)).toMatchObject({ expanded: [propKey("holder", "@@empty:a")] });
  });
});

/** Starts a drag on `grip`: the press, then a move past the sensor's threshold. */
function lift(grip: Element) {
  fireEvent.pointerDown(grip, { button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(document, { isPrimary: true, pointerId: 1, clientX: 40, clientY: 40 });
}

describe("the drag in flight", () => {
  it("shows a copy of the step lifted, dims where it was and clears both on release", async () => {
    canvas(graphOf(sequence()));
    const main = await flowNode("main");
    const grip = main.querySelector("[data-grip]")!;
    lift(grip);
    await waitFor(() => expect(document.querySelector("[data-drag-copy]")).not.toBeNull());
    expect(main.querySelectorAll("[data-lifted]").length).toBe(1);
    fireEvent.pointerUp(document, { isPrimary: true, pointerId: 1, clientX: 40, clientY: 40 });
    await waitFor(() => expect(document.querySelector("[data-drag-copy]")).toBeNull());
    expect(main.querySelectorAll("[data-lifted]").length).toBe(0);
  });

  it("dims what a card was lifted from and brings it back on cancel, writing nothing", async () => {
    const { moves, extractions } = canvas(graphOf(sequence()));
    const card = await flowNode(CARD);
    lift(card.querySelector("[data-card-header]")!);
    await waitFor(() => expect(document.querySelector("[data-drag-copy]")).not.toBeNull());
    expect(card.hasAttribute("data-lifted-source")).toBe(true);
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(card.hasAttribute("data-lifted-source")).toBe(false));
    expect(document.querySelector("[data-drag-copy]")).toBeNull();
    fireEvent.pointerUp(document, { isPrimary: true, pointerId: 1, clientX: 0, clientY: 0 });
    expect(moves).toEqual([]);
    expect(extractions).toEqual([]);
  });

  it("lifts the card drawn in a step's slot with the step", async () => {
    canvas(graphOf(sequence()));
    const main = await flowNode("main");
    const card = await flowNode(CARD);
    const grip = [...main.querySelectorAll("[data-grip]")].find(
      (g) => g.closest<HTMLElement>("[data-grip-block]")?.dataset.gripBlock === "main#step:load",
    )!;
    // jsdom lays nothing out: the block spans the holder's body and the card sits inside it.
    const at = (left: number, top: number, right: number, bottom: number) => () =>
      ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top }) as DOMRect;
    for (const each of main.querySelectorAll<HTMLElement>("[data-step-block]")) each.getBoundingClientRect = at(0, 0, 200, 100);
    card.getBoundingClientRect = at(20, 30, 180, 90);
    lift(grip);
    await waitFor(() => expect(document.querySelector("[data-drag-copy]")).not.toBeNull());
    expect(card.hasAttribute("data-lifted-source")).toBe(true);
    expect(document.querySelector("[data-drag-copy]")!.textContent).toContain("Acme.Request");
  });

  it("marks as a place to drop a card only what would take it, never its own holder's slots", async () => {
    canvas(graphOf(sequence()));
    const main = await flowNode("main");
    const card = await flowNode(CARD);
    lift(card.querySelector("[data-card-header]")!);
    await waitFor(() => expect(document.querySelector("[data-drag-copy]")).not.toBeNull());
    const first = main.querySelector('[data-slot-site="steps[0].invoke"]');
    expect(first).not.toBeNull();
    expect(first!.hasAttribute("data-drop-valid")).toBe(false);
    expect(document.querySelectorAll("[data-drop-valid]").length).toBe(0);
  });
});
