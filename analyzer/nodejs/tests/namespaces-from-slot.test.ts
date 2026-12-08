import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { namespacePrefixProblems } from "../src/namespaces-from-slot.js";
import type { AnalysisDiagnostic } from "../src/types.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

const FIXTURE = join(ROOT, "analyzer/nodejs/tests/__fixtures__/namespaces-from/telo.yaml");

async function findings(codes: readonly string[]): Promise<string[]> {
  const loaded = await loadFile(FIXTURE);
  const diagnostics: AnalysisDiagnostic[] = new StaticAnalyzer().analyze(loaded.manifests, {
    moduleDocuments: loaded.moduleDocuments,
  });
  return diagnostics
    .filter((d) => codes.includes(String(d.code)))
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}: ${d.message}`)
    .sort();
}

describe("x-telo-namespaces-from", () => {
  it("refuses each prefix a selector names that the map does not declare, at every depth, once per selector", async () => {
    expect(await findings(["XPATH_PREFIX_UNDECLARED"])).toEqual([
      "XPATH_PREFIX_UNDECLARED fields.images.fields.url.select: Self.Feed (Acme.Feed)/undeclared: 'fields.images.fields.url.select: image:loc/image:caption | ac:key' names the namespace prefix 'image', which 'namespaces' does not declare. Bind 'image' to its namespace URI in 'namespaces'.",
      "XPATH_PREFIX_UNDECLARED fields.images.select: Self.Feed (Acme.Feed)/undeclared: 'fields.images.select: image:image' names the namespace prefix 'image', which 'namespaces' does not declare. Bind 'image' to its namespace URI in 'namespaces'.",
      "XPATH_PREFIX_UNDECLARED match: Self.Feed (Acme.Feed)/omitted: 'match: ac:row' names the namespace prefix 'ac', which 'namespaces' does not declare. Bind 'ac' to its namespace URI in 'namespaces'.",
      "XPATH_PREFIX_UNDECLARED match: Self.Feed (Acme.Feed)/undeclared: 'match: ac:row | blog:entry' names the namespace prefix 'blog', which 'namespaces' does not declare. Bind 'blog' to its namespace URI in 'namespaces'.",
    ]);
  }, 120_000);

  it("refuses a malformed or misplaced annotation at the kind", async () => {
    expect((await findings(["SCHEMA_VIOLATION"])).filter((line) => line.includes("x-telo-namespaces-from"))).toEqual([
      "SCHEMA_VIOLATION schema.properties.notMap.x-telo-namespaces-from: Telo.Definition/Broken: 'schema.properties.notMap.x-telo-namespaces-from: /label' names a property that holds no map; point it at the map binding the selector's namespace prefixes.",
      "SCHEMA_VIOLATION schema.properties.nowhere.x-telo-namespaces-from: Telo.Definition/Broken: 'schema.properties.nowhere.x-telo-namespaces-from: /prefixes' names no property the resource declares; point it at the map binding the selector's namespace prefixes.",
      "SCHEMA_VIOLATION schema.properties.relative.x-telo-namespaces-from: Telo.Definition/Broken: 'schema.properties.relative.x-telo-namespaces-from' must be a JSON Pointer from the resource root to the map binding the selector's namespace prefixes ('/namespaces').",
      "SCHEMA_VIOLATION schema.properties.unformatted.x-telo-namespaces-from: Telo.Definition/Broken: 'schema.properties.unformatted.x-telo-namespaces-from' is read only on a string declaring 'format: xpath' or 'format: xslt-pattern', so here it binds nothing.",
    ]);
  }, 120_000);

  it("matches a patternProperties key in the schema pattern language, RE2 flags included", () => {
    const schema = {
      type: "object",
      properties: { namespaces: { type: "object" } },
      patternProperties: {
        "(?i)^x-": { type: "string", format: "xpath", "x-telo-namespaces-from": "/namespaces" },
      },
    };
    expect(namespacePrefixProblems(schema, { namespaces: {}, "X-pick": "ac:row" }).map((p) => p.path)).toEqual([
      "X-pick",
    ]);
  });
});
