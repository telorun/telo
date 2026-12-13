import { describe, expect, it, vi } from "vitest";
import { moduleRootResource } from "../application-adapter";
import { HistoryManager } from "../history/manager";
import { LocalStorageHistoryStore } from "../history/store";
import { afterNextPaint } from "../lib/after-paint";
import { moveResourceFieldItem, removeResourceFieldItem } from "../loader/ast-ops";
import { deleteModule } from "../loader/crud";
import { loadWorkspace } from "../loader";
import type { LocalStorageAdapter } from "../loader/adapters/local-storage";
import type { Workspace } from "../model";
import { parseModuleDocument } from "../yaml-document";
import { commitSourceText } from "./views/source/commit-source-text";
import { ModuleWrites, resourceFieldsEdit, type RenamePlan } from "./module-writes";
import { PendingModuleText } from "./pending-module-text";
import { openTodoStarter, TODO_APP, TODO_DIR } from "./views/topology/module-graph-view/__tests__/todo-starter";

/**
 * The editor's write path on the todo starter: each test asks for its writes
 * in one frame, as clicks in one frame do, and reads what the module's file
 * holds once they have landed.
 */

/** The editor's writes over the starter's workspace, with a fresh history. */
function editorOn(workspace: Workspace, adapter: LocalStorageAdapter, onCommit?: (workspace: Workspace) => void) {
  const store = new LocalStorageHistoryStore(workspace.rootDir);
  store.clear();
  const history = new HistoryManager(store, workspace.rootDir);
  const pending = new PendingModuleText();
  const failures: string[] = [];
  const notices: string[] = [];
  const writes = new ModuleWrites({
    workspaceAdapter: () => adapter,
    manifestAdapter: () => adapter,
    manifestSources: () => [],
    history: () => history,
    paused: () => null,
    commit: (next) => onCommit?.(next),
    historyChanged: () => undefined,
    failed: (reason) => failures.push(reason),
    notice: (message) => notices.push(message),
    nextPaint: () => afterNextPaint(),
    pending,
  });
  writes.rendered(workspace);
  return { writes, history, pending, failures, notices };
}

type Doc = Record<string, unknown> & { metadata: { name: string } };
/** The module's documents as a text holds them. */
const documentsOf = (text: string) => parseModuleDocument(TODO_APP, text).loaded.manifests as Doc[];
/** `text`'s documents with `change` made to the one named `name`. */
function changed(text: string, name: string, change: (doc: Doc) => void): Doc[] {
  const docs = documentsOf(text);
  change(docs.find((doc) => doc.metadata.name === name)!);
  return docs;
}
const targetsOf = (doc: Doc) => doc.targets as unknown[];

const root = (workspace: Workspace) => moduleRootResource(workspace.modules.get(TODO_APP)!);
/** The canvas's Remove on the Targets node's second row. */
const removeSecondTarget = (workspace: Workspace) => (current: Workspace) =>
  removeResourceFieldItem(current, TODO_APP, root(workspace).kind, root(workspace).name, "/targets/1");

describe("the editor's writes to a module", () => {
  it("land a canvas removal and a form edit made in the same frame, losing neither", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, failures } = editorOn(workspace, adapter);
    const { kind, name, fields } = root(workspace);
    // The Targets form open beside the canvas: the removal of `migrate` is in
    // its copy at once, and the reader changes the language in the same frame.
    const formFields = { ...fields, targets: (fields.targets as unknown[]).slice(1), lang: "fr" };

    await Promise.all([
      writes.canvasEdit(TODO_APP, (current) => removeResourceFieldItem(current, TODO_APP, kind, name, "/targets/0")),
      writes.edit(TODO_APP, resourceFieldsEdit(TODO_APP, kind, name, formFields)),
    ]);

    expect(failures).toEqual([]);
    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(
      changed(original, "TodoApp", (doc) => {
        targetsOf(doc).splice(0, 1);
        doc.lang = "fr";
      }),
    );
  }, 60_000);

  it("land two canvas edits made in the same frame in the order they were made", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, failures } = editorOn(workspace, adapter);
    const { kind, name } = root(workspace);

    // `migrate` moved below `server`, then the second row — `migrate` by then — removed.
    await Promise.all([
      writes.canvasEdit(TODO_APP, (current) => moveResourceFieldItem(current, TODO_APP, kind, name, "/targets/0", 1)),
      writes.canvasEdit(TODO_APP, removeSecondTarget(workspace)),
    ]);

    expect(failures).toEqual([]);
    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(
      changed(original, "TodoApp", (doc) => targetsOf(doc).splice(0, 1)),
    );
  }, 60_000);

  it("undo pressed while a removal is pending undoes that removal and nothing else", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, history, failures } = editorOn(workspace, adapter);

    await Promise.all([writes.canvasEdit(TODO_APP, removeSecondTarget(workspace)), writes.undo(TODO_APP)]);

    expect(failures).toEqual([]);
    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(documentsOf(original));
    // What a redo would write again is the removal, recorded against the text it was made on.
    const undone = history.peekRedo(TODO_APP);
    expect([history.canUndo(TODO_APP), undone?.before]).toEqual([false, original]);
    expect(documentsOf(undone!.after)).toEqual(changed(original, "TodoApp", (doc) => targetsOf(doc).splice(1, 1)));
  }, 60_000);

  it("announces a redo's text in its click, and parses and saves it only after that frame painted", async () => {
    const { adapter, workspace } = await openTodoStarter();
    let painted = false;
    const landed: { text: string | undefined; painted: boolean }[] = [];
    const { writes, pending } = editorOn(workspace, adapter, (next) =>
      landed.push({ text: next.documents.get(TODO_APP)?.loaded.text, painted }),
    );
    await writes.canvasEdit(TODO_APP, removeSecondTarget(workspace));
    const removed = await adapter.readFile(TODO_APP);
    await writes.undo(TODO_APP);
    landed.length = 0;

    const redo = writes.redo(TODO_APP);
    requestAnimationFrame(() => {
      painted = true;
    });
    const announced = pending.get();
    await redo;

    expect(announced).toEqual({ filePath: TODO_APP, text: removed });
    expect(landed).toEqual([{ text: removed, painted: true }]);
    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(documentsOf(removed));
  }, 60_000);
});

/** The text of `text` with the resource `from` named `to`: what the engine's rename writes. */
const renamedIn = (text: string, from: string, to: string) =>
  text.replace(`metadata: { name: ${from} }`, `metadata: { name: ${to} }`);

describe("a rename and a source commit among the editor's writes", () => {
  it("a rename queued behind a canvas edit is planned on the text that edit left, and keeps it", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, failures } = editorOn(workspace, adapter);
    // The engine answers over the models, which do not hold the removal yet.
    const plan = vi.fn(async (current: Workspace): Promise<RenamePlan> => {
      const text = plan.mock.calls.length === 1 ? original : current.documents.get(TODO_APP)!.loaded.text;
      return { files: [{ filePath: TODO_APP, text: renamedIn(text, "statusPage", "statusScreen"), before: text }], apply: () => null, revert: () => undefined };
    });

    const [, refusal] = await Promise.all([writes.canvasEdit(TODO_APP, removeSecondTarget(workspace)), writes.rename(plan)]);

    expect([failures, refusal, plan.mock.calls.length]).toEqual([[], null, 2]);
    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(
      changed(original, "TodoApp", (doc) => {
        targetsOf(doc).splice(1, 1);
      }).map((doc) => (doc.metadata.name === "statusPage" ? { ...doc, metadata: { name: "statusScreen" } } : doc)),
    );
  }, 60_000);

  it("refuses a rename whose plan still does not match the file, naming it, and writes nothing", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes } = editorOn(workspace, adapter);
    const apply = vi.fn(() => null);
    const plan = async (): Promise<RenamePlan> => ({
      files: [{ filePath: TODO_APP, text: renamedIn(original, "statusPage", "statusScreen"), before: `${original}\n# elsewhere` }],
      apply,
      revert: () => undefined,
    });

    const refusal = await writes.rename(plan);

    expect(refusal).toContain(TODO_APP);
    expect(apply).not.toHaveBeenCalled();
    expect(await adapter.readFile(TODO_APP)).toBe(original);
  }, 60_000);

  it("a source commit queued behind a form edit keeps the typed text whole, and says so", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, notices } = editorOn(workspace, adapter);
    const { kind, name, fields } = root(workspace);
    const typed = renamedIn(original, "statusPage", "statusScreen");

    await Promise.all([
      writes.edit(TODO_APP, resourceFieldsEdit(TODO_APP, kind, name, { ...fields, lang: "fr" })),
      writes.sourceEdit(TODO_APP, parseModuleDocument(TODO_APP, typed), original),
    ]);

    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(documentsOf(typed));
    expect(notices).toEqual([expect.stringContaining(TODO_APP)]);
  }, 60_000);

  it("says nothing of a source commit that follows another of the same typing", async () => {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, notices } = editorOn(workspace, adapter);
    const first = renamedIn(original, "statusPage", "statusScreen");
    const second = renamedIn(first, "todoPage", "todoScreen");

    await writes.sourceEdit(TODO_APP, parseModuleDocument(TODO_APP, first), original);
    await writes.sourceEdit(TODO_APP, parseModuleDocument(TODO_APP, second), original);

    expect(notices).toEqual([]);
    expect(documentsOf(await adapter.readFile(TODO_APP))).toEqual(documentsOf(second));
  }, 60_000);
});

describe("text typed in the source view reaches the stored file", () => {
  /** What the source view does when its debounce fires: the typed text, committed. */
  async function typed(change: (text: string) => string) {
    const { adapter, workspace } = await openTodoStarter();
    const original = await adapter.readFile(TODO_APP);
    const { writes, failures, notices } = editorOn(workspace, adapter);
    const text = change(original);
    expect(text).not.toBe(original);
    let parseError: string | null = null;
    let landed: Promise<unknown> = Promise.resolve();
    parseError = commitSourceText(TODO_APP, text, (filePath, moduleDoc) => {
      landed = writes.sourceEdit(filePath, moduleDoc, original);
    });
    await landed;
    return { adapter, text, parseError, failures, notices };
  }

  it("keeps a comment typed at the end of a line, which changes no value", async () => {
    const { adapter, text, parseError, failures, notices } = await typed((t) => t.replace(/^(  name: TodoApp)$/m, "$1 # probe"));
    expect([parseError, failures, notices]).toEqual([null, [], []]);
    expect(await adapter.readFile(TODO_APP)).toBe(text);
  }, 60_000);

  it("keeps a comment typed above the first document", async () => {
    const { adapter, text } = await typed((t) => `# probe\n${t}`);
    expect(await adapter.readFile(TODO_APP)).toBe(text);
  }, 60_000);
});

describe("module deletes and file operations among the editor's writes", () => {
  const NESTED_DIR = `${TODO_DIR}/lib`;
  const NESTED = `${NESTED_DIR}/telo.yaml`;
  const library = "kind: Telo.Library\nmetadata: { name: Util, version: 1.0.0 }\nexports: {}\n";
  const setEdit = (path: string) => resourceFieldsEdit(path, "Telo.Library", "Util", { lang: "fr" });

  async function withNestedModule() {
    const { adapter } = await openTodoStarter();
    await adapter.writeFile(NESTED, library);
    const workspace = await loadWorkspace(TODO_DIR, adapter, adapter);
    expect(workspace.modules.has(NESTED)).toBe(true);
    return { adapter, workspace, ...editorOn(workspace, adapter) };
  }

  it("drops an edit queued after a module delete, naming the file", async () => {
    const { adapter, writes, notices, failures } = await withNestedModule();

    await Promise.all([writes.run((current) => deleteModule(current, NESTED, adapter)), writes.edit(NESTED, setEdit(NESTED))]);

    expect([failures, notices]).toEqual([[], [expect.stringContaining(`${NESTED} was dropped: it was deleted`)]]);
    await expect(adapter.readFile(NESTED)).rejects.toThrow();
  }, 60_000);

  it("drops an edit queued after an explorer rename of its folder, naming where it went", async () => {
    const { adapter, writes, notices, failures } = await withNestedModule();
    const moved = `${TODO_DIR}/lib2`;

    await Promise.all([
      writes.run(async (current) => {
        await adapter.rename(NESTED_DIR, moved);
        writes.moved(NESTED_DIR, moved);
        return loadWorkspace(current.rootDir, adapter, adapter);
      }),
      writes.edit(NESTED, setEdit(NESTED)),
    ]);

    expect([failures, notices]).toEqual([[], [expect.stringContaining(`renamed to ${moved}/telo.yaml`)]]);
    expect(await adapter.readFile(`${moved}/telo.yaml`)).toBe(library);
  }, 60_000);
});
