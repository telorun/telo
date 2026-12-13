import { beforeAll, describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

const KINDS = `kind: Telo.Application
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Lists }
capability: Telo.Runnable
schema:
  type: object
  required: [tags, parts]
  properties:
    tags: { type: array, items: { type: string } }
    parts: { type: array, minItems: 1, items: { type: string } }
---
kind: Telo.Definition
metadata: { name: Server }
capability: Telo.Runnable
schema:
  type: object
  required: [server]
  properties:
    server:
      type: object
      required: [host, options]
      properties:
        host: { type: string }
        options:
          type: object
          required: [mode]
          properties:
            mode: { enum: [fast] }
---
kind: Telo.Definition
metadata: { name: Defaulted }
capability: Telo.Runnable
schema:
  type: object
  required: [retries, labels]
  properties:
    retries: { type: integer, default: 3 }
    labels: { type: array, items: { type: string }, default: [a] }
---
kind: Telo.Definition
metadata: { name: Pinned }
capability: Telo.Runnable
schema:
  type: object
  required: [mode]
  properties:
    mode: { const: auto }
---
kind: Telo.Definition
metadata: { name: Slots }
capability: Telo.Runnable
schema:
  type: object
  required: [handler, target]
  properties:
    handler: { x-telo-ref: { kind: Telo.Invocable, use: call } }
    target: { $ref: "#/$defs/Target" }
  $defs:
    Target: { type: object, x-telo-ref: { kind: Telo.Invocable, use: call } }
---
kind: Telo.Definition
metadata: { name: Unions }
capability: Telo.Runnable
schema:
  type: object
  required: [common, choice]
  properties:
    common: { type: array, items: { type: string } }
    choice:
      oneOf:
        - { type: array, items: { type: string } }
        - { type: object }
  oneOf:
    - { required: [first], properties: { first: { type: array, items: { type: string } } } }
    - { required: [second], properties: { second: { type: array, items: { type: string } } } }
---
kind: Telo.Definition
metadata: { name: Accessor }
capability: Telo.Runnable
schema:
  type: object
  required: [select]
  properties:
    select: { type: object, x-telo-eval: accessor }
---
kind: Telo.Definition
metadata: { name: Tree }
capability: Telo.Runnable
schema:
  type: object
  required: [root]
  properties:
    root: { $ref: "#/$defs/Node" }
  $defs:
    Node:
      type: object
      required: [children, child]
      properties:
        children: { type: array, items: { type: string } }
        child: { $ref: "#/$defs/Node" }
---
kind: Telo.Definition
metadata: { name: Bounded }
capability: Telo.Runnable
schema:
  type: object
  required: [options, tags]
  properties:
    options: { type: object, minProperties: 1, additionalProperties: { type: string } }
    tags: { type: array, items: { type: string } }
`;

async function registryOf(text: string): Promise<AnalysisRegistry> {
  const files: Record<string, string> = { "/acme/telo.yaml": text };
  const source: ManifestSource = {
    supports: () => true,
    async read(at: string) {
      const file = files[at];
      if (file === undefined) throw new Error(`File not found: ${at}`);
      return { text: file, source: at };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
  const loaded = await new Loader([source]).loadGraph("/acme/telo.yaml", { desugarImports: true });
  expect(loaded.errors).toEqual([]);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(flattenForAnalyzer(loaded), { moduleDocuments: collectModuleDocuments(loaded) }, registry);
  return registry;
}

describe("what a new declaration is written with", () => {
  let registry: AnalysisRegistry;
  beforeAll(async () => {
    registry = await registryOf(KINDS);
  });

  it("writes a required list with no minimum as an empty list, and leaves one needing an entry", () => {
    expect(registry.newDeclaration("Acme.Lists")).toEqual({ tags: [] });
  });

  it("writes a required object composed by the same rule, its own unfillable members left out", () => {
    expect(registry.newDeclaration("Acme.Server")).toEqual({ server: { options: { mode: "fast" } } });
  });

  it("leaves a member that declares a default to the default", () => {
    expect(registry.newDeclaration("Acme.Defaulted")).toEqual({});
  });

  it("writes a constant member with its one value", () => {
    expect(registry.newDeclaration("Acme.Pinned")).toEqual({ mode: "auto" });
  });

  it("leaves a reference slot unwritten, written directly or behind a reference", () => {
    expect(registry.newDeclaration("Acme.Slots")).toEqual({});
  });

  it("leaves a union member unwritten, and reads only what the root requires outside its union", () => {
    expect(registry.newDeclaration("Acme.Unions")).toEqual({ common: [] });
  });

  it("leaves an accessor unwritten", () => {
    expect(registry.newDeclaration("Acme.Accessor")).toEqual({});
  });

  it("stops at a cycle, leaving the member that closes it unwritten", () => {
    expect(registry.newDeclaration("Acme.Tree")).toEqual({ root: { children: [] } });
  });

  it("drops a member the judge refuses and keeps the rest", () => {
    expect(registry.newDeclaration("Acme.Bounded")).toEqual({ tags: [] });
  });
});
