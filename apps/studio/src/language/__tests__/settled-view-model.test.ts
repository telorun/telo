import type { ViewModel } from "@telorun/editor-protocol";
import { afterEach, expect, it } from "vitest";
import { settledViewModel } from "../settled-view-model";
import { ViewModelStore } from "../view-model-store";
import { fakeEngineSpawner } from "./fake-engine";
import { fakeMonaco } from "./fake-monaco";
import { startSession, stopSessions, until } from "./session-harness";

const MODULE = "/ws/app/telo.yaml";
const OWNER = "file:///ws/app/telo.yaml";

const stores: ViewModelStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.dispose();
  await stopSessions();
});

const model = (revision: number): ViewModel => ({
  owner: OWNER,
  revision,
  moduleGraph: null,
  moduleRootSchema: null,
  kindSpellings: {},
  refConstraints: {},
  contracts: {},
  outputRefusals: [],
  templates: {},
  referenceSites: [],
  documents: { [OWNER]: 1 },
});

async function storeServing(answer: () => unknown) {
  const engine = fakeEngineSpawner(
    { textDocumentSync: 1, experimental: { telo: { viewModel: true } } },
    { "telo/viewModel": answer },
  );
  const session = await startSession({ monaco: fakeMonaco().monaco, spawner: engine.spawner });
  const store = new ViewModelStore(session);
  stores.push(store);
  return { store, engine };
}

it("waits through the engine's null answer until its first analysis lands", async () => {
  let analysed = false;
  const { store, engine } = await storeServing(() => (analysed ? model(1) : null));
  const settled = settledViewModel(store, MODULE);

  await until(() => store.get(MODULE).state === "absent", "the engine's null answer");
  analysed = true;
  await engine.notify("telo/viewModelChanged", { owner: OWNER, revision: 1 });

  const status = await settled;
  expect(status?.state).toBe("ready");
});

it("resolves with the reason a read failed", async () => {
  const { store } = await storeServing(() => {
    throw new Error("the analysis crashed");
  });
  const status = await settledViewModel(store, MODULE);
  expect(status?.state === "failed" && status.error).toContain("the analysis crashed");
});

it("ends when its store is disposed", async () => {
  const { store } = await storeServing(() => null);
  const settled = settledViewModel(store, MODULE);
  await until(() => store.get(MODULE).state === "absent", "the engine's null answer");
  store.dispose();
  expect(await settled).toEqual({ state: "ended" });
  expect(await settledViewModel(store, MODULE)).toEqual({ state: "ended" });
});

it("ends when its signal aborts", async () => {
  const { store } = await storeServing(() => null);
  const abort = new AbortController();
  const settled = settledViewModel(store, MODULE, abort.signal);
  await until(() => store.get(MODULE).state === "absent", "the engine's null answer");
  abort.abort();
  expect(await settled).toEqual({ state: "ended" });
});
