import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

// A named shape's schema AJV refuses is reported where it is written. Its id
// resolves to a schema accepting anything — never to the refused schema, which a
// read of the id would compile and throw on with no place to point at.
describe("a named shape AJV refuses", () => {
  it("stands as a schema accepting anything", () => {
    const defs = new DefinitionRegistry();
    const id = "telo:Acme/Turn";
    defs.registerNamedTypeSchema(id, { type: "array", items: "Call" });
    expect(defs.hasSchemaId(id)).toBe(true);
    expect(defs.schemaForId(id)).toEqual({});
  });

  const SHAPES = `kind: Telo.Library
metadata: { name: Shapes, version: 0.1.0 }
exports:
  resources: [Turn]
---
kind: Telo.JsonSchema
metadata: { name: Turn }
schema:
  type: array
  items: Call
`;
  const ENTRY = `kind: Telo.Library
metadata: { name: Entry, version: 0.1.0 }
imports:
  Sh: ../shapes/telo.yaml
---
kind: Telo.Definition
metadata: { name: Producer }
capability: Telo.Invocable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    outputType:
      x-telo-ref: { kind: Telo.Type, use: schema }
    outputs:
      type: object
      x-telo-eval: runtime
      x-telo-value-schema-from: outputType
---
kind: Self.Producer
metadata: { name: producer }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      turn: !ref Sh.Turn
outputs:
  turn: { anything: true }
`;

  async function analyzeEntry(entry: string) {
    const files: Record<string, string> = { "/shapes/telo.yaml": SHAPES, "/entry/telo.yaml": ENTRY };
    const source: ManifestSource = {
      supports: () => true,
      async read(url: string) {
        const text = files[url];
        if (text === undefined) throw new Error(`File not found: ${url}`);
        return { text, source: url };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
    };
    const graph = await new Loader([source]).loadGraph(entry, { desugarImports: true });
    return new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
      .map((d) => [d.code, d.data?.path]);
  }

  it("is refused once, at the shape", async () => {
    expect(await analyzeEntry("/shapes/telo.yaml")).toEqual([["SCHEMA_VIOLATION", "schema.items"]]);
  });

  it("resolves for its importer, which accepts any value reached through it", async () => {
    expect(await analyzeEntry("/entry/telo.yaml")).toEqual([]);
  });
});
