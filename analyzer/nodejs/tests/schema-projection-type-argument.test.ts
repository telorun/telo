import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A projection written inside a value type's schema-valued argument — the
 * element of a stream — is resolved like one written anywhere else in a
 * contract, so the stream's items carry the projected shape to every reader.
 */

const LIBRARY = `kind: Telo.Library
metadata: { name: Acme, version: 0.1.0 }
---
kind: Telo.Definition
metadata: { name: Feed }
capability: Telo.Invocable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
x-telo-schema-projection: { entries: /fields, key: type }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [records]
    properties:
      records:
        x-telo-type: { name: Telo.Stream, of: { x-telo-schema-projection-from: "" } }
schema:
  type: object
  properties:
    fields:
      type: object
      additionalProperties:
        type: object
        properties:
          type:
            type: string
            x-telo-schema-map:
              text: { type: string }
              url: { x-telo-type: Telo.Url }
---
kind: Telo.Definition
metadata: { name: Take }
capability: Telo.Invocable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      misspelt:
        x-telo-type: { name: Telo.Stream, of: { type: object, required: [lcoation] } }
      mistyped:
        x-telo-type:
          name: Telo.Stream
          of: { type: object, required: [location], properties: { location: { x-telo-type: Telo.Timestamp } } }
      exact:
        x-telo-type:
          name: Telo.Stream
          of: { type: object, required: [location], properties: { location: { x-telo-type: Telo.Url } } }
---
kind: Telo.Definition
metadata: { name: Flow }
capability: Telo.Runnable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
---
kind: Self.Flow
metadata: { name: flow }
steps:
  - name: read
    invoke:
      kind: Self.Feed
      fields:
        location: { type: url }
        title: { type: text }
  - name: take
    invoke: { kind: Self.Take }
    inputs:
`;

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

/** The errors passing the read step's records as the `Take` input `input` reports. */
async function errors(input: string): Promise<Array<[string, unknown, string]>> {
  const files = { "/lib/telo.yaml": `${LIBRARY}      ${input}: !cel "steps.read.result.records"\n` };
  const graph = await new Loader([source(files)]).loadGraph("/lib/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, d.data?.path, d.message]);
}

describe("a projection inside a stream's element", () => {
  it("types each item from the declaration's own entries, through the map", async () => {
    expect(await errors("misspelt")).toEqual([
      ["CEL_TYPE_ARGUMENT_MISMATCH", "steps[1].inputs.misspelt", expect.stringContaining("<of>/lcoation: required by target but missing from source")],
    ]);
    expect(await errors("mistyped")).toEqual([
      [
        "CEL_TYPE_ARGUMENT_MISMATCH",
        "steps[1].inputs.mistyped",
        expect.stringContaining("<of>/location: value type mismatch — source is 'Telo.Url', target expects 'Telo.Timestamp'"),
      ],
    ]);
    expect(await errors("exact")).toEqual([]);
  });
});
