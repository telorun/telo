import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { assembleGraphDiagnostics } from "../src/graph-diagnostics.js";
import { Loader } from "../src/manifest-loader.js";
import type { AnalysisDiagnostic, ManifestSource } from "../src/types.js";

/**
 * An inline declaration of a derived shape kind a template body places is read
 * as the shape its kind's root computes — its source named by the body, forwarded
 * by the consumer, or indexed through two references — by the rules reading it.
 */

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "__fixtures__/derived-shape-body");

const fileSource: ManifestSource = {
  supports: (url) => isAbsolute(url),
  async read(url) {
    const file = existsSync(url) && statSync(url).isDirectory() ? join(url, "telo.yaml") : url;
    return { text: readFileSync(file, "utf8"), source: file };
  },
  resolveRelative: (base, relative) => resolve(dirname(base), relative),
};

async function check(): Promise<string[]> {
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, "app.yaml"), { desugarImports: true });
  const analysis = new StaticAnalyzer().analyze(flattenForAnalyzer(graph), {
    moduleDocuments: collectModuleDocuments(graph),
  });
  return assembleGraphDiagnostics(graph, analysis)
    .diagnostics.filter((d: AnalysisDiagnostic) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { resource?: { name?: string } } | undefined)?.resource?.name} ${(d.data as { path?: string } | undefined)?.path}`)
    .sort();
}

describe("a derived shape declared inline in a template body", () => {
  it("is read as its derived shape, whichever way the body names its source, on every analysis", async () => {
    // `time` is omitted from each source's contract, so a field for it is
    // refused, and `at` / `expr` are properties only the derived shape has.
    const expected = [
      "RESOURCE_RULE_VIOLATED admin ",
      "RESOURCE_RULE_VIOLATED admin fields.gauge[0]",
      "RESOURCE_RULE_VIOLATED fixedWrong ",
      "RESOURCE_RULE_VIOLATED fixedWrong fields[1]",
      "RESOURCE_RULE_VIOLATED singleWrong ",
      "RESOURCE_RULE_VIOLATED singleWrong fields[1]",
    ];
    expect(await check()).toEqual(expected);
    expect(await check()).toEqual(expected);
  });
});
