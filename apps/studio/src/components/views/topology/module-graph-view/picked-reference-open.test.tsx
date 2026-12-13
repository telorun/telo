import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { RefWrite } from "../ref-write";
import type { TopologyViewProps } from "../topology-view";
import { ModuleGraphView } from "./ModuleGraphView";

afterEach(cleanup);

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "Acme.Job", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

/** A schema holding two tables and one connection, each picked by name. */
function graph(): ModuleGraph {
  const port = (slot: string, array: boolean, targets: string[]) => ({
    slot,
    refs: ["Acme.Shape"],
    capabilities: ["Telo.Type"],
    array,
    class: "holds",
    slots: targets.map((target, i) => ({ path: array ? `${slot}[${i}]` : slot, target })),
    ...(array ? { addPath: `${slot}[${targets.length}]` } : {}),
  });
  const nodes = [
    node("migrate", { kind: "Acme.Schema", ports: [port("tables", true, ["todos"]), port("connection", false, ["db"])] as never }),
    node("todos", { kind: "Acme.Table" }),
    node("db", { kind: "Acme.Table" }),
  ];
  return {
    nodes,
    edges: [],
    regions: [],
    kinds: [],
    nodeById: (id: string) => nodes.find((n) => n.id === id),
    edgesFrom: () => [],
    edgesTo: () => [],
  } as unknown as ModuleGraph;
}

const model = {
  moduleRootSchema: () => undefined,
  userFacingKindsForRef: () => [],
  inputTypeForKind: () => undefined,
  acceptedKindsForRef: () => new Set(["Acme.Table"]),
  resolveKind: (kind: string) => kind,
} as unknown as StructuredModel;

const viewData = {
  manifest: {
    kind: "Application",
    metadata: { name: "Acme" },
    resources: [{ kind: "Acme.Schema", name: "migrate", fields: {} }],
    targets: [],
    imports: [],
  },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function canvas() {
  const selected: [string, string][] = [];
  const props = {
    moduleGraph: graph(),
    isEditableModule: () => true,
    structuredModel: model,
    viewData,
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Application", name: "Acme", fields: {} },
    state: undefined,
    onStateChange: () => undefined,
    onSelect: () => undefined,
    onSelectResource: (kind: string, name: string) => selected.push([kind, name]),
    onUpdateResource: () => undefined,
    onWriteRef: () => undefined,
    resolvedResources: [],
    refResolver: model,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
  } as unknown as TopologyViewProps;
  render(
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <ModuleGraphView {...props} />
    </DiagnosticsProvider>,
  );
  return { selected };
}

describe("a picked reference", () => {
  it.each(["todos", "db"])("opens the resource %s names from its row", async (name) => {
    const { selected } = canvas();
    fireEvent.click(await screen.findByRole("button", { name: `Edit ${name}` }));
    expect(selected).toEqual([["Acme.Table", name]]);
  });
});
