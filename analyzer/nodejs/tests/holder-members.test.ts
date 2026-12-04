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
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: ${target}
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Sampler }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    source: { x-telo-ref: { kind: Telo.Executable, use: call, inputs: /inputs, inputType: ${inputType} } }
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
