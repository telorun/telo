import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/**
 * An expression passed as an input of a call whose contract is the type its
 * target names (`x-telo-value-schema-from`), where that type holds a union of
 * named shapes: judged by what the expression reads, never by its stand-in.
 */
const shape = (name: string, tag: string, member: string) =>
  `---
kind: Telo.JsonSchema
metadata: { name: ${name} }
schema: { type: object, additionalProperties: false, required: [type, ${member}], properties: { type: { const: ${tag} }, ${member}: { type: string } } }
`;

const APPLICATION = `kind: Telo.Application
metadata: { name: Acme }
${shape("Letter", "letter", "to")}${shape("Hook", "hook", "url")}${shape("Fax", "fax", "line")}---
kind: Telo.JsonSchema
metadata: { name: Route }
schema:
  type: object
  required: [name, channel, copies]
  properties:
    name: { type: string }
    channel: { anyOf: [{ $ref: "telo://Self/Letter" }, { $ref: "telo://Self/Hook" }] }
    copies: { type: array, minItems: 1, items: { anyOf: [{ $ref: "telo://Self/Letter" }, { $ref: "telo://Self/Hook" }] } }
---
kind: Telo.Definition
metadata: { name: Send }
extends: Telo.Operation
controllers: ["pkg:npm/@acme/kinds@1.0.0#send"]
inputType: { type: object, x-telo-value-schema-from: model }
schema: { type: object, additionalProperties: false, properties: { model: { x-telo-ref: { kind: Telo.Type, use: schema } } } }
---
kind: Telo.Sequence
metadata: { name: relay }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [route, fax]
    properties: { route: { $ref: "telo://Self/Route" }, fax: { $ref: "telo://Self/Fax" } }
steps:
  - name: send
    invoke: { kind: Self.Send, model: !ref Route }
    inputs: INPUTS
`;

async function findings(inputs: string): Promise<string[]> {
  const loaded = await loadGenerated("union-argument-stand-in.yaml", APPLICATION.replace("INPUTS", inputs));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}`);
}

describe("an expression at an input typed as a union of named shapes", () => {
  it("passes where it reads that same union, whole or as a list's item", async () => {
    expect(
      await findings(`{ name: a, channel: !cel "inputs.route.channel", copies: [!cel "inputs.route.channel"] }`),
    ).toEqual([]);
  });

  it("is refused once, by what it reads, where no alternative takes it", async () => {
    expect(await findings(`{ name: a, channel: !cel "inputs.fax", copies: !cel "inputs.route.copies" }`)).toEqual([
      "CEL_TYPE_ERROR steps[0].inputs.channel",
    ]);
  });

  it("leaves a literal beside it judged", async () => {
    expect(
      await findings(`{ name: a, channel: { type: letter, to: x, tu: !cel "inputs.route.name" }, copies: [!cel "inputs.route.channel"] }`),
    ).toEqual(["CONTRACT_INPUTS_MISMATCH steps[0].inputs.channel"]);
  });
});
