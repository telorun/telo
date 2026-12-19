import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/** A kind whose schema root is a `$ref` to a named shape reads the shape as if
 *  it were written in place: its fields, annotations and closure are the
 *  kind's, beside the `kind` and `metadata` every resource carries. */

const URL_ = "/acme/telo.yaml";

const text = (resource: string) => `kind: Telo.Application
metadata: { name: Acme }
targets: [!ref worker]
---
kind: Telo.JsonSchema
metadata: { name: Delivery }
schema:
  type: object
  additionalProperties: false
  required: [limit]
  properties:
    limit: { type: integer }
    pick:
      x-telo-eval: runtime
      x-telo-context: { type: object, properties: { item: { type: object, properties: { size: { type: integer } } } } }
---
kind: Telo.Definition
metadata: { name: Worker }
extends: Telo.Service
controllers: [pkg:npm/worker@1.0.0]
schema: { $ref: "telo://Self/Delivery" }
---
${resource}
`;

const source = (body: string): ManifestSource => ({
  supports: () => true,
  async read(at: string) {
    if (at !== URL_) throw new Error(`File not found: ${at}`);
    return { text: text(body), source: at };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function findings(resource: string): Promise<string[][]> {
  const graph = await new Loader([source(resource)]).loadGraph(URL_, { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code as string, (d.data as { path?: string }).path ?? ""]);
}

describe("a kind whose schema is a named shape", () => {
  it("accepts a resource writing the shape's fields beside kind and metadata, its context and eval mark in force", async () => {
    expect(await findings(`kind: Self.Worker\nmetadata: { name: worker }\nlimit: 2\npick: !cel "item.size > 1"`)).toEqual([]);
  });

  it("holds the resource to the shape's closure, requirements and context", async () => {
    expect(
      await findings(`kind: Self.Worker\nmetadata: { name: worker }\nlimt: 2\npick: !cel "item.sise > 1"`),
    ).toEqual([
      ["SCHEMA_VIOLATION", ""],
      ["SCHEMA_VIOLATION", "limit"],
      ["CEL_UNKNOWN_FIELD", "pick"],
    ]);
  });
});
