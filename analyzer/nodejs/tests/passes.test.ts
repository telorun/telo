import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * `x-telo-ref` `passes` — what a `use: call` slot's call passes, by input
 * member: a Relative JSON Pointer from the slot's value, or `{ inputs: }`, a
 * member of the inputs the declaring kind is called with. Refused at the kind
 * as `X_TELO_REF_INVALID_PASSES`; a member it names counts as passed by the
 * holder at every call site.
 */

interface Variant {
  readonly dial?: string;
  readonly panel?: string;
  readonly rack?: string;
  /** How the input contracts of the knob and the rack are written. */
  readonly contract?: "wrapped" | "named";
}

const KNOB_INPUTS = "{ type: object, additionalProperties: false, required: [shape], properties: { shape: { type: object } } }";
const RACK_INPUTS = `{
    type: object,
    additionalProperties: false,
    required: [shape, bin],
    properties:
      {
        shape: { type: object },
        bin: { type: object, additionalProperties: false, properties: { shapes: { type: object, additionalProperties: false, properties: { edit: { type: object } } } } },
      },
  }`;

const contract = (form: Variant["contract"], name: string, schema: string): string =>
  form === "wrapped" ? `\n  kind: Telo.JsonSchema\n  schema: ${schema}` : form === "named" ? ` !ref ${name}` : ` ${schema}`;

const KINDS = (v: Variant = {}) => `kind: Telo.JsonSchema
metadata: { name: KnobInputs }
schema: ${KNOB_INPUTS}
---
kind: Telo.JsonSchema
metadata: { name: RackInputs }
schema: ${RACK_INPUTS}
---
kind: Telo.Definition
metadata: { name: Bin }
capability: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    shapes:
      type: object
      additionalProperties: false
      properties:
        edit: { x-telo-ref: { kind: Telo.Type, use: schema } }
---
kind: Telo.Definition
metadata: { name: Feed }
capability: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    bin: { x-telo-ref: { kind: Self.Bin, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Knob }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:${contract(v.contract, "KnobInputs", KNOB_INPUTS)}
schema: { type: object, additionalProperties: false, properties: { property: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Rack }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:${contract(v.contract, "RackInputs", RACK_INPUTS)}
schema:
  type: object
  additionalProperties: false
  properties:
    slots:
      type: array
      items:
        type: object
        additionalProperties: false
        properties:
          knob: { x-telo-ref: { kind: Self.Knob, use: call, passes: ${v.rack ?? "{ shape: { inputs: /bin/shapes/edit } }"} } }
---
kind: Telo.Definition
metadata: { name: Panel }
capability: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    feed: { x-telo-ref: { kind: Self.Feed, use: dependency } }
    rack: { x-telo-ref: { kind: Self.Rack, use: call, passes: ${v.panel ?? "{ shape: 1/shape, bin: 1/feed/bin }"} } }
---
kind: Telo.Definition
metadata: { name: Dial }
capability: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    shape: { x-telo-ref: { kind: Telo.Type, use: schema } }
    knobs:
      type: array
      items:
        anyOf:
          - { type: string }
          - x-telo-ref: { kind: Self.Knob, use: call, passes: ${v.dial ?? "{ shape: 2/shape }"} }
`;

const RESOURCES = `---
kind: Telo.JsonSchema
metadata: { name: Item }
schema: { type: object, properties: { title: { type: string } } }
---
kind: App.Bin
metadata: { name: items }
shape: !ref Item
shapes: { edit: !ref Item }
---
kind: App.Panel
metadata: { name: panel }
shape: !ref Item
feed: { kind: App.Feed, bin: !ref items }
rack:
  kind: App.Rack
  slots:
    - knob: { kind: App.Knob, property: title }
---
kind: App.Dial
metadata: { name: dial }
shape: !ref Item
knobs:
  - title
  - { kind: App.Knob, property: title }
`;

const filesSource = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function findings(variant: Variant = {}) {
  const files = {
    "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
---
${KINDS(variant)}${RESOURCES}`,
  };
  const graph = await new Loader([filesSource(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, d.data?.path, d.message] as const);
}

describe("x-telo-ref passes", () => {
  it("accepts a location reaching a declared knob, past reference slots, and counts each member as passed", async () => {
    expect(await findings()).toEqual([]);
    expect(await findings({ panel: "{ shape: 1/shape, bin: 1/feed/bin/shapes }" })).toEqual([]);
  });

  it.each([["wrapped"], ["named"]] as const)("reads a %s input contract as the inline one is: accepted where it declares, refused where closed", async (form) => {
    expect(await findings({ contract: form })).toEqual([]);
    const refused = await findings({ contract: form, dial: "{ shpae: 2/shape }" });
    expect(refused.map(([code, at]) => [code, at])).toEqual([["X_TELO_REF_INVALID_PASSES", "schema.properties.knobs.items.anyOf[1].x-telo-ref.passes.shpae"]]);
    const missing = await findings({ contract: form, rack: "{ shape: { inputs: /bin/shapes/edi } }" });
    expect(missing.map(([code, at]) => [code, at])).toEqual([["X_TELO_REF_INVALID_PASSES", "schema.properties.slots.items.properties.knob.x-telo-ref.passes.shape"]]);
  });

  it.each([
    ["an { inputs: } pointer naming a member the kind's inputType lacks", { rack: "{ shape: { inputs: /bin/shapes/edi } }" }, "Rack", "schema.properties.slots.items.properties.knob.x-telo-ref.passes.shape", "inputType' declares nothing at '/bin/shapes/edi'"],
    ["a relative pointer reaching no knob", { dial: "{ shape: 2/shpae }" }, "Dial", "schema.properties.knobs.items.anyOf[1].x-telo-ref.passes.shape", "'/shpae' names nothing"],
    ["a relative pointer climbing above the kind document", { dial: "{ shape: 3/shape }" }, "Dial", "schema.properties.knobs.items.anyOf[1].x-telo-ref.passes.shape", "it climbs 3 levels"],
    ["a pointer reaching nothing past a reference slot", { panel: "{ shape: 1/shape, bin: 1/feed/bi }" }, "Panel", "schema.properties.rack.x-telo-ref.passes.bin", "'/feed/bi' names nothing"],
    ["a member key the slot kind's closed inputType does not declare", { dial: "{ shpae: 2/shape }" }, "Dial", "schema.properties.knobs.items.anyOf[1].x-telo-ref.passes.shpae", "declaring no member 'shpae'"],
    ["a location that is neither form", { dial: "{ shape: shape }" }, "Dial", "schema.properties.knobs.items.anyOf[1].x-telo-ref.passes.shape", "neither a Relative JSON Pointer"],
  ])("refuses, at the kind and nowhere else, %s", async (_, variant, kind, path, reason) => {
    const found = await findings(variant);
    expect(found.map(([code, at]) => [code, at])).toEqual([["X_TELO_REF_INVALID_PASSES", path]]);
    expect(found[0]![2]).toContain(`Telo.Definition '${kind}': x-telo-ref at`);
    expect(found[0]![2]).toContain(reason);
  });
});
