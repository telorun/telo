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
 * A library declaring an instance of a templated kind whose repeat reads its
 * source past references: the importer's check reads the declarations those
 * references name where the library wrote them — a resource input as the
 * declaration its importer supplied, its own or another library's.
 */

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "__fixtures__/library-repeats");

const fileSource: ManifestSource = {
  supports: (url) => isAbsolute(url),
  async read(url) {
    const file = existsSync(url) && statSync(url).isDirectory() ? join(url, "telo.yaml") : url;
    return { text: readFileSync(file, "utf8"), source: file };
  },
  resolveRelative: (base, relative) => resolve(dirname(base), relative),
};

async function check(file: string): Promise<AnalysisDiagnostic[]> {
  const graph = await new Loader([fileSource]).loadGraph(join(FIXTURES, file), { desugarImports: true });
  const analysis = new StaticAnalyzer().analyze(flattenForAnalyzer(graph), {
    moduleDocuments: collectModuleDocuments(graph),
  });
  return assembleGraphDiagnostics(graph, analysis).diagnostics;
}

const errors = async (file: string) =>
  (await check(file))
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string } | undefined)?.path}: ${d.message}`)
    .sort();

const numericKey = (library: string, holder: string, kind: string) =>
  `REPEAT_NUMERIC_KEY imports.${library}: Imported library '${library}', reached through import '${library}': ` +
  `Acme.Holder/${holder}: '2024' is an integer-like key of a map the template of AcmeViews.${kind} repeats over. ` +
  `Such keys are ordered numerically, not as written, so the order the repeat emits in would not be the one ` +
  `written here. Give it a key that is not an integer.`;

describe("a repeat past references in an imported library", () => {
  it("checks clean through one reference and two, to the library's own holder and to one its importer supplies", async () => {
    expect(await errors("app.yaml")).toEqual([]);
    expect(await errors("app-borrowing.yaml")).toEqual([]);
  });

  it("iterates each member of the holder, borrowed or the library's own", async () => {
    expect(await errors("app-odd.yaml")).toEqual([
      numericKey("Borrowing", "holder", "Api"),
      numericKey("OddStack", "oddHolder", "Board"),
    ]);
  });

  it("names no written place for a holder the reporting analysis checks itself", async () => {
    const written = (await check("app-odd.yaml"))
      .filter((d) => d.code === "REPEAT_NUMERIC_KEY")
      .map((d) => [(d.data as { path?: string }).path, (d.data as { writtenAt?: unknown }).writtenAt])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(written).toEqual([
      ["imports.Borrowing", undefined],
      ["imports.OddStack", { filePath: expect.stringMatching(/stack-odd\.yaml$/), path: "items.2024", resource: { kind: "Acme.Holder", name: "oddHolder" } }],
    ]);
  });

  it("iterates a holder supplied from another library", async () => {
    expect(await errors("app-open.yaml")).toEqual([
      numericKey("Borrowing", "oddHolder", "Api"),
      numericKey("OddStack", "oddHolder", "Board"),
    ]);
  });
});
