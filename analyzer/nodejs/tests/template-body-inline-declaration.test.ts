import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { assembleGraphDiagnostics } from "../src/graph-diagnostics.js";
import { Loader } from "../src/manifest-loader.js";

/**
 * A declaration a kind's body or `base:` mapping writes inline at a slot that
 * reads its declaration (`use: schema`) is the resource its `!ref` form names:
 * `row` is typed along board, sheet and layer in both forms, and a shape stays
 * where it is written.
 */

const KINDS = `kind: Telo.Application
metadata: { name: Acme }
---
kind: Telo.CelEnvironment
metadata: { name: Painter }
---
kind: Telo.JsonSchema
metadata: { name: Row }
schema: { type: object, additionalProperties: false, properties: { time: { type: string }, size: { type: integer } } }
---
kind: Telo.JsonSchema
metadata: { name: Answer }
schema: { type: object, additionalProperties: false, properties: { rows: { type: array, items: { $ref: "telo://Self/Row" } } } }
---
kind: Telo.Definition
metadata: { name: Layer }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./acme.mjs#Layer]
schema:
  type: object
  additionalProperties: false
  x-telo-context:
    type: object
    additionalProperties: { x-telo-context-from-referrer: "*", x-telo-context-withheld: a layer reads what its board binds. }
  properties:
    at: { x-telo-eval: { mode: delegated, environment: Self.Painter } }
    size: { x-telo-eval: runtime }
---
kind: Telo.Definition
metadata: { name: Sheet }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./acme.mjs#Sheet]
schema:
  type: object
  additionalProperties: false
  x-telo-context:
    type: object
    additionalProperties: { x-telo-context-from-referrer: "*", x-telo-context-withheld: a sheet reads what its board binds. }
  properties:
    layers: { type: array, items: { x-telo-ref: { kind: Self.Layer, use: schema } } }
---
kind: Telo.Definition
metadata: { name: Query }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./acme.mjs#Query]
schema:
  type: object
  additionalProperties: false
  properties: { answers: { x-telo-ref: { kind: Telo.Type, use: schema } } }
---
kind: Telo.Definition
metadata: { name: Board }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./acme.mjs#Board]
schema:
  type: object
  additionalProperties: false
  x-telo-eval: compile
  x-telo-resource-rules:
    - { condition: !cel "self.?width.orValue(0) < 10", code: BOARD_TOO_WIDE, message: is too wide. }
  properties:
    width: { type: integer }
    model: { x-telo-ref: { kind: Telo.Type, use: schema } }
    query: { x-telo-ref: { kind: Self.Query, use: dependency } }
    rows:
      x-telo-eval: runtime
      x-telo-context: { type: object, properties: { data: { x-telo-context-ref-from: query/answers } } }
    sheet:
      x-telo-ref: { kind: Self.Sheet, use: schema }
      x-telo-context: { type: object, properties: { row: { x-telo-context-from: model } } }
    total:
      x-telo-ref: { kind: Self.Layer, use: schema }
      x-telo-context: { type: object, properties: { row: { x-telo-context-from-root: model } } }
`;

const card = (resources: string) => `kind: Telo.Definition
metadata: { name: Card }
extends: Telo.Operation
schema: { type: object, additionalProperties: false }
resources:
${resources}
invoke: !ref board
`;

const poster = (base: string) => `kind: Telo.Definition
metadata: { name: Poster }
extends: Self.Board
schema: { type: object, additionalProperties: false, properties: {} }
base: ${base}
`;

/** Layers of the module itself, held by a sheet of its own. */
const SHEET = `kind: Self.Layer
metadata: { name: layer }
at: !cel "row.tme"
---
kind: Self.Sheet
metadata: { name: sheet }
layers: [!ref layer]
`;

const errors = async (files: Record<string, string>) => {
  const source = {
    supports: () => true,
    read: async (url: string) => ({ text: files[url]!, source: url }),
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
  const graph = await new Loader([source]).loadGraph("/app/telo.yaml", { desugarImports: true });
  const analysis = new StaticAnalyzer().analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) });
  return assembleGraphDiagnostics(graph, analysis)
    .diagnostics.filter((d) => d.severity === 1);
};

const check = async (files: Record<string, string>) =>
  (await errors(files)).map((d) => [d.code, d.data?.resource?.name, d.data?.path]).sort();

const findings = (...documents: string[]) => check({ "/app/telo.yaml": [KINDS, ...documents].join("---\n") });

describe("a declaration a kind writes inline where its declaration is read", () => {
  it("reads in a body the row its holder binds, inline and by reference alike", async () => {
    const inline = `  - kind: Self.Board
    metadata: { name: board }
    model: !ref Row
    sheet: { kind: Self.Sheet, layers: [{ kind: Self.Layer, at: !cel "row.tme", size: !cel "row.sze" }, { kind: Self.Layer, at: !cel "row.time", size: !cel "row.size" }] }`;
    const named = `  - { kind: Self.Layer, metadata: { name: layer }, at: !cel "row.tme", size: !cel "row.sze" }
  - { kind: Self.Sheet, metadata: { name: sheet }, layers: [!ref layer] }
  - { kind: Self.Board, metadata: { name: board }, model: !ref Row, sheet: !ref sheet }`;
    expect(await findings(card(inline))).toEqual([
      ["CEL_UNKNOWN_FIELD", "Card", "resources[0].sheet.layers[0].at"],
      ["CEL_UNKNOWN_FIELD", "Card", "resources[0].sheet.layers[0].size"],
    ]);
    expect(await findings(card(named))).toEqual([
      ["CEL_UNKNOWN_FIELD", "Card", "resources[0].at"],
      ["CEL_UNKNOWN_FIELD", "Card", "resources[0].size"],
    ]);
  });

  it("reads in a body a shape written inline, one its holder names at its root, and one a sibling it names declares", async () => {
    expect(
      await findings(card(`  - { kind: Self.Query, metadata: { name: query }, answers: !ref Answer }
  - kind: Self.Board
    metadata: { name: board }
    query: !ref query
    rows: !cel "data.rws"
    model: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: { day: { type: string } } } }
    sheet: { kind: Self.Sheet, layers: [{ kind: Self.Layer, at: !cel "row.dy" }] }
  - { kind: Self.Board, metadata: { name: totals }, model: !ref Row, total: { kind: Self.Layer, at: !cel "row.sum" } }`)),
    ).toEqual([
      ["CEL_UNKNOWN_FIELD", "Card", "resources[1].rows"],
      ["CEL_UNKNOWN_FIELD", "Card", "resources[1].sheet.layers[0].at"],
      ["CEL_UNKNOWN_FIELD", "Card", "resources[2].total.at"],
    ]);
  });

  it("reads in a mapping the row its holder binds, a shape written there included, and none in the mapping itself", async () => {
    const mapping = `
  model: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: { day: { type: string } } } }
  sheet: { kind: Self.Sheet, layers: [{ kind: Self.Layer, at: !cel "row.dy", size: !cel "row.day" }] }`;
    expect(await findings(poster(mapping))).toEqual([["CEL_UNKNOWN_FIELD", "Poster", "base.sheet.layers[0].at"]]);
    const line = `kind: Telo.Definition
metadata: { name: Line }
extends: Self.Layer
schema: { type: object, additionalProperties: false, properties: {} }
base: { at: !cel "row.time" }
`;
    expect(await findings(line)).toEqual([["CEL_UNKNOWN_IDENTIFIER", "Line", "base.at"]]);
  });

  it("types a resource of the module from the kind naming it, whose kind nothing uses", async () => {
    const expected = [["CEL_UNKNOWN_FIELD", "layer", "at"]];
    expect(await findings(SHEET, poster("{ model: !ref Row, sheet: !ref sheet }"))).toEqual(expected);
    expect(await findings(SHEET, card("  - { kind: Self.Board, metadata: { name: board }, model: !ref Row, sheet: !ref sheet }"))).toEqual(expected);
  });

  it("types one a kind names from the resources of the kind, and still refuses one no kind binds a row for", async () => {
    const used = `kind: Self.Poster
metadata: { name: poster }
`;
    expect(await findings(SHEET, poster("{ model: !ref Row, sheet: !ref sheet }"), used)).toEqual([["CEL_UNKNOWN_FIELD", "layer", "at"]]);
    expect(await findings(SHEET)).toEqual([["CEL_UNKNOWN_IDENTIFIER", "layer", "at"]]);
  });

  it.each([
    ["used in every configuration", "kind: Self.Poster\nmetadata: { name: poster }\n"],
    ["used in some", '!if\nmetadata: { name: poster }\nif: !cel "variables.used"\nthen: { kind: Self.Poster }\n'],
  ])("types it from every kind naming it, one with no resource beside one with some included, and says which: %s", async (_, used) => {
    const document = [
      KINDS.replace("metadata: { name: Acme }\n", "metadata: { name: Acme }\nvariables: { used: { env: USED, type: boolean } }\n"),
      SHEET.replace("row.tme", "row.time"),
      `kind: Telo.JsonSchema
metadata: { name: Other }
schema: { type: object, additionalProperties: false, properties: { day: { type: string } } }
`,
      poster("{ model: !ref Row, sheet: !ref sheet }"),
      poster("{ model: !ref Other, sheet: !ref sheet }").replace("Poster", "Unused"),
    ].join("---\n") + `--- ${used.startsWith("!") ? "" : "\n"}${used}`;
    expect((await errors({ "/app/telo.yaml": document })).map((d) => d.message)).toEqual([
      "Self.Layer (Acme.Layer)/layer: !cel: 'row.time' is not defined (available: day) (as the `base:` of Acme.Unused references it)",
    ]);
  });

  it("refuses in a body and a mapping a declaration of a kind nothing declares, an abstract or one its slot does not take", async () => {
    const drawn = "sheet: { kind: Self.Shet }, total: { kind: Self.Query }";
    const contract = `kind: Telo.Abstract
metadata: { name: Contract }
extends: Telo.Operation
`;
    const steps = `  - kind: Telo.Sequence
    metadata: { name: board }
    steps: [{ name: draw, invoke: { kind: Self.Bord } }, { name: agree, invoke: { kind: Self.Contract } }]`;
    expect(await findings(card(`  - { kind: Self.Board, metadata: { name: board }, ${drawn} }`), poster(`{ ${drawn} }`))).toEqual([
      ["REFERENCE_KIND_MISMATCH", "Card", "resources[0].total"],
      ["REFERENCE_KIND_MISMATCH", "Poster", "base.total"],
      ["UNDEFINED_KIND", "Card", "resources[0].sheet.kind"],
      ["UNDEFINED_KIND", "Poster", "base.sheet.kind"],
    ]);
    expect(await findings(contract, card(steps))).toEqual([
      ["ABSTRACT_KIND_INSTANTIATED", "Card", "resources[0].steps[1].invoke.kind"],
      ["UNDEFINED_KIND", "Card", "resources[0].steps[0].invoke.kind"],
    ]);
  });

  it("judges the parent's rules over a mapping in a module where a choice varies", async () => {
    const wide = `kind: Telo.Definition
metadata: { name: Wide }
extends: Self.Board
schema: { type: object, additionalProperties: false, properties: {} }
base: { model: !ref Row, width: 12, total: { kind: Self.Layer, at: !cel "row.time" } }
`;
    const choosing = `kind: Telo.Definition
metadata: { name: Card }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, required: [small], properties: { small: { type: boolean } } }
resources:
  - kind: Self.Board
    metadata: { name: board }
    model: !ref Row
    total: !if
      if: !cel "self.small"
      then: { kind: Self.Layer, at: !cel "row.time" }
      else: { kind: Self.Layer, at: !cel "row.size" }
invoke: !ref board
`;
    expect(await findings(wide, choosing)).toEqual([["RESOURCE_RULE_VIOLATED", "Wide", "base"]]);
  });

  it("reads what a shape inherits inside the library declaring it", async () => {
    const library = [
      KINDS.replace("kind: Telo.Application\nmetadata: { name: Acme }", "kind: Telo.Library\nmetadata: { name: Acme }\nexports: { kinds: [Holder], resources: [board] }"),
      `kind: Telo.JsonSchema
metadata: { name: Labelled }
extends: Row
schema: { type: object, properties: { label: { type: string } } }
`,
      `kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./acme.mjs#Holder]
schema: { type: object, additionalProperties: false, properties: { board: { x-telo-ref: { kind: Self.Board, use: call } } } }
`,
      `kind: Self.Board
metadata: { name: board }
model: !ref Labelled
sheet: { kind: Self.Sheet, layers: [{ kind: Self.Layer, at: !cel "row.time", size: !cel "row.label" }] }
`,
    ].join("---\n");
    const app = `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../lib/telo.yaml }
---
kind: Acme.Holder
metadata: { name: holder }
board: !ref Acme.board
`;
    expect(await check({ "/app/telo.yaml": app, "/lib/telo.yaml": library })).toEqual([]);
  });
});
