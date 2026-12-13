import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MODULE_OVERVIEW_TOPOLOGY } from "../../../application-adapter";
import type { CanvasViewport, ModuleViewData, ParsedManifest } from "../../../model";
import { DiagnosticsProvider } from "../../diagnostics/DiagnosticsContext";
import type { ViewProps } from "../types";
import { moduleViewports } from "./canvas-viewports";
import { TopologyView } from "./TopologyView";

afterEach(cleanup);

const root = { id: "root", kind: "Telo.Application", name: "app", ownership: "root", root: true, ports: [], rows: [], rowArrays: [] } as unknown as GraphNode;
const graph: ModuleGraph = {
  nodes: [root],
  edges: [],
  regions: [],
  kinds: [],
  nodeById: (id) => (id === root.id ? root : undefined),
  edgesFrom: () => [],
  edgesTo: () => [],
};

function moduleAt(filePath: string): ModuleViewData {
  const manifest = {
    filePath,
    kind: "Application",
    metadata: { name: "App" },
    imports: [],
    targets: [],
    documentFields: {},
    resources: [{ kind: "Telo.Application", name: "App", fields: {} }],
  } as unknown as ParsedManifest;
  const kind = { fullKind: "Telo.Application", topology: MODULE_OVERVIEW_TOPOLOGY, schema: { type: "object", properties: {} } };
  return {
    manifest,
    kinds: new Map([["Telo.Application", kind]]),
    importedConfig: new Map(),
    sourceFiles: [],
  } as unknown as ModuleViewData;
}

function canvasFor(viewData: ModuleViewData, saved: Record<string, CanvasViewport>) {
  const props = {
    readOnly: false,
    viewData,
    viewModelStatus: { state: "ready", model: {} },
    structuredModel: null,
    moduleGraph: graph,
    templateGraphFor: () => null,
    isEditableModule: () => true,
    selectedResource: null,
    selection: null,
    onSelect: () => undefined,
    onSelectResource: () => undefined,
    onClearSelection: () => undefined,
    topology: {
      focusPath: [],
      onFocusPath: () => undefined,
      focusRequest: null,
      viewIdByChoiceKey: {},
      onPickView: () => undefined,
      viewState: {},
      onViewState: () => undefined,
      ...moduleViewports(saved, viewData.manifest.filePath, (key, viewport) => (saved[key] = viewport)),
    },
  } as unknown as ViewProps;
  return (
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <TopologyView {...props} />
    </DiagnosticsProvider>
  );
}

const shownViewport = () =>
  (document.querySelector(".react-flow__viewport") as HTMLElement | null)?.style.transform;

it("opens each module's canvas at that module's own viewport across tab switches", async () => {
  const hello = moduleAt("/ws/hello/telo.yaml");
  const todos = moduleAt("/ws/todos/telo.yaml");
  const saved: Record<string, CanvasViewport> = {
    "/ws/hello/telo.yaml#graph#graph": { x: 204, y: 307, zoom: 1 },
    "/ws/todos/telo.yaml#graph#graph": { x: -40, y: 12, zoom: 0.75 },
  };
  const { rerender } = render(canvasFor(hello, saved));
  await waitFor(() => expect(shownViewport()).toBe("translate(204px,307px) scale(1)"));

  rerender(canvasFor(todos, saved));
  await waitFor(() => expect(shownViewport()).toBe("translate(-40px,12px) scale(0.75)"));

  rerender(canvasFor(hello, saved));
  await waitFor(() => expect(shownViewport()).toBe("translate(204px,307px) scale(1)"));

  // A module never opened before keeps nothing of the one shown before it.
  rerender(canvasFor(moduleAt("/ws/cli/telo.yaml"), saved));
  await waitFor(() => expect(shownViewport()).toBe("translate(0px,0px) scale(1)"));
});
