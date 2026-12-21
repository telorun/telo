import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A `!ref` a templated kind's body entry writes to a shape another module
 * declares is read in the module that declares the shape: a referrer rule
 * comparing it with the schema a model names finds the same shape the top-level
 * spelling does.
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

const LIBRARY = `kind: Telo.Library
metadata: { name: Lib, version: 1.0.0 }
exports: { resources: [Tag, Other, Item] }
---
kind: Telo.JsonSchema
metadata: { name: Tag }
schema: { type: string }
---
kind: Telo.JsonSchema
metadata: { name: Other }
schema: { type: string }
---
kind: Telo.JsonSchema
metadata: { name: Item }
schema: { type: object, properties: { tag: { $ref: "telo://Self/Tag" } } }
`;

const APP = (valueModel: string) => `kind: Telo.Application
metadata: { name: App }
imports: { Lib: ./lib/telo.yaml }
---
kind: Telo.Definition
metadata: { name: Knob }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:
  type: object
  additionalProperties: false
  properties: { shape: { type: object } }
schema:
  type: object
  additionalProperties: false
  properties:
    property: { type: string }
    valueModel: { x-telo-ref: { kind: Telo.Type, use: schema } }
  x-telo-referrer-rules:
    - resolveInputs: [/shape]
      condition: !cel "inputs.shape.properties[self.property]['$ref'] == self.valueModel['$ref']"
      code: KNOB_MISMATCH
      message: enters a property that is not the shape its valueModel names.
---
kind: Telo.Definition
metadata: { name: Frame }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    knobs: { type: array, items: { x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: 2/shape } } } }
---
kind: Telo.Definition
metadata: { name: Wrapped }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: {} }
resources:
  - kind: Self.Frame
    metadata: { name: frame }
    shape: !ref Lib.Item
    knobs:
      - { kind: Self.Knob, property: tag, valueModel: !ref ${valueModel} }
  - { kind: Telo.Value, metadata: { name: real }, value: ok }
invoke: !ref real
---
kind: Self.Wrapped
metadata: { name: wrapped }
`;

async function findings(valueModel: string) {
  const files = { "/app/telo.yaml": APP(valueModel), "/app/lib/telo.yaml": LIBRARY };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return (await analyzeLoadedGraph(graph, {})).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code}: ${(d.data as { rule?: string } | undefined)?.rule ?? ""}`);
}

describe("a referrer rule over a body entry naming another module's shape", () => {
  it("holds for the shape the model's property names", async () => {
    expect(await findings("Lib.Tag")).toEqual([]);
  });

  it("refuses another shape", async () => {
    expect(await findings("Lib.Other")).toEqual(expect.arrayContaining(["REFERRER_RULE_VIOLATED: KNOB_MISMATCH"]));
  });
});
