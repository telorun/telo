import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { collectModuleDocuments } from "../src/flatten-for-analyzer.js";
import type { ManifestSource } from "../src/types.js";

/** Fields delegated to an evaluator a `Telo.CelEnvironment` describes. */

function source(files: Record<string, string>): ManifestSource {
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

interface Found {
  code: string;
  path: string | undefined;
  message: string;
}

async function check(files: Record<string, string>, entry = "/app/telo.yaml"): Promise<Found[]> {
  const ignored = new Set(["UNUSED_DECLARATION"]);
  const graph = await new Loader([source(files)]).loadGraph(entry, { desugarImports: true });
  const found = [
    ...graph.errors.map((e) => ({ code: String((e as { code?: unknown }).code ?? "LOAD"), path: undefined, message: String((e as { error?: Error }).error?.message ?? "") })),
    ...new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) }, new AnalysisRegistry())
      .map((d) => ({ code: String(d.code), path: (d.data as { path?: string } | undefined)?.path, message: d.message })),
  ];
  return found.filter((each) => !ignored.has(each.code));
}

const ENVIRONMENT = `
kind: Telo.CelEnvironment
metadata: { name: Painter }
libraries: { json: 1, base64: 1 }
context:
  type: object
  properties:
    clock: { $ref: "telo://manifest#/$defs/Clock" }
    locale: { $ref: "telo://manifest#/$defs/Locale" }
`;

const WIDGET = (environment = "Self.Painter") => `
kind: Telo.Definition
metadata: { name: Widget }
capability: Telo.Invocable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    content:
      type: object
      x-telo-context:
        type: object
        additionalProperties: false
        properties:
          request: { type: object, properties: { principal: { type: string } } }
          data:
            x-telo-context-eval: [delegated, accessor]
            type: object
            additionalProperties: false
            properties:
              title: { type: string }
              day: { type: string, format: date }
              at: { x-telo-type: Telo.Timestamp }
              maybe: { type: [object, "null"], additionalProperties: false, properties: { name: { type: string } } }
              note: { type: [string, "null"] }
              count: { type: integer }
              items:
                type: array
                items:
                  type: object
                  additionalProperties: false
                  properties: { name: { type: string }, day: { type: string, format: date }, done: { type: boolean } }
      properties:
        visible: { type: boolean, x-telo-eval: { mode: delegated, environment: ${environment} } }
        text: { type: string, x-telo-eval: { mode: delegated, environment: ${environment} } }
        on: { type: string, format: date, x-telo-eval: { mode: delegated, environment: ${environment} } }
        stamp: { type: string, format: date-time, x-telo-eval: { mode: delegated, environment: ${environment} } }
        props:
          type: object
          additionalProperties: {}
          x-telo-eval: { mode: delegated, environment: ${environment} }
        compiled: { type: string, x-telo-eval: compile }
        id: { type: string, x-telo-eval: accessor }
        rows: { type: array, items: {}, x-telo-eval: { mode: delegated, environment: ${environment} } }
        columns:
          type: array
          items:
            type: object
            x-telo-context:
              type: object
              properties:
                row: { x-telo-context-element-from-item: 1/rows }
            properties:
              value: { x-telo-eval: { mode: delegated, environment: ${environment} } }
              on: { type: string, format: date, x-telo-eval: { mode: delegated, environment: ${environment} } }
`;

const LIBRARY = (environment = ENVIRONMENT, rest = "") => `kind: Telo.Library
metadata: { name: Acme, version: 0.1.0 }
exports:
  kinds: [Widget]
  resources: [Painter]
---
${WIDGET()}
---
${environment}
${rest}`;

const APP = (content: string, head = "") => `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../acme/telo.yaml }
variables:
  max: { env: MAX, type: integer, default: 3 }
  site: { env: SITE, type: string, x-telo-type: Telo.Url, default: "https://example.com" }
  opens: { env: OPENS, type: string, x-telo-type: Telo.Timestamp, default: "2026-01-01T00:00:00Z" }
  target:
    env: TARGET
    type: object
    properties: { name: { type: string }, url: { type: string, x-telo-type: Telo.Url } }
    default: { name: n }
secrets:
  key: { env: KEY, type: string, default: x }
${head}
---
kind: Acme.Widget
metadata: { name: widget }
content:
${content
  .split("\n")
  .map((line) => `  ${line}`)
  .join("\n")}
`;

const widget = (content: string, library = LIBRARY()) =>
  check({ "/app/telo.yaml": APP(content), "/acme/telo.yaml": library });

const codes = (found: Found[]) => found.map((f) => f.code);

describe("a delegated field", () => {
  it("takes full CEL over its bindings, what the environment supplies and variables", async () => {
    const found = await widget(`visible: !cel "data.count + 1 < variables.max && size(data.items) > 0 && json(data) != ''"
text: !cel "string(dateIn(clock.now, locale.timeZone)) + base64Encode('x') + string(variables.opens)"
props: { tags: [!cel "data.title", plain], deep: { at: [{ x: !interpolate "n=\${{ data.count }}" }] } }`);
    expect(found).toEqual([]);
  });

  it("reads no kernel state, saying who evaluates it", async () => {
    const found = await widget(`text: !cel "secrets.key"
on: !cel "resources.widget.x"
stamp: !cel "request.principal"
visible: !cel "steps.a.result"
props: { a: !cel "inputs.b", b: !cel "module.version", c: !cel "ports.http", d: !cel "self.x" }`);
    expect(new Set(codes(found))).toEqual(new Set(["CEL_UNKNOWN_IDENTIFIER"]));
    expect(found).toHaveLength(8);
    expect(found[0]!.message).toContain("Acme.Painter");
  });

  it("reads a variable only where its type has a CEL literal", async () => {
    const found = await widget(`text: !cel "string(variables.site)"
visible: !cel "json(variables) != ''"`);
    expect(codes(found)).toEqual(["CEL_UNKNOWN_IDENTIFIER", "CEL_UNKNOWN_IDENTIFIER"]);
    expect(found[0]!.message).toContain("Telo.Url");
  });

  it("reads the root `variables` through a named variable only", async () => {
    const wholes = [`json(variables) != ''`, `variables[data.title] != ''`, `'x' in variables`, `variables.map(k, k) != []`];
    for (const written of wholes) {
      const found = await widget(`visible: !cel "${written}"`);
      expect(codes(found), written).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
      expect(found[0]!.message, written).toContain("reads `variables` as a whole");
    }
    expect(await widget(`text: !cel "string(variables['max']) + string(variables.?max.orValue(0)) + string(has(variables.max))"`)).toEqual([]);
  });

  it("judges an unspellable value at the node a read reaches", async () => {
    expect(await widget(`text: !cel "variables.target.name"\nvisible: !cel "has(variables.target.url)"`)).toEqual([]);
    for (const written of ["json(variables.target) != ''", "json(variables.target.url) != ''", "variables.target.url.host != ''", "json(variables.target[data.title]) != ''"]) {
      const found = await widget(`visible: !cel "${written}"`);
      expect(codes(found), written).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
    }
  });

  it("refuses an exported library function, which the evaluator has no module for", async () => {
    const auth = `kind: Telo.Library
metadata: { name: AuthVisitor, version: 0.1.0 }
exports: { resources: [isVisitor] }
---
kind: Telo.Function
metadata: { name: isVisitor }
params: [{ name: principal, schema: { type: string } }]
returns: { schema: { type: boolean } }
body: !cel "principal == 'visitor'"
`;
    const app = APP(`visible: !cel "AuthVisitor.isVisitor(data.title)"`).replace(
      "imports: { Acme: ../acme/telo.yaml }",
      "imports: { Acme: ../acme/telo.yaml, AuthVisitor: ../auth/telo.yaml }",
    );
    const found = await check({ "/app/telo.yaml": app, "/acme/telo.yaml": LIBRARY(), "/auth/telo.yaml": auth });
    expect(codes(found)).toEqual(["FUNCTION_CALL_UNBOUND"]);
    expect(found[0]!.message).toContain("AuthVisitor.isVisitor");
  });

  it("closes the environment's own roots", async () => {
    const found = await widget(`text: !cel "string(clock.today)"
on: !cel "locale.subject"`);
    expect(codes(found)).toEqual(["CEL_UNKNOWN_FIELD", "CEL_UNKNOWN_FIELD"]);
  });

  it("types a root by its plain form, the environment's own aside", async () => {
    const plain = await widget(`visible: !cel "timestamp(data.at) < clock.now"
stamp: !cel "data.at"
props: { now: !cel "clock.now" }`);
    expect(plain).toEqual([]);
    expect(codes(await widget(`visible: !cel "data.at < clock.now"`))).toEqual(["CEL_TYPE_ERROR"]);
  });

  it("guards nullable reads", async () => {
    expect(codes(await widget(`text: !cel "data.maybe.name"`))).toEqual(["CEL_NULLABLE_ACCESS"]);
    expect(await widget(`text: !cel "data.maybe != null ? data.maybe.name : ''"`)).toEqual([]);
  });

  it("fits a slot by the non-null part of its type, and refuses an optional", async () => {
    expect(await widget(`text: !cel "data.note"`)).toEqual([]);
    expect(codes(await widget(`text: !cel "data.count"`))).toEqual(["CEL_TYPE_ERROR"]);
    expect(codes(await widget(`text: !cel "data.?title"`))).toEqual(["CEL_TYPE_ERROR"]);
  });

  it("takes no computed string where a format is declared", async () => {
    expect(await widget(`on: !cel "data.day"\nstamp: !cel "clock.now"`)).toEqual([]);
    for (const written of [`!cel "data.title"`, `!cel "data.title + ''"`, `!interpolate "\${{ data.day }}"`]) {
      expect(codes(await widget(`on: ${written}`))).toEqual(["CEL_TYPE_ERROR"]);
    }
    expect(codes(await widget(`on: !cel "'2026-02-30'"`))).toEqual(["CEL_TYPE_ERROR"]);
  });

  it("types an element of computed rows from the expression's element, its formats kept", async () => {
    const rows = (column: string) => widget(`rows: !cel "data.items.filter(i, !i.done)"\ncolumns: [${column}]`);
    expect(await rows(`{ value: !cel "row.name", on: !cel "row.day" }`)).toEqual([]);
    expect(codes(await rows(`{ value: !cel "row.nmae" }`))).toEqual(["CEL_UNKNOWN_FIELD"]);
  });

  it("refuses a tag that builds another value of its expressions", async () => {
    expect(codes(await widget(`text: !sql "select \${{ data.title }}"`))).toContain("CEL_IN_NON_EVAL_FIELD");
  });

  it("refuses a function its environment does not supply, naming the library, and a module call", async () => {
    const found = await widget(`text: !cel "sha256(data.title)"
visible: !cel "Self.check(data.title)"
on: !cel "today()"`);
    const unbound = found.filter((f) => f.code === "FUNCTION_CALL_UNBOUND");
    expect(unbound.map((f) => f.path)).toEqual(["content.on", "content.text", "content.visible"]);
    expect(unbound[1]!.message).toContain("`sha256` belongs to the `hashing` library, which `Acme.Painter` does not supply.");
    expect(unbound[2]!.message).toContain("Acme.Painter");
    expect(unbound[0]!.message).toContain("`clock` library");
    expect(found.filter((f) => f.path === "content.on").map((f) => f.code)).toContain("DEPRECATED_FUNCTION");
  });

  it("loses a function and a root the environment stops supplying", async () => {
    const bare = "kind: Telo.CelEnvironment\nmetadata: { name: Painter }\n";
    const found = await widget(`text: !cel "json(data)"\nprops: { a: !cel "clock.now", b: !cel "locale.lang" }`, LIBRARY(bare));
    expect(codes(found).sort()).toEqual(["CEL_UNKNOWN_IDENTIFIER", "CEL_UNKNOWN_IDENTIFIER", "FUNCTION_CALL_UNBOUND"]);
  });

  it("names the environment supplying a root read where the kernel evaluates", async () => {
    const found = await widget(`compiled: !cel "locale.timeZone"`);
    expect(codes(found)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
    expect(found[0]!.message).toContain("'locale' is supplied by 'Acme.Painter'");
  });
});

describe("a delegated field in a template body", () => {
  const library = (body: string) =>
    LIBRARY(
      ENVIRONMENT,
      `---
kind: Telo.Definition
metadata: { name: Wrapped }
capability: Telo.Invocable
schema:
  type: object
  properties:
    title: { type: string }
    label: {}
    place: {}
resources:
  - kind: Self.Widget
    metadata: { name: inner }
    content: ${body}
invoke: !ref inner
`,
    );

  it("takes an expression of its own bindings, and one over self alone", async () => {
    expect(await check({ "/acme/telo.yaml": library(`{ text: !cel "data.title", props: { a: !cel "self.title + '!'" } }`) }, "/acme/telo.yaml")).toEqual([]);
  });

  it("reads no self beside another root", async () => {
    const found = await check({ "/acme/telo.yaml": library(`{ text: !cel "self.title + data.title" }`) }, "/acme/telo.yaml");
    expect(codes(found)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
  });

  it("judges a forwarded expression and path where they end up", async () => {
    const wrapped = (fields: string) =>
      check({
        "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../acme/telo.yaml }
---
kind: Acme.Wrapped
metadata: { name: wrapped }
title: x
${fields}
`,
        "/acme/telo.yaml": library(`{ text: !cel "self.label", id: !cel "self.place" }`).replace("kinds: [Widget]", "kinds: [Widget, Wrapped]"),
      });
    expect(await wrapped(`label: !cel "data.title"\nplace: !path "data.title"`)).toEqual([]);
    expect(codes(await wrapped(`label: !cel "sha256(data.title)"`))).toEqual(["FUNCTION_CALL_UNBOUND"]);
    expect(codes(await wrapped(`label: !path "data.title"`))).toEqual(["PATH_OUTSIDE_ACCESSOR"]);
  });
});

describe("a delegated field an emitted item holds", () => {
  const library = (columns: string, text = `!cel "data.title"`, rows = `!cel "string(r.index) + r.value.label"`) =>
    LIBRARY(
      ENVIRONMENT,
      `---
kind: Telo.Definition
metadata: { name: Grouped }
capability: Telo.Invocable
schema:
  type: object
  properties:
    groups:
      type: object
      additionalProperties:
        type: object
        additionalProperties: false
        properties:
          label: { type: string }
          size: { type: integer }
          handler: { x-telo-ref: { kind: Telo.Invocable, use: dependency } }
    rows: { type: array, items: { type: object, additionalProperties: false, properties: { label: { type: string } } } }
resources:
  - kind: Self.Widget
    metadata: { name: inner }
    content:
      text: ${text}
      columns:
        - !for-each
          in: !cel "self.groups"
          as: g
          emit: { value: ${columns} }
        - !for-each
          in: !cel "self.rows"
          as: r
          emit: { value: ${rows} }
invoke: !ref inner
`,
    );
  const found = async (columns: string, text?: string, rows?: string) =>
    codes(await check({ "/acme/telo.yaml": library(columns, text, rows) }, "/acme/telo.yaml"));

  it("reads the loop's key, index and data members, typed", async () => {
    expect(await found(`!cel "g.key + ':' + g.value.label + string(g.index + g.value.size) + data.title"`)).toEqual([]);
    expect(await found(`!cel "g.value.nope"`)).toEqual(["CEL_UNKNOWN_FIELD"]);
    expect(await found(`!cel "g.key"`, undefined, `!cel "r.key"`)).toEqual(["CEL_UNKNOWN_FIELD"]);
  });

  it("refuses the binding read whole, and a resource it holds", async () => {
    expect(await found(`!cel "g"`)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
    expect(await found(`!cel "g.value.handler"`)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
    expect(await found(`!cel "g.value"`)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
  });

  it("is out of scope outside the loop", async () => {
    expect(await found(`!cel "g.key"`, `!cel "g.key"`)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
    expect(await found(`!cel "r.index"`)).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
  });
});

describe("the environment document", () => {
  const library = async (environment: string, kind = "", rest = "") =>
    (await check({ "/acme/telo.yaml": `kind: Telo.Library\nmetadata: { name: Acme, version: 0.1.0 }\n---\n${environment}\n${kind ? `---\n${kind}` : ""}${rest}` }, "/acme/telo.yaml")).map(
      (f) => [f.code, f.path],
    );

  it("admits only the catalog's libraries and versions", async () => {
    const env = (libraries: string) => `kind: Telo.CelEnvironment\nmetadata: { name: Painter }\nlibraries: ${libraries}`;
    expect(await library(env("{ hashing: 1, clock: 1, random: 1, filePath: 1 }"))).toEqual([]);
    for (const bad of ["{ crypto: 1 }", "{ json: 9 }"]) {
      expect((await library(env(bad))).map(([code]) => code)).toEqual(["SCHEMA_VIOLATION"]);
    }
  });

  it("declares no kernel root, and the clock only as the clock fragment", async () => {
    const env = (context: string) => `kind: Telo.CelEnvironment\nmetadata: { name: Painter }\ncontext: { type: object, properties: ${context} }`;
    expect(await library(env(`{ clock: { $ref: "telo://manifest#/$defs/Clock" }, mood: { type: string } }`))).toEqual([]);
    for (const bad of ["{ secrets: { type: object } }", "{ request: { type: object } }", "{ clock: { type: object } }"]) {
      expect((await library(env(bad))).map(([code]) => code)).toEqual(["SCHEMA_VIOLATION"]);
    }
  });

  it("reads its context's named shapes as each configuration holds them, and refuses one nothing declares", async () => {
    const app = (shape: string) => `kind: Telo.Application
metadata: { name: App }
variables:
  flag: { env: FLAG, type: boolean, default: false }
---
!if
metadata: { name: Mood }
if: !cel "variables.flag"
then: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: { a: { type: string } } } }
else: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: { b: { type: string } } } }
---
kind: Telo.CelEnvironment
metadata: { name: Painter }
context: { type: object, properties: { mood: { $ref: "telo://Self/${shape}" } } }
---
kind: Telo.Definition
metadata: { name: Cell }
capability: Telo.Invocable
controllers: [pkg:telo/local/js?path=./nowhere.mjs#Never]
schema: { type: object, properties: { text: { type: string, x-telo-eval: { mode: delegated, environment: Self.Painter } } } }
---
kind: Self.Cell
metadata: { name: cell }
text: !cel "mood.a"
`;
    const found = await check({ "/app/telo.yaml": app("Mood") });
    expect(found.map((f) => [f.code, f.message.includes("variables.flag is false")])).toEqual([["CEL_UNKNOWN_FIELD", true]]);
    expect(codes(await check({ "/app/telo.yaml": app("Nope") }))).toEqual(["SCHEMA_TYPE_REF_UNRESOLVED"]);
  });

  it("is type-level, and no kind or reference target", async () => {
    expect((await library(ENVIRONMENT.replace("name: Painter", "name: painter"))).map(([code]) => code)).toEqual(["INVALID_TYPE_NAME"]);
    const used = await check({
      "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\nimports: { Acme: ../acme/telo.yaml }\ntargets: [!ref Acme.Painter]\n---\nkind: Acme.Painter\nmetadata: { name: p }\n`,
      "/acme/telo.yaml": LIBRARY(),
    });
    expect(codes(used).filter((code) => code !== "SCHEMA_VIOLATION").sort()).toEqual(["UNDEFINED_KIND", "UNRESOLVED_REFERENCE"]);
  });

  it("is named by Self whatever the order, and refused where nothing declares it or beside another mode", async () => {
    const kind = (value: string) => WIDGET().split("properties:\n    content:")[0]! + `properties: { a: { type: string, x-telo-eval: ${value} } }\n`;
    expect(await library(kind("{ mode: delegated, environment: Self.Painter }"), ENVIRONMENT)).toEqual([]);
    const at = "schema.properties.a.x-telo-eval";
    expect(await library(ENVIRONMENT, kind("{ mode: delegated, environment: Self.Nobody }"))).toEqual([["EVAL_ENVIRONMENT_INVALID", at]]);
    expect(await library(ENVIRONMENT, kind("{ mode: delegated, environment: Elsewhere.Painter }"))).toEqual([["EVAL_ENVIRONMENT_INVALID", at]]);
    expect(await library(ENVIRONMENT, kind("{ mode: runtime, environment: Self.Painter }"))).toEqual([["EVAL_ENVIRONMENT_INVALID", at]]);
    for (const bad of ["accessor-template", "delegated", "{ mode: delegated }"]) {
      expect(await library(ENVIRONMENT, kind(bad))).toEqual([["SCHEMA_VIOLATION", at]]);
    }
  });

  it("is reached through an export and a re-export, from a named shape and from a third library's kind", async () => {
    const shape = `---
kind: Telo.JsonSchema
metadata: { name: Condition }
schema: { type: boolean, x-telo-eval: { mode: delegated, environment: Self.Painter } }
`;
    const hub = (resources: string) => `kind: Telo.Library
metadata: { name: Hub, version: 0.1.0 }
imports: { Acme: ../acme/telo.yaml }
exports: { resources: [${resources}] }
`;
    const third = (environment: string) => `kind: Telo.Library
metadata: { name: Third, version: 0.1.0 }
imports: { Hub: ../hub/telo.yaml, Acme: ../acme/telo.yaml }
exports: { kinds: [Panel] }
---
kind: Telo.Definition
metadata: { name: Panel }
capability: Telo.Invocable
controllers:
  - pkg:telo/local/js?path=./nowhere.mjs#Never
schema:
  type: object
  properties:
    open: { $ref: "telo://Acme/Condition" }
    text: { type: string, x-telo-eval: { mode: delegated, environment: ${environment} } }
`;
    const acme = LIBRARY(ENVIRONMENT, shape).replace("resources: [Painter]", "resources: [Painter, Condition]");
    const app = `kind: Telo.Application
metadata: { name: App }
imports: { Third: ../third/telo.yaml }
---
kind: Third.Panel
metadata: { name: panel }
open: !cel "sha256('x') != ''"
text: !cel "locale.lang"
`;
    const files = (resources: string, environment: string) => ({
      "/app/telo.yaml": app,
      "/third/telo.yaml": third(environment),
      "/hub/telo.yaml": hub(resources),
      "/acme/telo.yaml": acme,
    });
    const found = await check(files("Acme.Painter", "Hub.Painter"));
    expect(codes(found)).toEqual(["FUNCTION_CALL_UNBOUND"]);
    expect(found[0]!.message).toContain("`Acme.Painter`");
    expect(codes(await check(files("Acme.Painter", "Hub.Painter"), "/third/telo.yaml"))).toEqual([]);
    expect(codes(await check(files("", "Hub.Painter"), "/third/telo.yaml"))).toEqual(["EVAL_ENVIRONMENT_INVALID"]);
  });
});

describe("a binding typed from a referrer", () => {
  it("is read at a delegated site as at any other", async () => {
    const found = await check({
      "/acme/telo.yaml": `kind: Telo.Library
metadata: { name: Acme, version: 0.1.0 }
---
${ENVIRONMENT}
---
kind: Telo.Definition
metadata: { name: Form }
capability: Telo.Provider
controllers: [pkg:telo/local/js?path=./nowhere.mjs#Never]
schema:
  type: object
  properties:
    model: { x-telo-ref: { kind: Telo.Type, use: schema } }
    fields:
      type: array
      x-telo-context:
        type: object
        properties:
          values: { x-telo-context-from-root: model, x-telo-context-eval: delegated }
      items: { x-telo-ref: { kind: Self.Field, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Field }
capability: Telo.Provider
controllers: [pkg:telo/local/js?path=./nowhere.mjs#Never]
schema:
  type: object
  x-telo-context:
    type: object
    properties:
      values: { x-telo-context-from-referrer: values, x-telo-context-eval: delegated }
  properties:
    visible: { type: boolean, x-telo-eval: { mode: delegated, environment: Self.Painter } }
---
kind: Telo.JsonSchema
metadata: { name: Invite }
schema: { type: object, additionalProperties: false, properties: { email: { type: string } } }
---
kind: Self.Form
metadata: { name: form }
model: !ref Invite
fields: [!ref good, !ref bad]
---
kind: Self.Field
metadata: { name: good }
visible: !cel "size(values.email) > 3"
---
kind: Self.Field
metadata: { name: bad }
visible: !cel "values.emial != ''"
`,
    }, "/acme/telo.yaml");
    expect(found.map((f) => f.code)).toEqual(["CEL_UNKNOWN_FIELD"]);
  });
});

describe("a path", () => {
  it("names a place at an accessor field, and stands nowhere else", async () => {
    expect(await widget(`id: !path "data.title"`)).toEqual([]);
    const found = await widget(`compiled: !path "data.title"\ntext: !path "data.title"`);
    expect(codes(found)).toEqual(["PATH_OUTSIDE_ACCESSOR", "PATH_OUTSIDE_ACCESSOR"]);
  });

  it("is typed as a chain, and holds nothing but one rooted at an accessor binding", async () => {
    expect(codes(await widget(`id: !path "data.titel"`))).toEqual(["CEL_UNKNOWN_FIELD"]);
    expect(codes(await widget(`id: !path "data.count"`))).toEqual(["CEL_TYPE_ERROR"]);
    // Resolved by path, null-propagating: an unguarded read is no fault.
    expect(await widget(`id: !path "data.maybe.name"`)).toEqual([]);
    for (const written of [`!path "data.title.upperAscii()"`, `!path "variables.max"`, `{ a: !path "data.title" }`]) {
      expect(codes(await widget(`id: ${written}`))).toContain("ACCESSOR_NOT_PLAIN_CHAIN");
    }
  });

  it("is what an expression written there is repaired to, where it is a chain", async () => {
    const repairs = async (written: string) => {
      const graph = await new Loader([source({ "/app/telo.yaml": APP(`id: ${written}`), "/acme/telo.yaml": LIBRARY() })]).loadGraph("/app/telo.yaml", { desugarImports: true });
      return new StaticAnalyzer()
        .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
        .filter((d) => d.code === "ACCESSOR_NOT_PLAIN_CHAIN")
        .map((d) => (d.data as { fix?: unknown }).fix);
    };
    const fix = { replacement: "data.title", tag: "path" };
    expect(await repairs(`!cel "data.title"`)).toEqual([fix]);
    expect(await repairs(`!interpolate "\${{ data.title }}"`)).toEqual([fix]);
    expect(await repairs(`!interpolate "a \${{ data.title }}"`)).toEqual([undefined]);
    expect(await repairs(`!cel "data.title + ''"`)).toEqual([undefined]);
  });
});
