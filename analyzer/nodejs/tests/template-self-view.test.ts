import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph, Loader, undeclaredSelfReads, type ManifestSource } from "../src/index.js";
import { DiagnosticSeverity } from "../src/types.js";

/**
 * `self` in a kind's own CEL is the resource's declaration: `self.name` is the
 * kind's `name` field, and the resource's own name is `self.metadata.name`.
 */

const URL = "/virtual/acme.yaml";

async function graphOf(...documents: string[]) {
  const text = ["kind: Telo.Application\nmetadata: { name: Acme }", LABEL, ...documents].join("\n---\n");
  const source: ManifestSource = {
    supports: (url) => url === URL,
    read: async (url) => ({ text, source: url }),
    resolveRelative: (_, relative) => relative,
  };
  return new Loader([source]).loadGraph(URL, { desugarImports: true });
}

async function found(...documents: string[]) {
  const { diagnostics } = await analyzeLoadedGraph(await graphOf(...documents));
  return diagnostics
    .filter((d) => d.severity === DiagnosticSeverity.Error)
    .map((d) => ({ code: d.code, path: String((d.data as { path?: string }).path), message: d.message }));
}

const placed = (findings: { code?: unknown; path: string }[]) => findings.map((d) => `${String(d.code)} ${d.path}`).sort();

const FIELDS = "{ type: object, properties: { title: { type: string }, size: { type: integer } } }";

/** A kind with a controller, a string and an integer field. */
const LABEL = `
kind: Telo.Definition
metadata: { name: Label }
extends: Telo.Operation
controllers: [pkg:npm/none@0.0.0]
inputType: ${FIELDS}
outputType: ${FIELDS}
schema:
  type: object
  additionalProperties: false
  required: [title, size]
  properties: { title: { type: string }, size: { type: integer } }`.trim();

/** A kind of `schema` writing `title` and `size` everywhere a template body, or
 *  a `base:` mapping, fills a typed slot. */
const reading = (form: "body" | "base", schema: string, title: string, size = "1", name = "Read") =>
  form === "base"
    ? `
kind: Telo.Definition
metadata: { name: ${name} }
extends: Self.Label
schema: ${schema}
base: { title: ${title}, size: ${size} }`.trim()
    : `
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
outputType: ${FIELDS}
schema: ${schema}
resources:
  - { kind: Self.Label, metadata: { name: entry }, title: ${title}, size: ${size} }
invoke: !ref entry
inputs: { title: ${title}, size: ${size} }
result: { title: ${title}, size: ${size} }`.trim();

const named = (type: string) => `{ type: object, required: [name], properties: { name: ${type} } }`;

describe.each([
  ["body", ["inputs", "resources[0]", "result"]],
  ["base", ["base"]],
] as const)("`self.name` in a kind's own CEL (%s)", (form, places) => {
  const at = (code: string, field: string) => places.map((place) => `${code} ${place}.${field}`);

  it("is the declared field, typed as declared", async () => {
    expect(await found(reading(form, named("{ type: string }"), '!cel "self.name"'))).toEqual([]);
    expect(await found(reading(form, named("{ type: integer }"), "t", '!cel "self.name + 1"'))).toEqual([]);
    expect(placed(await found(reading(form, named("{ type: integer }"), `!cel "self.name + 'x'"`)))).toEqual(
      at("CEL_TYPE_ERROR", "title"),
    );
  });

  it.each([
    ["a closed schema", "{ type: object, additionalProperties: false, properties: {} }"],
    ["an open schema", "{ type: object, additionalProperties: true, properties: {} }"],
  ])("is refused where %s declares none, naming where the resource's name is", async (_, schema) => {
    const findings = await found(reading(form, schema, '!interpolate "${{ self.name }}/x"'));
    expect(placed(findings)).toEqual(at("CEL_UNKNOWN_FIELD", "title"));
    expect([...new Set(findings.map((d) => d.message))]).toEqual([
      "Telo.Definition/Read: !interpolate: 'self.name' is not defined (available: kind, metadata). " +
        "`self` holds the fields this kind declares. The resource's own name is `self.metadata.name`.",
    ]);
  });

  it("leaves `self.metadata.name` and `self.kind` always present", async () => {
    expect(await found(reading(form, "{ type: object, properties: {} }", '!cel "self.metadata.name"'))).toEqual([]);
    expect(await found(reading(form, "{ type: object, properties: {} }", '!cel "self.kind"'))).toEqual([]);
  });
});

describe("a field declared in a branch of the kind's schema", () => {
  const NAMED = "{ properties: { name: { type: string } } }";
  const kind = (schema: string) => `
kind: Telo.Definition
metadata: { name: Read }
extends: Telo.Operation
schema: { type: object, ${schema} }
resources:
  - kind: Telo.Value
    metadata: { name: entry }
    value: !if { if: !cel "has(self.name) && self.name == 'a'", then: yes1, else: !cel "self.name" }
invoke: !ref entry`.trim();

  it.each([
    ["allOf", `allOf: [${NAMED}]`],
    ["anyOf", `anyOf: [${NAMED}, { properties: { other: { type: string } } }]`],
    ["oneOf in allOf", `allOf: [{ oneOf: [${NAMED}] }]`],
    ["then", `if: { required: [name] }, then: ${NAMED}`],
    ["a local reference", `allOf: [{ $ref: "#/$defs/Named" }], $defs: { Named: ${NAMED} }`],
    ["beside a local reference", 'allOf: [{ $ref: "#/$defs/Size", properties: { name: { type: string } } }], $defs: { Size: { type: object } }'],
    ["a root that is a local reference", `$ref: "#/$defs/Named", $defs: { Named: ${NAMED} }`],
  ])("is declared (%s)", async (_, schema) => {
    expect(await found(kind(schema))).toEqual([]);
  });

  // A type only some resources' values have is not the field's.
  it("is untyped where only a conditional place declares it", async () => {
    const reading = (value: string) => `
kind: Telo.Definition
metadata: { name: Read }
extends: Telo.Operation
schema:
  type: object
  properties: { as: { type: string } }
  if: { properties: { as: { const: text } } }
  then: { properties: { value: { type: integer } } }
  else: { properties: { value: { type: string } } }
  anyOf: [{ properties: { mode: { enum: [a, b] } } }, { properties: { mode: { type: string } } }]
resources: [{ kind: Telo.Value, metadata: { name: entry }, value: ${value} }]
invoke: !ref entry`.trim();
    expect(await found(reading(`!cel "self.as == 'text' ? self.value + '!' : ''"`))).toEqual([]);
    expect((await found(reading('!switch { switch: !cel "self.mode", cases: { a: 1, b: 2 } }'))).map((d) => d.code)).toContain("BRANCH_NOT_EXHAUSTIVE");
    expect(await found(reading('!switch { switch: !cel "self.mode", cases: { a: 1, c: 2 }, default: 3 }'))).toEqual([]);
  });

  it.each([
    ["the root", '$ref: "https://acme.example/shape.json"'],
    ["a branch", 'allOf: [{ $ref: "https://acme.example/shape.json" }]'],
  ])("is unknown where %s names a shape that is not followed, so no read is refused", async (_, schema) => {
    const unknown = (await found(kind(schema))).filter((d) => d.code === "CEL_UNKNOWN_FIELD");
    expect(unknown).toEqual([]);
  });

  it("leaves another field undeclared", async () => {
    expect(placed(await found(kind(`allOf: [{ properties: { title: { type: string } } }]`))).length).toBeGreaterThan(0);
  });
});

describe("a field declared through a reference", () => {
  const SHAPE = `
kind: Telo.JsonSchema
metadata: { name: Shape }
schema:
  type: object
  required: [name]
  properties: { name: { type: string }, size: { $ref: "#/$defs/Size" } }
  $defs: { Size: { type: integer } }`.trim();
  const SIZED = "{ type: object, properties: { name: { type: string }, size: { type: integer } } }";
  const PLAIN = "{ type: object, properties: { other: { type: string } } }";
  const kind = (schema: string, title: string, size = "1") => reading("body", `{ type: object, ${schema} }`, title, size);
  const forms: [string, string, string][] = [
    ["#/definitions/R", `allOf: [{ $ref: "#/definitions/R" }], definitions: { R: ${SIZED} }`, `allOf: [{ $ref: "#/definitions/R" }], definitions: { R: ${PLAIN} }`],
    ["#/properties/a", `allOf: [{ $ref: "#/properties/a" }], properties: { a: ${SIZED} }`, `allOf: [{ $ref: "#/properties/a" }], properties: { a: ${PLAIN} }`],
    ["a named shape in a branch", 'allOf: [{ $ref: "telo://Self/Shape" }]', 'allOf: [{ $ref: "telo://Self/Other" }]'],
    ["a named shape at the root", '$ref: "telo://Self/Shape", properties: { extra: { type: string } }', '$ref: "telo://Self/Other", properties: { extra: { type: string } }'],
    ["a pointer into a named shape", 'allOf: [{ $ref: "telo://Self/Holder#/properties/held" }]', 'allOf: [{ $ref: "telo://Self/Holder#/properties/other" }]'],
  ];
  const HOLDER = `kind: Telo.JsonSchema\nmetadata: { name: Holder }\nschema: { type: object, properties: { held: ${SIZED}, other: ${PLAIN} } }`;
  const OTHER = `kind: Telo.JsonSchema\nmetadata: { name: Other }\nschema: ${PLAIN}`;

  it.each(forms)("is declared and typed (%s)", async (_, schema) => {
    expect(await found(kind(schema, '!cel "self.name"', '!cel "self.size"'), SHAPE, HOLDER, OTHER)).toEqual([]);
    // The wrong type is refused, so the field is read as its own document types it.
    expect(new Set((await found(kind(schema, '!cel "self.size + \'x\'"'), SHAPE, HOLDER, OTHER)).map((d) => d.code))).toEqual(new Set(["CEL_TYPE_ERROR"]));
  });

  it.each(forms)("leaves a field beside it undeclared (%s)", async (_, schema, without) => {
    for (const [declares, field] of [[schema, "nmae"], [without, "name"]] as const) {
      const findings = await found(kind(declares, `!cel "self.${field}"`), SHAPE, HOLDER, OTHER);
      expect(new Set(findings.map((d) => d.code))).toEqual(new Set(["CEL_UNKNOWN_FIELD"]));
      expect(findings).toHaveLength(3);
    }
  });

  it("joins what the kind writes beside its root shape, the kind's own field winning", async () => {
    const child = `
kind: Telo.Definition
metadata: { name: Child }
extends: Self.Read
schema: { type: object, required: [extra], properties: { extra: { type: string }, size: { type: string } } }
result: { title: !cel "self.name + self.extra + self.size" }`.trim();
    const parent = kind('$ref: "telo://Self/Shape"', '!cel "self.name"');
    expect(await found(SHAPE, parent, child, "kind: Self.Child\nmetadata: { name: child }\nname: a\nextra: b\nsize: c")).toEqual([]);
    expect(placed(await found(SHAPE, parent, child, "kind: Self.Child\nmetadata: { name: child }"))).toEqual(
      expect.arrayContaining(["SCHEMA_VIOLATION extra", "SCHEMA_VIOLATION name"]),
    );
  });
});

describe("`self.name` filling a call's typed input", () => {
  it("is refused where the declared type does not fit", async () => {
    const kind = reading("body", named("{ type: integer }"), "t").replace("inputs: { title: t,", 'inputs: { title: !cel "self.name",');
    expect(placed(await found(kind))).toEqual(["CEL_TYPE_ERROR inputs.title"]);
  });
});

describe("`self.name` along `extends`", () => {
  const parent = reading("body", named("{ type: string }"), '!cel "self.name"', "1", "Parent");
  const child = (base: string) => `
kind: Telo.Definition
metadata: { name: Child }
extends: Self.Parent
schema: { type: object, required: [title], properties: { title: { type: string } } }
${base}
result: { title: !cel "self.name" }`.trim();

  it("is inherited without `base:`, and undeclared with it", async () => {
    expect(await found(parent, child(""))).toEqual([]);
    expect(placed(await found(parent, child('base: { name: !cel "self.title" }')))).toEqual(["CEL_UNKNOWN_FIELD result.title"]);
  });
});

describe("a declared `name` forwarded into a body entry", () => {
  it("is judged where the consumer wrote it, as any declared field is", async () => {
    const kind = reading("body", named("{}"), '!cel "self.name"');
    const consumer = (name: string) => `kind: Self.Read\nmetadata: { name: read }\nname: ${name}`;
    expect(await found(kind, consumer("a title"))).toEqual([]);
    expect(placed(await found(kind, consumer("5")))).toEqual(["SCHEMA_VIOLATION name"]);
  });
});

describe("undeclaredSelfReads", () => {
  const readsOf = async (document: string, ...others: string[]) => {
    const graph = await graphOf(document, ...others);
    const definition = graph.modules.get(graph.rootSource)!.owner.manifests[2] as ResourceManifest;
    return undeclaredSelfReads(definition, definition.schema as Record<string, unknown>);
  };
  const refused = async (...documents: string[]) =>
    (await found(...documents)).filter((d) => d.code === "CEL_UNKNOWN_FIELD" || d.code === "REPEAT_SOURCE_INVALID").map((d) => d.path);

  it("finds exactly the reads `telo check` refuses", async () => {
    const definition = `
kind: Telo.Definition
metadata: { name: Read }
extends: Telo.Operation
schema: { type: object, properties: { label: { type: string } } }
status: { type: object, properties: { at: { type: string } } }
resources:
  - kind: Telo.Value
    metadata: { name: entry }
    value:
      member: !cel "self.a"
      presence: !cel "has(self.b)"
      index: !cel "self['c']"
      optional: !cel "self.?d.orValue('')"
      absolute: !cel ".self.e"
      hole: !interpolate "\${{ self.label }} \${{ self.f }}"
      list: [!cel "self.g"]
      declared: !cel "self.label + self.kind + self.metadata.name"
      bound: !cel "cel.bind(self, {'h': 1}, self.h)"
      whole: !cel "dyn(self).i"
      quoted: !cel "'self.j'"
  - !if
    metadata: { name: chosen }
    if: !cel "self.k == 'x'"
    then: { kind: Telo.Value, value: 1 }
    else: { kind: Telo.Value, value: 2 }
  - !for-each
    metadata: { name: each }
    in: !cel "self.l"
    emit: { kind: Telo.Value, value: 1 }
invoke: !ref entry
inputs: { m: !cel "self.m" }
result: { n: !cel "self.n" }
observed: { at: !cel "self.o" }`.trim();
    const reads = await readsOf(definition);
    expect(reads.map((read) => read.field).sort()).toEqual([..."abcdefgklmno"]);
    expect(reads.map((read) => read.path).sort()).toEqual((await refused(definition)).sort());
  });

  it("judges a `self` the entry's kind binds in a region of its own as `telo check` does", async () => {
    const holder = `
kind: Telo.Definition
metadata: { name: Read }
extends: Telo.Operation
schema: { type: object, properties: { label: { type: string } } }
resources: [{ kind: Self.Binder, metadata: { name: entry }, each: !cel "self.own" }]
invoke: !ref entry`.trim();
    const binder = `
kind: Telo.Definition
metadata: { name: Binder }
extends: Telo.Operation
controllers: [pkg:npm/none@0.0.0]
schema:
  type: object
  properties:
    each:
      type: string
      x-telo-eval: runtime
      x-telo-context:
        type: object
        properties:
          self: { type: object, additionalProperties: false, properties: { own: { type: string } } }`.trim();
    expect((await readsOf(holder, binder)).map((read) => read.path)).toEqual(await refused(holder, binder));
  });
});
