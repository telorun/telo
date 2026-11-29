import { afterEach, expect, it, vi } from "vitest";
import { documentUri, fileUriToPath, isRemoteModule } from "../file-uri";
import { ViewModelStore } from "../view-model-store";
import { fakeEngineSpawner } from "./fake-engine";
import { fakeMonaco } from "./fake-monaco";
import { startSession, stopSessions } from "./session-harness";

const REMOTE = "oci://ghcr.io/telorun/http-server@0.47.0#sha256-1t54RaeyhLB_eBqp0334LcGWF2TDAdfaV2n_MVQD76A";

afterEach(stopSessions);

it("keys a remote module by its own URI and a workspace file by its file URI", () => {
  for (const key of [REMOTE, "https://example.com/telo.yaml", "/ws/app/telo.yaml", "C:/ws/telo.yaml"]) {
    expect(fileUriToPath(documentUri(key))).toBe(key);
  }
  expect(isRemoteModule("C:\\ws\\telo.yaml")).toBe(false);
  expect(() => documentUri("app/telo.yaml")).toThrow("not an absolute workspace path");
});

it("answers for a remote module without asking an engine", async () => {
  const engine = fakeEngineSpawner(
    { textDocumentSync: 1, experimental: { telo: { viewModel: true } } },
    { "telo/viewModel": () => null },
  );
  const session = await startSession({ monaco: fakeMonaco().monaco, spawner: engine.spawner });
  session.setActiveDocument(REMOTE);
  expect(session.status().document).toBe(REMOTE);
  expect(session.statusOf(REMOTE).document).toBe(REMOTE);

  const store = new ViewModelStore(session);
  const listener = vi.fn();
  store.subscribe(REMOTE, listener);
  store.retry(REMOTE);
  store.refresh(REMOTE);
  expect(store.get(REMOTE)).toEqual({ state: "remote" });
  expect(store.get(REMOTE)).toBe(store.get(REMOTE));
  expect(listener).not.toHaveBeenCalled();
  expect(engine.received.filter((m) => m.method === "telo/viewModel")).toEqual([]);
  store.dispose();
});
