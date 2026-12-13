// Every Targets and step-list entry's call drawn as a slot, on the real console
// and todo starters: a well from the row's indent to the box's right edge, the
// reference filling it or the card overhanging it.
import type { ModuleGraph } from "@telorun/analyzer";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { moduleGraphFromData } from "../../../../language/module-graph-from-data";
import type { StructuredModel } from "../../../../language/structured-model";
import type { ModuleViewData } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import type { TopologyViewProps } from "../topology-view";
import { CONSOLE_APP, engineModel, TODO_APP } from "./__tests__/todo-starter";
import {
  NODE_WIDTH,
  REFERENCE_SLOT_HEIGHT,
  SLOT_INSET,
  SLOT_MARGIN,
  SLOT_LINE_HEIGHT,
  GRIP_WIDTH,
  STEP_PAD,
  slotLayout,
  type SlotContext,
  type SlotLayout,
  type SlotLine,
} from "./box-geometry";
import { queryByTooltip } from "../../../../test-support/tooltip-queries";
import { ModuleGraphView } from "./ModuleGraphView";

afterEach(cleanup);

type SlotOf = Extract<SlotLine, { kind: "slot" }>;

let consoleGraph: ModuleGraph;
let todoGraph: ModuleGraph;
beforeAll(async () => {
  consoleGraph = moduleGraphFromData((await engineModel(undefined, CONSOLE_APP)).model.moduleGraph!);
  todoGraph = moduleGraphFromData((await engineModel(undefined, TODO_APP)).model.moduleGraph!);
}, 60_000);

const context = (graph: ModuleGraph, shut: string[] = []): SlotContext => ({
  graph,
  isOpen: () => true,
  isSlotOpen: (key, byDefault) => (shut.includes(key) ? false : byDefault),
});

const boxNamed = (graph: ModuleGraph, name: string) => graph.nodes.find((node) => node.name === name && !node.root)!;

/** A box and every card in it, each with its own lines. */
const layoutsIn = (layout: SlotLayout): SlotLayout[] => [layout, ...layout.cards.flatMap((card) => layoutsIn(card.layout))];

/** Where a step's content starts: its block's edge and its grip strip or padding. */
const contentLeftOf = (layout: SlotLayout, row: { id: string }): number => {
  const block = layout.blocks.find((each) => each.row?.id === row.id)!;
  return block.left + (block.grip ? GRIP_WIDTH : STEP_PAD);
};

/** The slots of a row's call in a box and its cards. */
const rowSlots = (layout: SlotLayout): SlotOf[] =>
  layoutsIn(layout).flatMap((each) => each.lines.filter((line): line is SlotOf => line.kind === "slot" && !!line.site.row));

describe("a dispatch slot's geometry", () => {
  it("starts at its row's indent on the console starter's Targets and session, at every depth", () => {
    const targets = slotLayout(context(consoleGraph), consoleGraph.root!, NODE_WIDTH);
    const [boot] = rowSlots(targets);
    expect(boot!.site).toMatchObject({ state: "reference", target: "session", targetKind: "Telo.Sequence", left: contentLeftOf(targets, boot!.site.row!) - SLOT_INSET });

    const session = slotLayout(context(consoleGraph), boxNamed(consoleGraph, "session"), NODE_WIDTH);
    const slots = rowSlots(session);
    for (const slot of slots) expect(slot.site.left).toBe(contentLeftOf(session, slot.site.row!) - SLOT_INSET);
    // `then` holds a depth-1 step, a `switch` case inside `do` a depth-2 one.
    expect(new Set(slots.map((slot) => slot.site.row!.depth))).toEqual(new Set([0, 1, 2]));
    const asked = slots.find((slot) => slot.site.row!.name === "asked")!;
    expect(asked.site).toMatchObject({ state: "reference", target: "Console.readLine", left: contentLeftOf(session, asked.site.row!) - SLOT_INSET });
    expect(asked.site.targetKind).toBe("Console.ReadLine");
    expect(asked.height).toBe(REFERENCE_SLOT_HEIGHT);
  });

  it("draws an empty branch at the indent of the steps it would hold", () => {
    const session = slotLayout(context(consoleGraph), boxNamed(consoleGraph, "session"), NODE_WIDTH);
    const zone = session.lines.find((line) => line.kind === "branch")!;
    expect(zone).toMatchObject({ kind: "branch", path: "steps[0].else", left: contentLeftOf(session, zone.row) });
  });

  it("never shuts a step's slot, whatever the view state says", () => {
    const session = boxNamed(consoleGraph, "session");
    const open = slotLayout(context(consoleGraph), session, NODE_WIDTH);
    const greet = rowSlots(open).find((slot) => slot.site.row!.name === "greet")!;
    const after = slotLayout(context(consoleGraph, [greet.site.key]), session, NODE_WIDTH);
    expect(after.height).toBe(open.height);
  });

  it("folds a port's slot to one line", () => {
    const portReference = (layout: SlotLayout) =>
      layoutsIn(layout)
        .flatMap((each) => each.lines)
        .find((line): line is SlotOf => line.kind === "slot" && !line.site.row && !line.site.step && line.site.state === "reference");
    const holder = todoGraph.nodes.find((node) => portReference(slotLayout(context(todoGraph), node, NODE_WIDTH)))!;
    const open = slotLayout(context(todoGraph), holder, NODE_WIDTH);
    const shut = slotLayout(context(todoGraph, [portReference(open)!.site.key]), holder, NODE_WIDTH);
    expect(open.height - shut.height).toBe(REFERENCE_SLOT_HEIGHT - SLOT_LINE_HEIGHT);
  });

  it("puts a card a margin into its slot and a margin short of its holder's right edge, on every todo starter box", () => {
    let cards = 0;
    for (const node of todoGraph.nodes.filter((each) => !each.owner)) {
      for (const holder of layoutsIn(slotLayout(context(todoGraph), node, NODE_WIDTH))) {
        for (const line of holder.lines) {
          if (line.kind !== "slot" || !line.site.card) continue;
          cards++;
          expect(line.site.card.x).toBe(line.site.left + SLOT_INSET);
          expect(line.site.card.x + line.site.card.width).toBe(holder.width - (line.site.step?.right ?? SLOT_MARGIN));
        }
      }
    }
    const server = rowSlots(slotLayout(context(todoGraph), boxNamed(todoGraph, "server"), NODE_WIDTH));
    expect(server.map((slot) => slot.site.state)).toEqual(["card", "reference"]);
    expect(cards).toBeGreaterThan(1);
  });
});

const structuredModel = {
  moduleRootSchema: () => undefined,
  userFacingKindsForRef: () => [],
  inputTypeForKind: () => undefined,
  acceptedKindsForRef: () => undefined,
  resolveKind: (kind: string) => kind,
} as unknown as StructuredModel;

const viewData = {
  manifest: { kind: "Application", metadata: { name: "ConsoleIo" }, resources: [], targets: [], imports: [] },
  kinds: new Map(),
  importedConfig: new Map(),
  sourceFiles: [],
} as unknown as ModuleViewData;

function canvas(graph: ModuleGraph) {
  const props = {
    moduleGraph: graph,
    isEditableModule: () => true,
    structuredModel,
    viewData,
    selectedResource: null,
    selection: null,
    resource: { kind: "Telo.Application", name: "ConsoleIo", fields: {} },
    state: undefined,
    onStateChange: () => undefined,
    onSelect: () => undefined,
    onSelectResource: () => undefined,
    onUpdateResource: () => undefined,
    onWriteRef: () => undefined,
    onMoveField: () => undefined,
    onExtractInline: () => undefined,
    resolvedResources: [],
    refResolver: structuredModel,
    onBackgroundClick: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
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
}

describe("a dispatch slot on the console starter's canvas", () => {
  it("runs from the row's indent to the box's right edge, holding the reference's name and kind", async () => {
    canvas(consoleGraph);
    const targets = await screen.findByTestId(`rf__node-${consoleGraph.root!.id}`);
    const session = await screen.findByTestId(`rf__node-${boxNamed(consoleGraph, "session").id}`);
    const boot = targets.querySelector("[data-slot=reference]") as HTMLElement;
    const rootWalk = slotLayout(context(consoleGraph), consoleGraph.root!, NODE_WIDTH);
    expect(boot.style.left).toBe(`${contentLeftOf(rootWalk, rowSlots(rootWalk)[0]!.site.row!) - SLOT_INSET}px`);
    expect(boot.style.right).toBe("0px");
    expect(within(boot).getByText("session")).toBeTruthy();
    expect(within(boot).getByText("Telo.Sequence")).toBeTruthy();

    const walk = slotLayout(context(consoleGraph), boxNamed(consoleGraph, "session"), NODE_WIDTH);
    const drawn = [...session.querySelectorAll<HTMLElement>("[data-slot=reference]")];
    expect(drawn.map((slot) => [slot.dataset.slotSite, slot.style.left, slot.style.right])).toEqual(
      rowSlots(walk).map((slot) => [slot.site.path, `${slot.site.left}px`, "0px"]),
    );
    const asked = drawn.find((slot) => slot.dataset.slotSite === "steps[0].then[0].invoke")!;
    expect(within(asked).getByText("Console.readLine")).toBeTruthy();
    expect(within(asked).getByText("Console.ReadLine")).toBeTruthy();
    expect(queryByTooltip(asked, "Shrink this slot to one line")).toBeNull();
  });

  it("never drags a reference, while its row keeps the grip that reorders it", async () => {
    canvas(consoleGraph);
    const session = await screen.findByTestId(`rf__node-${boxNamed(consoleGraph, "session").id}`);
    const references = [...session.querySelectorAll("[data-slot=reference]")];
    expect(references.length).toBeGreaterThan(0);
    for (const slot of references) {
      expect(slot.querySelector("[data-grip], [aria-roledescription=draggable]")).toBeNull();
      expect(slot.closest("[aria-roledescription=draggable]")).toBeNull();
    }
    expect(session.querySelectorAll("[data-grip]").length).toBeGreaterThan(0);
  });
});
