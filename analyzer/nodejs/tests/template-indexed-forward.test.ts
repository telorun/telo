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
 * A template body's repeat reads its source past references, and a bare
 * forward indexes a map by a binding's key or a list by its index: each member
 * is handed — and checked as its own field — what its key or index reaches,
 * and nothing where the entry is absent.
 */

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "__fixtures__/indexed-forwards");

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

const summary = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics
    .map((d) => `${d.code} ${(d.data as { resource?: { name?: string } } | undefined)?.resource?.name} ${(d.data as { path?: string } | undefined)?.path}: ${d.message}`)
    .sort();

describe("an indexed template forward", () => {
  it("hands each member what its key or index reaches, through one reference and two, and nothing where it is absent", async () => {
    expect(summary(await check("app.yaml"))).toEqual([
      "SCHEMA_VIOLATION admin : Views.Admin (AcmeViews.Admin)/admin: `Views.Admin` body entry `forms['space']`, field `fields`: / is missing required property 'fields'",
      "SCHEMA_VIOLATION admin labels.load[1]: Views.Admin (AcmeViews.Admin)/admin: 'labels.load' is forwarded into the Acme.Form entry 'forms['load']' as 'fields', which checks it as its own field — /labels/load/1 must be string",
      "SCHEMA_VIOLATION admin titles[1]: Views.Admin (AcmeViews.Admin)/admin: 'titles[1]' is forwarded into the Acme.Caption entry 'captions[1]' as 'text', which checks it as its own field — /titles/1 must be string",
      "SCHEMA_VIOLATION board : Views.Board (AcmeViews.Board)/board: `Views.Board` body entry `forms['space']`, field `fields`: / is missing required property 'fields'",
    ]);
  });

  it("refuses an index that is no enclosing binding's key or index under the codes such a value always had", async () => {
    const found = (await check("misuse.yaml")).map((d) => `${d.code} ${(d.data as { path?: string }).path}`).sort();
    expect(found).toEqual([
      "KIND_IMPLEMENTATION_MISSING ",
      // `[self.pick]` and `[src.value]` are computed, so no reference survives them.
      "REF_SLOT_COMPUTED resources[0].emit.source",
      "REF_SLOT_COMPUTED resources[1].emit.source",
      // The consumer computes the member a nested repeat indexes into.
      "REPEAT_COMPUTED groups.load",
      // A repeat's source indexed by an expression, and a list indexed by a key.
      "REPEAT_SOURCE_INVALID resources[3].in",
      "REPEAT_SOURCE_INVALID resources[4].emit.in",
    ]);
  });
});
