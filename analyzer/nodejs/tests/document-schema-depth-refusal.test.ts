import { describe, expect, it } from "vitest";
import { documentSchemaDepthRefusals } from "../src/document-schema-depth-refusal.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { parseLoadedFile } from "../src/parse-loaded-file.js";
import type { ManifestSource } from "../src/types.js";

/** A schema `levels` mappings deep. */
function nest(levels: number, leaf = "{ type: string }"): string {
  let value = leaf;
  for (let level = 1; level < levels; level++) value = `{ if: true, then: ${value} }`;
  return value;
}

const APPLICATION = "kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\n";
const document = (text: string) => `${APPLICATION}---\n${text}\n`;
const definition = (body: string) => document(`kind: Telo.Definition\nmetadata: { name: Parcel }\nextends: Telo.Operation\n${body}`);
const shape = (schema: string) => document(`kind: Telo.JsonSchema\nmetadata: { name: Parcel }\nschema: ${schema}`);

/** Each position, the document holding the schema at it `depth` levels deep, counted from the document's root. */
const POSITIONS: Record<string, { label: string; text: (depth: number) => string }> = {
  schema: { label: "Telo.Definition/Parcel", text: (depth) => definition(`schema: ${nest(depth - 1)}`) },
  status: { label: "Telo.Definition/Parcel", text: (depth) => definition(`status: ${nest(depth - 1)}`) },
  inputType: { label: "Telo.Definition/Parcel", text: (depth) => definition(`inputType: ${nest(depth - 1)}`) },
  "throws.codes.PARCEL_LOST.data": {
    label: "Telo.Definition/Parcel",
    text: (depth) => definition(`throws: { codes: { PARCEL_LOST: { data: ${nest(depth - 4)} } } }`),
  },
  "params[0].schema": {
    label: "Telo.Function/Parcel",
    text: (depth) => document(`kind: Telo.Function\nmetadata: { name: Parcel }\nparams:\n  - { name: a, schema: ${nest(depth - 3)} }`),
  },
  "variables.x": {
    label: "Telo.Application/Acme",
    text: (depth) => `${APPLICATION}variables:\n  x: { type: string, env: X, if: true, then: ${nest(depth - 3)} }\n`,
  },
};

const parse = (text: string) => parseLoadedFile("telo.yaml", "telo.yaml", text);
const findingsOf = (text: string) => parse(text).parseErrors.map(({ code, path }) => ({ code, path }));
const refusedAt = (path: string) => [{ code: "SCHEMA_NESTING_EXCEEDED", path }];

/** The value `path` leads to in `value`. */
const at = (value: unknown, path: string): unknown =>
  path.split(/[.[\]]+/).filter(Boolean).reduce((node, key) => (node as Record<string, unknown>)[key], value);

describe("a schema nested past the depth a validation follows is refused at load", () => {
  for (const [path, { label, text }] of Object.entries(POSITIONS)) {
    it(`${path}: 100 levels load`, () => {
      expect(findingsOf(text(100))).toEqual([]);
    });

    it(`${path}: 101 levels is one coded finding at the position, which reads as the empty schema`, () => {
      const file = parse(text(101));
      expect(file.parseErrors).toMatchObject([
        {
          code: "SCHEMA_NESTING_EXCEEDED",
          path,
          message: `${label}: '${path}' cannot be validated — it is nested deeper than the 100 levels a validation follows: nest it less deeply.`,
        },
      ]);
      expect(file.parseErrors[0]!.range).toBeDefined();
      const refused = file.manifests.at(-1)!;
      expect(`${refused.kind}/${refused.metadata.name}`).toBe(label);
      expect(at(refused, path)).toEqual({});
    });
  }

  it("holds the depth of each $defs sibling apart: forty of 90 levels load", () => {
    const defs = Array.from({ length: 40 }, (_, index) => `    D${index}: ${nest(90)}`).join("\n");
    expect(findingsOf(definition(`schema:\n  $defs:\n${defs}`))).toEqual([]);
  });
});

/** Each case is one of the Rust twin's (`document_schema_depth_refusal.rs`). */
describe("a schema behind an expansion tag is measured as expansion would leave it", () => {
  it.each([
    ["99 levels behind !if", shape(`!if { if: !cel "true", then: ${nest(99)} }`), []],
    ["100 levels behind !if", shape(`!if { if: !cel "true", then: ${nest(100)} }`), refusedAt("schema")],
    ["98 levels behind a case", shape(`!switch { switch: a, cases: { a: ${nest(98)} } }`), []],
    ["99 levels behind a case, past the tag's own mapping", shape(`!switch { switch: a, cases: { a: ${nest(99)} } }`), refusedAt("schema")],
    ["97 levels each item a repeat emits", shape(`{ anyOf: [!for-each { in: [1], emit: [${nest(97)}] }] }`), []],
    ["98 levels each item a repeat emits", shape(`{ anyOf: [!for-each { in: [1], emit: [${nest(98)}] }] }`), refusedAt("schema")],
    ["98 levels each entry a splice emits", shape(`{ "...": [!for-each { in: [1], key: a, emit: ${nest(98)} }] }`), []],
    ["99 levels each entry a splice emits", shape(`{ "...": [!for-each { in: [1], key: a, emit: ${nest(99)} }] }`), refusedAt("schema")],
    ["an option of a block holding the schema", `${APPLICATION}variables: !if { if: !cel "true", then: { x: ${nest(99)} } }\n`, refusedAt("variables.then.x")],
    ["an option of the whole document", document(`!if\nif: !cel "true"\nmetadata: { name: Parcel }\nthen: { kind: Telo.JsonSchema, schema: ${nest(99)} }`), refusedAt("then.schema")],
    ["a deep default of an input's option", `${APPLICATION}variables:\n  x: !if { if: !cel "true", then: { type: object, default: ${nest(98)} } }\n`, []],
  ])("%s", (_, text, findings) => {
    expect(findingsOf(text)).toEqual(findings);
  });

  it("a choice above a document names its option by the tag's name", () => {
    const file = parse(document(`!if\nif: !cel "true"\nmetadata: { name: Parcel }\nthen: { kind: Telo.JsonSchema, schema: ${nest(99)} }`));
    expect(file.parseErrors[0]!.message).toMatch(/^Telo\.JsonSchema\/Parcel: 'then\.schema' /);
  });

  // Handed over as values: the YAML parser itself reads no document nested this deep.
  it.each(["at the schema", "above the document"])("ten thousand nested tags %s are one finding", (place) => {
    const nested = (leaf: unknown) => {
      let value = leaf;
      for (let level = 0; level < 10_000; level++) value = { __expand: "if", if: true, then: value };
      return value;
    };
    const kind = "Telo.JsonSchema";
    const manifest =
      place === "at the schema"
        ? { kind, metadata: { name: "Parcel" }, schema: nested({ type: "string" }) }
        : { ...(nested({ kind, schema: { type: "string" } }) as object), metadata: { name: "Parcel" } };
    const manifests = [manifest];
    const found = documentSchemaDepthRefusals(manifests, []);
    expect(found.map(({ code, message }) => [code, message.slice(0, message.indexOf(" cannot"))])).toEqual([
      ["SCHEMA_NESTING_EXCEEDED", place === "at the schema" ? "Telo.JsonSchema/Parcel: 'schema'" : "!if/Parcel: the document"],
    ]);
    expect(manifests).toEqual([place === "at the schema" ? { kind, metadata: { name: "Parcel" }, schema: {} } : null]);
  });
});

const oneFile = (text: string): ManifestSource => ({
  supports: () => true,
  read: async (url) => ({ text, source: url }),
  resolveRelative: (_, relative) => relative,
});

const SHAPE_KIND =
  "---\nkind: Telo.Definition\nmetadata: { name: Shape }\nextends: Telo.Type\nschema: { type: object, properties: { schema: { type: object } } }\n";
/** A finding of its own, in the module of the shape. */
const DEFECT = "---\nkind: Telo.Definition\nmetadata: { name: Box }\nextends: Nowhere.Box\nschema: { type: object }\n";

describe("a named shape of a module's own kind nested past the depth a validation follows", () => {
  const checked = async (loader: Loader) => {
    const graph = await loader.loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });
    const { diagnostics } = await analyzeLoadedGraph(graph);
    return diagnostics.map(({ code, message }) => [code, message.slice(0, message.indexOf(" cannot"))]);
  };

  it("is refused by every load of one loader, whose files are read as written", async () => {
    const text = `${APPLICATION}${SHAPE_KIND}---\nkind: Self.Shape\nmetadata: { name: Tree }\nschema: ${nest(100)}\n${DEFECT}`;
    const loader = new Loader([oneFile(text)]);
    for (let load = 0; load < 2; load++) {
      expect(await checked(loader)).toEqual([["SCHEMA_NESTING_EXCEEDED", "Self.Shape (Acme.Shape)/Tree: 'schema'"]]);
    }
  });

  it("declared in a scope, is the one finding of its module", async () => {
    const text =
      `${APPLICATION}${SHAPE_KIND}---\nkind: Telo.Sequence\nmetadata: { name: run }\nwith:\n` +
      `  - kind: Self.Shape\n    metadata: { name: Tree }\n    schema: ${nest(100)}\n` +
      `  - kind: Telo.Value\n    metadata: { name: answer }\n    inputType: { kind: Telo.JsonSchema, schema: { $ref: "telo://Self/Tree" } }\n    value: 1\n` +
      `steps:\n  - { name: a, invoke: !ref answer, inputs: { x: 1 } }\n${DEFECT}`;
    expect(await checked(new Loader([oneFile(text)]))).toEqual([
      ["SCHEMA_NESTING_EXCEEDED", "Self.Shape (Acme.Shape)/Tree: the resource"],
    ]);
  });

  // Each view of the entry is refused too: that report repeats the definition's and hides nothing.
  it.each([
    ["alone", "", ""],
    [
      "beside a choice",
      "variables: { flag: { type: boolean, env: FLAG, default: false } }\n",
      '---\nkind: Telo.Value\nmetadata: { name: chosen }\nvalue: !if { if: !cel "variables.flag", then: 1, else: 2 }\n',
    ],
  ])("declared in a template body a resource instantiates, %s, is refused at the body beside the module's other findings", async (_, variables, choice) => {
    const text =
      `${APPLICATION}${variables}` +
      `---\nkind: Telo.Definition\nmetadata: { name: Tpl }\nextends: Telo.Operation\nschema: { type: object }\nresources:\n` +
      `  - kind: Telo.JsonSchema\n    metadata: { name: Tree }\n    schema: ${nest(100)}\n` +
      `  - { kind: Telo.Value, metadata: { name: answer }, value: 1 }\ninvoke: !ref answer\n` +
      `---\nkind: Self.Tpl\nmetadata: { name: used }\n${DEFECT}${choice}`;
    const codes = (await checked(new Loader([oneFile(text)]))).map(([code, message]) => (code === "SCHEMA_NESTING_EXCEEDED" ? [code, message] : [code]));
    expect(codes).toEqual([
      ["SCHEMA_NESTING_EXCEEDED", "Telo.Definition/Tpl: the resource"],
      ["SCHEMA_NESTING_EXCEEDED", "Telo.Definition/Tpl: the Telo.JsonSchema entry 'Tree'"],
      ["EXTENDS_MALFORMED"],
    ]);
  });
});
