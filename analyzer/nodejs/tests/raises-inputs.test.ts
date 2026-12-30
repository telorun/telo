import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * `x-telo-raises` on an input of a kind: a call owes the code only where it
 * writes the input, or where what it writes cannot be read, and a list may name
 * it either way.
 */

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

const INPUTS = `inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      key: { type: string }
      expected: { type: string, x-telo-raises: [ERR_STALE] }
      limit: { type: integer, x-telo-raises: [ERR_TOO_LARGE] }`;

const routeList = `          catches:
            type: array
            x-telo-outcome-list: catches
            x-telo-catches-for: handler
            x-telo-context:
              type: object
              additionalProperties: false
              properties:
                error:
                  type: object
                  additionalProperties: false
                  properties:
                    code: { type: string, x-telo-caught-member: code }
                    data: { type: object, additionalProperties: true, x-telo-caught-member: data }
            items:
              type: object
              additionalProperties: false
              properties: { when: { type: boolean }, status: { type: integer }, body: {} }`;

const kinds = (store = INPUTS) => `---
kind: Telo.Definition
metadata: { name: Router }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./x.mjs#Router]
schema:
  type: object
  properties:
    routes:
      type: array
      items:
        type: object
        properties:
          handler: { x-telo-ref: { kind: Telo.Operation, use: trigger.inbound, inputs: /inputs } }
          inputs: { type: object, additionalProperties: true, default: {}, x-telo-eval: compile }
${routeList}
---
kind: Telo.Definition
metadata: { name: Composer }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./x.mjs#Composer]
schema:
  type: object
  properties:
    routes:
      type: array
      items:
        type: object
        properties:
          handler: { x-telo-ref: { kind: Telo.Operation, use: trigger.inbound } }
${routeList}
---
kind: Telo.Definition
metadata: { name: Limiter }
extends: Telo.Mount
controllers: [pkg:telo/local/js?path=./x.mjs#Limiter]
schema:
  type: object
  properties:
    routes:
      type: array
      items:
        type: object
        properties:
          handler:
            x-telo-ref:
              kind: Telo.Operation
              use: trigger.inbound
              inputs: /inputs
              inputType: { type: object, properties: { limit: { type: integer } } }
          inputs: { type: object, additionalProperties: true, default: {}, x-telo-eval: compile }
${routeList}
---
kind: Telo.Definition
metadata: { name: Put }
extends: Telo.Operation
controllers: [pkg:telo/local/js?path=./x.mjs#Put]
throws:
  codes:
    ERR_GONE:
      description: The store is gone.
      data: { type: object, required: [key], properties: { key: { type: string } } }
    ERR_STALE:
      description: Something newer is stored.
      data: { type: object, required: [current], properties: { current: { type: string } } }
    ERR_TOO_LARGE:
      description: The content is too large.
      data: { type: object, required: [key], properties: { key: { type: string } } }
${store}
schema:
  type: object
  properties:
    inputType: { $ref: "telo://manifest#/$defs/JsonSchema7" }
---
kind: Shop.Put
metadata: { name: put }
`;

async function diagnosticsOf(body: string, definitions: string, variables: string, libraries: Record<string, string> = {}) {
  const url = "/app/telo.yaml";
  const text = `kind: Telo.Application\nmetadata: { name: Shop }\n${variables}${definitions}${body}`;
  const graph = await new Loader([inMemorySource({ [url]: text, ...libraries })]).loadGraph(url, { desugarImports: true });
  return (await analyzeLoadedGraph(graph)).diagnostics;
}

async function findings(body: string, definitions = kinds(), variables = "", severity = 1, libraries = {}) {
  return (await diagnosticsOf(body, definitions, variables, libraries))
    .filter((d) => d.severity === severity)
    .map((d) => {
      const { path, uncovered } = d.data as { path?: string; uncovered?: string[] };
      return [d.code, uncovered ?? path];
    });
}

const route = (inputs: string, catches: string, kind = "Router") => `---
kind: Shop.${kind}
metadata: { name: orders }
routes:
  - handler: !ref put
${inputs}    catches:
${catches}
`;

const named = (...codes: string[]) => codes.map((code) => `      - { when: !cel "error.code == '${code}'", status: 400 }`).join("\n");
/** Each error's code, and the configurations it holds in. */
async function labelled(body: string, definitions: string, variables: string) {
  return (await diagnosticsOf(body, definitions, variables))
    .filter((d) => d.severity === 1)
    .map((d) => [d.code, /\(when .*\)$/.exec(d.message)?.[0]]);
}

const STRICT = "variables: { strict: { env: STRICT, type: boolean, default: false } }\n";
/** A `put` whose input contract is a shape the application's configuration chooses. */
const chosenContract = (strict: string, loose: string) => `--- !if
metadata: { name: PutInput }
if: !cel "variables.strict"
then: { kind: Telo.JsonSchema, schema: { type: object, properties: { expected: ${strict} } } }
else: { kind: Telo.JsonSchema, schema: { type: object, properties: { expected: ${loose} } } }
${kinds("inputType: !ref PutInput")}`;

const uncovered = (...codes: string[]) => [["UNCOVERED_THROW_CODE", codes]];

describe("a code an input raises", () => {
  it("is owed only at a call writing that input", async () => {
    expect(await findings(route("", named("ERR_GONE")))).toEqual([]);
    expect(await findings(route("    inputs: { key: a, expected: b }\n", named("ERR_GONE")))).toEqual(uncovered("ERR_STALE"));
    expect(await findings(route("    inputs: { key: a, limit: 5 }\n", named("ERR_GONE")))).toEqual(uncovered("ERR_TOO_LARGE"));
  });

  it("is owed where what the call writes is one expression, or composed by the holder", async () => {
    expect(await findings(route(`    inputs: !cel "{'key': 'a'}"\n`, named("ERR_GONE")))).toEqual(uncovered("ERR_STALE", "ERR_TOO_LARGE"));
    expect(await findings(route("", named("ERR_GONE"), "Composer"))).toEqual(uncovered("ERR_STALE", "ERR_TOO_LARGE"));
  });

  it("is owed for an input the slot's holder passes itself", async () => {
    expect(await findings(route("", named("ERR_GONE"), "Limiter"))).toEqual(uncovered("ERR_TOO_LARGE"));
  });

  it("may be named and read where the call does not write the input", async () => {
    const reading = `${named("ERR_GONE")}\n      - when: !cel "error.code == 'ERR_STALE'"\n        body: !cel "error.data.current"`;
    expect(await findings(route("", reading))).toEqual([]);
  });

  it("may be named by a retry of a call that does not write the input", async () => {
    const save = (code: string) => `---
kind: Telo.Sequence
metadata: { name: save }
steps:
  - { name: store, invoke: !ref put, inputs: { key: a }, retry: { attempts: 2, nonRetryable: [${code}] } }
`;
    const codes = async (code: string) => (await findings(save(code), kinds(), "", 2)).map(([found]) => found);
    expect(await codes("ERR_STALE")).not.toContain("NON_RETRYABLE_CODE_NOT_THROWN");
    expect(await codes("ERR_UNKNOWN")).toContain("NON_RETRYABLE_CODE_NOT_THROWN");
  });

  it("types a catch-all only where it is owed", async () => {
    const catchAll = `      - body: !cel "error.data.key"`;
    expect(await findings(route("    inputs: { limit: 5 }\n", catchAll))).toEqual([]);
    expect(await findings(route("    inputs: { expected: b }\n", catchAll))).toEqual([["CEL_UNKNOWN_FIELD", "routes[0].catches[0].body"]]);
  });

  it("is read at each step of a body, a rethrow included", async () => {
    const save = (inputs: string) => `---
kind: Telo.Sequence
metadata: { name: save }
steps:
  - name: attempt
    try: [{ name: store, invoke: !ref put, inputs: ${inputs} }]
    catch: [{ name: again, rethrow: {} }]
`;
    const body = (inputs: string) => save(inputs) + route("", `${named("ERR_GONE", "ERR_TOO_LARGE", "INTERNAL_ERROR")}`).replace("!ref put", "!ref save");
    expect(await findings(body("{ key: a }"))).toEqual([]);
    expect(await findings(body("{ key: a, expected: b }"))).toEqual(uncovered("ERR_STALE"));
  });

  it("is owed in the configurations writing the input", async () => {
    const variables = "variables: { guarded: { env: GUARDED, type: boolean, default: false } }\n";
    const chosen = (catches: string) => route(`    inputs: { key: a, expected: !if { if: !cel "variables.guarded", then: b } }\n`, catches);
    expect(await findings(chosen(named("ERR_GONE")), kinds(), variables)).toEqual(uncovered("ERR_STALE"));
    expect(await findings(chosen(named("ERR_GONE", "ERR_STALE")), kinds(), variables)).toEqual([]);
  });

  it("is owed at every call where the contract fills the input, or the target writes a contract of its own", async () => {
    const filled = kinds(INPUTS.replace("limit: { type: integer,", "limit: { type: integer, default: 9,"));
    expect(await findings(route("", named("ERR_GONE")), filled)).toEqual(uncovered("ERR_TOO_LARGE"));
    const own = `---\nkind: Shop.Put\nmetadata: { name: own }\ninputType: { type: object, properties: { limit: { type: integer } } }\n`;
    expect(await findings(own + route("", named("ERR_GONE")).replace("!ref put", "!ref own"))).toEqual(uncovered("ERR_STALE", "ERR_TOO_LARGE"));
  });

  it("is read off a contract naming a shape, or extending one", async () => {
    const shape = `---
kind: Telo.JsonSchema
metadata: { name: PutInput }
schema:
  type: object
  properties: { expected: { type: string, x-telo-raises: [ERR_STALE] }, limit: { type: integer } }
`;
    const byName = shape + kinds("inputType: !ref PutInput");
    expect(await findings(route("", named("ERR_GONE", "ERR_TOO_LARGE")), byName)).toEqual([]);
    expect(await findings(route("    inputs: { expected: b }\n", named("ERR_GONE", "ERR_TOO_LARGE")), byName)).toEqual(uncovered("ERR_STALE"));
    const extending =
      shape + kinds("inputType: { kind: Telo.JsonSchema, extends: !ref PutInput, schema: { type: object, properties: { limit: { type: integer, x-telo-raises: [ERR_TOO_LARGE] } } } }");
    expect(await findings(route("", named("ERR_GONE")), extending)).toEqual([]);
  });

  it("is read off a contract as each configuration has it", async () => {
    // Where the mark is absent, nothing ties the code to the input.
    const contract = chosenContract("{ type: string, x-telo-raises: [ERR_STALE] }", "{ type: string }");
    expect(await labelled(route("", named("ERR_GONE", "ERR_TOO_LARGE")), contract, STRICT)).toEqual([
      ["UNCOVERED_THROW_CODE", "(when variables.strict is false)"],
    ]);
  });

  it("is read the same where the handler is written as a kind's name", async () => {
    const contract = chosenContract("{ type: string, x-telo-raises: [ERR_STALE] }", "{ type: string }");
    const refused = ["INVALID_REFERENCE_FORM", "routes[0].handler"];
    const calling = (inputs: string) => findings(route(inputs, named("ERR_GONE")).replace("!ref put", "Shop.Put"), contract, STRICT);
    expect(await calling("    inputs: { expected: b }\n")).toEqual([refused, ...uncovered("ERR_STALE", "ERR_TOO_LARGE")]);
    expect(await calling("")).toEqual([refused, ...uncovered("ERR_TOO_LARGE"), ...uncovered("ERR_STALE", "ERR_TOO_LARGE")]);
  });

  describe("by a contract of a library the application imports twice", () => {
    const TIED = "Tied: { source: /acme.yaml, variables: { strict: true } }";
    const LOOSE = "Loose: { source: /acme.yaml, variables: { strict: false } }";
    const library = (name: string, head: string, documents = "") => `kind: Telo.Library\nmetadata: { name: ${name} }\n${head}\n${documents}`;
    const libraries = {
      "/acme.yaml": library(
        "Acme",
        "variables: { strict: { type: boolean, default: true } }\nexports: { kinds: [Put, Router] }",
        chosenContract("{ type: string, x-telo-raises: [ERR_STALE] }", "{ type: string }").replace("Shop.Put", "Self.Put"),
      ),
      "/outer.yaml": library("Outer", `imports: { ${TIED}, ${LOOSE} }\nexports: { kinds: [Loose.Put] }`),
    };
    /** A call writing no input of a \`put\` of a kind extending \`parent\`. */
    const calling = (parent: string, imports: string[], catches = named("ERR_GONE", "ERR_TOO_LARGE")) =>
      findings(
        route("", catches).replace("Shop.Router", "Tied.Router"),
        `---\n{ kind: Telo.Definition, metadata: { name: Save }, extends: ${parent}, schema: { type: object } }\n---\n{ kind: Shop.Save, metadata: { name: put } }\n`,
        `imports: { ${imports.join(", ")}, Outer: /outer.yaml }\n`,
        1,
        libraries,
      );

    it("is owed as the import named by the kind's `extends:` has it, whichever comes first", async () => {
      for (const imports of [[TIED, LOOSE], [LOOSE, TIED]]) {
        expect(await calling("Loose.Put", imports)).toEqual(uncovered("ERR_STALE"));
        expect(await calling("Tied.Put", imports)).toEqual([]);
      }
    });

    it("types a catch-all only where that import owes it", async () => {
      const catches = `${named("ERR_GONE")}\n      - body: !cel "error.data.key"`;
      expect(await calling("Loose.Put", [TIED, LOOSE], catches)).toEqual([["CEL_UNKNOWN_FIELD", "routes[0].catches[1].body"]]);
      expect(await calling("Tied.Put", [TIED, LOOSE], catches)).toEqual([]);
    });

    it("is owed where the import cannot be told", async () => {
      expect(await calling("Outer.Put", [TIED, LOOSE])).toEqual(uncovered("ERR_STALE"));
    });
  });
});

describe("RAISES_INVALID on an input", () => {
  it("refuses an undeclared code, and a mark that is on no input", async () => {
    const wrong = `inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      expected: { type: string, x-telo-raises: [ERR_STALE, ERR_ELSEWHERE] }
      options: { type: object, properties: { limit: { type: integer, x-telo-raises: [ERR_TOO_LARGE] } } }`;
    expect(await findings("", kinds(wrong))).toEqual([
      ["RAISES_INVALID", "inputType.schema.properties.expected.x-telo-raises[1]"],
      ["RAISES_INVALID", "inputType.schema.properties.options.properties.limit.x-telo-raises"],
    ]);
  });

  it("refuses, at the contract naming it, a shape raising a code the kind does not declare", async () => {
    const shape = `---
kind: Telo.JsonSchema
metadata: { name: PutInput }
schema: { type: object, properties: { expected: { type: string, x-telo-raises: [ERR_ELSEWHERE] } } }
`;
    expect(await findings("", shape + kinds("inputType: !ref PutInput"))).toEqual([["RAISES_INVALID", "inputType"]]);
  });

  it("refuses such a shape in the configurations holding it", async () => {
    const contract = chosenContract("{ type: string, x-telo-raises: [ERR_ELSEWHERE] }", "{ type: string }");
    expect(await labelled("", contract, STRICT)).toEqual([["RAISES_INVALID", "(when variables.strict is true)"]]);
  });
});
