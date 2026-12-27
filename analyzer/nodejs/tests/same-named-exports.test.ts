import { join } from "node:path";
import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

it("judges what two libraries export under one name each where its own library wrote it", async () => {
  const { manifests, moduleDocuments } = await loadFile(
    join(ROOT, "analyzer/nodejs/tests/__fixtures__/same-named-exports/telo.yaml"),
  );
  expect(await new StaticAnalyzer().analyze(manifests, { moduleDocuments })).toEqual([]);
});
