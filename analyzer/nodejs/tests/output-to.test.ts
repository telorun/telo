import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * `x-telo-ref` `outputTo: { slot, member, from? }` — at the kind, a pointer
 * naming a sibling reference slot and a `from` that is a JSON Pointer; at each
 * resource, the value at `from` in a source slot's output (the whole output
 * without one), null removed, fitting the named member of the sibling slot's
 * target's input.
 */

const KINDS = (outputTo = "{ slot: /verifier, member: presentation }") => `kind: Telo.Definition
metadata: { name: Verifier }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:
  type: object
  properties:
    presentation:
      type: object
      required: [token]
      properties: { token: { type: string } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: TokenSource }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType:
  type: [object, "null"]
  required: [token]
  properties: { token: { type: string } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: BasicSource }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType:
  type: [object, "null"]
  required: [basic]
  properties: { basic: { type: object } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Server }
capability: Telo.Service
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    entries:
      type: array
      items:
        type: object
        additionalProperties: false
        properties:
          verifier: { x-telo-ref: { kind: Self.Verifier, use: call } }
          note: { type: string }
          from:
            x-telo-ref: { kind: [Self.TokenSource, Self.BasicSource], use: call, outputTo: ${outputTo} }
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

const tokenItem = (token: string) => `{ type: object, required: [token], properties: { token: { type: ${token} } } }`;
const streamOf = (item: string) => `{ x-telo-type: { name: Telo.Stream, of: ${item} } }`;

async function findings(body: string, outputTo?: string) {
  const files = {
    "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
---
${KINDS(outputTo)}${body}`,
  };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, d.data?.path, d.message] as const);
}

describe("x-telo-ref outputTo", () => {
  it("accepts a source whose output, null removed, fits the member", async () => {
    const found = await findings(`---
kind: App.Server
metadata: { name: server }
entries:
  - verifier: { kind: App.Verifier }
    from: { kind: App.TokenSource }
`);
    expect(found).toEqual([]);
  });

  it("refuses a source the verifier cannot take, at the source", async () => {
    const found = await findings(`---
kind: App.Verifier
metadata: { name: jwt }
---
kind: App.Server
metadata: { name: server }
entries:
  - verifier: !ref jwt
    from: { kind: App.BasicSource }
`);
    expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_INPUTS_MISMATCH", "entries[0].from"]]);
    expect(found[0]![2]).toContain("App.Verifier 'jwt'");
    expect(found[0]![2]).toContain("'presentation' input");
  });

  it.each([
    ["names nothing in the enclosing object", "{ slot: /verifyer, member: presentation }", "declares nothing at '/verifyer'"],
    ["names the slot itself", "{ slot: /from, member: presentation }", "'/from' names the slot itself"],
    ["names a field that is no reference slot", "{ slot: /note, member: presentation }", "'/note' is not a reference slot"],
    ["is not { slot, member }", "{ slot: verifier }", "it must be '{ slot: <JSON Pointer"],
    ["carries another key", "{ slot: /verifier, member: presentation, via: x }", "it carries 'via'"],
  ])("refuses, at the kind, an outputTo that %s", async (_, outputTo, reason) => {
    const found = await findings("", outputTo);
    expect(found.map(([code, path]) => [code, path])).toEqual([
      ["X_TELO_REF_INVALID_OUTPUT_TO", "schema.properties.entries.items.properties.from.x-telo-ref.outputTo"],
    ]);
    expect(found[0]![2]).toContain(reason);
  });

  it("leaves the target's contract to the declaration: a member a kind of the target slot does not declare is no kind finding", async () => {
    expect(await findings("", "{ slot: /verifier, member: credential }")).toEqual([]);
  });

  it.each([
    ["a stream", (item: string) => streamOf(item)],
    ["the stream branch of a union with a list", (item: string) => `{ anyOf: [{ type: array, items: ${item} }, ${streamOf(item)}] }`],
  ])("compares a stream with %s by its item", async (_, member) => {
    const body = (token: string) => `---
kind: Telo.Definition
metadata: { name: StreamVerifier }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: { type: object, properties: { presentation: ${member(tokenItem("string"))} } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: StreamSource }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType: ${streamOf(tokenItem(token))}
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: StreamServer }
capability: Telo.Service
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    verifier: { x-telo-ref: { kind: Self.StreamVerifier, use: call } }
    from: { x-telo-ref: { kind: Self.StreamSource, use: call, outputTo: { slot: /verifier, member: presentation } } }
---
kind: App.StreamServer
metadata: { name: server }
verifier: { kind: App.StreamVerifier }
from: { kind: App.StreamSource }
`;
    expect(await findings(body("string"))).toEqual([]);
    const found = await findings(body("integer"));
    expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_INPUTS_MISMATCH", "from"]]);
    expect(found[0]![2]).toContain("token");
  });

  it("counts the member it fills as passed by the holder of a slot pairing no argument map", async () => {
    const body = (outputTo: string) => `---
kind: Telo.Definition
metadata: { name: Sink }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: { type: object, required: [time, items], properties: { time: { type: string }, items: { type: array } } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Feed }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType: { type: array }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Recorder }
capability: Telo.Runnable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    source: { x-telo-ref: { kind: Self.Feed, use: call, outputTo: ${outputTo} } }
    record: { x-telo-ref: { kind: Self.Sink, use: call, inputType: { type: object, properties: { time: { type: string } } } } }
---
kind: App.Recorder
metadata: { name: recorder }
source: { kind: App.Feed }
record: { kind: App.Sink }
`;
    expect(await findings(body("{ slot: /record, member: items }"))).toEqual([]);
    const unfed = (await findings(body("{ slot: /record, member: time }"))).filter(([code]) => code === "CONTRACT_SLOT_INPUTS_UNSATISFIABLE");
    expect(unfed.map(([, path, message]) => [path, message.includes("requires 'items'")])).toEqual([["record", true]]);
  });
  it("follows a member's document-local reference in the target's contract", async () => {
    const body = (token: string) => `---
kind: Telo.Definition
metadata: { name: LocalVerifier }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType:
  type: object
  properties: { presentation: { $ref: "#/$defs/Presentation" } }
  $defs: { Presentation: ${tokenItem("string")} }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: LocalSource }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType: ${tokenItem(token)}
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: LocalServer }
capability: Telo.Service
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    verifier: { x-telo-ref: { kind: Self.LocalVerifier, use: call } }
    from: { x-telo-ref: { kind: Self.LocalSource, use: call, outputTo: { slot: /verifier, member: presentation } } }
---
kind: App.LocalServer
metadata: { name: server }
verifier: { kind: App.LocalVerifier }
from: { kind: App.LocalSource }
`;
    expect(await findings(body("string"))).toEqual([]);
    expect((await findings(body("integer"))).map(([code, path]) => [code, path])).toEqual([["CONTRACT_INPUTS_MISMATCH", "from"]]);
  });

  describe("from", () => {
    const body = (from: string) => `---
kind: Telo.Definition
metadata: { name: EnvelopeVerifier }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: { type: object, required: [presentation], properties: { presentation: ${tokenItem("string")} } }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: EnvelopeSource }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
outputType:
  type: object
  required: [credential]
  properties:
    credential: ${tokenItem("string")}
    fallback: ${tokenItem("string")}
    count: { type: integer }
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: EnvelopeServer }
capability: Telo.Service
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    verifier: { x-telo-ref: { kind: Self.EnvelopeVerifier, use: call } }
    from: { x-telo-ref: { kind: Self.EnvelopeSource, use: call, outputTo: { slot: /verifier, member: presentation, from: ${from} } } }
---
kind: App.EnvelopeServer
metadata: { name: server }
verifier: { kind: App.EnvelopeVerifier }
from: { kind: App.EnvelopeSource }
`;

    it("hands over the value the pointer names", async () => {
      expect(await findings(body("/credential"))).toEqual([]);
    });

    it.each([
      ["a pointer the output does not hold", "/missing", "declares nothing at '/missing'"],
      ["a value the output may lack, where the target requires the member", "/fallback", "may lack '/fallback'"],
      ["a value the member cannot take", "/count", "'/count' what"],
      ["the whole output, for an empty pointer", '""', "token"],
    ])("refuses, at the source, %s", async (_, from, reason) => {
      const found = await findings(body(from));
      expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_INPUTS_MISMATCH", "from"]]);
      expect(found[0]![2]).toContain(reason);
    });

    it("refuses, at the kind, a from that is no JSON Pointer", async () => {
      const found = await findings("", "{ slot: /verifier, member: presentation, from: credential }");
      expect(found.map(([code, path]) => [code, path])).toEqual([
        ["X_TELO_REF_INVALID_OUTPUT_TO", "schema.properties.entries.items.properties.from.x-telo-ref.outputTo"],
      ]);
      expect(found[0]![2]).toContain(`its 'from' "credential" is no JSON Pointer`);
    });
  });
});
