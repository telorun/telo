import { join } from "node:path";
import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

it("judges a declaration a base: mapping writes where it is written, beside a choice", async () => {
  const { manifests, moduleDocuments } = await loadFile(
    join(ROOT, "analyzer/nodejs/tests/__fixtures__/mapped-declarations/telo.yaml"),
  );
  const found = await new StaticAnalyzer().analyze(manifests, { moduleDocuments });
  const places = found.map(({ code, data }) => [code, (data as { resource: { name: string }; path: string }).resource.name, (data as { path: string }).path]);
  expect(places).toEqual([
    ["CEL_UNKNOWN_FIELD", "Card", "base.parts[2].parts[1].text"],
    ["TEMPLATE_REF_UNKNOWN", "Card", "base.parts[2].parts[2]"],
  ]);
});
