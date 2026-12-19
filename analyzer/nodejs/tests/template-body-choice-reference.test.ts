import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A choice at a reference slot of a template body entry, placed per
 * configuration beside a body whose entry holds an inline declaration: an
 * instance holding the reference forwards it, one leaving it out takes the
 * body's own fallback, and each referent is held to the slot's kind.
 */

const KINDS = (fallback: string) => `kind: Telo.Definition
metadata: { name: Inner }
extends: Telo.Operation
schema:
  type: object
  required: [target]
  properties:
    target: { x-telo-ref: { kind: Telo.Operation, use: call } }
resources:
  - kind: Telo.Sequence
    metadata: { name: call }
    steps:
      - { name: run, invoke: !cel "self.target" }
      - { name: done, invoke: { kind: Telo.Value, value: done } }
    outputs: !cel "steps.run.result"
invoke: !ref call
---
kind: Telo.Definition
metadata: { name: Wrapper }
extends: Telo.Operation
schema:
  type: object
  properties:
    target: { x-telo-ref: { kind: Telo.Operation, use: call } }
resources:
  - kind: Self.Inner
    metadata: { name: inner }
    target: !if
      if: !cel "has(self.target)"
      then: !cel "self.target"
      else: !ref fallback
invoke: !ref inner
---
${fallback}
---
kind: Telo.Value
metadata: { name: chosen }
value: chosen
---
kind: Telo.JsonSchema
metadata: { name: Shape }
schema: { type: string }
---
kind: Telo.Definition
metadata: { name: Box }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
`;

const VALUE_FALLBACK = "kind: Telo.Value\nmetadata: { name: fallback }\nvalue: fallback";

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function findings(consumers: string, fallback = VALUE_FALLBACK) {
  const files = { "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: Acme }\n---\n${KINDS(fallback)}${consumers}` };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, d.data?.resource?.name, d.data?.path]);
}

const CONSUMERS = `---
kind: Self.Wrapper
metadata: { name: withTarget }
target: !ref chosen
---
kind: Self.Wrapper
metadata: { name: withoutTarget }
`;

describe("a choice at a reference slot of a template body entry", () => {
  it("checks an instance holding the reference and one leaving it out", async () => {
    expect(await findings(CONSUMERS)).toEqual([]);
  });

  it("holds the instance's referent to the slot's kind at the instance", async () => {
    const wrong = `---
kind: Self.Wrapper
metadata: { name: wrongTarget }
target: !ref Shape
`;
    expect(await findings(CONSUMERS + wrong)).toEqual([["REFERENCE_KIND_MISMATCH", "wrongTarget", "target"]]);
  });

  it("holds the body's fallback to the slot's kind at the body entry", async () => {
    const fallback = "kind: Self.Box\nmetadata: { name: fallback }";
    // The instance taking the fallback hands it on to the entry's step, which
    // invokes it: a provider is no executable there either.
    expect(await findings(CONSUMERS, fallback)).toEqual([
      ["REFERENCE_KIND_MISMATCH", "Wrapper", "resources[0].target.else"],
      ["REFERENCE_KIND_MISMATCH", "withoutTarget", ""],
    ]);
  });
});
