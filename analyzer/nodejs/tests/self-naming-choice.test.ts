import { join } from "node:path";
import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

it("reads a page a link names, the one holding the link included, as each configuration takes it", async () => {
  const { manifests, moduleDocuments } = await loadFile(
    join(ROOT, "analyzer/nodejs/tests/__fixtures__/self-naming-choice/telo.yaml"),
  );
  const found = await new StaticAnalyzer().analyze(manifests, { moduleDocuments });
  const at = found.map((d) => {
    const { resource, path } = d.data as { resource: { name: string }; path: string };
    return `${d.code} ${resource.name} ${path} ${/\(when .*\)$/.exec(d.message)?.[0]}`;
  });
  expect(at.sort()).toEqual([
    "PATH_PARAMETER_UNUSED book pages[0].children[0].pathParams.id (when variables.v is b)",
    "PATH_PARAMETER_UNUSED other children[0].pathParams.id (when variables.v is b)",
    "PATH_PARAMETER_UNUSED outer children[0].pathParams.id (when variables.v is b)",
  ]);
});
