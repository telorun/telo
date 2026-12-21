import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { fileSource, ROOT } from "./configuration-corpus.js";

/**
 * A library's derived named shape — a `Telo.Type` declaration whose kind's
 * schema root synthesizes it — types what a consumer reads through it, as a
 * written shape does: through the contract of an export, a template body's
 * entry, an alias and a canonical id, in one configuration and in several.
 */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/derived-shape-consumer");

const check = async (file: string) => {
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, file), { desugarImports: true });
  return (await analyzeLoadedGraph(graph)).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${basename(String(d.data?.filePath))} ${d.data?.resource?.name} ${d.data?.path}`)
    .sort();
};

describe("a library's derived named shape, read by a consumer", () => {
  it("types an export's contract naming the library's internal shape, its body entry naming it too", async () => {
    expect(await check("plain.yaml")).toEqual(["CEL_UNKNOWN_FIELD plain.yaml reads steps[1].value"]);
  }, 120_000);

  it("types a declaration one configuration holds, by alias and by canonical id", async () => {
    expect(await check("choice.yaml")).toEqual([
      "CEL_UNKNOWN_FIELD choice.yaml reads then.steps[0].value",
      "CEL_UNKNOWN_FIELD choice.yaml reads then.steps[1].value",
    ]);
  }, 120_000);
});

describe("a schema reference CEL reads that names no shape", () => {
  it("is SCHEMA_TYPE_REF_UNRESOLVED where it is written, in a template body and as a canonical id", async () => {
    expect(await check("unresolved.yaml")).toEqual([
      "SCHEMA_TYPE_REF_UNRESOLVED unresolved.yaml Apply resources[0].inputType.schema.properties.patch.$ref",
      "SCHEMA_TYPE_REF_UNRESOLVED unresolved.yaml reads inputType.schema.properties.patch.$ref",
    ]);
  }, 120_000);
});
