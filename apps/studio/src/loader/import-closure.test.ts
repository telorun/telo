import type { ManifestSource } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { loadWorkspace, reconcileImports } from "../loader";
import type { Workspace } from "../model";
import { LocalStorageAdapter } from "./adapters/local-storage";

const APP = "/ws/app/telo.yaml";
const SERVER = "oci://example.test/acme/server@1.0.0";
const DISPATCH = "oci://example.test/acme/dispatch@2.0.0";
/** An import pins by digest; the module is known by its ref without the pin. */
const PIN = "#sha256-0000000000000000000000000000000000000000000000000000000000000000";

const registry: ManifestSource = {
  supports: (url) => url.startsWith("oci:"),
  read: async (url) => {
    if (url.startsWith(SERVER)) {
      return {
        source: SERVER,
        text: `kind: Telo.Library\nmetadata:\n  name: AcmeServer\nimports:\n  Dispatch: ${DISPATCH}${PIN}\n`,
      };
    }
    return { source: DISPATCH, text: "kind: Telo.Library\nmetadata:\n  name: AcmeDispatch\n" };
  },
  resolveRelative: (_base, relative) => relative,
};

function expectClosure(workspace: Workspace) {
  expect(workspace.modules.get(DISPATCH)?.metadata.name).toBe("AcmeDispatch");
  expect(workspace.modules.get(SERVER)?.imports).toEqual([
    expect.objectContaining({ name: "Dispatch", inline: true, resolvedPath: DISPATCH }),
  ]);
}

describe("a dependency's own imports", () => {
  it("are loaded and resolved with the workspace", async () => {
    const adapter = new LocalStorageAdapter("/ws");
    await adapter.writeFile(
      APP,
      `kind: Telo.Application\nmetadata:\n  name: Shop\nimports:\n  Server: ${SERVER}\n`,
    );
    expectClosure(await loadWorkspace("/ws", adapter, adapter, [registry]));
  });

  it("are loaded and resolved with an import added later", async () => {
    const adapter = new LocalStorageAdapter("/ws");
    await adapter.writeFile(
      APP,
      `kind: Telo.Application\nmetadata:\n  name: Shop\nimports:\n  Server: ${SERVER}\n`,
    );
    const local = await loadWorkspace("/ws", adapter, adapter, [registry], { deferExternalDeps: true });
    expectClosure(await reconcileImports(local, APP, adapter, [registry]));
  });
});
