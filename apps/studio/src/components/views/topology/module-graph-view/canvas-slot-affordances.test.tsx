// What a slot offers on the real console and todo starters: a nested step list's
// header and add site, what the add menu leaves out, a dotted key's label, what a
// picker with nothing to pick says, and the kind a filled reference names.
import type { GraphNode, ModuleGraph } from "@telorun/analyzer";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { moduleGraphFromData } from "../../../../language/module-graph-from-data";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { RefWrite } from "../ref-write";
import type { TopologyViewProps } from "../topology-view";
import { CONSOLE_APP, engineModel, TODO_APP } from "./__tests__/todo-starter";
import { NODE_WIDTH, slotLayout, type SlotContext, type SlotLayout } from "./box-geometry";
import { ModuleGraphView } from "./ModuleGraphView";

afterEach(cleanup);

let consoleGraph: ModuleGraph;
let todoGraph: ModuleGraph;
beforeAll(async () => {
  consoleGraph = moduleGraphFromData((await engineModel(undefined, CONSOLE_APP)).model.moduleGraph!);
  todoGraph = moduleGraphFromData((await engineModel(undefined, TODO_APP)).model.moduleGraph!);
}, 60_000);

const context = (graph: ModuleGraph): SlotContext => ({
  graph,
  isOpen: () => true,
  isSlotOpen: (_key, byDefault) => byDefault,
});

const boxNamed = (graph: ModuleGraph, name: string) => graph.nodes.find((node) => node.name === name && !node.root)!;
/** The `Ui.DesignTokens` declaration written inline in the `ui` box. */
const tokensCard = () => todoGraph.nodes.find((node) => node.kind === "Ui.DesignTokens")!;
const layoutsIn = (layout: SlotLayout): SlotLayout[] => [layout, ...layout.cards.flatMap((card) => layoutsIn(card.layout))];

const structuredModel = {
  moduleRootSchema: () => undefined,
  userFacingKindsForRef: () => [],
  inputTypeForKind: () => undefined,
  // No box of the starters is a Font.Family; every other constraint is undecided, which accepts.
  acceptedKindsForRef: (ref: string) => (ref === "Font.Family" ? new Set(["Font.Family"]) : undefined),
  resolveKind: (kind: string) => kind,
} as unknown as StructuredModel;

/** The canvas over `graph`, with `fields` as the written fields of the resource `name`. */
function canvas(graph: ModuleGraph, written: { kind: string; name: string; fields: Record<string, unknown> }[] = []) {
  const writes: RefWrite[][] = [];
  const found: string[] = [];
  const viewData = {
    manifest: { kind: "Application", metadata: { name: "Acme" }, resources: written, targets: [], imports: [] },
    kinds: new Map(),
    importedConfig: new Map(),
    sourceFiles: [],
  } as unknown as ModuleViewData;
  function Harness() {
    const [state, setState] = useState<unknown>(undefined);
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
    onSelect: () => undefined,
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    onWriteRef: (next: RefWrite[]) => writes.push(next),
    onFindModule: (query: string) => found.push(query),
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
  return { writes, found };
}

describe("a step list nested in a step", () => {
  const session = { kind: "Telo.Sequence", name: "session", fields: { steps: [{ then: [{}] }] } };

  it("has a header with an Add step that appends into that list, and the menu never offers the sequence itself", async () => {
    const { writes } = canvas(consoleGraph, [session]);
    const box = await screen.findByTestId(`rf__node-${boxNamed(consoleGraph, "session").id}`);
    const header = box.querySelector<HTMLElement>('[data-sublist-header="steps[0].then"]')!;
    expect(within(header).getByText("then")).toBeTruthy();

    fireEvent.click(within(header).getByRole("button", { name: "Add step" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.length).toBeGreaterThan(0);
    expect(items.map((item) => item.textContent)).not.toContain("session");
    fireEvent.click(items.find((item) => item.textContent === "Console.readLine")!);
    expect(writes).toHaveLength(1);
    expect(writes[0]![0]).toMatchObject({
      source: { name: "session" },
      concretePath: "steps[0].then[1].invoke",
    });
  });
});

/** The design tokens card with its folded empty slots opened. */
async function unfoldedTokens(): Promise<HTMLElement> {
  const id = `rf__node-${tokensCard().id}`;
  fireEvent.click(await within(await screen.findByTestId(id)).findByText("3 empty slots"));
  await within(screen.getByTestId(id)).findAllByRole("combobox");
  return screen.getByTestId(id);
}

describe("a slot of a card with nothing to fill it", () => {
  it("is labelled by its key as written, never as a path token", async () => {
    canvas(todoGraph);
    const box = await unfoldedTokens();
    const labels = [...box.querySelectorAll("span")].map((span) => span.textContent ?? "");
    expect(labels.some((label) => label.includes('["'))).toBe(false);
    expect(labels).toContain("font.body");
  });

  it("says which kind it takes and offers a module search for it", async () => {
    const { found } = canvas(todoGraph);
    const trigger = within(await unfoldedTokens()).getAllByRole("combobox")[0]!;
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(await screen.findByText(/^No .+ to link here\. Import a module that provides one\.$/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("option", { name: "Find a module…" }));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/\./);
  });
});

describe("a reference slot", () => {
  it("names the kind of what it resolves to, on every box of the todo starter", () => {
    const slots = todoGraph.nodes
      .filter((node) => !node.owner && !node.root)
      .flatMap((node) => layoutsIn(slotLayout(context(todoGraph), node, NODE_WIDTH)))
      .flatMap((layout) => layout.lines)
      .flatMap((line) => (line.kind === "slot" && line.site.state === "reference" ? [line.site] : []));
    const pages = slots.filter((site) => site.path.startsWith("pages["));
    expect(pages.map((site) => [site.target, site.targetKind])).toEqual([
      ["todosPage", "Ui.Page"],
      ["statusPage", "Ui.Page"],
      ["newTodoPage", "Ui.Page"],
      ["todoPage", "Ui.Page"],
    ]);
    expect(slots.filter((site) => site.targetKind === undefined).map((site) => site.path)).toEqual([]);
  });
});

describe("the order of a box's slots and lists", () => {
  const server = () => boxNamed(todoGraph, "server");
  const positions = (order?: readonly string[]) => {
    const lines = slotLayout({ ...context(todoGraph), ...(order ? { propertyOrder: () => order } : {}) }, server(), NODE_WIDTH).lines;
    const at = (prefix: string) =>
      lines.findIndex((line) => line.kind === "slot" && line.site.path.startsWith(prefix));
    return { mounts: at("mounts["), notFound: at("notFoundHandler") };
  };

  it("keeps a box's single slots ahead of its lists when the schema's order is unknown", () => {
    const { mounts, notFound } = positions();
    expect(notFound).toBeGreaterThanOrEqual(0);
    expect(notFound).toBeLessThan(mounts);
  });

  it("follows the order its kind's schema declares, so a fallback declared last is drawn last", () => {
    const { mounts, notFound } = positions(["listen", "mounts", "notFoundHandler"]);
    expect(mounts).toBeGreaterThanOrEqual(0);
    expect(mounts).toBeLessThan(notFound);
  });
});

describe("an empty list of blocks", () => {
  const server = () => boxNamed(todoGraph, "server");
  const kinds = (node: GraphNode) => slotLayout(context(todoGraph), node, NODE_WIDTH).lines.map((line) => line.kind);

  it("draws a placeholder over its add button, and a list with entries draws none", () => {
    expect(kinds(server())).not.toContain("empty-list");
    const emptied = { ...server(), rows: [] } as GraphNode;
    const lines = kinds(emptied);
    expect(lines).toContain("empty-list");
    expect(lines.indexOf("empty-list") + 1).toBe(lines.indexOf("append"));
  });

  it("is drawn on no module root, whose own list says what it is for", () => {
    const rooted = { ...server(), rows: [], root: true } as GraphNode;
    expect(kinds(rooted)).not.toContain("empty-list");
  });
});
