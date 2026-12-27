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

/**
 * Completion and hover of the roots a kind reads from where it is placed
 * (`x-telo-context-from-referrer: "*"`): offered where every placement binds
 * them, and described by the kinds binding them.
 */

const KINDS = `kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Element, Label, Stack, Table, Board] }
---
kind: Telo.Abstract
metadata: { name: Element }
extends: Telo.Component
schema:
  type: object
  x-telo-context:
    type: object
    additionalProperties:
      x-telo-context-from-referrer: "*"
      x-telo-context-withheld: an element reads only the roots bound where it is placed.
---
kind: Telo.Definition
metadata: { name: Label }
extends: Self.Element
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema: { type: object, properties: { text: { type: string, x-telo-eval: runtime }, at: { x-telo-eval: accessor } } }
---
kind: Telo.Definition
metadata: { name: Stack }
extends: Self.Element
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  properties: { children: { type: array, items: { x-telo-ref: { kind: Self.Element, use: dependency } } } }
---
kind: Telo.Definition
metadata: { name: Table }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  properties:
    cell:
      x-telo-ref: { kind: Self.Element, use: dependency }
      x-telo-context:
        type: object
        properties:
          row:
            type: object
            properties: { id: { type: string }, note: { type: string } }
            x-telo-context-eval: [runtime, accessor]
          total: { type: integer, description: The rows in all. }
---
kind: Telo.Definition
metadata: { name: Board }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./x.mjs#X]
schema:
  type: object
  properties:
    card:
      x-telo-ref: { kind: Self.Element, use: dependency }
      x-telo-context:
        type: object
        properties:
          row: { type: object, properties: { id: { type: string } }, x-telo-context-eval: [runtime, accessor] }
`;

const HEAD = `kind: Telo.Application
metadata: { name: Shop }
imports: { Acme: ../acme/telo.yaml }
`;

/** A table drawing a stack of one inline label. */
const inline = (text: string) => `${HEAD}---
kind: Acme.Table
metadata: { name: rows }
cell:
  kind: Acme.Stack
  children:
    - kind: Acme.Label
      text: !cel "${text}"
`;

/** One label a table and a board both place. */
const shared = (field: string) => `${HEAD}---
kind: Acme.Table
metadata: { name: rows }
cell: !ref shared
---
kind: Acme.Board
metadata: { name: cards }
card: { kind: Acme.Stack, children: [!ref shared] }
---
kind: Acme.Label
metadata: { name: shared }
${field}
`;

/** `document` without its `|`, the cursor there, and the analysis of it. */
async function opened(document: string) {
  const offset = document.indexOf("|");
  const text = document.slice(0, offset) + document.slice(offset + 1);
  const lines = text.slice(0, offset).split("\n");
  const files: Record<string, string> = { "/app/telo.yaml": text, "/acme/telo.yaml": KINDS };
  const source: ManifestSource = {
    supports: () => true,
    async read(url: string) {
      if (files[url] === undefined) throw new Error(`File not found: ${url}`);
      return { text: files[url], source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
  const graph = await new Loader([source]).loadGraph("/app/telo.yaml", { desugarImports: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  return { text, line: lines.length - 1, character: lines.at(-1)!.length, registry, analysis: registry.analysisOf(manifests) };
}

async function complete(document: string) {
  const { text, line, character, registry, analysis } = await opened(document);
  return buildCompletions(text, line, character, registry, undefined, undefined, analysis);
}

async function hover(document: string) {
  const { text, line, character, registry, analysis } = await opened(document);
  return buildHover(text, line, character, registry, undefined, analysis)?.contents;
}

const labels = (results: ReadonlyArray<{ label: string; kind: string }>) =>
  results.filter((each) => each.kind === "property").map((each) => each.label);

describe("a root read from where a resource is placed", () => {
  it("is offered to an element written inline, with its members, past the holders passing it on", async () => {
    const roots = await complete(inline("|"));
    expect(roots.find((each) => each.label === "total")).toMatchObject({
      detail: "integer",
      documentation: "The rows in all.\n\nBound by `Acme.Table`, where this resource is placed.",
    });
    expect(labels(await complete(inline("row.|")))).toEqual(["id", "note"]);
  });

  it("is offered only where every placement binds it, with the members each declares", async () => {
    const roots = labels(await complete(shared('text: !cel "|"')));
    expect(roots).toContain("row");
    expect(roots).not.toContain("total");
    expect(labels(await complete(shared('text: !cel "row.|"')))).toEqual(["id"]);
    // At an accessor field, whose chain starts at a binding alone.
    expect(labels(await complete(shared('at: !path "|"')))).toEqual(["row"]);
  });

  it("hovers with its type and every kind binding it, and says why another holds no value", async () => {
    expect(await hover(inline("to|tal"))).toBe(
      "**total**: `integer`\n\nThe rows in all.\n\nBound by `Acme.Table`, where this resource is placed.",
    );
    expect(await hover(shared('text: !cel "row.i|d"'))).toBe(
      "**id**: `string`\n\nBound by `Acme.Table`, `Acme.Board`, where this resource is placed.\n\n`row.id`",
    );
    expect(await hover(shared('text: !cel "to|tal"'))).toBe(
      "**total**\n\nNot available here: an element reads only the roots bound where it is placed.",
    );
  });
});
