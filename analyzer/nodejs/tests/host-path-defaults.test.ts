import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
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

/** Every error the entry's analysis reports, as `code path`. */
async function check(entry: string, files: Record<string, string> = {}): Promise<string[]> {
  const graph = await new Loader([inMemorySource({ ...files, "/app/telo.yaml": entry })]).loadGraph("/app/telo.yaml", {
    desugarImports: true,
  });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: unknown }).path}`);
}

const PATH = "type: string, x-telo-type: Telo.HostPath";
const SITE = `kind: Telo.JsonSchema
metadata: { name: Site }
schema: { type: object, properties: { p: { ${PATH}, default: ./x } } }
`;
const library = (variables: string, body = "", imports = "") =>
  `kind: Telo.Library\nmetadata: { name: AcmeLib }\n${imports}variables:\n  a: ${variables}\n${body && `---\n${body}`}`;
const application = (variables: string, body = "", imports = "") =>
  `kind: Telo.Application\nmetadata: { name: App }\n${imports}variables:\n  a: ${variables}\n${body && `---\n${body}`}`;
const OTHER = {
  "/shapes/telo.yaml": `kind: Telo.Library\nmetadata: { name: AcmeShapes }\nexports: { resources: [Site] }\n---\n${SITE}`,
};
const IMPORT = "imports: { Shapes: ../shapes/telo.yaml }\n";

describe("a relative host path a named shape's default fills into a module input", () => {
  it("is one finding, at the shape, for a library's and an application's input alike", async () => {
    const atShape = ["HOST_PATH_RELATIVE schema.properties.p.default"];
    expect(await check(library(`{ $ref: "telo://Self/Site", default: {} }`, SITE))).toEqual(atShape);
    expect(await check(application(`{ env: A, type: object, $ref: "telo://Self/Site", default: {} }`, SITE))).toEqual(atShape);
  });

  it("is refused at the input where another module's shape writes it", async () => {
    const entry = library(`{ $ref: "telo://Shapes/Site", default: {} }`, "", IMPORT);
    expect(await check(entry, OTHER)).toEqual(["DEFAULT_INVALID variables.a.default"]);
  });

  it("is judged by the shape writing it, not the one extending that", async () => {
    const entry = library(
      `{ $ref: "telo://Self/Own", default: {} }`,
      `kind: Telo.JsonSchema\nmetadata: { name: Own }\nextends: AcmeShapes.Site\nschema: { type: object, properties: { q: { ${PATH}, default: ./y } } }\n`,
      IMPORT,
    );
    expect(await check(entry, OTHER)).toEqual([
      "DEFAULT_INVALID variables.a.default",
      "HOST_PATH_RELATIVE schema.properties.q.default",
    ]);
  });
});

describe("a relative host path a schema default's own literal holds", () => {
  it("is refused where a library's input writes it, beside one a nested default fills", async () => {
    const entry = `{ type: object, properties: { p: { ${PATH}, default: ./x }, q: { ${PATH} } }, default: { q: ./y } }`;
    expect(await check(library(entry))).toEqual([
      "HOST_PATH_RELATIVE variables.a.properties.p.default",
      "HOST_PATH_RELATIVE variables.a.default.q",
    ]);
  });

  it("is anchored where an application's input writes it, but not in a nested default", async () => {
    expect(await check(application(`{ env: A, type: object, properties: { p: { ${PATH} } }, default: { p: ./x } }`))).toEqual([]);
    expect(await check(application(`{ env: A, type: object, properties: { p: { ${PATH}, default: ./x } }, default: {} }`))).toEqual([
      "DEFAULT_INVALID variables.a.default",
    ]);
  });

  it("is read through a reference, a list and an allOf member, at a kind's field", async () => {
    const kind = `kind: Telo.Definition
metadata: { name: Store }
extends: Telo.Provider
controllers: ["pkg:telo/local/js?path=./x.mjs"]
schema:
  type: object
  properties:
    sites: { type: array, items: { allOf: [{ $ref: "telo://Self/Place" }] }, default: [{ at: ./x }, { at: /abs }] }
---
kind: Telo.JsonSchema
metadata: { name: Place }
schema: { type: object, properties: { at: { ${PATH} } } }
`;
    expect(await check(library("{ type: string }", kind))).toEqual(["HOST_PATH_RELATIVE schema.properties.sites.default[0].at"]);
  });

  it("is no finding for an absolute path, or text a branch beside the path accepts", async () => {
    const beside = (branch: string, text: string) => library(`{ anyOf: [{ ${PATH} }, { ${branch} }], default: ${text} }`);
    expect(await check(library(`{ ${PATH}, default: /srv/x }`))).toEqual([]);
    expect(await check(beside(`const: ":memory:"`, `":memory:"`))).toEqual([]);
    expect(await check(beside("type: string", "./x"))).toEqual([]);
    expect(await check(beside(`const: ":memory:"`, "./x"))).toEqual(["HOST_PATH_RELATIVE variables.a.default"]);
  });

  it("is judged as each configuration takes the shape holding it", async () => {
    const shape = `!if { if: !cel "variables.fixed", metadata: { name: Site },
  then: { kind: Telo.JsonSchema, schema: { type: object, properties: { p: { ${PATH}, default: /srv } } } },
  else: { kind: Telo.JsonSchema, schema: { type: object, properties: { p: { ${PATH}, default: ./x } } } } }
`;
    const entry = `kind: Telo.Application\nmetadata: { name: App }\nvariables:\n  fixed: { env: FIXED, type: boolean }\n  a: { env: A, type: object, $ref: "telo://Self/Site", default: {} }\n---\n${shape}`;
    expect(await check(entry)).toEqual(["HOST_PATH_RELATIVE else.schema.properties.p.default"]);
  });
});
