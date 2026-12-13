import type { GraphEdge, GraphNode, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData, ParsedResource } from "../../../../model";
import type { ResourceManifest } from "@telorun/sdk";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology-view";
import { TemplateCanvas } from "./TemplateCanvas";
import type { TemplateGraph } from "./template-graph";

afterEach(() => {
  cleanup();
});

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "Acme.Job", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const DISPLAY = (name: string) => ({ kind: "Telo.Definition", name });

/** The body of `name`, its root `root` over one entry, `work`. */
function graphOf(root: GraphNode): ModuleGraph {
  const nodes = [root, node("work")];
  const edges = root.rows
    .filter((r) => r.targetNode)
    .map(
      (r) =>
        ({
          id: `root->${r.targetNode}`,
          from: "root",
          to: r.targetNode,
          toName: r.target,
          class: "flow",
          use: ["call"],
          slot: r.path,
          path: r.path,
          row: r.id,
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

/** A Service template's root: the boot root, with an empty `targets:`. */
const serviceRoot = (display?: { kind: string; name: string }) =>
  node("root", {
    kind: "Telo.Application",
    name: "Acme",
    root: true,
    ownership: "root",
    ...(display ? { display } : {}),
    rowArrays: [{ field: "targets", kind: "target" }],
    ports: [
      {
        slot: "targets[]",
        refs: ["Telo.Runnable", "Telo.Service"],
        capabilities: [],
        array: true,
        class: "flow",
        slots: [],
        rowOwned: true,
        addPath: "targets[0]",
      },
    ],
  });

/** An Invocable template's root: its `invoke:` slot, naming `work`. */
const invokeRoot = node("root", {
  kind: "Telo.Application",
  name: "Acme",
  root: true,
  ownership: "root",
  display: DISPLAY("Handler"),
  rows: [
    {
      id: "root#dispatch:invoke",
      kind: "reference",
      name: "invoke",
      path: "invoke",
      array: "invoke",
      index: 0,
      depth: 0,
      target: "work",
      targetNode: "work",
      dispatch: { path: "invoke", refs: [] },
    } as GraphRow,
  ],
});

function draw(name: string, capability: string, graph: ModuleGraph, fields: Record<string, unknown>) {
  const definition: ParsedResource = {
    kind: "Telo.Definition",
    name,
    fields: { capability, resources: [{ kind: "Acme.Job", metadata: { name: "work" } }], ...fields },
  };
  const model: StructuredModel = {
    moduleRootSchema: () => undefined,
    userFacingKindsForRef: () => [],
    inputTypeForKind: () => undefined,
    outputTypeForKind: () => undefined,
    outputRefusal: () => [],
    acceptedKindsForRef: () => undefined,
    resolveKind: (kind: string) => kind,
    forTemplate: () => model,
  };
  const viewData = {
    manifest: { kind: "Library", metadata: { name: "Acme" }, resources: [definition], imports: [] },
    kinds: new Map(),
    importedConfig: new Map(),
    sourceFiles: [],
  } as unknown as ModuleViewData;
  const canvas = {
    moduleGraph: null,
    isEditableModule: () => true,
    structuredModel: model,
    viewData,
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Library", name: "Acme", fields: {} },
    state: undefined,
    onStateChange: () => undefined,
    onSelect: () => undefined,
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    onWriteRef: () => undefined,
    resolvedResources: [],
    refResolver: model,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
  } as unknown as TopologyViewProps;
  const template: TemplateGraph = {
    kindId: `Acme.${name}`,
    name,
    module: "Acme",
    capability,
    definition: { kind: "Telo.Definition", metadata: { name }, ...definition.fields } as unknown as ResourceManifest,
    graph,
  };
  render(
    <DiagnosticsProvider
      navigate={() => undefined}
      diagnostics={{ byResource: new Map(), byFile: new Map() }}
      activeFilePaths={[]}
    >
      <TemplateCanvas
        canvas={canvas}
        template={template}
        editable
        moduleName="Acme"
        state={undefined}
        onStateChange={() => undefined}
        onBack={() => undefined}
      />
    </DiagnosticsProvider>,
  );
}

describe("a template canvas's root", () => {
  it("is the Targets node on a Service template, named after the kind", async () => {
    draw("Worker", "Telo.Service", graphOf(serviceRoot(DISPLAY("Worker"))), { targets: [] });
    await screen.findByText("Targets");
    expect(
      screen.getByText("Nothing runs when Worker starts. Drag from this node to a resource, or press Add target."),
    ).toBeTruthy();
    expect(document.querySelector("[data-id=root] [data-handleid=body_targets]")).toBeTruthy();
  });

  it("is the Invoke target node on an Invocable template, with its one row", async () => {
    draw("Handler", "Telo.Invocable", graphOf(invokeRoot), { invoke: "work" });
    await screen.findByText("Invoke target");
    const root = screen.getByTestId("rf__node-root");
    expect(within(root).getByText("→ work")).toBeTruthy();
    expect(root.querySelector("[data-handleid=invoke]")).toBeTruthy();
  });

  it("is not drawn by an engine that does not say what the root stands for", async () => {
    draw("Worker", "Telo.Service", graphOf(serviceRoot()), { targets: [] });
    await screen.findByText("work");
    expect(screen.queryByText("Targets")).toBeNull();
    expect(screen.queryByTestId("rf__node-root")).toBeNull();
  });
});
