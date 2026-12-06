import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/** A plain chain at a delegated slot is held to the slot by the node it reads. */

function source(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

const LIBRARY = `kind: Telo.Library
metadata: { name: Acme, version: 0.1.0 }
exports: { kinds: [Sender], resources: [Courier, Target] }
---
kind: Telo.CelEnvironment
metadata: { name: Courier }
libraries: {}
context: { type: object }
---
kind: Telo.JsonSchema
metadata: { name: Target }
schema:
  anyOf:
    - { type: string }
    - type: object
      additionalProperties: false
      required: [path]
      properties:
        path: { type: string }
        pathParams:
          type: object
          additionalProperties: { type: [string, integer, "null"], x-telo-eval: { mode: delegated, environment: Self.Courier } }
        queryParams:
          type: object
          additionalProperties: false
          patternProperties:
            "^[A-Za-z_][A-Za-z0-9_]*$":
              x-telo-eval: { mode: delegated, environment: Self.Courier }
              type: [string, integer, number, boolean, "null", array]
              items: { type: [string, integer, number, boolean, "null"] }
---
kind: Telo.Definition
metadata: { name: Sender }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./nowhere.mjs#Never]
schema:
  type: object
  x-telo-context:
    type: object
    properties:
      input:
        x-telo-context-eval: delegated
        type: object
        additionalProperties: false
        properties:
          name: { type: string }
          file: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
          files: { type: array, items: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } } }
          meta: { type: object, properties: { note: { type: string } } }
          flag: { type: boolean }
  properties:
    target: { $ref: "telo://Self/Target" }
    upload: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes }, x-telo-eval: { mode: delegated, environment: Self.Courier } }
    uploads:
      type: array
      items: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
      x-telo-eval: { mode: delegated, environment: Self.Courier }
`;

async function typeErrors(resource: string): Promise<{ path: string | undefined; message: string }[]> {
  const files = {
    "/lib/telo.yaml": LIBRARY,
    "/app/telo.yaml": `kind: Telo.Library
metadata: { name: App, version: 0.1.0 }
imports: { Acme: ../lib/telo.yaml }
---
kind: Acme.Sender
metadata: { name: sender }
${resource}`,
  };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  expect(graph.errors).toEqual([]);
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) }, new AnalysisRegistry())
    .filter((d) => d.code === "CEL_TYPE_ERROR")
    .map((d) => ({ path: (d.data as { path?: string } | undefined)?.path, message: d.message }));
}

describe("a plain chain at a delegated slot", () => {
  it.each([
    ["input.file", "value type mismatch — source is 'Telo.Stream', target expects 'string | integer | null'"],
    ["input.meta", "declared 'object', but the field expects 'string | integer | null'"],
    ["input.flag", "declared 'boolean', but the field expects 'string | integer | null'"],
    ["input.files", "declared 'array', but the field expects 'string | integer | null'"],
  ])("refuses %s in a map value of a named shape's object branch", async (chain, reason) => {
    const found = await typeErrors(`target: { path: "/x/{id}", pathParams: { id: !cel "${chain}" } }`);
    expect(found).toHaveLength(1);
    expect(found[0]!.path).toBe("target.pathParams.id");
    expect(found[0]!.message).toContain(reason);
  });

  it.each([
    ["input.file", "value type mismatch — source is 'Telo.Stream', target expects"],
    ["input.meta", "declared 'object', but the field expects"],
    ["input.files", "[]: value type mismatch — source is 'Telo.Stream', target expects 'string | integer | number | boolean | null'"],
  ])("refuses %s at a member a pattern declares", async (chain, reason) => {
    const found = await typeErrors(`target: { path: /x, queryParams: { f: !cel "${chain}" } }`);
    expect(found).toHaveLength(1);
    expect(found[0]!.path).toBe("target.queryParams.f");
    expect(found[0]!.message).toContain(reason);
  });

  it("takes a value a pattern's member admits", async () => {
    expect(await typeErrors(`target: { path: /x, queryParams: { f: !cel "input.flag", g: !cel "input.name" } }`)).toEqual([]);
  });

  it("takes a byte stream into a byte-stream slot, and a list of them into a list of them", async () => {
    expect(await typeErrors(`upload: !cel "input.file"\nuploads: !cel "input.files"`)).toEqual([]);
  });
});
