import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { exportOwner, kindDocumentIn, moduleNameOf } from "../src/loaded-kind-scope.js";
import { Loader } from "../src/manifest-loader.js";
import { forgetReexports, graphReexports, libraryReexports } from "../src/reexport-selection.js";
import { collectModuleDocuments } from "../src/module-documents.js";
import type { ManifestSource } from "../src/types.js";

// What a `reexport: true` import brings is read, like a written `exports` entry,
// by every reader of a library's export lists.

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

// The contract: an abstract store, `Put` taking one, and a shape `Put` names.
const CONTRACT = `kind: Telo.Library
metadata: { name: AcmeStore }
lang: en
exports: { kinds: [Store, Put], resources: [Item] }
migrations:
  ACME_PUT_RENAMED:
    reason: Old is renamed.
    rules:
      - { rewrite: Self.Put, match: { type: object, required: [old] }, move: { /old: /renamed } }
---
kind: Telo.Abstract
metadata: { name: Store }
extends: Telo.Provider
---
kind: Telo.JsonSchema
metadata: { name: Item }
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Put }
extends: Telo.Operation
controllers: [pkg:npm/acme@1.0.0]
inputType: !ref Item
schema:
  type: object
  additionalProperties: false
  properties:
    store: { x-telo-ref: { kind: Self.Store, use: dependency } }
    renamed: { type: integer }
`;

// A backend implementing the contract and re-exporting what it brings; it
// declares no \`exports.kinds\`, so every own kind is exported as well.
const BACKEND = `kind: Telo.Library
metadata: { name: AcmeMemory }
lang: en
imports: { Store: { source: ../contract/telo.yaml, reexport: true } }
---
kind: Telo.Definition
metadata: { name: Memory }
extends: Store.Store
`;

const APP = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { Mem: ../backend/telo.yaml }
targets: []
---
kind: Mem.Put
metadata: { name: put }
old: 1
`;

const load = () =>
  new Loader([
    inMemorySource({ "/app/telo.yaml": APP, "/backend/telo.yaml": BACKEND, "/contract/telo.yaml": CONTRACT }),
  ]).loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });

describe("readers of a library's export lists", () => {
  it("resolves a kind through the backend's alias to the contract's declaration", async () => {
    const graph = await load();
    expect(graph.errors).toEqual([]);
    const found = kindDocumentIn(graph, graph.entry, "Mem.Put");
    expect(found?.moduleName).toBe("AcmeStore");
    expect(found?.doc.metadata?.name).toBe("Put");
  });

  it("resolves an exported shape through the backend's alias to its owner", async () => {
    const graph = await load();
    const owner = exportOwner(graph, graph.entry, "Mem", "Item");
    expect(owner && moduleNameOf(owner)).toBe("AcmeStore");
  });

  it("fires a library migration of a kind written through the backend's alias", async () => {
    const graph = await load();
    const analysis = await analyzeLoadedGraph(graph);
    expect(analysis.diagnostics.map((d) => d.code)).toContain("ACME_PUT_RENAMED");
    expect(graph.entry.owner.manifests[1]).toMatchObject({ renamed: 1 });
    expect(graph.entry.owner.manifests[1]).not.toHaveProperty("old");
  });

  it("carries the re-exported instances and shapes on the library's documents", async () => {
    const graph = await load();
    const backend = collectModuleDocuments(graph).find((d) => d.module === "AcmeMemory");
    expect(backend?.reexportedResources).toEqual(["Store.Item"]);
    expect(backend?.exportedNames).toEqual(["Item"]);
  });
});

// A shared contract holding a connection, a store over it, the store as an
// exported instance and an operation naming that instance; the backend
// re-exports the operation, the probe reading a store, and the instance.
const INSTANCES = `kind: Telo.Library
metadata: { name: AcmeStore }
lang: en
lifecycle: shared
exports: { kinds: [Backend, Conn, Store, Probe, Put], resources: [sharedStore, job] }
---
kind: Telo.Abstract
metadata: { name: Backend }
extends: Telo.Provider
---
kind: Telo.Definition
metadata: { name: Conn }
extends: Telo.Provider
controllers: [pkg:npm/acme@1.0.0]
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Store }
extends: Self.Backend
schema:
  type: object
  properties:
    connection: { x-telo-ref: { kind: Self.Conn, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Probe }
extends: Telo.Operation
controllers: [pkg:npm/acme@1.0.0]
schema:
  type: object
  properties:
    target: { x-telo-ref: { kind: Self.Backend, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Job }
extends: Telo.Task
controllers: [pkg:npm/acme@1.0.0]
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Put }
extends: Telo.Operation
controllers: [pkg:npm/acme@1.0.0]
outputType: !ref sharedStore
inputType: !ref job
schema:
  type: object
  properties:
    backend: { x-telo-ref: { kind: Self.Backend, use: dependency } }
---
kind: Self.Conn
metadata: { name: conn }
---
kind: Self.Store
metadata: { name: sharedStore }
connection: !ref conn
---
kind: Self.Job
metadata: { name: job }
`;

const INSTANCES_APP = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { Mem: ../backend/telo.yaml, Direct: ../contract/telo.yaml }
targets: [!ref Mem.job, !ref Direct.job]
---
kind: Mem.Probe
metadata: { name: viaMem }
target: !ref Mem.sharedStore
`;

describe("readers of a library's re-exported instances", () => {
  const loadInstances = () =>
    new Loader([
      inMemorySource({ "/app/telo.yaml": INSTANCES_APP, "/backend/telo.yaml": BACKEND, "/contract/telo.yaml": INSTANCES }),
    ]).loadGraph("/app/telo.yaml", { desugarImports: true });

  it("reads an instance through the backend's alias as the contract's own", async () => {
    const graph = await loadInstances();
    expect(graph.errors).toEqual([]);
    const manifests = flattenForAnalyzer(graph);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
    const probe = manifests.find((m) => m.metadata?.name === "viaMem")!;
    const answer = registry.analysisOf(manifests).crossing.cross(probe, "/target/connection");
    expect(answer).toMatchObject({ kind: "reached", reference: { name: "conn" } });
  });

  it("starts an instance once however many aliases name it", async () => {
    const graph = await loadInstances();
    const analysis = await analyzeLoadedGraph(graph);
    expect(analysis.diagnostics.filter((d) => d.code === "TARGET_DUPLICATE")).toHaveLength(1);
  });
});

// A re-exported shape naming a sibling shape by `!ref`, a kind naming both the
// same way, and an application importing the backend and, under the alias
// the backend uses, the contract itself.
const NESTED = `kind: Telo.Library
metadata: { name: AcmeChat }
lang: en
exports: { kinds: [Model, Ask], resources: [Turn] }
---
kind: Telo.Abstract
metadata: { name: Model }
extends: Telo.Operation
---
kind: Telo.JsonSchema
metadata: { name: Call }
schema: { type: object, properties: { name: { type: string } } }
---
kind: Telo.JsonSchema
metadata: { name: Turn }
schema:
  type: object
  properties:
    calls: { type: array, items: !ref Call }
---
kind: Telo.Definition
metadata: { name: Ask }
extends: Telo.Operation
controllers: [pkg:npm/acme@1.0.0]
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      turns: { type: array, items: !ref Turn }
outputType: !ref Call
schema:
  type: object
  properties:
    model: { x-telo-ref: { kind: Self.Model, use: dependency } }
`;

const NESTED_BACKEND = `kind: Telo.Library
metadata: { name: AcmeEcho }
lang: en
imports: { Chat: { source: ../contract/telo.yaml, reexport: true } }
---
kind: Telo.Definition
metadata: { name: Echo }
extends: Chat.Model
resources:
  - { kind: Telo.Value, metadata: { name: said }, value: { name: said } }
invoke: !ref said
---
kind: Telo.Definition
metadata: { name: Turn }
extends: Chat.Model
resources:
  - { kind: Telo.Value, metadata: { name: turned }, value: { name: turned } }
invoke: !ref turned
`;

// The contract is imported under the alias the backend imports it by.
const NESTED_APP = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { Echo: ../backend/telo.yaml, Chat: ../contract/telo.yaml }
targets: []
---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: echo
    invoke: { kind: Telo.Value, inputType: !ref Echo.Turn, value: !cel "inputs" }
    inputs: { calls: [{ name: 1 }] }
`;

describe("a re-exported shape naming a sibling shape", () => {
  it("is judged as the contract's own beside the contract imported directly", async () => {
    const graph = await new Loader([
      inMemorySource({ "/app/telo.yaml": NESTED_APP, "/backend/telo.yaml": NESTED_BACKEND, "/contract/telo.yaml": NESTED }),
    ]).loadGraph("/app/telo.yaml", { desugarImports: true });
    const analysis = await analyzeLoadedGraph(graph);
    expect(analysis.diagnostics.map((d) => [d.code, d.data?.path])).toEqual([
      ["CONTRACT_INPUTS_MISMATCH", "steps[0].inputs.calls[0].name"],
    ]);
  });
});

describe("a library's migration writing a kind its marked import re-exports", () => {
  const MIGRATING = (imports: string) => `kind: Telo.Library
metadata: { name: AcmeMemory }
lang: en
imports: { Store: ${imports} }
migrations:
  ACME_MEMORY_REPLACED:
    reason: Memory is replaced by Put.
    rules:
      - { rewrite: Self.Memory, match: { type: object, required: [old] }, set: { kind: Store.Put } }
---
kind: Telo.Definition
metadata: { name: Memory }
extends: Store.Store
`;
  const analyze = async (imports: string) => {
    const graph = await new Loader([
      inMemorySource({ "/backend/telo.yaml": MIGRATING(imports), "/contract/telo.yaml": CONTRACT }),
    ]).loadGraph("/backend/telo.yaml", { desugarImports: true, migrate: true });
    return (await analyzeLoadedGraph(graph)).diagnostics.map((d) => d.code);
  };

  it("is not foreign when the import is marked", async () => {
    expect(await analyze("{ source: ../contract/telo.yaml, reexport: true }")).not.toContain("MIGRATION_KIND_FOREIGN");
  });

  it("is foreign when the import is not marked", async () => {
    expect(await analyze("../contract/telo.yaml")).toContain("MIGRATION_KIND_FOREIGN");
  });
});

describe("one selection per library", () => {
  it("answers a library's re-exports once while the graph is unchanged", async () => {
    const graph = await load();
    const backend = [...graph.modules.values()].find((m) => moduleNameOf(m) === "AcmeMemory")!;
    expect(libraryReexports(graph, backend)).toBe(libraryReexports(graph, backend));
    expect(graphReexports(graph).get(backend)).toBe(libraryReexports(graph, backend));
  });

  it("reads again once a module of the graph is replaced", async () => {
    const graph = await load();
    const backend = [...graph.modules.values()].find((m) => moduleNameOf(m) === "AcmeMemory")!;
    const first = libraryReexports(graph, backend);
    graph.modules.set(backend.owner.source, { ...backend, owner: { ...backend.owner, manifests: [...backend.owner.manifests] } });
    expect(libraryReexports(graph, graph.modules.get(backend.owner.source)!)).not.toBe(first);
  });

  it("reads again after documents are rewritten in place and forgotten", async () => {
    const graph = await load();
    const backend = [...graph.modules.values()].find((m) => moduleNameOf(m) === "AcmeMemory")!;
    const first = libraryReexports(graph, backend);
    forgetReexports(graph);
    expect(libraryReexports(graph, backend)).not.toBe(first);
  });
});
