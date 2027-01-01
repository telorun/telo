import { describe, expect, it } from "vitest";
import {
  analyzeLoadedGraph,
  DependencyVerdictMemo,
  Loader,
  StaticAnalyzer,
  type AnalysisDiagnostic,
  type ManifestSource,
} from "../src/index.js";

/** What an import supplies for a library's need, read by the choices the
 *  importer's analysis holds: a template body's, and an exported
 *  declaration's. */

const ACCESS = `kind: Telo.Library
metadata: { name: AcmeAccess }
exports: { kinds: [Access] }
---
kind: Telo.NeedType
metadata: { name: Access }
fields:
  url: { x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, sqlite] } } }
  replica: { x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, sqlite] } } }
required: [url]
`;

/** A library whose kind `Count` holds an integer. */
const library = (declarations: string, exports: string, need = "") => `kind: Telo.Library
metadata: { name: AcmeStore }
imports: { Types: ./access }
needs: { db: { kind: Types.Access${need} } }
exports: { ${exports} }
---
kind: Telo.Definition
metadata: { name: Count }
extends: Telo.Operation
schema: { type: object, properties: { n: { type: integer } }, additionalProperties: false }
resources: [{ kind: Telo.Value, metadata: { name: main }, value: !cel "self.n" }]
invoke: !ref main
---
${declarations}`;

/** A kind placing what its instance writes where an integer stands, in the
 *  branch `condition` holds in. */
const report = (condition: string) => `kind: Telo.Definition
metadata: { name: Report }
extends: Telo.Operation
schema: { type: object, properties: { count: {} }, additionalProperties: false }
resources:
  - kind: Self.Count
    metadata: { name: main }
    n: !if { if: !cel "${condition}", then: !cel "self.count", else: 1 }
invoke: !ref main
`;

async function check(files: Record<string, string>) {
  const source: ManifestSource = {
    supports: (url) => url in files,
    read: async (url) => ({ text: files[url]!, source: url }),
    resolveRelative: (_base, relative) => relative.slice("./".length),
  };
  const graph = await new Loader([source]).loadGraph("app", { desugarImports: true });
  return analyzeLoadedGraph(graph, { analyzer: new StaticAnalyzer(), memo: new DependencyVerdictMemo() });
}

/** `<code> <where> [<configurations>]` of a finding. */
function summary(d: AnalysisDiagnostic): string {
  const { resource, filePath, path, configurations } = d.data as {
    resource?: { name: string };
    filePath: string;
    path: string;
    configurations?: unknown;
  };
  const where = [filePath, resource?.name, path].filter((part) => part !== undefined).join(" ");
  return `${d.code} ${where}${configurations ? ` ${JSON.stringify(configurations)}` : ""}`;
}

/** Each finding of `telo check app`. */
const findings = async (files: Record<string, string>) => (await check(files)).diagnostics.map(summary);

const app = (head: string, imports: string, declarations = "") => `kind: Telo.Application
metadata: { name: App }
${head}imports: { Types: ./access, ${imports} }
---
{ kind: Store.Report, metadata: { name: report }, count: many }
${declarations}`;
const store = (supply: string) => `Store: { source: ./store, needs: { db: ${supply} } }`;
const fulfilment = (fields: string) => `---
{ kind: Types.Access, metadata: { name: orders }, fields: { ${fields} } }
`;
const HOST = "variables: { host: { type: string, env: HOST, default: local } }\n";
const LITE = "variables: { lite: { type: boolean, env: LITE, default: false } }\n";
const COMPUTED = `!interpolate "postgres://\${{ variables.host }}/orders"`;

describe("a template body's choice on a need its import supplies", () => {
  const SERVER_ONLY = "needs.db.url.scheme == 'postgres'";
  const mismatch = (when = "") => `SCHEMA_VIOLATION app report count${when}`;
  it.each<[string, string, string[]]>([
    ["a literal taking the branch", app("", store('{ url: "postgres://server/orders" }')), [mismatch()]],
    ["a literal leaving the branch", app("", store('{ url: "sqlite://local/orders" }')), []],
    [
      "a bare chain to an input of the importer",
      app(
        "secrets: { databaseUrl: { type: string, env: URL, x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, sqlite] } } } }\n",
        store('{ url: !cel "secrets.databaseUrl" }'),
      ),
      [mismatch(' [{"secrets.databaseUrl.scheme":"postgres"}]')],
    ],
    [
      "a field of the importer's own need",
      app("needs: { main: { kind: Types.Access } }\n", store('{ url: !cel "needs.main.url" }')),
      [mismatch(' [{"needs.main.url.scheme":"postgres"}]')],
    ],
    [
      "the importer's own need, handed over whole",
      app("needs: { main: { kind: Types.Access } }\n", store("!ref main")),
      [mismatch(' [{"needs.main.url.scheme":"postgres"}]')],
    ],
    [
      "a choice between two supplies",
      app(LITE, store('!if { if: !cel "variables.lite", then: { url: "sqlite://local/orders" }, else: { url: "postgres://server/orders" } }')),
      [mismatch(' [{"variables.lite":false}]')],
    ],
    [
      "a choice between two literals of the field",
      app(LITE, store('{ url: !if { if: !cel "variables.lite", then: "sqlite://local/orders", else: "postgres://server/orders" } }')),
      [mismatch(' [{"variables.lite":false}]')],
    ],
    [
      "a choice one option of which supplies nothing",
      app(LITE, store('!if { if: !cel "variables.lite", then: { url: "sqlite://local/orders" } }')),
      [mismatch(' [{"variables.lite":false,"needs.Store.db.url.scheme":"postgres"}]')],
    ],
    ["a fulfilment's literal", app("", store("!ref orders"), fulfilment('url: "postgres://server/orders"')), [mismatch()]],
    ["a computed field", app(HOST, store(`{ url: ${COMPUTED} }`)), ["BRANCH_UNDECIDABLE app imports.Store.needs.db.url"]],
    [
      "a computed field of a fulfilment",
      app(HOST, store("!ref orders"), fulfilment(`url: ${COMPUTED}`)),
      ["BRANCH_UNDECIDABLE app orders fields.url"],
    ],
    [
      "a field computed in one option",
      app(LITE, store(`!if { if: !cel "variables.lite", then: { url: !cel "'sqlite://local/' + string(variables.lite)" }, else: { url: "postgres://server/orders" } }`)),
      ['BRANCH_UNDECIDABLE app imports.Store.needs.db.then.url [{"variables.lite":true}]', 'SCHEMA_VIOLATION app report count [{"variables.lite":false}]'],
    ],
    ["a literal the type refuses", app("", store('{ url: "mysql://server/orders" }')), ["URL_INVALID app Store needs.db.url"]],
  ])("%s", async (_name, entry, expected) => {
    expect(await findings({ app: entry, store: library(report(SERVER_ONLY), "kinds: [Report]"), access: ACCESS })).toEqual(expected);
  });

  it("finds a field the supply leaves out absent, and a supplied optional need present however it is computed", async () => {
    const entry = app(HOST, store(`{ url: ${COMPUTED} }`));
    expect(
      await findings({ app: entry, store: library(report("needs.db.replica != null"), "kinds: [Report]"), access: ACCESS }),
    ).toEqual([]);
    expect(
      await findings({ app: entry, store: library(report("needs.db != null"), "kinds: [Report]", ", optional: true"), access: ACCESS }),
    ).toEqual(["SCHEMA_VIOLATION app report count"]);
  });
});

describe("an exported declaration's choice on a need its import supplies", () => {
  /** An integer in the `sqlite` branch alone. */
  const exported = library(
    `{ kind: Self.Count, metadata: { name: count }, n: !switch { switch: !cel "needs.db.url.scheme", cases: { postgres: many, sqlite: 1 } } }\n`,
    "resources: [count]",
  );
  const entry = (supply: string, declarations = "") => `kind: Telo.Application
metadata: { name: App }
imports: { Types: ./access, ${store(supply)} }
targets: [!ref Store.count]
${declarations}`;
  const refused = 'SCHEMA_VIOLATION store count n.cases.postgres [{"needs.db.url.scheme":"postgres"}]';

  it.each<[string, string, string[]]>([
    ["the branch it takes", entry('{ url: "postgres://server/orders" }'), [refused]],
    ["another branch", entry('{ url: "sqlite://local/orders" }'), []],
    ["another branch, through a fulfilment", entry("!ref orders", fulfilment('url: "sqlite://local/orders"')), []],
  ])("keeps the library's finding only where an import reaches its branch: %s", async (_name, app, expected) => {
    expect(await findings({ app, store: exported, access: ACCESS })).toEqual(expected);
  });
});

describe("a body its importer's declarations do not name", () => {
  const choosing = report("needs.db.url.scheme == 'postgres'");
  const nested = `---
kind: Telo.Definition
metadata: { name: Outer }
extends: Telo.Operation
schema: { type: object, additionalProperties: false }
resources: [{ kind: Self.Report, metadata: { name: main }, count: 1 }]
invoke: !ref main
`;
  const instance = `---
{ kind: Self.Report, metadata: { name: kept }, count: 1 }
---
kind: Telo.Sequence
metadata: { name: run }
steps: [{ name: kept, invoke: !ref kept }]
`;
  it.each([
    ["another body runs", library(choosing + nested, "kinds: [Outer]"), "---\n{ kind: Store.Outer, metadata: { name: outer } }\n"],
    ["the library's own instance runs", library(choosing + instance, "resources: [run]"), "targets: [!ref Store.run]\n"],
  ])("has its computed supply refused at the import: %s", async (_name, lib, declarations) => {
    const app = `kind: Telo.Application
metadata: { name: App }
${HOST}imports: { ${store(`{ url: ${COMPUTED} }`)} }
${declarations}`;
    expect(await findings({ app, store: lib, access: ACCESS })).toEqual(["BRANCH_UNDECIDABLE app imports.Store.needs.db.url"]);
  });
});

it("refuses a computed supply a library writes: reported in that library, and a load's at the import reaching it", async () => {
  const mid = `kind: Telo.Library
metadata: { name: AcmeMid }
variables: { host: { type: string } }
imports: { ${store(`{ url: ${COMPUTED} }`)} }
exports: { kinds: [Wrapped] }
---
kind: Telo.Definition
metadata: { name: Wrapped }
extends: Telo.Operation
schema: { type: object, additionalProperties: false }
resources: [{ kind: Store.Report, metadata: { name: main }, count: 1 }]
invoke: !ref main
---
{ kind: Self.Wrapped, metadata: { name: wrapped } }
`;
  const entry = `kind: Telo.Application
metadata: { name: App }
imports: { Mid: { source: ./mid, variables: { host: local } } }
`;
  const { diagnostics, analysis } = await check({
    app: entry,
    mid,
    store: library(report("needs.db.url.scheme == 'postgres'"), "kinds: [Report]"),
    access: ACCESS,
  });
  expect(diagnostics.map(summary)).toEqual(["BRANCH_UNDECIDABLE mid imports.Store.needs.db.url"]);
  // The entry's own analysis is what a load refuses with.
  expect(analysis.map((d) => [summary(d), (d.data as { writtenAt?: unknown }).writtenAt])).toEqual([
    ["BRANCH_UNDECIDABLE app imports.Mid", { filePath: "mid", path: "imports.Store.needs.db.url" }],
  ]);
});
