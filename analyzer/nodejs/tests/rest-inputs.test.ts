import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * `x-telo-ref` `restInputs: data`: the target inputs the holder does not pass
 * and no map fills arrive per call as data — never unsatisfiable, always
 * serializable. Both halves are pinned by `tests/check-run-agreement.yaml`.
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

async function findings(body: string) {
  const files = { "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\n---\n${body}` };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, d.data?.path, d.message] as const);
}

const STREAM = "{ x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }";

/** A holder calling its source with `time`, its slot annotated `annotation`
 *  beside `inputType`, and a target whose contract is `target`. */
const holder = (annotation: string, target: string, slot = "{ kind: App.Target }", extra = "") => `kind: Telo.Definition
metadata: { name: Target }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
inputType: ${target}
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Holder }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  additionalProperties: false
  properties:
    source: { x-telo-ref: { kind: Telo.Executable, use: call, inputType: { type: object, properties: { time: { type: string } } }${annotation} } }
    inputs: { type: object, default: {} }
---
kind: App.Holder
metadata: { name: holder }
source: ${slot}
${extra}`;

const REQUIRES_THRESHOLD =
  "{ type: object, required: [time, threshold], properties: { time: { type: string }, threshold: { type: number } } }";

describe("a slot declaring restInputs: data", () => {
  it("leaves a required input the holder does not pass to per-call data", async () => {
    expect(await findings(holder(", restInputs: data", REQUIRES_THRESHOLD))).toEqual([]);
  });

  it("is unsatisfiable without the key", async () => {
    const found = await findings(holder("", REQUIRES_THRESHOLD));
    expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_SLOT_INPUTS_UNSATISFIABLE", "source"]]);
  });

  it("still refuses a holder member the target does not declare", async () => {
    const found = await findings(holder(", restInputs: data", "{ type: object, required: [threshold], properties: { threshold: { type: number } } }"));
    expect(found.map(([code, path]) => [code, path])).toEqual([["CONTRACT_SLOT_INPUTS_UNDECLARED", "source"]]);
  });

  it("refuses a remaining member holding a live value, naming its path", async () => {
    const found = await findings(
      holder(", restInputs: data", `{ type: object, properties: { time: { type: string }, body: { type: object, properties: { parts: ${STREAM} } } } }`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_NOT_SERIALIZABLE", "source"]]);
    expect(found[0]![2]).toContain("holds a live Telo.Stream at /body/parts");
  });

  it("judges a map-paired slot the same way: a missing input is data, a live one refused", async () => {
    const found = await findings(
      holder(
        ", inputs: /inputs, restInputs: data",
        `{ type: object, required: [time, threshold, body], properties: { time: { type: string }, threshold: { type: number }, body: ${STREAM} } }`,
        "{ kind: App.Target }",
        "inputs: { threshold: 3 }",
      ),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_NOT_SERIALIZABLE", "source"]]);
    expect(found[0]![2]).toContain("at /body");
  });

  it("refuses a value naming no source", async () => {
    const found = await findings(holder(", restInputs: rows", REQUIRES_THRESHOLD));
    expect(found.map(([code, path]) => [code, path])).toContainEqual(["X_TELO_REF_INVALID_REST_INPUTS", "schema.properties.source"]);
  });
});
