// The census is React's DevTools hook, so it is installed before `react-dom` loads.
import { census, resetCensus } from "./__tests__/render-census";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterAll, describe, expect, it } from "vitest";
import { persistWorkspaceModule } from "../../../../loader/crud";
import {
  moveResourceFieldItem,
  rebuildManifestFromDocuments,
  removeResourceFieldItem,
  withModuleDocument,
} from "../../../../loader/ast-ops";
import { parseModuleDocument } from "../../../../yaml-document";
import type { Selection, Workspace } from "../../../../model";
import { DiagnosticsProvider } from "../../../diagnostics/DiagnosticsContext";
import { PendingModuleText, PendingModuleTextContext } from "../../../pending-module-text";
import type { ViewProps } from "../../types";
import { TopologyView } from "../TopologyView";
import { canvasInputs, engineModel, openTodoStarter, TODO_APP } from "./__tests__/todo-starter";
import type { LocalStorageAdapter } from "../../../../loader/adapters/local-storage";
import { getAllByTooltip, getByTooltip, queryAllByTooltip } from "../../../../test-support/tooltip-queries";

/**
 * The todo starter's canvas through every edit a row offers — remove, undo,
 * move down, undo, redo — as Studio drives it: the click, the write landing, the
 * engine's next model. Each phase reports what rendered and how long it took;
 * the click must change the drawn list in its own render.
 */

afterAll(cleanup);

type Inputs = ReturnType<typeof canvasInputs>;

const noop = () => undefined;
const asyncNoop = async () => undefined;
const DIAGNOSTICS = { byResource: new Map(), byFile: new Map() };
const FILES = [TODO_APP];
const PENDING = new PendingModuleText();

interface Handlers {
  onRemoveField: ViewProps["onRemoveField"];
  onMoveField: ViewProps["onMoveField"];
}

/** Studio's editor as the canvas sees it: inputs it is handed, selection and
 *  view state it keeps, handlers that stay the same across renders. */
function Host({ inputs, handlers }: { inputs: Inputs; handlers: Handlers }) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [viewState, setViewState] = useState<Record<string, unknown>>({});
  const onViewState = useCallback(
    (id: string, next: unknown) => setViewState((state) => ({ ...state, [id]: next })),
    [],
  );
  const props = {
    readOnly: false,
    readOnlyReason: null,
    ...inputs,
    viewModelStatus: { state: "ready", model: {} },
    templateGraphFor: () => null,
    isEditableModule: () => true,
    selectedResource: null,
    selection,
    onSelect: setSelection,
    onSelectResource: noop,
    onClearSelection: noop,
    onOpenSourceView: noop,
    onNavigateResource: noop,
    onOpenModule: noop,
    onUpdateResource: noop,
    onDeleteResource: noop,
    onWriteRef: noop,
    onCreateAndLink: noop,
    onRenameField: noop,
    onRelocateField: noop,
    onCreateResource: noop,
    onCreateResourceOfKind: noop,
    onRequestAddImport: noop,
    onAddImport: asyncNoop,
    importableLibraries: [],
    onRemoveImport: noop,
    onUpgradeImport: asyncNoop,
    onUpgradeAllImports: asyncNoop,
    onSourceEdit: noop,
    onExtractInline: noop,
    onInlineReference: noop,
    hubUrl: undefined,
    manifestCacheUrl: undefined,
    ...handlers,
    topology: {
      focusPath: [],
      onFocusPath: noop,
      focusRequest: null,
      viewIdByChoiceKey: {},
      onPickView: noop,
      viewState,
      onViewState,
      viewportFor: () => null,
      onViewportChange: noop,
    },
  } as unknown as ViewProps;
  return (
    <PendingModuleTextContext.Provider value={PENDING}>
    <DiagnosticsProvider navigate={noop} diagnostics={DIAGNOSTICS} activeFilePaths={FILES}>
      <TopologyView {...props} />
    </DiagnosticsProvider>
    </PendingModuleTextContext.Provider>
  );
}

const targetsNode = () => screen.getByTestId(/^rf__node-Telo\.Application/);
/** The boot list as the Targets node draws it, top to bottom. */
const drawnTargets = (): string[] =>
  queryAllByTooltip(targetsNode(), /— select it$/).map((button) =>
    button.getAttribute("data-tooltip")!.replace(/ — select it$/, ""),
  );
const rowControl = (name: string, title: string) => {
  // A row's line carries its controls; the slot drawn under it names it, in the same order.
  const lines = getAllByTooltip(targetsNode(), "Remove").map((remove) => remove.closest(".group") as HTMLElement);
  return getByTooltip(lines[drawnTargets().indexOf(name)]!, title);
};

interface PhaseReport {
  phase: string;
  /** The synchronous part: the click's own render, or the host's re-render. */
  ms: number;
  /** What the canvas drew once that synchronous part returned. */
  drawn: string[];
  renders: Record<string, number>;
}
const report: PhaseReport[] = [];

/** Lets every timer the phase armed run until three passes in a row render
 *  nothing: the solver answers two timer hops after it is asked. */
async function quiesce(): Promise<void> {
  const total = () => [...census().values()].reduce((a, b) => a + b, 0);
  for (let pass = 0, quiet = 0; quiet < 3; pass++) {
    if (pass === 200) throw new Error("the canvas kept rendering after 200 passes");
    const before = total();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    quiet = total() === before ? quiet + 1 : 0;
  }
}

/** Runs one phase to quiescence, counting what it rendered. */
async function phase(name: string, run: () => void | Promise<void>): Promise<PhaseReport> {
  resetCensus();
  const start = performance.now();
  await run();
  const ms = performance.now() - start;
  const drawn = drawnTargets();
  await quiesce();
  const renders = Object.fromEntries([...census()].sort(([, a], [, b]) => b - a));
  const entry = { phase: name, ms: Math.round(ms), drawn, renders };
  report.push(entry);
  return entry;
}

const GRAPH_NODES = ["GraphBox", "RowLine", "SlotBody", "SlotLineView", "CardBox", "PortRow", "SlotWell"];
const sum = (renders: Record<string, number>, names: string[]) =>
  names.reduce((total, name) => total + (renders[name] ?? 0), 0);

function summary(entry: PhaseReport) {
  return {
    phase: entry.phase,
    ms: entry.ms,
    drawn: entry.drawn.join(","),
    total: Object.values(entry.renders).reduce((a, b) => a + b, 0),
    graphNodes: sum(entry.renders, GRAPH_NODES),
    GraphBox: entry.renders.GraphBox ?? 0,
    NodeWrapper: entry.renders.NodeWrapper ?? 0,
    ModuleBar: entry.renders.ModuleBar ?? 0,
    Chip: entry.renders.Chip ?? 0,
    DetailPanel: entry.renders.DetailPanel ?? 0,
  };
}

describe("an edit on the todo starter's canvas", () => {
  it("is drawn in its click's own render, and renders only what it touched", async () => {
    const { adapter, workspace, model } = await openTodoStarter();
    let current: Workspace = workspace;
    const writes: (() => Promise<Workspace>)[] = [];
    const handlers: Handlers = {
      onRemoveField: (target, pointer) =>
        writes.push(() =>
          land(removeResourceFieldItem(current, TODO_APP, target.kind, target.name, pointer), adapter),
        ),
      onMoveField: (target, pointer, toIndex) =>
        writes.push(() =>
          land(moveResourceFieldItem(current, TODO_APP, target.kind, target.name, pointer, toIndex), adapter),
        ),
    };
    const view = render(<Host inputs={canvasInputs(workspace, model)} handlers={handlers} />);
    await waitFor(() => expect(drawnTargets()).toEqual(["migrate", "server"]), { timeout: 10_000 });
    // The Targets node open in the panel, as a reader editing the list has it.
    fireEvent.click(within(targetsNode()).getByText("Targets"));
    resetCensus();
    await quiesce();

    let engine = model;
    const show = (inputs: Inputs) => act(() => view.rerender(<Host inputs={inputs} handlers={handlers} />));
    /** The engine's next model, for the module text written now. */
    const engineAnswers = async (label: string) => {
      const answered = (await engineModel(current.documents.get(TODO_APP)!.loaded.text)).model;
      await phase(`${label}: engine answers`, () => {
        engine = answered;
        show(canvasInputs(current, engine));
      });
    };
    /** The write the click asked for lands, then the engine answers for it. */
    const settle = async (label: string) => {
      current = await writes.shift()!();
      await phase(`${label}: write lands`, () => show(canvasInputs(current, engine)));
      await engineAnswers(label);
      return current;
    };
    /** Undo and redo announce the text they write back, then write it — parsed
     *  afresh, as the editor does — once the click's frame has painted. */
    const writeBack = async (label: string, text: string) => {
      await phase(`${label}: click`, () => act(() => PENDING.announce(TODO_APP, text)));
      await phase(`${label}: write lands`, () => {
        current = withText(current, text);
        show(canvasInputs(current, engine));
        act(() => PENDING.settle(current));
      });
      await engineAnswers(label);
    };
    const textOf = (ws: Workspace) => ws.documents.get(TODO_APP)!.loaded.text;

    const click = (name: string, control: string) => () => void fireEvent.click(rowControl(name, control));
    await phase("remove: click", click("server", "Remove"));
    await settle("remove");
    await writeBack("undo remove", textOf(workspace));
    await phase("reorder: click", click("migrate", "Move down"));
    const reordered = textOf(await settle("reorder"));
    await writeBack("undo reorder", textOf(workspace));
    await writeBack("redo reorder", reordered);

    console.table(report.map(summary));

    expect(report.map((entry) => [entry.phase, entry.drawn])).toEqual([
      ["remove: click", ["migrate"]],
      ["remove: write lands", ["migrate"]],
      ["remove: engine answers", ["migrate"]],
      ["undo remove: click", ["migrate", "server"]],
      ["undo remove: write lands", ["migrate", "server"]],
      ["undo remove: engine answers", ["migrate", "server"]],
      ["reorder: click", ["server", "migrate"]],
      ["reorder: write lands", ["server", "migrate"]],
      ["reorder: engine answers", ["server", "migrate"]],
      ["undo reorder: click", ["migrate", "server"]],
      ["undo reorder: write lands", ["migrate", "server"]],
      ["undo reorder: engine answers", ["migrate", "server"]],
      ["redo reorder: click", ["server", "migrate"]],
      ["redo reorder: write lands", ["server", "migrate"]],
      ["redo reorder: engine answers", ["server", "migrate"]],
    ]);

    // A box is drawn again only when what it draws changed — at most twice, the
    // click and the solve: the Targets node, and the box an entry names.
    const boxesTouched: Record<string, number> = {
      "remove: click": 2,
      "undo remove: click": 2,
      "reorder: click": 3,
      "undo reorder: click": 3,
      "redo reorder: click": 3,
    };
    for (const entry of report) {
      expect([entry.phase, entry.renders.Chip ?? 0]).toEqual([entry.phase, 0]);
      const touched = boxesTouched[entry.phase];
      if (touched === undefined) continue;
      expect([entry.phase, entry.renders.ModuleBar ?? 0, entry.renders.DetailPanel ?? 0]).toEqual([entry.phase, 0, 0]);
      expect(entry.renders.GraphBox ?? 0).toBeLessThanOrEqual(2 * touched);
    }
  }, 120_000);
});

async function land(workspace: Workspace, adapter: LocalStorageAdapter): Promise<Workspace> {
  return persistWorkspaceModule(workspace, TODO_APP, adapter);
}

/** The workspace with the module's file holding `text`. A fresh parse: the
 *  edit operations change a parsed document in place, so an earlier
 *  workspace's documents may hold edits made since. */
function withText(workspace: Workspace, text: string): Workspace {
  return rebuildManifestFromDocuments(withModuleDocument(workspace, TODO_APP, parseModuleDocument(TODO_APP, text)), TODO_APP);
}
