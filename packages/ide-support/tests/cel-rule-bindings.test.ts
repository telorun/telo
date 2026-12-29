import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  collectModuleDocuments,
  flattenForAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { buildCompletions } from "../src/completions/build.js";
import { buildHover } from "../src/hover/build-hover.js";

/** Completion and hover of the names a kind's rule binds, in its `condition:`, `groupBy:` and `message:`. */

const kind = (condition: string, message = '"holds a leaf too deep."', iterated = "in: /parts(/*/parts)*") => `kind: Telo.Library
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Tree }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  properties: { parts: { type: array, items: { type: object } } }
  x-telo-resource-rules:
    - ${iterated}
      condition: ${condition}
      code: LEAF_TOO_DEEP
      message: ${message}
`;

/** `document` without its `|`, the cursor there, and the analysis of it. */
async function opened(document: string) {
  const offset = document.indexOf("|");
  const text = document.slice(0, offset) + document.slice(offset + 1);
  const lines = text.slice(0, offset).split("\n");
  const source: ManifestSource = {
    supports: () => true,
    read: async (url: string) => ({ text, source: url }),
    resolveRelative: (_base: string, relative: string) => relative,
  };
  const graph = await new Loader([source]).loadGraph("/acme/telo.yaml", { desugarImports: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  return { text, line: lines.length - 1, character: lines.at(-1)!.length, registry, analysis: registry.analysisOf(manifests) };
}

async function names(document: string) {
  const { text, line, character, registry, analysis } = await opened(document);
  return (await buildCompletions(text, line, character, registry, undefined, undefined, analysis)).map((each) => each.label);
}

describe("the names a kind's rule binds", () => {
  it("are offered in its condition and its message, those its keys bind included", async () => {
    expect(await names(kind('!cel "|"'))).toEqual(expect.arrayContaining(["self", "this", "key", "ancestors"]));
    expect(await names(kind('!cel "true"', '!interpolate "stands under ${{ anc| }}."'))).toContain("ancestors");
    expect(await names(kind('!cel "|"', undefined, "severity: error"))).not.toContain("ancestors");
  });

  it("hold a group beside its keys, whose own expression makes the group and does not read it", async () => {
    const grouped = (groupBy: string) => `in: /parts\n      groupBy: ${groupBy}`;
    expect(await names(kind('!cel "gr|"', undefined, grouped('!cel "[this.name]"')))).toContain("group");
    const keys = await names(kind('!cel "true"', undefined, grouped('!cel "|"')));
    expect(keys).toEqual(expect.arrayContaining(["self", "this", "key", "ancestors"]));
    expect(keys).not.toContain("group");
  });

  it("are described on hover", async () => {
    const { text, line, character, registry, analysis } = await opened(kind('!cel "size(ances|tors) < 4"'));
    expect(buildHover(text, line, character, registry, undefined, analysis)?.contents).toBe(
      "**ancestors**: `dyn`\n\nEvery object around `this`, the resource first and the nearest last, lists left out.",
    );
  });
});
