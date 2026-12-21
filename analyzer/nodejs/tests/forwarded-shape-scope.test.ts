import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A declaration of a library that an exported instance's reference slot leads
 * to crosses into an importer's analysis beside it, and its expressions are
 * judged in the library's own scope — its `variables`, not the importer's.
 */

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

const LIB = `kind: Telo.Library
metadata: { name: Lib, version: 0.1.0 }
variables:
  name: { type: string, default: crawl }
exports:
  resources: [store]
---
kind: Telo.Definition
metadata: { name: Ledger }
extends: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./x.mjs#Ledger
schema:
  type: object
  additionalProperties: false
  properties:
    label: { type: string }
---
kind: Telo.Definition
metadata: { name: Store }
extends: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./x.mjs#Store
schema:
  type: object
  additionalProperties: false
  properties:
    schema:
      x-telo-ref: { kind: Self.Ledger, use: dependency }
---
kind: Self.Ledger
metadata: { name: ledger }
label: !cel "variables.name"
---
kind: Self.Store
metadata: { name: store }
schema: !ref ledger
`;

const APP = `kind: Telo.Application
metadata: { name: App }
imports:
  Lib: ../lib/telo.yaml
variables:
  other: { type: string, env: OTHER, default: x }
---
kind: Telo.Value
metadata: { name: probe }
value: !cel "variables.other"
`;

describe("a library declaration reached through an exported instance", () => {
  it("reads the library's variables, not the importer's", async () => {
    const files = { "/lib/telo.yaml": LIB, "/app/telo.yaml": APP };
    const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
    const diagnostics = new StaticAnalyzer().analyze(
      flattenForAnalyzer(graph),
      { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) },
      new AnalysisRegistry(),
    );
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  });
});
