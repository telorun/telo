import { afterEach, expect, it } from "vitest";
import { fakeEngineSpawner } from "./fake-engine";
import { fakeMonaco } from "./fake-monaco";
import { startSession, stopSessions } from "./session-harness";

afterEach(stopSessions);

const text = "kind: Work.Task\nmetadata:\n  name: old\n---\nrun: !ref old\n";
const range = (line: number, from: number, to: number) => ({
  start: { line, character: from },
  end: { line, character: to },
});

async function renameSession(handlers: Record<string, (params: any) => unknown>) {
  const { monaco } = fakeMonaco();
  const { spawner, received } = fakeEngineSpawner({ textDocumentSync: 1, renameProvider: { prepareProvider: true } }, handlers);
  const session = await startSession({ monaco, spawner });
  const uri = "file:///ws/app/telo.yaml";
  const model = monaco.editor.createModel(text, "yaml", monaco.Uri.parse(uri));
  return { session, model, received, uri };
}

it("plans the engine's rename: prepared at the name, every edited document's text, written only on apply", async () => {
  const { session, model, received, uri } = await renameSession({
    "textDocument/prepareRename": () => range(2, 8, 11),
    "textDocument/rename": () => ({
      changes: { "file:///ws/app/telo.yaml": [
        { range: range(2, 8, 11), newText: "fresh" },
        { range: range(4, 10, 13), newText: "fresh" },
      ] },
    }),
  });

  const plan = await session.planRename("/ws/app/telo.yaml", { offset: text.indexOf("old"), written: "old" }, "fresh");

  expect(plan).toMatchObject({
    ok: true,
    files: [{ filePath: "/ws/app/telo.yaml", text: text.replaceAll("old", "fresh") }],
  });
  expect(received.find((m) => m.method === "textDocument/rename")?.params).toMatchObject({
    textDocument: { uri },
    position: { line: 2, character: 8 },
    newName: "fresh",
  });
  expect(model.getValue()).toBe(text);
  if (plan.ok) expect(plan.apply()).toBeNull();
  expect(model.getValue()).toBe(text.replaceAll("old", "fresh"));
});

it("reports the engine's refusal in its own words and changes nothing", async () => {
  const { session, model } = await renameSession({
    "textDocument/prepareRename": () => range(2, 8, 11),
    "textDocument/rename": () => {
      throw new Error("'fresh' is already declared.");
    },
  });

  const plan = await session.planRename("/ws/app/telo.yaml", { offset: text.indexOf("old"), written: "old" }, "fresh");

  expect(plan).toEqual({ ok: false, reason: expect.stringContaining("already declared") });
  expect(model.getValue()).toBe(text);
});

it("refuses, asking the engine nothing, when the editor holds something else where the name was", async () => {
  const { session, model, received } = await renameSession({
    "textDocument/prepareRename": () => range(2, 8, 11),
    "textDocument/rename": () => ({ changes: {} }),
  });
  const typed = `# a comment not written yet\n${text}`;
  model.setValue(typed);

  const at = text.indexOf("old");
  const plan = await session.planRename("/ws/app/telo.yaml", { offset: at, written: "old" }, "fresh");

  expect(plan).toEqual({ ok: false, reason: expect.stringContaining("unsaved") });
  expect(received.some((m) => m.method === "textDocument/rename")).toBe(false);
  expect(model.getValue()).toBe(typed);
});

it("refuses when a document changed while the engine was answering", async () => {
  let typing: () => void = () => undefined;
  const { session, model } = await renameSession({
    "textDocument/prepareRename": () => range(2, 8, 11),
    "textDocument/rename": () => {
      typing();
      return { changes: { "file:///ws/app/telo.yaml": [{ range: range(2, 8, 11), newText: "fresh" }] } };
    },
  });
  typing = () => model.setValue(`# typed\n${text}`);

  const plan = await session.planRename("/ws/app/telo.yaml", { offset: text.indexOf("old"), written: "old" }, "fresh");

  expect(plan).toEqual({ ok: false, reason: expect.stringContaining("changed while") });
  expect(model.getValue()).toBe(`# typed\n${text}`);
});

it("puts back what an applied rename changed", async () => {
  const { session, model } = await renameSession({
    "textDocument/prepareRename": () => range(2, 8, 11),
    "textDocument/rename": () => ({
      changes: { "file:///ws/app/telo.yaml": [{ range: range(2, 8, 11), newText: "fresh" }] },
    }),
  });
  const plan = await session.planRename("/ws/app/telo.yaml", { offset: text.indexOf("old"), written: "old" }, "fresh");
  if (!plan.ok) throw new Error(plan.reason);
  plan.apply();
  plan.revert();
  expect(model.getValue()).toBe(text);
});
