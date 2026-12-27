import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { DefinitionRegistry } from "../src/definition-registry.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

/** Every diagnostic the entry's analysis reports, as `[code, path, message]`. */
async function check(files: Record<string, string>): Promise<Array<[string, string, string]>> {
  const graph = await new Loader([inMemorySource(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
    .map((d) => [String(d.code), String((d.data as { path?: unknown } | undefined)?.path), d.message]);
}

const app = (body: string) => ({ "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\n---\n${body}` });

const TAIL =
  "so validating any value against it never ends. A schema may refer back to itself only beneath 'properties', " +
  "'patternProperties', 'additionalProperties', 'items', 'additionalItems', 'prefixItems' or 'contains'.";

const TOO_DEEP = "it nests past what this engine can follow: nest it less deeply.";

/** A kind whose `s` holds a value of the named shape `S1`, and a resource giving one. */
const HOLDER = `kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties:
    s: { $ref: "telo://Self/S1" }
---
kind: Self.Holder
metadata: { name: h }
s: 3
`;

describe("a schema recursing in place", () => {
  it("is one finding at a named shape referring to itself through anyOf, and no value is validated against it", async () => {
    expect(
      await check(
        app(`kind: Telo.JsonSchema
metadata: { name: S1 }
schema:
  anyOf:
    - { $ref: "telo://Self/S1" }
    - { type: string }
---
${HOLDER}`),
      ),
    ).toEqual([
      [
        "SCHEMA_IN_PLACE_CYCLE",
        "schema",
        `Telo.JsonSchema 'S1': its schema comes back to where it started without descending into the value — 'anyOf/0' of S1 refers to S1 — ${TAIL}`,
      ],
    ]);
  });

  it("is one finding at the first of two named shapes referring to each other through oneOf", async () => {
    expect(
      await check(
        app(`kind: Telo.JsonSchema
metadata: { name: S1 }
schema: { oneOf: [{ $ref: "telo://Self/S2" }, { type: string }] }
---
kind: Telo.JsonSchema
metadata: { name: S2 }
schema: { oneOf: [{ $ref: "telo://Self/S1" }, { type: integer }] }
---
${HOLDER}`),
      ),
    ).toEqual([
      [
        "SCHEMA_IN_PLACE_CYCLE",
        "schema",
        `Telo.JsonSchema 'S1': its schema comes back to where it started without descending into the value — 'oneOf/0' of S1 refers to S2, where 'oneOf/0' of S2 refers to S1 — ${TAIL}`,
      ],
    ]);
  });

  it("is one finding at a kind whose schema refers to its own root through anyOf", async () => {
    expect(
      await check(
        app(`kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema: { anyOf: [{ $ref: "#" }] }
---
kind: Self.Holder
metadata: { name: h }
`),
      ),
    ).toEqual([
      [
        "SCHEMA_IN_PLACE_CYCLE",
        "schema",
        `Telo.Definition 'Holder': its schema comes back to where it started without descending into the value — 'anyOf/0' of schema refers to schema — ${TAIL}`,
      ],
    ]);
  });

  it("leaves a named shape referring to itself beneath an item alone", async () => {
    expect(
      await check(
        app(`kind: Telo.JsonSchema
metadata: { name: S1 }
schema:
  type: object
  properties:
    children: { type: array, items: { $ref: "telo://Self/S1" } }
---
kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties:
    s: { $ref: "telo://Self/S1" }
---
kind: Self.Holder
metadata: { name: h }
s: { children: [{ children: [] }] }
`),
      ),
    ).toEqual([]);
  });

  it("reports a library's cyclic named shape at the consumer's imports: entry", async () => {
    const files = {
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
imports: { Lib: ../lib/telo.yaml }
`,
      "/lib/telo.yaml": `kind: Telo.Library
metadata: { name: CyclicLib }
---
kind: Telo.JsonSchema
metadata: { name: S1 }
schema: { allOf: [{ $ref: "telo://Self/S1" }] }
`,
    };
    expect(await check(files)).toEqual([
      [
        "SCHEMA_IN_PLACE_CYCLE",
        "imports.Lib",
        "Imported library 'CyclicLib', reached through import 'Lib': Telo.JsonSchema 'S1': its schema comes back to where it " +
          `started without descending into the value — 'allOf/0' of S1 refers to S1 — ${TAIL}`,
      ],
    ]);
  });

  it("is a finding at a kind document declared as a scope member", async () => {
    const found = await check(
      app(`kind: Telo.Sequence
metadata: { name: main }
with:
  - kind: Telo.Definition
    metadata: { name: Inner }
    extends: Telo.Provider
    controllers: ["pkg:telo/local/js?path=./x.mjs"]
    schema: { oneOf: [{ $ref: "#" }] }
steps: []
`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_IN_PLACE_CYCLE", "with[0].schema"]]);
  });

  it("is a finding at a function's own parameter schema", async () => {
    const found = await check(
      app(`kind: Telo.Function
metadata: { name: twice }
params:
  - name: x
    schema: { anyOf: [{ $ref: "#" }, { type: integer }] }
returns: { schema: { type: integer } }
body: !cel "x * 2"
`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_IN_PLACE_CYCLE", "params[0].schema"]]);
  });

  it("is a finding at a need type's field, the field read as its own root", async () => {
    const found = await check(
      app(`kind: Telo.NeedType
metadata: { name: Db }
fields:
  url: { $defs: { L: { anyOf: [{ $ref: "#/$defs/L" }] } }, $ref: "#/$defs/L" }
`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_IN_PLACE_CYCLE", "fields.url"]]);
  });
});

describe("a local reference naming nothing in a schema validated alone", () => {
  it("is one finding at the reference in a need type's field", async () => {
    const found = await check(
      app(`kind: Telo.NeedType
metadata: { name: Db }
fields:
  url: { type: string, allOf: [{ $ref: "#/properties/url" }] }
`),
    );
    expect(found).toEqual([
      [
        "SCHEMA_COMPILE_ERROR",
        "fields.url.allOf[0].$ref",
        "Telo.NeedType 'Db': the schema at 'fields.url' does not compile: its $ref '#/properties/url' names no node of it. " +
          "A '#' reference is read from the root of 'fields.url', which is a schema of its own.",
      ],
    ]);
  });

  it("is one finding at the reference in a module's variables: entry", async () => {
    const found = await check({
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
variables:
  b: { env: B, type: object, default: {}, $ref: "#/$defs/Nope" }
`,
    });
    expect(found.filter(([code]) => code === "SCHEMA_COMPILE_ERROR").map(([code, path]) => [code, path])).toEqual([
      ["SCHEMA_COMPILE_ERROR", "variables.b.$ref"],
    ]);
  });

  it("reports a library's at the consumer's imports: entry", async () => {
    const files = {
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
imports: { Lib: { source: ../lib/telo.yaml, variables: { b: 1 } } }
`,
      "/lib/telo.yaml": `kind: Telo.Library
metadata: { name: DanglingLib }
variables:
  b: { $ref: "#/$defs/Nope" }
`,
    };
    expect(await check(files)).toEqual([
      [
        "SCHEMA_COMPILE_ERROR",
        "imports.Lib",
        "Imported library 'DanglingLib', reached through import 'Lib': Telo.Library 'DanglingLib': the schema at 'variables.b' " +
          "does not compile: its $ref '#/$defs/Nope' names no node of it. A '#' reference is read from the root of 'variables.b', " +
          "which is a schema of its own.",
      ],
    ]);
  });
});

describe("the compile of a schema recursing in place", () => {
  const LOOP = (schema: string) => `kind: Telo.Definition
metadata: { name: Loop }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema: ${schema}
`;
  const PAIR = `$defs: { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } }`;
  const PAIR_CYCLE = `Telo.Definition 'Loop': its schema comes back to where it started without descending into the value — '$defs/A' of schema refers to schema at '$defs/B', where '$defs/B' of schema refers to schema at '$defs/A' — ${TAIL}`;

  it("keeps the compile error of a reference naming nothing that is met first", async () => {
    expect(
      await check(
        app(LOOP(`{ type: object, properties: { gone: { $ref: "#/$defs/Gone" }, a: { $ref: "#/$defs/A" } }, ${PAIR} }`)),
      ),
    ).toEqual([
      [
        "SCHEMA_COMPILE_ERROR",
        "schema",
        "Telo.Definition/Loop: definition schema failed to compile: can't resolve reference #/$defs/Gone from id #",
      ],
      ["SCHEMA_IN_PLACE_CYCLE", "schema", PAIR_CYCLE],
    ]);
  });

  it("is a compile error at a second kind document of one name, which the cycle is not reported at", async () => {
    const second = LOOP(`{ type: object, properties: { a: { $ref: "#/$defs/A" } }, ${PAIR} }`);
    const found = await check(app(`${LOOP("{ type: object }")}---\n${second}`));
    expect(found.filter(([code]) => code !== "DUPLICATE_RESOURCE_NAME")).toEqual([
      ["SCHEMA_COMPILE_ERROR", "schema", `Telo.Definition/Loop: definition schema failed to compile: ${TOO_DEEP}`],
    ]);
  });

  it("is one finding where an expression is held to a function's result recursing in place", async () => {
    const found = await check(
      app(`kind: Telo.JsonSchema
metadata: { name: Knot }
schema: { anyOf: [{ $ref: "telo://Self/Knot" }, { type: integer }] }
---
kind: Telo.Function
metadata: { name: tie }
params: [{ name: x, schema: { type: boolean } }]
returns: { schema: { $ref: "telo://Self/Knot" } }
body: !cel "{'label': 'x'}"
`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_IN_PLACE_CYCLE", "schema"]]);
  });

  it("is one finding where a value read from it is held to another schema", async () => {
    const knot = `{ type: object, properties: { part: { anyOf: [{ $ref: "#/properties/part" }, { type: string }] }, size: { type: integer } } }`;
    const found = await check(
      app(`kind: Telo.Definition
metadata: { name: Tie }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema: { type: object }
inputType: ${knot}
outputType: ${knot}
---
kind: Self.Tie
metadata: { name: tie }
---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - { name: one, invoke: !ref tie }
  - { name: two, invoke: !ref tie, inputs: { size: !cel "steps.one.result.part" } }
`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([
      ["SCHEMA_IN_PLACE_CYCLE", "inputType"],
      ["SCHEMA_IN_PLACE_CYCLE", "outputType"],
    ]);
  });

  it("is one finding where a union's branch is the schema itself and a value fits several", async () => {
    const loop = LOOP(`{ properties: { label: { type: string } }, anyOf: [{ $ref: "#" }, { type: object }] }`);
    const found = await check(
      app(`${loop}---\nkind: Self.Loop\nmetadata: { name: one }\nlabel: !cel "1 + 1"\n`),
    );
    expect(found.map(([code]) => code).sort()).toEqual(["CEL_TYPE_ERROR", "SCHEMA_IN_PLACE_CYCLE"]);
  });
});

/** A property whose default is filled inside itself without end. */
const GROWING = `{ type: object, properties: { a: { type: object } }, allOf: [{ properties: { a: { default: {} } } }, { properties: { a: { $ref: "#" } } }] }`;

describe("a schema default that recreates itself", () => {
  it("is refused at the resource of a templated kind whose body reads it", async () => {
    expect(
      await check(
        app(`kind: Telo.Definition
metadata: { name: Wrap }
extends: Telo.Operation
schema: ${GROWING}
resources:
  - kind: Telo.Value
    metadata: { name: inner }
    value: !cel "self.a"
invoke: !ref inner
---
kind: Self.Wrap
metadata: { name: wrap }
`),
      ),
    ).toEqual([
      [
        "SCHEMA_NESTING_EXCEEDED",
        "undefined",
        "Self.Wrap (App.Wrap)/wrap: the resource cannot be validated — validating it nests past what this engine can follow: nest it less deeply.",
      ],
    ]);
  });

  it("is refused at the default of a library's own entry, and a nested one is filled before it is judged", async () => {
    expect(
      await check({
        "/app/telo.yaml": `kind: Telo.Library
metadata: { name: Lib }
variables:
  tree: { type: object, allOf: [{ properties: { a: { default: {} } } }, { properties: { a: { $ref: "#" } } }], default: {} }
  server: { type: object, required: [port], properties: { port: { type: integer, default: 80 } }, default: {} }
  files: { type: object, properties: { root: { type: string, x-telo-type: Telo.HostPath, default: data } }, default: {} }
`,
      }),
    ).toEqual([
      [
        "SCHEMA_NESTING_EXCEEDED",
        "variables.tree.default",
        "Telo.Library/Lib: the default of variables.tree cannot be validated — validating it nests past what this engine can follow: nest it less deeply.",
      ],
      ["HOST_PATH_RELATIVE", "variables.files.properties.root.default", expect.any(String)],
    ]);
  });

  it("leaves the names another resource reads off it as they are written", async () => {
    const found = await check(
      app(`kind: Telo.Definition
metadata: { name: Registry }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties: { handlers: { type: object }, a: { type: object } }
  allOf: [{ properties: { a: { default: {} } } }, { properties: { a: { $ref: "#" } } }]
---
kind: Telo.Definition
metadata: { name: Save }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties:
    registry: { x-telo-ref: { kind: Self.Registry, use: dependency } }
    handler: { type: string, x-telo-known-values: { keysOf: /registry/handlers } }
---
kind: Self.Registry
metadata: { name: registry }
handlers: { article: {} }
---
kind: Self.Save
metadata: { name: save }
registry: !ref registry
handler: articles
`),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([
      ["SCHEMA_NESTING_EXCEEDED", "undefined"],
      ["VALUE_UNKNOWN", "handler"],
    ]);
  });
});

describe("a long chain of references that closes nowhere", () => {
  /** Per form: a link to the next node, a value the chain refuses, and what is said of it. */
  const FORMS: Record<string, [link: (to: string) => object, label: object, path: string, refusal: string]> = {
    "a node holding only a $ref": [($ref) => ({ $ref }), { size: "x" }, "label.size", "/label/size must be integer"],
    allOf: [($ref) => ({ allOf: [{ $ref }] }), { size: "x" }, "label.size", "/label/size must be integer"],
    "allOf beside a type": [
      ($ref) => ({ type: "object", allOf: [{ $ref }] }),
      { size: "x" },
      "label.size",
      "/label/size must be integer",
    ],
    "a property": [
      ($ref) => ({ type: "object", properties: { next: { $ref } } }),
      { next: { next: 5 } },
      "label.next.next",
      "/label/next/next must be object",
    ],
  };
  const chain = (form: string, links: number) => ({
    type: "object",
    properties: { label: { $ref: "#/$defs/D0" } },
    $defs: Object.fromEntries([
      ...Array.from({ length: links }, (_, i) => [`D${i}`, FORMS[form]![0](`#/$defs/D${i + 1}`)]),
      [`D${links}`, { type: "object", properties: { size: { type: "integer" } } }],
    ]),
  });

  it.each(Object.keys(FORMS))("is judged by what it holds, at 200 links through %s", async (form) => {
    const [, label, path, refusal] = FORMS[form]!;
    expect(
      await check(
        app(`kind: Telo.Definition
metadata: { name: Long }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema: ${JSON.stringify(chain(form, 200))}
---
kind: Self.Long
metadata: { name: long }
label: ${JSON.stringify(label)}
`),
      ),
    ).toEqual([["SCHEMA_VIOLATION", path, `Self.Long (App.Long)/long: ${refusal}`]]);
  });

  // Asked of the registry alone: the analysis's own walks still nest once per link.
  it.each(Object.keys(FORMS))("is judged by what it holds, at 1,000 links through %s", (form) => {
    const [, label, path, refusal] = FORMS[form]!;
    const registry = new DefinitionRegistry();
    const schema = chain(form, 1_000);
    expect(registry.schemaCompileError(schema)).toBeUndefined();
    const judged = registry.validateResourceConfig({ label }, schema);
    expect(judged.finished && judged.issues.map((issue) => [issue.path, issue.message])).toEqual([[path, refusal]]);
  });
});
