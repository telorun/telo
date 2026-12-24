import { describe, expect, it } from "vitest";
import {
  SchemaSynthesis,
  readSynthesisExpression,
  synthesizedSchemaProblems,
  type SynthesisHost,
} from "../src/synthesized-schema.js";

/**
 * `x-telo-synthesized-schema` over an invented toy tree kind: a query whose
 * expression scans a table's columns and reshapes them. Nothing in the analyzer
 * names these kinds.
 */

const SYNTH = "x-telo-synthesized-schema";
const expr = { $ref: "#/$defs/expr" };
const names = { type: "array", items: { type: "string" } };

const QUERY_SCHEMA = {
  type: "object",
  properties: { expr },
  $defs: {
    expr: {
      oneOf: [
        {
          type: "object",
          required: ["scan"],
          additionalProperties: false,
          properties: { scan: { "x-telo-ref": { kind: "Acme.Table", use: "dependency" } } },
          [SYNTH]: { from: "0/scan/columns" },
        },
        {
          type: "object",
          required: ["keep", "of"],
          additionalProperties: false,
          properties: { keep: names, of: expr },
          [SYNTH]: { pick: { from: "0/of" }, names: { at: "0/keep" } },
        },
        {
          type: "object",
          required: ["drop", "of"],
          additionalProperties: false,
          properties: { drop: names, of: expr },
          [SYNTH]: { omit: { from: "0/of" }, names: { at: "0/drop" } },
        },
        {
          type: "object",
          required: ["tag", "of"],
          additionalProperties: false,
          properties: { tag: { type: "string" }, of: expr },
          [SYNTH]: { add: { from: "0/of" }, name: { at: "0/tag" }, schema: { type: "string" }, required: false },
        },
        {
          type: "object",
          required: ["join"],
          additionalProperties: false,
          properties: { join: { type: "array", items: expr } },
          [SYNTH]: { merge: [{ from: "0/join/0" }, { from: "0/join/1" }] },
        },
        {
          type: "object",
          required: ["union"],
          additionalProperties: false,
          properties: { union: { type: "array", items: expr } },
          [SYNTH]: { either: [{ from: "0/union/0" }, { from: "0/union/1" }] },
        },
        {
          type: "object",
          required: ["count"],
          additionalProperties: false,
          properties: { count: expr, by: names },
          [SYNTH]: {
            cases: [{ when: { at: "0/by", absent: true }, then: { schema: { type: "object", additionalProperties: false } } }],
            otherwise: { pick: { from: "0/count" }, names: { at: "0/by" } },
          },
        },
      ],
    },
  },
};

const TABLE_SCHEMA = {
  type: "object",
  properties: {
    columns: {
      "x-telo-ref": { kind: "Telo.Type", use: "schema" },
      default: { kind: "Telo.JsonSchema", schema: { type: "object", additionalProperties: false } },
    },
  },
};

const columns = (properties: Record<string, unknown>, required: string[] = []) => ({
  kind: "Telo.JsonSchema",
  schema: { type: "object", additionalProperties: false, properties, required },
});

const declarations: Record<string, Record<string, any>> = {
  orders: {
    kind: "Acme.Table",
    metadata: { name: "orders" },
    columns: columns({ id: { type: "integer" }, region: { type: "string" }, note: { type: "string" } }, ["id", "region"]),
  },
  refunds: {
    kind: "Acme.Table",
    metadata: { name: "refunds" },
    columns: columns({ id: { type: "integer" }, reason: { type: "string" } }, ["id", "reason"]),
  },
  bare: { kind: "Acme.Table", metadata: { name: "bare" } },
  open: { kind: "Acme.Table", metadata: { name: "open" }, columns: { kind: "Telo.JsonSchema", schema: { type: "object" } } },
};

const host: SynthesisHost = {
  kindSchemaOf: (d) => (d.kind === "Acme.Query" ? QUERY_SCHEMA : d.kind === "Acme.Table" ? TABLE_SCHEMA : undefined),
  shapesFor: () => undefined,
  declarationAt: (value) =>
    value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string"
      ? declarations[(value as { name: string }).name]
      : undefined,
  typeSchemaOf: (value) => (value as { schema?: Record<string, unknown> } | undefined)?.schema,
  contractOf: () => undefined,
};

const scan = (name: string) => ({ scan: { kind: "Acme.Table", name } });
const synthesize = (e: unknown) =>
  new SchemaSynthesis(host).schemaAt({ kind: "Acme.Query", metadata: { name: "q" }, expr: e }, ["expr"]);

describe("x-telo-synthesized-schema", () => {
  it("crosses a reference into the type field it names", () => {
    expect(synthesize(scan("orders"))).toEqual({
      type: "object",
      properties: { id: { type: "integer" }, region: { type: "string" }, note: { type: "string" } },
      required: ["id", "region"],
      additionalProperties: false,
    });
  });

  it("reads an absent type field as its kind's default", () => {
    expect(synthesize(scan("bare"))).toEqual({ type: "object", additionalProperties: false });
  });

  it("picks the named properties, closing the result", () => {
    expect(synthesize({ keep: ["region", "missing"], of: scan("orders") })).toEqual({
      type: "object",
      properties: { region: { type: "string" } },
      required: ["region"],
      additionalProperties: false,
    });
  });

  it("picks from an open operand as unconstrained optional properties", () => {
    expect(synthesize({ keep: ["anything"], of: scan("open") })).toEqual({
      type: "object",
      properties: { anything: {} },
      additionalProperties: false,
    });
  });

  it("omits and adds, keeping the operand's openness", () => {
    expect(synthesize({ tag: "source", of: { drop: ["note", "id"], of: scan("orders") } })).toEqual({
      type: "object",
      properties: { region: { type: "string" }, source: { type: "string" } },
      required: ["region"],
      additionalProperties: false,
    });
    expect(synthesize({ drop: ["id"], of: scan("open") })).toEqual({ type: "object" });
  });

  it("merges with the later operand winning and either requiring only what both do", () => {
    expect(synthesize({ join: [scan("orders"), scan("refunds")] })).toEqual({
      type: "object",
      properties: { id: { type: "integer" }, region: { type: "string" }, note: { type: "string" }, reason: { type: "string" } },
      required: ["id", "region", "reason"],
      additionalProperties: false,
    });
    expect(synthesize({ union: [scan("orders"), { keep: ["id"], of: scan("refunds") }] })).toEqual({
      type: "object",
      properties: { id: { type: "integer" }, region: { type: "string" }, note: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    });
  });

  it("chooses a case by the value at its pointer", () => {
    expect(synthesize({ count: scan("orders") })).toEqual({ type: "object", additionalProperties: false });
    expect(synthesize({ count: scan("orders"), by: ["region"] })).toEqual({
      type: "object",
      properties: { region: { type: "string" } },
      required: ["region"],
      additionalProperties: false,
    });
  });

  it("yields the open object where a value is not known before it runs", () => {
    expect(synthesize({ keep: { __tagged: true, engine: "cel", source: "variables.cols" }, of: scan("orders") })).toEqual({
      type: "object",
    });
    expect(synthesize({ scan: { kind: "Acme.Table", name: "nowhere" } })).toEqual({ type: "object" });
  });

  it("walks a value nested in a recursive union with the same layers at every depth", () => {
    const schema = {
      type: "object",
      properties: { tree: { anyOf: [{ "x-telo-ref": { kind: "Telo.Operation", use: "call" } }, { $ref: "#/$defs/N" }] } },
      $defs: { N: { anyOf: [{ const: 0, "x-acme-leaf": true }, { type: "array", items: { $ref: "#/$defs/N" } }] } },
    };
    const synthesis = new SchemaSynthesis({ ...host, kindSchemaOf: () => schema });
    const deep = (depth: number): unknown => (depth === 0 ? 0 : [deep(depth - 1)]);
    const leafLayers = (depth: number) => {
      const [leaf] = synthesis.annotatedPlaces({ kind: "Acme.Tree", metadata: { name: `t${depth}` }, tree: deep(depth) }, "x-acme-leaf");
      return leaf!.stack.map((place) => place.layers.length);
    };
    expect(Math.max(...leafLayers(60))).toBe(Math.max(...leafLayers(2)));
  });

  it("finishes at a branch recursing in place through two references", () => {
    const schema = {
      type: "object",
      properties: { tree: { anyOf: [{ $ref: "#/$defs/N" }, { type: "string", "x-acme-leaf": true }] } },
      $defs: { N: { type: "object", allOf: [{ $ref: "#/$defs/N" }, { $ref: "#/$defs/N" }] } },
    };
    const synthesis = new SchemaSynthesis({ ...host, kindSchemaOf: () => schema });
    const marked = (tree: unknown) => synthesis.annotatedPlaces({ kind: "Acme.Tree", metadata: { name: "t" }, tree }, "x-acme-leaf").length;
    expect([marked({}), marked("x")]).toEqual([0, 1]);
  });

  it("answers nothing for a node carrying no annotation", () => {
    expect(new SchemaSynthesis(host).schemaAt(declarations.orders!, ["columns"])).toBeUndefined();
  });

  it("resolves an inline declaration's kind in the scope of the declaration holding it", () => {
    const shape = { type: "object", additionalProperties: false, required: ["day"], properties: { day: { type: "string" } } };
    const form = { type: "object", properties: { model: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } } } };
    const scoped: SynthesisHost = {
      ...host,
      // `Self.Stamped` names a kind only in the module that wrote the form.
      kindSchemaOf: (d, scope) =>
        d.kind === "Acme.Form" ? form : d.kind === "Self.Stamped" && scope.metadata?.module === "Acme" ? { type: "object", [SYNTH]: { schema: shape } } : undefined,
      declarationAt: (value) => value as Record<string, any>,
    };
    const holder = { kind: "Acme.Form", metadata: { name: "notes", module: "Acme" }, model: { kind: "Self.Stamped" } };
    expect(new SchemaSynthesis(scoped).schemaAt(holder, ["model"])).toEqual(shape);
  });
});

describe("the annotation's strict half", () => {
  const problems = (schema: Record<string, unknown>) => synthesizedSchemaProblems(schema, undefined, true);

  it("accepts the toy tree", () => {
    expect(problems(QUERY_SCHEMA)).toEqual([]);
  });

  it("refuses an unknown key, naming the operator's keys", () => {
    expect(readSynthesisExpression({ pick: { from: "0/a" }, names: ["x"], extra: 1 })).toEqual({
      invalid: "the expression has 'extra', which is not a key of 'pick' — it takes 'pick', 'names'",
    });
  });

  it("refuses a pointer climbing out of the document", () => {
    const schema = { type: "object", properties: { a: { type: "object", [SYNTH]: { from: "3/x" } } } };
    expect(problems(schema)).toEqual([
      {
        path: "/properties/a/x-telo-synthesized-schema",
        message: "'3/x' climbs 3 levels from the annotated value, above the resource",
      },
    ]);
  });

  it("refuses a from reaching neither a type field nor a synthesizing node", () => {
    const schema = { type: "object", properties: { n: { type: "string" }, a: { type: "object", [SYNTH]: { from: "1/n" } } } };
    expect(problems(schema).map((p) => p.message)).toEqual([
      "'1/n' reaches neither a type field (a reference slot) nor a node carrying 'x-telo-synthesized-schema'",
    ]);
  });

  it("refuses a name pointer at no string list", () => {
    const schema = {
      type: "object",
      properties: {
        n: { type: "integer" },
        t: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } },
        a: { type: "object", [SYNTH]: { pick: { from: "1/t" }, names: { at: "1/n" } } },
      },
    };
    expect(problems(schema).map((p) => p.message)).toEqual([
      "'1/n' names no string or list of strings",
    ]);
  });

  it("refuses annotated branches of an anyOf", () => {
    const schema = {
      type: "object",
      properties: {
        t: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } },
        a: { anyOf: [{ type: "object", [SYNTH]: { from: "1/t" } }, { type: "string" }] },
      },
    };
    expect(problems(schema).map((p) => p.path)).toEqual(["/properties/a/anyOf/0/x-telo-synthesized-schema"]);
  });

  it("finds no site behind a local reference naming nothing in the document", () => {
    const schema = { type: "object", properties: { a: { $ref: "#/$defs/missing" } } };
    expect(problems(schema)).toEqual([]);
  });

  it("reads a name pointer at a union reaching itself again as what its other branches admit", () => {
    const at = (other: Record<string, unknown>) => ({
      type: "object",
      properties: {
        n: { $ref: "#/$defs/loop" },
        t: { "x-telo-ref": { kind: "Telo.Type", use: "schema" } },
        a: { type: "object", [SYNTH]: { pick: { from: "1/t" }, names: { at: "1/n" } } },
      },
      $defs: { loop: { anyOf: [{ $ref: "#/$defs/loop" }, other] } },
    });
    expect(problems(at({ type: "string" }))).toEqual([]);
    expect(problems(at({ type: "integer" })).map((p) => p.message)).toEqual(["'1/n' names no string or list of strings"]);
  });

  it("judges a from pointer at a union reaching itself again by its other branches", () => {
    const schema = {
      type: "object",
      properties: { n: { $ref: "#/$defs/loop" }, a: { type: "object", [SYNTH]: { from: "1/n" } } },
      $defs: { loop: { oneOf: [{ $ref: "#/$defs/loop" }, { type: "string" }] } },
    };
    expect(problems(schema).map((p) => p.message)).toEqual([
      "'1/n' reaches neither a type field (a reference slot) nor a node carrying 'x-telo-synthesized-schema'",
    ]);
  });
});
