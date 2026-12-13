import type { GraphEdge, GraphNode, GraphRow, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData, Selection } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { RefWrite } from "../ref-write";
import type { TopologyViewProps } from "../topology-view";
import { ModuleGraphView } from "./ModuleGraphView";
import { getByTooltip, queryByTooltip } from "../../../../test-support/tooltip-queries";

afterEach(() => {
  cleanup();
});

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const row = (index: number, over: Partial<GraphRow>): GraphRow =>
  ({ id: `row${index}`, kind: "target", path: `targets[${index}]`, array: "targets", index, depth: 0, ...over }) as GraphRow;

/** An Application whose boot list holds `rows`, over one imported console handler
 *  and one started job. */
function application(rows: GraphRow[], extra: GraphNode[] = [], boxes = true): ModuleGraph {
  const root = node("app", {
    kind: "Telo.Application",
    name: "HelloWorld",
    root: true,
    ownership: "root",
    rows,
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
        addPath: `targets[${rows.length}]`,
        addAlternatives: [{ path: `targets[${rows.length}].invoke`, refs: ["Telo.Executable"] }],
      },
    ],
  });
  const nodes = [
    root,
    ...(boxes
      ? [node("writeLine", { name: "writeLine", kind: "x.Handler" }), node("job", { name: "job", kind: "x.Job" })]
      : []),
    ...extra,
  ];
  const edges = rows
    .filter((r) => r.targetNode)
    .map(
      (r) =>
        ({
          id: `app->${r.targetNode}`,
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

const targetsSchema = (title?: string) => ({
  properties: {
    targets: {
      ...(title ? { title } : {}),
      type: "array",
      items: {
        anyOf: [
          { title: "start", type: "string" },
          {
            title: "invoke",
            type: "object",
            properties: { invoke: { "x-telo-ref": { kind: "Telo.Executable", use: "call" } } },
          },
        ],
      },
    },
  },
});

function structuredModelOf(title?: string): StructuredModel {
  return {
    moduleRootSchema: () => targetsSchema(title),
    userFacingKindsForRef: () => [],
    inputTypeForKind: () => undefined,
    acceptedKindsForRef: (target: string) =>
      target === "Telo.Runnable"
        ? new Set(["x.Job"])
        : target === "Telo.Service"
          ? new Set(["x.Server"])
          : target === "Telo.Executable"
            ? new Set(["x.Job", "x.Handler"])
            : undefined,
    resolveKind: (kind: string) => kind,
  } as unknown as StructuredModel;
}

const viewData = {
  manifest: { kind: "Application", metadata: { name: "HelloWorld" }, resources: [], targets: [], imports: [] },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function canvas(
  graph: ModuleGraph,
  over: { fields?: Record<string, unknown>; title?: string; drawsModuleRoot?: boolean } = {},
) {
  const selected: Selection[] = [];
  const writes: RefWrite[][] = [];
  const model = structuredModelOf(over.title);
  const props = {
    moduleGraph: graph,
    isEditableModule: () => true,
    structuredModel: model,
    viewData,
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Application", name: "HelloWorld", fields: over.fields ?? {} },
    state: undefined,
    onStateChange: () => undefined,
    onSelect: (selection: Selection) => selected.push(selection),
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    onWriteRef: (next: RefWrite[]) => writes.push(next),
    resolvedResources: [],
    refResolver: model,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
    onCreateResource: () => undefined,
    drawsModuleRoot: over.drawsModuleRoot ?? true,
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
  return { selected, writes };
}

const helloWorld = (over: Partial<GraphRow> = {}) =>
  row(0, {
    target: "writeLine",
    targetNode: "writeLine",
    variant: "invoke",
    variantLabel: "invoke",
    inputs: "targets[0].inputs",
    ...over,
  });

describe("an Application's Targets node", () => {
  it("lists each entry in order with its kind of entry and the edge to what it runs", async () => {
    canvas(
      application([
        helloWorld(),
        row(1, { target: "job", targetNode: "job", variant: "ref", variantLabel: "start" }),
      ]),
    );
    await screen.findByText("Targets");
    expect(getByTooltip(document.body, "Runs in this order when HelloWorld starts.")).toBeTruthy();
    // Each entry's kind is a chip, named or not.
    expect(getByTooltip(document.body, "invoke").textContent).toBe("invoke");
    expect(getByTooltip(document.body, "start").textContent).toBe("start");
    expect(screen.queryByText("Entries")).toBeNull();
    expect(document.querySelector("[data-id=app] [data-handleid=append_targets]")).toBeNull();
    expect(queryByTooltip(document.body, /^(Put away|Show) /)).toBeNull();
    expect(document.querySelector("[data-id=app] [data-handleid=targets_0_]")).toBeTruthy();
  });

  it("shows no chip when the engine states no kind of entry", async () => {
    canvas(application([helloWorld({ variant: undefined, variantLabel: undefined })]));
    await screen.findByText("Targets");
    expect(screen.queryByText("invoke")).toBeNull();
    expect(within(screen.getByTestId("rf__node-app")).getByText("writeLine")).toBeTruthy();
  });

  it("marks a gated entry, with the guard on hover", async () => {
    canvas(application([helloWorld({ predicate: "variables.verbose", predicateField: "when" })]));
    await screen.findByText("Targets");
    expect(getByTooltip(document.body, "variables.verbose")).toBeTruthy();
  });

  it("is named by the schema's title for the list", async () => {
    canvas(application([helloWorld()]), { title: "Run order" });
    await screen.findByText("Run order");
    expect(screen.queryByText("Targets")).toBeNull();
  });

  it("says what an empty list is for and still offers where to start", async () => {
    canvas(application([], [], false));
    await screen.findByText(
      "Nothing runs when HelloWorld starts. Drag from this node to a resource, or press Add target.",
    );
    expect(screen.getByText(/Nothing here yet|Start by importing/)).toBeTruthy();
  });

  it("explains a box nothing reaches, with the list's name", async () => {
    canvas(
      application(
        [helloWorld(), row(1, { target: "job", targetNode: "job" })],
        [node("orphan", { name: "orphan", kind: "x.Other" })],
      ),
    );
    await screen.findByText("Targets");
    expect(
      getByTooltip(document.body, 
        "Nothing reaches this. Drag from Targets to run it when HelloWorld starts, or reference it from another resource.",
      ),
    ).toBeTruthy();
  });

  it("shows only the targets, none of the root's other slots", async () => {
    const graph = application([helloWorld()]);
    for (const field of ["logging.sinks", "tracing.sinks", "metrics.sinks", "translations.catalogs"]) {
      const target = field.split(".")[0]!;
      graph.nodes.push(node(target, { name: target, kind: "x.Sink" }));
      graph.root!.ports.push({
        slot: `${field}[]`,
        refs: ["Telo.Sink"],
        capabilities: [],
        array: true,
        class: "holds",
        slots: [{ path: `${field}[0]`, target, targetNode: target }],
        addPath: `${field}[1]`,
      });
      graph.edges.push({
        id: `app->${target}`,
        from: "app",
        to: target,
        toName: target,
        class: "holds",
        use: ["dependency"],
        slot: `${field}[]`,
        path: `${field}[0]`,
        boot: true,
      } as GraphEdge);
    }
    canvas(graph);
    const targets = await screen.findByTestId("rf__node-app");
    expect(within(targets).getByText("writeLine")).toBeTruthy();
    for (const name of ["logging", "tracing", "metrics", "translations", "sinks", "catalogs"]) {
      expect(within(targets).queryByText(new RegExp(name, "i"))).toBeNull();
    }
    expect(targets.querySelectorAll("[data-handleid]").length).toBe(
      targets.querySelectorAll("[data-handleid^=targets], [data-handleid^=append_targets], [data-handleid^=body_targets]").length,
    );
  });

  it("is not drawn where the canvas does not ask for the root", async () => {
    canvas(application([helloWorld()]), { drawsModuleRoot: false });
    await screen.findByText("writeLine");
    expect(screen.queryByText("Targets")).toBeNull();
  });
});

describe("opening what the Targets node holds", () => {
  it("opens nothing from the node's title, which draws the whole list, an invoke step's own form from its row, and its arguments from the row's action", async () => {
    const { selected } = canvas(application([helloWorld()]), {
      fields: { targets: [{ invoke: "writeLine", inputs: { output: "Hello" } }] },
    });
    fireEvent.click(await screen.findByText("Targets"));
    expect(selected).toHaveLength(0);
    const targets = screen.getByTestId("rf__node-app");
    fireEvent.click(within(targets).getByText("invoke"));
    expect(selected.at(-1)).toMatchObject({ pointer: "/targets/0" });
    fireEvent.click(getByTooltip(targets, "Edit this call's arguments"));
    expect(selected.at(-1)).toMatchObject({ pointer: "/targets/0/inputs" });
  });
});

describe("adding a box to the Targets", () => {
  async function addFromMenu(name: string) {
    const view = canvas(application([]));
    await screen.findByText("Targets");
    fireEvent.contextMenu(screen.getByText(name));
    fireEvent.click(await screen.findByText("Add to Targets"));
    await waitFor(() => expect(view.writes.length).toBeGreaterThan(0));
    return view;
  }

  it("starts a Runnable with a bare entry", async () => {
    const { writes } = await addFromMenu("job");
    expect(writes).toEqual([
      [{ source: { kind: "Telo.Application", name: "HelloWorld" }, concretePath: "targets[0]", target: "job" }],
    ]);
  });

  it("invokes an Invocable with a step, and opens its arguments at once", async () => {
    const { writes, selected } = await addFromMenu("writeLine");
    expect(writes).toEqual([
      [
        {
          source: { kind: "Telo.Application", name: "HelloWorld" },
          concretePath: "targets[0].invoke",
          target: "writeLine",
        },
      ],
    ]);
    expect(selected.at(-1)).toMatchObject({ pointer: "/targets/0/inputs" });
  });
});

describe("wiring from the Targets node", () => {
  it("pins the node and starts a wire from its whole body", async () => {
    canvas(application([]));
    await screen.findByText("Targets");
    const flowNode = screen.getByTestId("rf__node-app");
    expect(flowNode.classList.contains("draggable")).toBe(false);
    expect(flowNode.querySelector("[data-handleid=body_targets]")?.contains(screen.getByText("Targets"))).toBe(true);
  });

  it("offers what fits from the Add target button, as the empty canvas does", async () => {
    const { writes } = canvas(application([]));
    fireEvent.click(await screen.findByText("Add target"));
    expect(await screen.findByText("Link")).toBeTruthy();
    fireEvent.click(await screen.findByRole("menuitem", { name: "job" }));
    expect(writes).toEqual([
      [{ source: { kind: "Telo.Application", name: "HelloWorld" }, concretePath: "targets[0]", target: "job" }],
    ]);
  });
});
