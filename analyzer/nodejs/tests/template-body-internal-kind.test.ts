import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { fileSource, ROOT } from "./configuration-corpus.js";

/** A template body's entry kind is read in the module that wrote it: the
 *  library's own unexported kinds stay visible to its bodies whatever alias an
 *  importer picks, the library's own name included. */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/template-body-internal-kind");

const analyze = async (file: string) => {
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, file), { desugarImports: true });
  return (await analyzeLoadedGraph(graph)).diagnostics.map((d) => `${d.code} ${d.data?.resource?.name}`);
};

describe("a templated kind with an unexported internal body kind", () => {
  it("checks clean imported under the library's own name", async () => {
    expect(await analyze("acme.yaml")).toEqual([]);
  }, 120_000);

  it("checks clean imported under another name", async () => {
    expect(await analyze("other.yaml")).toEqual([]);
  }, 120_000);

  it("still judges the body entry under the library's own name", async () => {
    expect(await analyze("acme-wrong-field.yaml")).toEqual(["SCHEMA_VIOLATION Job"]);
  }, 120_000);
});
