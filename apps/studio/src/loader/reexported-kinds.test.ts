import { describe, expect, it } from "vitest";
import { groupKinds } from "../components/kind-picker-groups";
import { loadWorkspace } from "../loader";
import { LocalStorageAdapter } from "./adapters/local-storage";
import { buildModuleViewData } from "../view-data";

const CONTRACT = `kind: Telo.Library
metadata: { name: AcmeStore, version: 1.0.0 }
exports: { kinds: [Store, Put] }
---
kind: Telo.Abstract
metadata: { name: Store }
capability: Telo.Provider
---
kind: Telo.Definition
metadata: { name: Put }
capability: Telo.Invocable
schema:
  type: object
  properties:
    store: { x-telo-ref: { kind: Self.Store, use: dependency } }
`;

const BACKEND = `kind: Telo.Library
metadata: { name: AcmeMemory, version: 1.0.0 }
imports: { Store: { source: ../contract, reexport: true } }
exports: { kinds: [MemoryStore] }
---
kind: Telo.Definition
metadata: { name: MemoryStore }
capability: Telo.Provider
extends: Store.Store
`;

const app = (imports: string) => `kind: Telo.Application
metadata: { name: Shop }
imports:
${imports}
`;

async function kindsOf(imports: string) {
  const files: Record<string, string> = {
    "/ws/app/telo.yaml": app(imports),
    "/ws/contract/telo.yaml": CONTRACT,
    "/ws/memory/telo.yaml": BACKEND,
  };
  const adapter = new LocalStorageAdapter("/ws");
  for (const [path, text] of Object.entries(files)) await adapter.writeFile(path, text);
  const workspace = await loadWorkspace("/ws", adapter, adapter);
  return buildModuleViewData(workspace, workspace.modules.get("/ws/app/telo.yaml")!).kinds;
}

describe("a backend's re-exports in the palette", () => {
  it("lists the contract's operation under the backend's alias, with the owner's schema", async () => {
    const kinds = await kindsOf("  Memory: ../memory");
    const put = kinds.get("Memory.Put")!;

    expect(put.alias).toBe("Memory");
    expect(put.capability).toBe("Telo.Invocable");
    expect((put.schema as { properties: Record<string, Record<string, unknown>> }).properties.store["x-telo-ref"]).toEqual({
      kind: "AcmeStore.Store",
      use: "dependency",
    });
    expect(kinds.has("Store.Put")).toBe(false);
  });

  it("lists each import's kinds under its own alias when both are imported", async () => {
    const kinds = await kindsOf("  Memory: ../memory\n  Store: ../contract");
    const groups = groupKinds([...kinds.values()].filter((k) => k.alias !== "Telo"));

    expect(groups.map((g) => [g.alias, g.kinds.map((k) => k.kindName).sort()])).toEqual([
      ["Memory", ["MemoryStore", "Put"]],
      ["Store", ["Put"]],
    ]);
  });
});
