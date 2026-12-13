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

/** A sequence with no steps yet, whose list states where its first step is written, and a job it may call. */
function graph(): ModuleGraph {
  const nodes = [
    node("session", {
      kind: "Acme.Sequence",
      rowArrays: [{ field: "steps", kind: "step" }],
      ports: [
        {
          slot: "steps[].invoke",
          refs: ["Acme.Callable"],
          capabilities: [],
          array: true,
          class: "flow",
          slots: [],
          rowOwned: true,
          addPath: "steps[0].invoke",
          addMembers: [{ path: "steps[0].name", value: "step1" }],
        },
      ],
    }),
    node("job"),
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
  acceptedKindsForRef: () => new Set(["Acme.Job"]),
  resolveKind: (kind: string) => kind,
} as unknown as StructuredModel;

const viewData = {
  manifest: {
    kind: "Application",
    metadata: { name: "Acme" },
    resources: [{ kind: "Acme.Sequence", name: "session", fields: { steps: [] } }],
    targets: [],
    imports: [],
  },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function canvas() {
  const writes: RefWrite[][] = [];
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
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    onWriteRef: (next: RefWrite[]) => writes.push(next),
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
  return { writes };
}

describe("a list's header", () => {
  it("offers its add site from a + named Add step on a step list, as a wire let go in empty space does", async () => {
    const { writes } = canvas();
    fireEvent.click(await screen.findByRole("button", { name: "Add step" }));
    expect(await screen.findByText("Link")).toBeTruthy();
    fireEvent.click(await screen.findByRole("menuitem", { name: "job" }));
    expect(writes).toEqual([
      [
        {
          source: { kind: "Acme.Sequence", name: "session" },
          concretePath: "steps[0].invoke",
          target: "job",
          members: [{ path: "steps[0].name", value: "step1" }],
        },
      ],
    ]);
  });
});
