import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/** What a template body's choices read of their own module's inputs and needs,
 *  for each instance of a kind. */

async function findings(files: Record<string, string>) {
  const source: ManifestSource = {
    supports: (url) => url in files,
    read: async (url) => ({ text: files[url]!, source: url }),
    resolveRelative: (_base, relative) => relative,
  };
  const graph = await new Loader([source]).loadGraph("app", { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { moduleDocuments: collectModuleDocuments(graph) })
    .map((d) => `${d.code} ${d.message}`);
}

const operation = (name: string, schema: string, resources: string) => `---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
schema: { type: object, properties: { ${schema} }, additionalProperties: false }
resources:
${resources}
invoke: !ref main
`;

const databases = (need: string) => `kind: Telo.Library
metadata: { name: Databases }
needs: { db: { kind: Self.Access${need} } }
exports: { kinds: [Report, Outer] }
---
kind: Telo.NeedType
metadata: { name: Access }
fields: { url: { x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, sqlite] } } } }
required: [url]
`;

describe("a template body's choice on its module's needs", () => {
  it("is decided by the supply of the import each instance's kind is written through, however deep the body", async () => {
    const library =
      databases(", optional: true") +
      operation("Count", "n: { type: integer }", `  - { kind: Telo.Value, metadata: { name: main }, value: !cel "self.n" }`) +
      operation("Report", "count: {}", `  - kind: Self.Count
    metadata: { name: main }
    n: !if { if: !cel "needs.db != null", then: !cel "self.count", else: 0 }`) +
      operation("Outer", "count: {}", `  - { kind: Self.Report, metadata: { name: main }, count: !cel "self.count" }`);
    const app = `kind: Telo.Application
metadata: { name: App }
imports:
  Main: { source: library, needs: { db: { url: "postgres://main/db" } } }
  Spare: library
---
{ kind: Main.Report, metadata: { name: main }, count: many }
---
{ kind: Spare.Report, metadata: { name: spare }, count: many }
---
{ kind: Main.Outer, metadata: { name: mainOuter }, count: many }
---
{ kind: Spare.Outer, metadata: { name: spareOuter }, count: many }
`;
    const refused = (kind: string, name: string, when: string) =>
      `SCHEMA_VIOLATION ${kind}/${name}: 'count' is forwarded into the Databases.Count entry 'main' as 'n', ` +
      `which checks it as its own field — /count must be integer${when}`;
    expect((await findings({ app, library })).sort()).toEqual([
      refused("Main.Report (Databases.Report)", "main", ""),
      refused("Spare.Report (Databases.Report)", "spare", " (when needs.Spare.db is present)"),
      refused("Main.Outer (Databases.Outer)", "mainOuter", ""),
      refused("Spare.Outer (Databases.Outer)", "spareOuter", " (when needs.Spare.db is present)"),
    ].sort());
  });

  it("keeps a member read before the test of the need's presence", async () => {
    const library = databases("") + operation("Report", "", `  - kind: Telo.Value
    metadata: { name: main }
    value: !if { if: !cel "needs.db.url.scheme == 'postgres' && needs.db != null", then: server, else: local }`);
    const app = `kind: Telo.Application
metadata: { name: App }
imports: { Databases: library }
---
{ kind: Databases.Report, metadata: { name: report } }
`;
    expect(await findings({ app, library: library.replace("[Report, Outer]", "[Report]") })).toEqual([]);
  });
});

it("checks a body whose choice by an absent secret's member another shuts out, beside one reading 'self'", async () => {
  const app = `kind: Telo.Application
metadata: { name: App }
secrets: { url: { env: URL, type: string, default: null, x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, sqlite] } } } }
${operation("Report", "on: { type: boolean }", `  - kind: Telo.Value
    metadata: { name: main }
    value:
      dialect: !if
        if: !cel "secrets.url != null"
        then: !switch { switch: !cel "secrets.url.scheme", cases: { postgres: p, sqlite: s } }
        else: none
      shown: !if { if: !cel "self.on && secrets.url != null", then: shown, else: hidden }`)}`;
  expect(await findings({ app })).toEqual([]);
});

it("reads each input once however many imports carry it, each binding two from the two above", async () => {
  const depth = 24;
  const next = (level: number) =>
    `{ source: level${level}, variables: { a: !cel "variables.a || variables.b", b: !cel "variables.a && variables.b" } }`;
  const counted =
    operation("Count", "n: { type: integer }", `  - { kind: Telo.Value, metadata: { name: main }, value: !cel "self.n" }`) +
    operation("Report", "count: {}", `  - kind: Self.Count
    metadata: { name: main }
    n: !if { if: !cel "variables.a && variables.b", then: !cel "self.count", else: 0 }`);
  const wrapped = operation("Report", "count: {}", `  - { kind: Next.Report, metadata: { name: main }, count: !cel "self.count" }`);
  const libraries = Array.from({ length: depth }, (_, i) => [
    `level${i}`,
    `kind: Telo.Library
metadata: { name: Level${i} }
variables: { a: { type: boolean }, b: { type: boolean } }
${i + 1 < depth ? `imports: { Next: ${next(i + 1)} }\n` : ""}exports: { kinds: [Report] }
${i + 1 < depth ? wrapped : counted}`,
  ]);
  const app = `kind: Telo.Application
metadata: { name: App }
variables: { a: { type: boolean, env: A }, b: { type: boolean, env: B } }
imports: { First: ${next(0)} }
---
{ kind: First.Report, metadata: { name: report }, count: many }
`;
  expect(await findings({ app, ...Object.fromEntries(libraries) })).toEqual([
    "SCHEMA_VIOLATION First.Report (Level0.Report)/report: 'count' is forwarded into the Level23.Count entry 'main' as 'n', " +
      "which checks it as its own field — /count must be integer (when variables.a is true and variables.b is true)",
  ]);
}, 30_000);
