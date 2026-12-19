import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { fileSource, ROOT } from "./configuration-corpus.js";

/**
 * A template body's entry holding an inline declaration of a derived shape kind
 * is judged at the definition against the shape that kind's root computes, when
 * the computation reads nothing a consumer supplies; one reading a forwarded
 * value stays open there.
 */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/derived-shape-definition");

const check = async () => {
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, "acme.yaml"), { desugarImports: true });
  return (await analyzeLoadedGraph(graph)).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${d.data?.resource?.name} ${d.data?.path}`)
    .sort();
};

describe("a derived model a template body declares inline, at the definition", () => {
  it("refuses only a field for the omitted member, own or imported, in a family too, on every analysis", async () => {
    // `x` is omitted from the shape; `Right` lists only kept members, and
    // `Forwarded` derives its model from a source the consumer supplies.
    // Each kind writes only `resources:`, so none dispatches anything.
    const expected = [
      "KIND_IMPLEMENTATION_MISSING Family ",
      "KIND_IMPLEMENTATION_MISSING Forwarded ",
      "KIND_IMPLEMENTATION_MISSING ImportedWrong ",
      "KIND_IMPLEMENTATION_MISSING Right ",
      "KIND_IMPLEMENTATION_MISSING Wrong ",
      "RESOURCE_RULE_VIOLATED Family resources[0].emit.fields[1]",
      "RESOURCE_RULE_VIOLATED ImportedWrong resources[0].fields[1]",
      "RESOURCE_RULE_VIOLATED Wrong resources[0].fields[0]",
    ];
    expect(await check()).toEqual(expected);
    expect(await check()).toEqual(expected);
  }, 120_000);
});
