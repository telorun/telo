import { mergeTypeSchemas } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { contractDeclaresMember } from "../src/holder-members.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * What a reference slot's holder passes its target itself must be declared by
 * the target's resolved input contract (`CONTRACT_SLOT_INPUTS_UNDECLARED`);
 * closed, open and absent contracts are pinned by `tests/check-run-agreement.yaml`.
 */

describe("a contract declaring a member", () => {
  const shapes: Record<string, Record<string, any>> = {
    "telo:Lib/Time": { type: "object", properties: { time: { type: "string" } } },
  };
  const lookup = (id: string) => shapes[id];

  it.each([
    ["under properties", { type: "object", properties: { time: {} } }, true],
    ["by a pattern", { type: "object", patternProperties: { "^ti": {} } }, true],
    ["in an allOf part through a named shape", { allOf: [{ $ref: "telo:Lib/Time" }] }, true],
    ["in one branch of a union", { anyOf: [{ properties: { other: {} } }, { properties: { time: {} } }] }, true],
    ["through a local pointer", { $defs: { T: { properties: { time: {} } } }, allOf: [{ $ref: "#/$defs/T" }] }, true],
    ["nowhere, open", { type: "object" }, false],
    ["nowhere, closed", { type: "object", additionalProperties: false, properties: { other: {} } }, false],
  ])("is read %s", (_, contract, declares) => {
    expect(contractDeclaresMember(contract, "time", lookup)).toBe(declares);
  });

  it.each([["Tick", "Event"], ["Event", "Tick"]])("through a reference a shape shares with one extending it, with %s first", (...order) => {
    // Merged, the two hold one `$ref` object, naming a different `Payload` in each.
    const event = {
      type: "object",
      allOf: [{ $ref: "#/$defs/Payload" }],
      $defs: { Payload: { type: "object", properties: { record: {} } } },
    };
    const tick = mergeTypeSchemas([event, { type: "object", $defs: { Payload: { type: "object", properties: { at: {} } } } }]);
    const shared: Record<string, Record<string, any>> = { "telo:Lib/Event": event, "telo:Lib/Tick": tick };
    const contract = { anyOf: order.map((name) => ({ $ref: `telo:Lib/${name}` })) };
    expect(contractDeclaresMember(contract, "record", (id) => shared[id])).toBe(true);
  });

  it("is undecided where a reference on the way cannot be followed", () => {
    expect(contractDeclaresMember({ allOf: [{ $ref: "telo:Lib/Missing" }] }, "time", lookup)).toBeUndefined();
  });
});

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function findings(body: string) {
  const files = { "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\n---\n${body}` };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, d.data?.path, d.message] as const);
}

const sampler = (inputType: string, target: string) => `kind: Telo.JsonSchema
metadata: { name: Instant }
schema: { type: string, format: date-time }
---
kind: Telo.Definition
metadata: { name: Target }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: ${target}
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Sampler }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    source: { x-telo-ref: { kind: Telo.Operation, use: call, inputs: /inputs, inputType: ${inputType} } }
    inputs: { type: object, default: {} }
---
kind: App.Sampler
metadata: { name: sampler }
source: { kind: App.Target }
`;

describe("the members a slot's holder passes", () => {
  it("reads a member the slot's inputType types by a named shape, as its outputType reads one", async () => {
    const found = await findings(
      sampler("{ type: object, properties: { at: { $ref: telo://Self/Instant } } }", "{ type: object, properties: { at: { type: integer } } }"),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_INPUTS_MISMATCH", "source"]]);
    expect(found[0]![2]).toContain("is 'string', ");
  });

  it("gives no verdict where the target's contract names a shape that does not resolve", async () => {
    const found = await findings(sampler("{ type: object, properties: { at: { type: string } } }", "{ $ref: telo://Self/Missing }"));
    expect(found.filter(([code]) => code === "CONTRACT_SLOT_INPUTS_UNDECLARED")).toEqual([]);
  });
});

describe("a fed member another field reads too (outputTo.alsoReadBy)", () => {
  const app = (item: string, handler = "{ type: object, properties: { page: { type: object } } }", application = "") => `kind: Telo.Application
metadata: { name: App }
${application}---
kind: Telo.Definition
metadata: { name: Handler }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: ${handler}
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Extract }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType: { type: object, required: [id], properties: { id: { type: string } } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Site }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    pages:
      type: array
      items:
        type: object
        additionalProperties: false
        properties:
          extract: { x-telo-ref: { kind: Self.Extract, use: dependency, outputTo: { slot: /handler, member: record, alsoReadBy: /links } } }
          links:
            type: [array, "null"]
            x-telo-eval: runtime
            x-telo-context: { type: object, properties: { record: { x-telo-context-ref-from: extract/outputType } } }
          handler: { x-telo-ref: { kind: Self.Handler, use: trigger.inbound, inputType: { type: object, properties: { page: { type: object } } } } }
---
kind: App.Site
metadata: { name: site }
pages:
  - ${item}
`;
  const judged = async (text: string) => {
    const graph = await new Loader([source({ "/app/telo.yaml": text })]).loadGraph("/app/telo.yaml", { desugarImports: true });
    return new StaticAnalyzer().analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) }).filter((d) => d.severity === 1);
  };
  const codes = async (...args: Parameters<typeof app>) => (await judged(app(...args))).map((d) => [d.code, d.data?.path]);
  const LINKED = "{ extract: { kind: App.Extract }, links: !cel '[record.id]', handler: { kind: App.Handler } }";

  it("accepts a target not declaring it while that field holds a value", async () => {
    expect(await codes(LINKED)).toEqual([]);
  });

  it.each([
    ["is absent", "{ extract: { kind: App.Extract }, handler: { kind: App.Handler } }"],
    ["is null", "{ extract: { kind: App.Extract }, links: null, handler: { kind: App.Handler } }"],
  ])("refuses the target while that field %s, offering to leave the source out", async (_, item) => {
    const found = await judged(app(item));
    expect(found.map((d) => [d.code, d.data?.path])).toEqual([["CONTRACT_SLOT_INPUTS_UNDECLARED", "pages[0].handler"]]);
    expect(found[0]!.message).toContain("or leave 'extract' out: with nothing written at '/links', nothing else reads its output.");
  });

  it("still holds the output to the member of a target declaring it", async () => {
    expect(await codes(LINKED, "{ type: object, properties: { page: { type: object }, record: { type: object, properties: { id: { type: integer } } } } }")).toEqual([
      ["CONTRACT_INPUTS_MISMATCH", "pages[0].extract"],
    ]);
  });

  it("still refuses a target requiring what nobody passes", async () => {
    expect(await codes(LINKED, "{ type: object, required: [actor], properties: { page: { type: object }, actor: { type: string } } }")).toEqual([
      ["CONTRACT_SLOT_INPUTS_UNSATISFIABLE", "pages[0].handler"],
    ]);
  });

  it("judges each configuration by whether the field is written there", async () => {
    const item = "{ extract: { kind: App.Extract }, links: !if { if: !cel 'variables.follow', then: !cel '[record.id]', else: null }, handler: { kind: App.Handler } }";
    const found = await judged(app(item, undefined, "variables: { follow: { env: FOLLOW, type: boolean, default: true } }\n"));
    expect(found.map((d) => [d.code, d.data?.path, (d.data as { configurations?: unknown }).configurations])).toEqual([
      ["CONTRACT_SLOT_INPUTS_UNDECLARED", "pages[0].handler", [{ "variables.follow": false }]],
    ]);
  });
});
