import { Loader, type ManifestSource } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { resolveExportedKind, resolveExportedResource } from "../src/definition/resolve-export-chain.js";

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

// The backend re-exports its contract's kinds and shapes through an import it
// marks `reexport: true`, and writes no `exports` of its own.
const CONTRACT = `kind: Telo.Library
metadata: { name: AcmeStore }
exports: { kinds: [Store, Put], resources: [Item] }
---
kind: Telo.Abstract
metadata: { name: Store }
capability: Telo.Provider
---
kind: Telo.JsonSchema
metadata: { name: Item }
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Put }
capability: Telo.Invocable
inputType: !ref Item
schema:
  type: object
  properties:
    store: { x-telo-ref: { kind: Self.Store, use: dependency } }
`;

const BACKEND = `kind: Telo.Library
metadata: { name: AcmeMemory }
imports: { Store: { source: ../contract/telo.yaml, reexport: true } }
---
kind: Telo.Definition
metadata: { name: Memory }
capability: Telo.Provider
extends: Store.Store
`;

const APP = `kind: Telo.Application
metadata: { name: App }
imports: { Mem: ../backend/telo.yaml }
targets: []
`;

describe("resolveExportedKind and resolveExportedResource", () => {
  const load = () =>
    new Loader([inMemorySource({ "/app/telo.yaml": APP, "/backend/telo.yaml": BACKEND, "/contract/telo.yaml": CONTRACT })]).loadGraph(
      "/app/telo.yaml",
      { desugarImports: true },
    );

  it("lands a kind a backend re-exports on the contract's declaration", async () => {
    const graph = await load();
    const found = resolveExportedKind(graph, "/backend/telo.yaml", "Put");
    expect(found?.uri).toBe("/contract/telo.yaml");
  });

  it("still lands a kind the backend declares itself", async () => {
    const graph = await load();
    expect(resolveExportedKind(graph, "/backend/telo.yaml", "Memory")?.uri).toBe("/backend/telo.yaml");
  });

  it("lands a shape a backend re-exports on the contract's declaration", async () => {
    const graph = await load();
    expect(resolveExportedResource(graph, "/backend/telo.yaml", "Item")?.uri).toBe("/contract/telo.yaml");
  });
});
