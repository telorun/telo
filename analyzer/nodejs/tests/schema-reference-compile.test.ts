import { describe, expect, it, vi } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { createAjv, isValidationOverflow, SCHEMA_VALIDATION_CONFIGURATIONS } from "../src/schema-validation.js";
import type { ManifestSource } from "../src/types.js";

/** A hang guard, no expectation of speed. */
vi.setConfig({ testTimeout: 120_000 });

type Schema = Record<string, unknown>;

/** Each way a link of a chain holds the reference to the next one. */
const LINKS = {
  bare: (next: Schema) => next,
  allOf: (next: Schema) => ({ allOf: [next] }),
  "type and allOf": (next: Schema) => ({ type: "object", allOf: [next] }),
  property: (next: Schema) => ({ type: "object", properties: { next } }),
  items: (next: Schema) => ({ type: "array", items: next }),
  "a branch of anyOf": (next: Schema) => ({ anyOf: [next, { type: "null" }] }),
} satisfies Record<string, (next: Schema) => Schema>;
type Form = keyof typeof LINKS;
const END: Schema = { type: "object", properties: { size: { type: "integer" } } };

const refer = ($ref: string): Schema => ({ $ref });

/** A schema whose `held` reaches a chain of `length` local nodes. */
function localChain(form: Form, length: number, ref = refer) {
  const $defs: Schema = Object.fromEntries(
    Array.from({ length }, (_, i) => [`N${i}`, i === length - 1 ? END : LINKS[form](ref(`#/$defs/N${i + 1}`))]),
  );
  return { type: "object", properties: { held: ref("#/$defs/N0") } as Schema, $defs };
}

/** An instance holding a chain of `length` named shapes, `telo:Acme/N0` the first. */
function shapeChain(form: Form, length: number, ref = refer) {
  const ajv = createAjv("primary");
  for (let i = 0; i < length; i++) {
    ajv.addSchema(i === length - 1 ? END : LINKS[form](ref(`telo:Acme/N${i + 1}`)), `telo:Acme/N${i}`, undefined, false);
  }
  return ajv;
}

/** `length` types closing on each other through a property, entered at the last. */
function ring(length: number): Schema {
  const $defs = Object.fromEntries(
    Array.from({ length }, (_, i) => [
      `N${i}`,
      { type: "object", properties: { next: { $ref: `#/$defs/N${(i + 1) % length}` }, size: { type: "integer" } } },
    ]),
  );
  return { $ref: `#/$defs/N${length - 1}`, $defs };
}

/** What validating `value` reports: where, by which keyword, and the words. */
function records(validate: any, value: unknown): string[][] {
  return validate(value) ? [] : validate.errors.map((e: any) => [e.instancePath, e.schemaPath, e.message]);
}

const HELD = { type: "object", properties: { held: { $ref: "telo:Acme/N0" } } };
const BENEATH_TWO = { held: { next: { next: 1 } } };
const NOT_AN_OBJECT = [["/held/next/next", "#/type", "must be object"]];
const RING_VALUE = { next: { next: { size: "x" } } };
const RING_RECORDS = [["/next/next/size", "#/properties/size/type", "must be integer"]];
const atEnd = (end: string) => ["/held/size", `${end}/properties/size/type`, "must be integer"];

// 10,000 links where the walk itself differs, to show a recursion of small frames; 1,000
// where only the keyword read does, which nested compiles overflow at already.
describe("references compiled ahead of the schema reaching them", () => {
  it("compile 10,000 local bare links", () => {
    expect(records(createAjv("primary").compile(localChain("bare", 10_000)), { held: { size: "x" } })).toEqual([atEnd("#/$defs/N0")]);
  });

  it("compile 10,000 links through a property", () => {
    expect(records(createAjv("primary").compile(localChain("property", 10_000)), BENEATH_TWO)).toEqual(NOT_AN_OBJECT);
  });

  it("compile 10,000 named shapes, each a bare link to the next", () => {
    expect(typeof shapeChain("bare", 10_000).compile(HELD)).toBe("function");
  });

  it("compile 10,000 named shapes linked through a property", () => {
    expect(records(shapeChain("property", 10_000).compile(HELD), BENEATH_TWO)).toEqual(NOT_AN_OBJECT);
  });

  it("compile a ring of 3,000 types closed through a property", () => {
    expect(records(createAjv("primary").compile(ring(3_000)), RING_VALUE)).toEqual(RING_RECORDS);
  });

  it("judge a value through 1,000 links written under each other keyword", () => {
    const judged = (form: Form, value: unknown) => records(createAjv("primary").compile(localChain(form, 1_000)), value);
    expect(judged("allOf", { held: { size: "x" } })).toEqual([atEnd("#/$defs/N999")]);
    expect(judged("type and allOf", { held: { size: "x" } })).toEqual([atEnd("#/$defs/N999")]);
    expect(judged("items", { held: [[1]] })).toEqual([["/held/0/0", "#/type", "must be array"]]);
    expect(judged("a branch of anyOf", { held: { size: "x" } })).toEqual([
      atEnd("#/$defs/N999"),
      ...Array.from({ length: 999 }, () => [
        ["/held", "#/anyOf/1/type", "must be null"],
        ["/held", "#/anyOf", "must match a schema in anyOf"],
      ]).flat(),
    ]);
  });

  it("compile 1,000 links behind a value type's argument", () => {
    const { $defs } = localChain("allOf", 1_000);
    const scheme = { "x-telo-type": { name: "Telo.Url", scheme: { $ref: "#/$defs/N0" } } };
    expect(typeof createAjv("primary").compile({ ...scheme, $defs })).toBe("function");
  });

  // Form and configuration share no branch: one chain and one ring show it is installed.
  it.each(SCHEMA_VALIDATION_CONFIGURATIONS.filter((each) => each !== "primary"))("compile in the configuration %s too", (configuration) => {
    const chain = createAjv(configuration).compile(localChain("type and allOf", 1_000));
    expect(records(chain, { held: { size: "x" } })).toEqual([atEnd("#/$defs/N999")]);
    expect(records(createAjv(configuration).compile(ring(1_000)), RING_VALUE)).toEqual(RING_RECORDS);
  });
});

// Counted, never timed: twice the links may cost at most two and a half times the reads.
describe("the reads of `$ref` a compile makes", () => {
  let reads = 0;
  const counted = ($ref: string): Schema => ({
    get $ref() {
      reads++;
      return $ref;
    },
  });
  // Collecting every error: where the first one ends the walk, AJV nests an `if` per member of the wide type.
  const compile = (schema: Schema) => createAjv("filling").compile(schema);
  /** `$defs` beneath a schema referring to each of them. */
  const eachReferredTo = ($defs: Schema) => ({
    type: "object",
    properties: Object.fromEntries(Object.keys($defs).map((name) => [name, counted(`#/$defs/${name}`)])),
    $defs,
  });

  const CHAIN = [250, 500, 1_000];
  const DIAMOND = [8, 16, 32, 64];
  const forms: Array<[string, readonly number[], (size: number) => unknown]> = [
    ["a chain of local bare links, each referred to", CHAIN, (size) => compile(eachReferredTo(localChain("bare", size, counted).$defs))],
    ["a chain of links through a property", CHAIN, (size) => compile(localChain("property", size, counted))],
    ["a chain of named shapes, each a bare link", CHAIN, (size) => shapeChain("bare", size, counted).compile(HELD)],
    [
      "a ring of bare links, each referred to",
      CHAIN,
      (size) => {
        const $defs = Object.fromEntries(Array.from({ length: size }, (_, i) => [`N${i}`, counted(`#/$defs/N${(i + 1) % size}`)]));
        expect(isValidationOverflow(refusal(() => compile(eachReferredTo($defs))))).toBe(true);
      },
    ],
    [
      "levels of two types, each holding both of the next through allOf",
      DIAMOND,
      (size) => {
        const both = (level: number) => ({ allOf: [counted(`#/$defs/A${level}`), counted(`#/$defs/B${level}`)] });
        const levels = Array.from({ length: size }, (_, i) => (i === size - 1 ? [END, { ...END }] : [both(i + 1), both(i + 1)]));
        compile({ ...both(0), $defs: Object.fromEntries(levels.flatMap(([a, b], i) => [[`A${i}`, a], [`B${i}`, b]])) });
      },
    ],
  ];

  it.each(forms)("grow with its size, over %s", (_, sizes, run) => {
    let half: number | undefined;
    for (const size of sizes) {
      reads = 0;
      run(size);
      expect(reads, `${size}`).toBeGreaterThanOrEqual(size);
      if (half !== undefined) expect(reads, `${size}`).toBeLessThanOrEqual(2.5 * half);
      half = reads;
    }
  });
});

const refusal = (compile: () => unknown): unknown => {
  try {
    compile();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("a schema whose references do not all compile", () => {
  const messageOf = (compile: () => unknown) => (refusal(compile) as Error | undefined)?.message;
  const compileOf = (schema: Schema) => () => createAjv("primary").compile(schema);

  it("raises the first error met reading it in order, wherever the reference leading to it stands", () => {
    // `then` alone is not applied, so what only it refers to is never met.
    const $defs = {
      Deep: { type: "object", properties: { a: { $ref: "#/$defs/Gone" } } },
      Bad: { type: "object", additionalProperties: 3, properties: { a: { $ref: "#/$defs/Other" } } },
      Ring: { type: "object", properties: { back: { $ref: "#/$defs/Ring" }, a: { $ref: "#/$defs/Deep" } } },
    };
    const schemaOf = (...names: string[]) => ({
      type: "object",
      then: { $ref: "#/$defs/Never" },
      properties: Object.fromEntries(names.map((name, i) => [`p${i}`, { $ref: `#/$defs/${name}` }])),
      $defs,
    });
    // Registered unvalidated, as a named shape is, so the compile itself is what refuses it.
    const refused = (schema: Schema) => {
      const ajv = createAjv("primary");
      ajv.addSchema(schema, "telo:Acme/Refused", undefined, false);
      return messageOf(() => ajv.getSchema("telo:Acme/Refused"));
    };
    const gone = "can't resolve reference #/$defs/Gone from id telo:Acme/Refused";
    const bad = 'additionalProperties value must be ["boolean","object"]';
    expect(refused(schemaOf("Deep", "Bad"))).toBe(gone);
    expect(refused(schemaOf("Ring", "Bad"))).toBe(gone);
    expect(refused(schemaOf("Bad", "Deep"))).toBe(bad);
    expect(refused({ ...schemaOf("Deep"), minProperties: "one" })).toBe('minProperties value must be ["number"]');
  });

  describe("spread over several shapes", () => {
    /** What asking one instance holding `shapes` for each of `asked` raises. */
    const refusals = (asked: string[], shapes: Record<string, Schema>) => {
      const ajv = createAjv("primary");
      for (const [name, schema] of Object.entries(shapes)) ajv.addSchema(schema, `telo:Acme/${name}`, undefined, false);
      return asked.map((name) => messageOf(() => ajv.getSchema(`telo:Acme/${name}`)));
    };
    const refusedAmong = (first: string, shapes: Record<string, Schema>) => refusals([first], shapes)[0];
    const at = (place: string) => ({ $ref: `telo:Acme/${place}` });

    it("raises a shape's own error at the reference waiting for that shape, one of its nodes linked meanwhile", () => {
      const shapes = {
        Order: { properties: { first: at("Line#/$defs/Row") }, $defs: { Head: { properties: { row: at("Line#/$defs/Row") } } } },
        Line: {
          properties: { order: at("Order"), head: at("Order#/$defs/Head"), tax: at("Tax") },
          $defs: { Row: { properties: { line: at("Line") } } },
        },
      };
      expect(refusedAmong("Order", shapes)).toBe("can't resolve reference telo:Acme/Tax from id telo:Acme/Line");
    });

    it("raises the error met first where a shape names its own node by a name other than its $id", () => {
      const shapes = {
        Order: { ...at("Line"), additionalProperties: 3 },
        Line: { $id: "telo:Acme/Row", properties: { own: at("Line#/$defs/Own"), order: at("Order"), tax: at("Tax") }, $defs: { Own: {} } },
      };
      expect(refusedAmong("Order", shapes)).toBe("can't resolve reference telo:Acme/Tax from id telo:Acme/Row");
    });

    it("raises the error met first where a chain of bare links joins one followed before", () => {
      const shapes = {
        Order: { properties: { row: at("Order#/$defs/A") }, $defs: { A: at("Line#/$defs/Row"), B: at("Order#/$defs/A"), C: at("Order#/$defs/A") } },
        Line: {
          allOf: [at("Order#/$defs/B")],
          additionalProperties: 3,
          $defs: { Row: { properties: { next: at("Order#/$defs/C"), tax: at("Tax") } } },
        },
      };
      expect(refusedAmong("Order", shapes)).toBe("can't resolve reference telo:Acme/Tax from id telo:Acme/Line");
    });

    // Refused before and after the walk enters Order, which reads a node inside Line and so compiles.
    it.each([["gone", "order"], ["order", "gone"]])("raises the same error whichever shape is asked for first, its properties %s and %s", (...names) => {
      const held: Schema = { gone: { $ref: "#/$defs/Gone" }, order: at("Order") };
      const shapes = {
        Order: { properties: { row: at("Line#/$defs/Row") } },
        Line: { properties: Object.fromEntries(names.map((name) => [name, held[name]])), $defs: { Row: { type: "object" } } },
      };
      const gone = "can't resolve reference #/$defs/Gone from id telo:Acme/Line";
      expect(refusals(["Order", "Line", "Order"], shapes)).toEqual([gone, gone, gone]);
      expect(refusals(["Line", "Order", "Line"], shapes)).toEqual([gone, gone, gone]);
    });

    it("gives an analysis the same findings in either order of the resources holding them", async () => {
      const kind = (name: string, shape: string) => `---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties:
    held: { $ref: "telo://Self/${shape}" }
`;
      const byLine = "---\nkind: Self.ByLine\nmetadata: { name: byLine }\nheld: { order: 3 }\n";
      const byOrder = "---\nkind: Self.ByOrder\nmetadata: { name: byOrder }\nheld: { row: 3 }\n";
      const findings = async (resources: string) => {
        const text = `kind: Telo.Library
metadata: { name: Acme, version: 0.1.0 }
---
kind: Telo.JsonSchema
metadata: { name: Order }
schema: { type: object, properties: { row: { $ref: "telo://Self/Line#/$defs/Row" } } }
---
kind: Telo.JsonSchema
metadata: { name: Line }
schema:
  type: object
  properties: { gone: { $ref: "#/$defs/Gone" }, order: { $ref: "telo://Self/Order" } }
  $defs: { Row: { type: object } }
${kind("ByLine", "Line")}${kind("ByOrder", "Order")}${resources}`;
        const source: ManifestSource = {
          supports: () => true,
          read: async (url: string) => ({ text, source: url }),
          resolveRelative: (_base: string, relative: string) => relative,
        };
        const graph = await new Loader([source]).loadGraph("/acme/telo.yaml", { desugarImports: true });
        return new StaticAnalyzer()
          .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
          .map((d) => `${d.code} ${d.message}`);
      };
      const refused = (name: string) =>
        `SCHEMA_COMPILE_ERROR Telo.Definition/${name}: definition schema failed to compile: ` +
        "can't resolve reference #/$defs/Gone from id telo:Acme/Line";
      const lineFirst = await findings(byLine + byOrder);
      expect(new Set(lineFirst)).toEqual(new Set([refused("ByLine"), refused("ByOrder")]));
      expect(await findings(byOrder + byLine)).toEqual(lineFirst);
    });
  });

  it("raises that of a value type's argument in its turn, and none where the type compiles no argument", () => {
    const holding = (name: string) => ({
      properties: { a: { "x-telo-type": { name, scheme: { $ref: "#/$defs/Bad" } } }, b: { $ref: "#/$defs/Gone" } },
      $defs: { Bad: { type: "object", additionalProperties: { $ref: "#/$defs/Nowhere" } } },
    });
    expect(messageOf(compileOf(holding("Telo.Url")))).toBe("can't resolve reference #/$defs/Nowhere from id #");
    expect(messageOf(compileOf(holding("Telo.TcpPort")))).toBe("can't resolve reference #/$defs/Gone from id #");
  });

  it("overflows on an id written again on a node inside the schema holding it", () => {
    const ajv = createAjv("primary");
    const twice = { $id: "acme:X", type: "object", properties: { a: { $id: "acme:X", type: "string" } } };
    expect(messageOf(() => ajv.compile(twice))).toBe('schema with key or id "acme:X" already exists');
    expect(isValidationOverflow(refusal(() => ajv.compile({ properties: { b: { $ref: "acme:X" } } })))).toBe(true);
  });

  it("names a reference to nothing at the far end of 1,000 links", () => {
    const chain = localChain("property", 1_000);
    chain.$defs.N999 = { $ref: "telo:Acme/Gone" };
    expect(refusal(compileOf(chain))).toMatchObject({ missingRef: "telo:Acme/Gone", missingSchema: "telo:Acme/Gone" });
  });

  it("compiles once the shape it misses is registered, a ring leading to it included", () => {
    const ajv = createAjv("primary");
    const ring = (next: string, extra: Schema = {}) => ({
      type: "object",
      properties: { next: { $ref: `telo:Acme/${next}#/$defs/Body` }, ...extra },
    });
    ajv.addSchema({ $defs: { Body: ring("Right", { late: { $ref: "telo:Acme/Late" } }) } }, "telo:Acme/Left", undefined, false);
    ajv.addSchema({ $defs: { Body: ring("Left") } }, "telo:Acme/Right", undefined, false);
    const schema = () => ({ $ref: "telo:Acme/Left#/$defs/Body" });

    const missing = "can't resolve reference telo:Acme/Late from id telo:Acme/Left";
    expect(messageOf(() => ajv.compile(schema()))).toBe(missing);
    // Nothing of the refused ring answers a schema reaching it elsewhere.
    expect(messageOf(() => ajv.compile({ $ref: "telo:Acme/Right#/$defs/Body" }))).toBe(missing);

    ajv.addSchema({ type: "integer" }, "telo:Acme/Late", undefined, false);
    expect(records(ajv.compile(schema()), { next: { next: { late: "x" } } })).toEqual([
      ["/next/next/late", "telo:Acme/Late/type", "must be integer"],
    ]);
  });

  it("compiles against itself where another schema was compiled since it was refused", () => {
    const ajv = createAjv("primary");
    const schema = { properties: { child: refer("#"), late: refer("telo:Acme/Late"), size: { type: "integer" } } };
    expect(messageOf(() => ajv.compile(schema))).toBe("can't resolve reference telo:Acme/Late from id #");
    ajv.compile({ type: "string" });
    ajv.addSchema({ type: "integer" }, "telo:Acme/Late", undefined, false);
    expect(records(ajv.compile(schema), { child: { size: "x" } })).toEqual([["/child/size", "#/properties/size/type", "must be integer"]]);
  });

  it("overflows on nodes that hold only references to each other", () => {
    const pair = { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } };
    expect(isValidationOverflow(refusal(compileOf({ properties: { a: { $ref: "#/$defs/A" } }, $defs: pair })))).toBe(true);
  });
});

it("a node of a meta-schema asked for by its place leaves it compiled with the instance's own options", () => {
  const META = "http://json-schema.org/draft-07/schema#";
  const ajv = createAjv("primary");
  ajv.getSchema(`${META}/definitions/nonNegativeInteger`);
  ajv.addSchema({ properties: { schema: { $ref: META } } }, "telo:Acme/Holder", undefined, false);
  const value = { schema: {} };
  expect(ajv.getSchema("telo:Acme/Holder")!(value)).toBe(true);
  // `primary` fills defaults, which AJV's options for a meta-schema do not.
  expect(value.schema).toMatchObject({ uniqueItems: false, properties: {} });
});

/** The one test of AJV's internals: what the compile order rests on, dropped by an
 *  upgrade, would otherwise nest the compiles again in silence. */
describe("what ajv's internals must keep for the compile order to hold", () => {
  it("is a table of each root's targets and a by-name call of one still uncompiled", () => {
    // The configuration keeping the generated code this reads.
    const validate = createAjv("standalone").compile({
      $ref: "#/$defs/Left",
      $defs: {
        Left: { type: "object", properties: { next: { $ref: "#/$defs/Right" } } },
        Right: { type: "object", properties: { next: { $ref: "#/$defs/Left" } } },
      },
    }) as any;
    const { "#/$defs/Left": left, "#/$defs/Right": right } = validate.schemaEnv.refs;
    const calledBy = (env: any, prefix: string) => [...(env.validate.source.scopeValues[prefix] ?? [])].map((name) => name.value.ref);
    expect(right.validate.source.validateCode).toMatch(/\bwrapper\d+\.validate\(/);
    expect([calledBy(right, "wrapper"), calledBy(right, "validate")]).toEqual([[left], []]);
    expect([calledBy(left, "wrapper"), calledBy(left, "validate")]).toEqual([[], [right.validate]]);
  });
});
