import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import type { ReactFlowInstance } from "@xyflow/react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModuleViewData } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology-view";
import type { ModuleGraphLayout } from "./elk-layout";
import { ModuleGraphView } from "./ModuleGraphView";

// The canvas itself needs a browser's layout: it is stood in for by one that
// hands over its instance, and the solver by one the test answers.
const canvas = vi.hoisted(() => ({
  setViewport: vi.fn(),
  solve: null as null | ((layout: unknown) => void),
}));
vi.mock("@xyflow/react", async (original) => ({
  ...(await original<object>()),
  ReactFlow: ({ children, onInit }: { children: ReactNode; onInit: (i: ReactFlowInstance) => void }) => {
    useEffect(() => {
      onInit({
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: canvas.setViewport,
        fitView: () => undefined,
      } as unknown as ReactFlowInstance);
    }, [onInit]);
    return <div data-testid="flow">{children}</div>;
  },
  Background: () => null,
  Controls: () => null,
  Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./elk-layout", async (original) => ({
  ...(await original<object>()),
  layoutWithElk: () => new Promise((resolve) => (canvas.solve = resolve)),
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  canvas.setViewport.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const graphOf = (nodes: GraphNode[]): ModuleGraph => ({
  nodes,
  edges: [],
  regions: [],
  kinds: [],
  nodeById: (id) => nodes.find((n) => n.id === id),
  edgesFrom: () => [],
  edgesTo: () => [],
});

const viewData = {
  manifest: {
    kind: "Application",
    metadata: { name: "app" },
    resources: [],
    targets: [],
    imports: [{ name: "Console", source: "oci://x" }],
  },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function view(moduleGraph: ModuleGraph, over: Partial<TopologyViewProps> = {}) {
  const props = {
    moduleGraph,
    isEditableModule: () => true,
    structuredModel: null,
    viewData,
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Application", name: "app", fields: {} },
    state: undefined,
    onStateChange: () => undefined,
    onSelect: () => undefined,
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    resolvedResources: [],
    refResolver: null,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
    onCreateResource: () => undefined,
    onRequestAddImport: () => undefined,
    ...over,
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

const solved = (placed: Record<string, unknown>): ModuleGraphLayout =>
  ({
    placed: Object.values(placed),
    byId: new Map(Object.entries(placed)),
    ownedBy: new Map(),
    routes: new Map(),
    width: 0,
    height: 0,
  }) as unknown as ModuleGraphLayout;

const settle = (layout: ModuleGraphLayout) =>
  act(async () => {
    canvas.solve?.(layout);
    await Promise.resolve();
  });

describe("a module canvas with nothing drawn", () => {
  it("says what to do next although an import brings instances that are kept off it", async () => {
    const root = node("app", { root: true, ownership: "root" });
    const imported = node("Console.writer", { external: true, module: "Console" } as Partial<GraphNode>);
    render(view(graphOf([root, imported])));
    await settle(solved({}));
    expect(screen.getByText(/Nothing here yet\. Add a resource/)).toBeTruthy();
  });
});

describe("a resource just created", () => {
  it("is brought into view once the layout has placed it", async () => {
    const graph = graphOf([node("app", { root: true, ownership: "root" }), node("api")]);
    const selected = { selectedResource: { kind: "x.Kind", name: "api" } };
    const { rerender } = render(view(graph, selected));
    await settle(solved({}));
    expect(canvas.setViewport).not.toHaveBeenCalled();

    rerender(view(graphOf([...graph.nodes]), selected));
    await settle(
      solved({ api: { node: graph.nodes[1], depth: 0, absoluteX: 900, absoluteY: 50, width: 100, height: 60, x: 900, y: 50 } }),
    );
    expect(canvas.setViewport).toHaveBeenCalledTimes(1);
    expect(canvas.setViewport).toHaveBeenCalledWith({ x: -624, y: 0, zoom: 1 });
  });
});
