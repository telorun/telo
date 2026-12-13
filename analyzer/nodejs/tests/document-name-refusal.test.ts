import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { ManifestSourceFailure } from "../src/sources/source-failure.js";
import type { ManifestSource } from "../src/types.js";

function memorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new ManifestSourceFailure("not-found", `file://${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      return new URL(relative, `file://${base}`).pathname;
    },
  };
}

async function checked(text: string) {
  const graph = await new Loader([memorySource({ "/ws/telo.yaml": text })]).loadGraph("/ws/telo.yaml", {
    desugarImports: true,
    migrate: true,
  });
  return analyzeLoadedGraph(graph, { registry: new AnalysisRegistry() });
}

const APPLICATION = "kind: Telo.Application\nmetadata: { name: App }\ntargets: []\n";
const REFUSAL = "'metadata.name' must be the document's name written as text, such as 'orders'; ";

describe("a document whose metadata.name is not text", () => {
  it.each([
    ["5", "the number 5", 8],
    ["true", "the boolean true", 8],
    ["[a]", "a list", 8],
    ["{ a: 1 }", "a mapping or a tagged value", 8],
    ['!cel "\'a\'"', "a mapping or a tagged value", 13],
  ])("is refused at its name and not loaded: name: %s", async (name, described, start) => {
    const { diagnostics } = await checked(`${APPLICATION}---\nkind: Telo.Value\nmetadata:\n  name: ${name}\nvalue: 1\n`);
    expect(diagnostics.map(({ code, message, range }) => ({ code, message, range }))).toEqual([
      {
        code: "SCHEMA_VIOLATION",
        message: `${REFUSAL}this document's name is ${described}, so the document is not loaded.`,
        range: { start: { line: 6, character: start }, end: { line: 6, character: 8 + name.length } },
      },
    ]);
  });

  it("is refused once on the module document", async () => {
    const { diagnostics } = await checked("kind: Telo.Application\nmetadata: { name: 5 }\ntargets: []\n");
    expect(diagnostics.map(({ code, message }) => ({ code, message }))).toEqual([
      { code: "SCHEMA_VIOLATION", message: `${REFUSAL}this document's name is the number 5, so the document is not loaded.` },
    ]);
  });

  it("is refused when a choice writes it", async () => {
    const text =
      `${APPLICATION}---\nkind: Telo.Value\nmetadata:\n  name: !if\n    if: !cel "true"\n    then: a\n    else: b\nvalue: 1\n`;
    const { diagnostics } = await checked(text);
    expect(diagnostics.map(({ code, message }) => ({ code, message }))).toEqual([
      {
        code: "SCHEMA_VIOLATION",
        message:
          `${REFUSAL}this document's name is written behind '!if', so the document is not loaded. ` +
          "To choose a declaration, write the whole document behind the tag.",
      },
    ]);
  });
});
