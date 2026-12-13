import type { GraphEdge, GraphKind, GraphNode, GraphRow, GraphRowArray, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData, Selection } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { RefWrite } from "../ref-write";
import type { TopologyViewProps } from "../topology-view";
import { ModuleGraphView } from "./ModuleGraphView";
import { getByTooltip } from "../../../../test-support/tooltip-queries";

afterEach(() => {
  cleanup();
});

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode =>
  ({ id, kind: "x.Kind", name: id, ownership: "named", ports: [], rows: [], rowArrays: [], ...over }) as GraphNode;

const row = (array: string, index: number, name: string, over: Partial<GraphRow> = {}): GraphRow =>
  ({ id: `${array}#${index}`, kind: "export", name, path: `${array}[${index}]`, array, index, depth: 0, ...over }) as GraphRow;

const named: GraphRowArray[] = [
  { field: "exports.kinds", kind: "export", names: "kind" },
  { field: "exports.resources", kind: "export", names: "resource" },
  { field: "exports.browser", kind: "export" },
];
/** What an engine that predates `names` and browser entries projects. */
const older: GraphRowArray[] = [
  { field: "exports.kinds", kind: "export" },
  { field: "exports.resources", kind: "export" },
];

/** A Library over one database instance, with `rows` as its exports and the
 *  boxes `db` (exported when a row names it) and `cache` (never reached). */
function library(rows: GraphRow[], rowArrays: GraphRowArray[] = named, boxes = true): ModuleGraph {
  const root = node("lib", { kind: "Telo.Library", name: "Store", root: true, ownership: "root", rows, rowArrays });
  const nodes = [
    root,
    ...(boxes ? [node("db", { name: "db", kind: "x.Db" }), node("cache", { name: "cache", kind: "x.Cache" })] : []),
  ];
  const edges = rows
    .filter((r) => r.target)
    .map(
      (r) =>
        ({
          id: `lib->${r.target}`,
          from: "lib",
          to: r.target,
          toName: r.target,
          class: "holds",
          use: [],
          slot: "exports.resources",
          path: r.path,
          row: r.id,
        }) as GraphEdge,
    );
  const kinds = [{ id: "Store.Connection", name: "Connection", own: true, instances: [], abstract: false, template: false }] as unknown as GraphKind[];
  return {
    root,
    nodes,
    edges,
    regions: [],
    kinds,
    nodeById: (id: string) => nodes.find((n) => n.id === id),
    edgesFrom: (id: string) => edges.filter((e) => e.from === id),
    edgesTo: (id: string) => edges.filter((e) => e.to === id),
  } as unknown as ModuleGraph;
}

const librarySchema = (titles: { node?: string } = {}) => ({
  properties: {
    exports: {
      title: titles.node ?? "Exports",
      type: "object",
      properties: {
        kinds: { title: "Kinds", type: "array", items: { type: "string" } },
        resources: { title: "Resources", type: "array", items: { type: "string" } },
        browser: { title: "Browser entries" },
      },
    },
  },
});

function structuredModelOf(title?: string): StructuredModel {
  return {
    moduleRootSchema: () => librarySchema({ node: title }),
    userFacingKindsForRef: () => [],
    inputTypeForKind: () => undefined,
    acceptedKindsForRef: () => undefined,
    resolveKind: (kind: string) => kind,
  } as unknown as StructuredModel;
}

const viewData = {
  manifest: { kind: "Library", metadata: { name: "Store" }, resources: [], imports: [] },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function canvas(graph: ModuleGraph, over: { fields?: Record<string, unknown>; title?: string } = {}) {
  const selected: Selection[] = [];
  const opened: { kind: string; name: string }[] = [];
  const writes: RefWrite[][] = [];
  const removed: string[] = [];
  const states: unknown[] = [];
  const model = structuredModelOf(over.title);
  const props = {
    moduleGraph: graph,
    isEditableModule: () => true,
    structuredModel: model,
    viewData,
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Library", name: "Store", fields: over.fields ?? {} },
    state: undefined,
    onStateChange: (next: unknown) => states.push(next),
    onSelect: (selection: Selection) => selected.push(selection),
    onSelectResource: (kind: string, name: string) => opened.push({ kind, name }),
    onUpdateResource: () => undefined,
    onWriteRef: (next: RefWrite[]) => writes.push(next),
    onRemoveField: (_host: unknown, pointer: string) => removed.push(pointer),
    resolvedResources: [],
    refResolver: model,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
    onCreateResource: () => undefined,
    drawsModuleRoot: true,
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
  return { selected, opened, writes, removed, states };
}

const kindRow = row("exports.kinds", 0, "Connection");
const dbRow = row("exports.resources", 0, "db", { target: "db" });
const pageRow = row("exports.browser", 0, "app.js");
const inNode = () => within(screen.getByTestId("rf__node-lib"));

describe("a Library's Exports node", () => {
  it("lists kinds, instances and browser entries under the schema's titles, an edge leaving each instance", async () => {
    canvas(library([kindRow, dbRow, pageRow]));
    await screen.findByText("Exports");
    expect(getByTooltip(document.body, "What modules importing Store may use.")).toBeTruthy();
    for (const text of ["Kinds", "Resources", "Browser entries", "Connection", "db", "app.js"]) {
      expect(inNode().getByText(text)).toBeTruthy();
    }
    const lib = "[data-id=lib]";
    expect(document.querySelector(`${lib} [data-handleid=body_exports_resources]`)).toBeTruthy();
    expect(document.querySelector(`${lib} [data-handleid=exports_resources_0_]`)).toBeTruthy();
    expect(document.querySelector(`${lib} [data-handleid=exports_kinds_0_]`)).toBeNull();
    expect(document.querySelector(`${lib} .react-flow__handle.target`)).toBeNull();
  });

  it("is named by the schema's title, and draws a browser group only when it has entries", async () => {
    canvas(library([kindRow, dbRow]), { title: "Public surface" });
    await screen.findByText("Public surface");
    expect(screen.queryByText("Browser entries")).toBeNull();
  });

  it("draws Kinds and Resources from the field where the engine states no `names`", async () => {
    canvas(library([kindRow, dbRow], older));
    await screen.findByText("Exports");
    expect(inNode().getByText("Kinds")).toBeTruthy();
    expect(inNode().getByText("Resources")).toBeTruthy();
    expect(inNode().getByText("db")).toBeTruthy();
    expect(document.querySelector("[data-id=lib] [data-handleid=body_exports_resources]")).toBeTruthy();
  });

  it("says what an empty set of exports is for, in the schema's words for its two lists", async () => {
    canvas(library([], named, false));
    await screen.findByText(
      "Importers can use nothing from Store yet. Drag from this node to a resource, or press Add resource or + beside Kinds.",
    );
    expect(screen.queryByText("Browser entries")).toBeNull();
  });

  it("explains a box nothing reaches", async () => {
    canvas(library([dbRow]));
    await screen.findByText("Exports");
    expect(
      getByTooltip(document.body, 
        "Nothing reaches this. Drag from Exports to export it, or reference it from another resource.",
      ),
    ).toBeTruthy();
  });
});

describe("opening what the Exports node holds", () => {
  it("opens nothing from the node's title, which draws all three lists", async () => {
    const { selected } = canvas(library([dbRow]));
    fireEvent.click(await screen.findByText("Exports"));
    expect(selected).toHaveLength(0);
  });

  it("opens a browser entry as YAML, which its schema has no controls for", async () => {
    const { selected } = canvas(library([pageRow]));
    await screen.findByText("Exports");
    fireEvent.click(inNode().getByText("app.js"));
    expect(selected.at(-1)).toMatchObject({ pointer: "/exports/browser/0", yaml: true });
  });

  it("opens the drawer on a kind, and the resource an instance row exports", async () => {
    const { states, opened } = canvas(library([kindRow, dbRow]));
    await screen.findByText("Exports");
    fireEvent.click(inNode().getByText("Connection"));
    expect(states.at(-1)).toMatchObject({ kindsOpen: true, kind: "Store.Connection" });
    fireEvent.click(inNode().getByText("db"));
    expect(opened.at(-1)).toEqual({ kind: "x.Db", name: "db" });
  });
});

describe("exporting from the canvas", () => {
  it("exports a box by its name, as a plain string", async () => {
    const { writes } = canvas(library([dbRow]), { fields: { exports: { resources: ["db"] } } });
    await screen.findByText("Exports");
    fireEvent.contextMenu(within(screen.getByTestId("rf__node-cache")).getByText("cache"));
    fireEvent.click(await screen.findByText("Export"));
    await waitFor(() => expect(writes.length).toBeGreaterThan(0));
    expect(writes).toEqual([
      [
        {
          source: { kind: "Telo.Library", name: "Store" },
          concretePath: "exports.resources[1]",
          target: "cache",
          asName: true,
        },
      ],
    ]);
  });

  it("stops exporting by removing the entry", async () => {
    const { removed } = canvas(library([dbRow]), { fields: { exports: { resources: ["db"] } } });
    await screen.findByText("Exports");
    fireEvent.contextMenu(within(screen.getByTestId("rf__node-db")).getByText("db"));
    fireEvent.click(await screen.findByText("Stop exporting"));
    expect(removed).toEqual(["/exports/resources/0"]);
  });

  it("offers the module's own kinds not yet exported beside Kinds, and writes the name", async () => {
    const { writes } = canvas(library([]), { fields: { exports: { kinds: ["Other"] } } });
    await screen.findByText("Exports");
    fireEvent.click(screen.getByLabelText("Add to Kinds"));
    fireEvent.click(await screen.findByText("Connection"));
    expect(writes).toEqual([
      [
        {
          source: { kind: "Telo.Library", name: "Store" },
          concretePath: "exports.kinds[1]",
          target: "Connection",
          asName: true,
        },
      ],
    ]);
  });
});

describe("adding a resource from the Exports node", () => {
  it("opens the menu of resources that may be exported from Add resource", async () => {
    const { writes } = canvas(library([]));
    await screen.findByText("Exports");
    fireEvent.click(inNode().getByText("Add resource"));
    expect(await screen.findByText("Link")).toBeTruthy();
    fireEvent.click(await screen.findByRole("menuitem", { name: "db" }));
    expect(writes).toEqual([
      [
        {
          source: { kind: "Telo.Library", name: "Store" },
          concretePath: "exports.resources[0]",
          target: "db",
          asName: true,
        },
      ],
    ]);
  });
});
