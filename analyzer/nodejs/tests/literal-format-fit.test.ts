import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A literal string an expression produces is held to the `format` its slot
 * declares where it lands, by the checker schema validation uses — wherever the
 * expression's tree knows the value: the whole result, a list element, a map
 * literal's member, a call's argument.
 */

const LIBRARY = `kind: Telo.Library
metadata: { name: Lib, version: 0.1.0 }
---
kind: Telo.Definition
metadata: { name: Event }
capability: Telo.Invocable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    day: { type: string, format: date, x-telo-eval: compile }
    languages:
      type: array
      items: { type: string, format: language-tag }
      x-telo-eval: compile
    labels:
      type: object
      additionalProperties: { type: string, format: language-tag }
      x-telo-eval: compile
    either:
      anyOf: [{ type: string, format: date }, { type: string, enum: [never] }, { type: integer }]
      x-telo-eval: compile
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      day: { type: string, format: date }
---
kind: Telo.Definition
metadata: { name: Flow }
capability: Telo.Runnable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
`;

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

/** The errors `documents` report beside the library, as code, path and message. */
async function errors(documents: string): Promise<Array<[string, unknown, string]>> {
  const files = { "/lib/telo.yaml": `${LIBRARY}---\n${documents}` };
  const graph = await new Loader([source(files)]).loadGraph("/lib/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => [d.code!, d.data?.path, d.message]);
}

const event = (field: string) => `kind: Self.Event
metadata: { name: event }
${field}
`;

describe("a literal an expression produces, held to its slot's format", () => {
  it("refuses a literal a JSON Schema format refuses, in AJV's words, and passes one it holds", async () => {
    expect(await errors(event(`day: !cel "'2026-13-45'"`))).toEqual([
      ["CEL_TYPE_ERROR", "day", expect.stringContaining(`"2026-13-45" must match format "date"`)],
    ]);
    expect(await errors(event(`day: !cel "'2026-11-28'"`))).toEqual([]);
  });

  it("refuses a list element and a map member a Telo format refuses, with the checker's reason", async () => {
    const [[elementCode, elementPath, element]] = await errors(event(`languages: !cel "['en', 'en_US']"`));
    expect([elementCode, elementPath]).toEqual(["CEL_TYPE_ERROR", "languages"]);
    expect(element).toContain(`"en_US" at '[]' must be a language-tag:`);
    const [[memberCode, , member]] = await errors(event(`labels: !cel "{'home': 'pl', 'away': 'p l'}"`));
    expect(memberCode).toBe("CEL_TYPE_ERROR");
    expect(member).toContain(`"p l" at 'away' must be a language-tag:`);
  });

  it("refuses a call's literal argument the invoked kind's inputType format refuses", async () => {
    const found = await errors(`kind: Self.Flow
metadata: { name: flow }
steps:
  - name: send
    invoke: !ref event
    inputs: { day: !cel "'yesterday'" }
---
${event("")}`);
    expect(found).toEqual([
      ["CEL_TYPE_ERROR", "steps[0].inputs.day", expect.stringContaining(`"yesterday" must match format "date"`)],
    ]);
  });

  it("refuses at a union only where every branch admitting a string refuses", async () => {
    expect((await errors(event(`either: !cel "'someday'"`))).map(([code]) => code)).toEqual(["CEL_TYPE_ERROR"]);
    expect(await errors(event(`either: !cel "'never'"`))).toEqual([]);
  });

  it("says nothing where the tree does not know the string", async () => {
    expect(await errors(event(`languages: !cel "['en'].map(x, x + '_US')"`))).toEqual([]);
  });
});
