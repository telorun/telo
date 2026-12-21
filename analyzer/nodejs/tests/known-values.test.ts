import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ResourceManifest } from "@telorun/sdk";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";
import type { ManifestAnalysis } from "../src/manifest-analysis.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

// What an editor is offered at a field. `VALUE_UNKNOWN` and the annotation's
// strict half are pinned by `analyzer/check-conformance/` (`known-values-*`).

const APP = join(ROOT, "analyzer/nodejs/tests/__fixtures__/known-values/telo.yaml");

const KNOWN = [
  { value: "notes.read", description: "Read every note" },
  { value: "notes.write", description: { text: "Create notes", context: "permission" } },
  { value: "notes.admin" },
];

let analysis: ManifestAnalysis;
let manifests: ResourceManifest[];

const named = (name: string) =>
  manifests.find((m) => m.metadata?.name === name && (m.metadata as { module?: string }).module === "KnownQueryApp")!;

beforeAll(async () => {
  const loaded = await loadFile(APP);
  manifests = loaded.manifests;
  const registry = new AnalysisRegistry();
  const diagnostics = new StaticAnalyzer().analyze(manifests, { moduleDocuments: loaded.moduleDocuments }, registry);
  expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  analysis = registry.analysisOf(manifests);
});

describe("knownValuesAt", () => {
  it("answers a resource's own field from the map its pointer reaches across a reference", () => {
    expect(analysis.knownValuesAt(named("policy"), ["fallback"])).toEqual(KNOWN);
  });

  it("answers a call's argument from the callee its contract's pointer is read from", () => {
    expect(analysis.knownValuesAt(named("gate"), ["inputs", "action"])).toEqual(KNOWN);
  });

  it("answers nothing at a field declaring no known values", () => {
    expect(analysis.knownValuesAt(named("policy"), ["label"])).toEqual([]);
  });
});

// A slot naming an abstract crosses into every kind assignable to it; the
// Rust analyzer reads no merge-form kind's map, so this half is pinned here.
describe("a pointer crossing a slot that names an abstract", () => {
  const app = (pointer: string, handler: string) => `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.Abstract
metadata: { name: Registry }
extends: Telo.Provider
schema: { type: object, properties: { label: { type: string } } }
---
kind: Telo.Definition
metadata: { name: LocalRegistry }
extends: Self.Registry
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  properties: { handlers: { type: object, default: {}, additionalProperties: { type: object } } }
---
kind: Telo.Definition
metadata: { name: RemoteRegistry }
extends: Self.Registry
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema: { type: object, properties: {} }
---
kind: Telo.Definition
metadata: { name: Save }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  properties:
    registry: { x-telo-ref: { kind: Self.Registry, use: dependency } }
    handler: { type: string, x-telo-known-values: { keysOf: ${pointer} } }
---
kind: App.LocalRegistry
metadata: { name: local }
handlers: { article: {} }
---
kind: App.Save
metadata: { name: save }
registry: !ref local
handler: ${handler}
`;
  const source = (text: string): ManifestSource => ({
    supports: () => true,
    async read(url: string) {
      if (url !== "/app/telo.yaml") throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  });
  const errors = async (pointer: string, handler: string) => {
    const graph = await new Loader([source(app(pointer, handler))]).loadGraph("/app/telo.yaml", { desugarImports: true });
    return new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
      .filter((d) => d.severity === 1)
      .map((d) => [d.code, d.data?.path]);
  };

  it("checks a literal against the map of the kind the reference reaches", async () => {
    expect(await errors("/registry/handlers", "article")).toEqual([]);
    expect(await errors("/registry/handlers", "artcle")).toEqual([["VALUE_UNKNOWN", "handler"]]);
  });

  it("refuses the annotation where no assignable kind declares the pointer", async () => {
    expect(await errors("/registry/routes", "article")).toEqual([
      ["SCHEMA_VIOLATION", "schema.properties.handler.x-telo-known-values"],
    ]);
  });
});
