import type { GraphEdge, GraphNode, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology-view";
import { ModuleGraphView } from "./ModuleGraphView";
import { withEdits } from "./optimistic-move";
import { getAllByTooltip } from "../../../../test-support/tooltip-queries";

afterEach(cleanup);

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Job", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const row = (index: number, target: string): GraphRow =>
  ({
    id: `row:${target}`,
    kind: "target",
    path: `targets[${index}]`,
    array: "targets",
    index,
    depth: 0,
    target,
    targetNode: target,
    variant: "ref",
    variantLabel: "start",
  }) as GraphRow;

/** What the engine serves for a boot list of `order`. */
function engineModel(order: string[]): ModuleGraph {
  const rows = order.map((name, index) => row(index, name));
  const root = node("app", {
    kind: "Telo.Application",
    name: "App",
    root: true,
    ownership: "root",
    rows,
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
        addPath: `targets[${rows.length}]`,
      },
    ],
  });
  const nodes = [root, node("migrate"), node("serve")];
  const edges = rows.map(
    (r) =>
      ({
        id: `app->${r.target}`,
        from: "app",
        to: r.targetNode,
        toName: r.target,
        class: "flow",
        use: ["call"],
        slot: "targets[]",
        path: r.path,
        row: r.id,
        boot: true,
      }) as GraphEdge,
  );
  return {
    root,
    nodes,
    edges,
    regions: [],
    kinds: [],
    nodeById: (id: string) => nodes.find((n) => n.id === id),
    edgesFrom: (id: string) => edges.filter((e) => e.from === id),
    edgesTo: (id: string) => edges.filter((e) => e.to === id),
  } as unknown as ModuleGraph;
}

const model = {
  moduleRootSchema: () => ({ properties: { targets: { type: "array", items: { type: "string" } } } }),
  userFacingKindsForRef: () => [],
  inputTypeForKind: () => undefined,
  acceptedKindsForRef: () => new Set(["x.Job"]),
  resolveKind: (kind: string) => kind,
} as unknown as StructuredModel;

const viewData = {
  manifest: { kind: "Application", metadata: { name: "App" }, resources: [], targets: [], imports: [] },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function canvas(graph: ModuleGraph, moves: unknown[][], removals: unknown[][] = [], text = "") {
  const props = {
    moduleGraph: graph,
    isEditableModule: () => true,
    structuredModel: model,
    viewData: { ...viewData, sourceFiles: [{ filePath: "/ws/app/telo.yaml", text, documents: [] }] },
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Application", name: "App", fields: { targets: [] } },
    state: undefined,
    onStateChange: () => undefined,
    onSelect: () => undefined,
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    onMoveField: (...args: unknown[]) => moves.push(args),
    onRemoveField: (...args: unknown[]) => removals.push(args),
    onWriteRef: () => undefined,
    resolvedResources: [],
    refResolver: model,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
    drawsModuleRoot: true,
  } as unknown as TopologyViewProps;
  return (
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <ModuleGraphView {...props} />
    </DiagnosticsProvider>
  );
}

/** The boot list as the Targets node draws it, top to bottom. */
const drawnOrder = (): string[] =>
  within(screen.getByTestId("rf__node-app"))
    .getAllByText(/^(migrate|serve)$/)
    .map((element) => element.textContent ?? "");

describe("an entry moved in its list", () => {
  it("is drawn moved in the frame the move is made, before any promise settles, and as the engine's next model says once it arrives", async () => {
    const moves: unknown[][] = [];
    const view = render(canvas(engineModel(["migrate", "serve"]), moves));
    await screen.findByTestId("rf__node-app");
    expect(drawnOrder()).toEqual(["migrate", "serve"]);

    fireEvent.click(getAllByTooltip(screen.getByTestId("rf__node-app"), "Move down")[0]!);
    expect(moves).toEqual([[{ kind: "Telo.Application", name: "App" }, "/targets/0", 1]]);
    // Drawn before the solver answers: the move re-addresses the rows in the layout already on screen.
    expect(drawnOrder()).toEqual(["serve", "migrate"]);

    // The next model is the engine's answer, whatever it holds.
    view.rerender(canvas(engineModel(["migrate", "serve"]), moves));
    await waitFor(() => expect(drawnOrder()).toEqual(["migrate", "serve"]));
  });
});

describe("an entry taken out of its list", () => {
  it("is drawn gone in the frame it is removed, and as the engine's next model says once it arrives", async () => {
    const removals: unknown[][] = [];
    const view = render(canvas(engineModel(["migrate", "serve"]), [], removals));
    await screen.findByTestId("rf__node-app");
    expect(drawnOrder()).toEqual(["migrate", "serve"]);

    fireEvent.click(getAllByTooltip(screen.getByTestId("rf__node-app"), "Remove")[0]!);
    expect(removals).toEqual([[{ kind: "Telo.Application", name: "App" }, "/targets/0", "migrate"]]);
    expect(drawnOrder()).toEqual(["serve"]);

    view.rerender(canvas(engineModel(["migrate", "serve"]), [], removals));
    await waitFor(() => expect(drawnOrder()).toEqual(["migrate", "serve"]));
  });
});

describe("a removal undone", () => {
  it("draws the entry back as soon as the module's text is back, before the engine's next model", async () => {
    const removals: unknown[][] = [];
    const before = "targets: [migrate, serve]";
    const view = render(canvas(engineModel(["migrate", "serve"]), [], removals, before));
    await screen.findByTestId("rf__node-app");
    fireEvent.click(getAllByTooltip(screen.getByTestId("rf__node-app"), "Remove")[0]!);
    expect(drawnOrder()).toEqual(["serve"]);

    // The write lands and the engine answers for it.
    const removed = engineModel(["serve"]);
    view.rerender(canvas(removed, [], removals, "targets: [serve]"));
    await waitFor(() => expect(drawnOrder()).toEqual(["serve"]));

    // Undo writes the earlier text back; the engine has not answered for it yet.
    view.rerender(canvas(removed, [], removals, before));
    expect(drawnOrder()).toEqual(["migrate", "serve"]);
  });
});

describe("what a removal takes out of the drawn model", () => {
  it("drops the entry's rows, edges and cards, and moves every later entry and the add site one place up", () => {
    const engine = engineModel(["migrate", "serve"]);
    const card = node("app#inline:targets[0]", { ownership: "inline", owner: "app", ownerSite: "targets[0]" });
    const inner = node("inner", { ownership: "inline", owner: card.id, ownerSite: "invoke" });
    const nodes = [...engine.nodes, card, inner];
    const graph = { ...engine, nodes, nodeById: (id: string) => nodes.find((n) => n.id === id) } as ModuleGraph;

    const drawn = withEdits(graph, [{ holder: "app", item: "targets[0]", removed: true }]);
    expect(drawn.root!.rows.map((r) => [r.target, r.path, r.index])).toEqual([["serve", "targets[0]", 0]]);
    expect(drawn.root!.ports[0]!.addPath).toBe("targets[1]");
    expect(drawn.edges.map((e) => [e.id, e.path])).toEqual([["app->serve", "targets[0]"]]);
    expect(drawn.nodes.map((n) => n.id)).toEqual(["app", "migrate", "serve"]);
  });
});
