import { join } from "node:path";
import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

it("names each inline declaration a finding about an exported instance passes by where it is written", async () => {
  const { manifests, moduleDocuments } = await loadFile(
    join(ROOT, "analyzer/nodejs/tests/__fixtures__/foreign-finding-labels/telo.yaml"),
  );
  const found = await new StaticAnalyzer().analyze(manifests, { moduleDocuments });
  expect(found.map((d) => d.message)).toEqual([
    "Acme.Screen/imports at 'body.children[1]': the inline Acme.Value at 'content' of Acme.Stack/shared: " +
      "!cel: 'data.nmae' is not defined (available: name)",
  ]);
});
