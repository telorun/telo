import type { ManifestSource } from "@telorun/analyzer";
import { beforeEach, expect, it, vi } from "vitest";
import { loadWorkspace, rebuildManifestFromDocuments } from "../loader";
import { workspaceApplications } from "../run/session-apps";
import { LocalStorageAdapter } from "./adapters/local-storage";

const APP = "/ws/app/telo.yaml";
const LOADED = "oci://example.test/acme/loaded@1.0.0";
const MISSING = "oci://example.test/acme/missing@1.0.0";

const registry: ManifestSource = {
  supports: (url) => url.startsWith("oci:"),
  read: async (url) => {
    if (!url.startsWith(LOADED)) throw new Error("404 Not Found");
    return { text: "kind: Telo.Library\nmetadata:\n  name: Loaded\n", source: LOADED };
  },
  resolveRelative: (_base, relative) => relative,
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

async function workspace() {
  const adapter = new LocalStorageAdapter("/ws");
  await adapter.writeFile(
    APP,
    `kind: Telo.Application\nmetadata:\n  name: Shop\nimports:\n  Loaded: ${LOADED}\n  Missing: ${MISSING}\n`,
  );
  return loadWorkspace("/ws", adapter, adapter, [registry]);
}

it("records why a remote import did not load, and keeps it across an edit", async () => {
  const loaded = await workspace();
  for (const state of [loaded, rebuildManifestFromDocuments(loaded, APP)]) {
    const errors = state.modules.get(APP)!.imports.map((imp) => [imp.name, imp.loadError]);
    expect(errors).toEqual([
      ["Loaded", undefined],
      ["Missing", expect.stringContaining("404 Not Found")],
    ]);
  }
});

it("never takes an import that failed to load for an application of the workspace", async () => {
  const loaded = await workspace();
  expect(loaded.modules.get(MISSING)?.kind).toBe("Application");
  expect(workspaceApplications(loaded).map((m) => m.filePath)).toEqual([APP]);
});
