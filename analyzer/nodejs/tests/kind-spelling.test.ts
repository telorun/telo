import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { canonicalKindName } from "../src/kind-spelling.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

// A message names a kind as the file spells it, its canonical name after it in
// parentheses where the two differ: the application imports only the engine,
// under an alias other than the engine's name, and the engine re-exports the
// contract's operations.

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

const CONTRACT = `kind: Telo.Library
metadata: { name: AcmeStore }
exports: { kinds: [Connection, Transaction, Query, Enqueue] }
---
kind: Telo.Abstract
metadata: { name: Connection }
capability: Telo.Provider
---
kind: Telo.Definition
metadata: { name: Transaction }
capability: Telo.Invocable
controllers: [pkg:cargo/acme-transaction?local_path=./rust]
schema:
  type: object
  properties:
    connection: { x-telo-ref: { kind: Self.Connection, use: dependency } }
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
      x-telo-provides-zone: /connection
---
kind: Telo.Definition
metadata: { name: Query }
capability: Telo.Invocable
controllers: [pkg:cargo/acme-query?local_path=./rust]
schema:
  type: object
  properties:
    connection: { x-telo-ref: { kind: Self.Connection, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Enqueue }
capability: Telo.Invocable
controllers: [pkg:cargo/acme-enqueue?local_path=./rust]
schema:
  type: object
  x-telo-requires-zone: { zone: Self.Transaction, key: [/connection], reason: the message would be stored apart from the data }
  properties:
    connection: { x-telo-ref: { kind: Self.Connection, use: dependency } }
`;

const ENGINE = `kind: Telo.Library
metadata: { name: AcmeEngine }
imports:
  Store: { source: ../contract/telo.yaml, reexport: true }
exports: { kinds: [Connection, Table] }
---
kind: Telo.Definition
metadata: { name: Connection }
extends: Store.Connection
controllers: [pkg:cargo/acme-connection?local_path=./rust]
---
kind: Telo.Definition
metadata: { name: Table }
capability: Telo.Provider
controllers: [pkg:cargo/acme-table?local_path=./rust]
`;

async function messages(app: string, code: string): Promise<string[]> {
  const graph = await new Loader([
    inMemorySource({ "/app/telo.yaml": app, "/engine/telo.yaml": ENGINE, "/contract/telo.yaml": CONTRACT }),
  ]).loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });
  const { diagnostics } = await analyzeLoadedGraph(graph);
  return diagnostics.filter((d) => d.code === code).map((d) => d.message);
}

describe("a kind as the file spells it", () => {
  it("names a mismatched reference's subject, referent and implementations through the engine's alias", async () => {
    const found = await messages(
      `kind: Telo.Application
metadata: { name: Orders }
imports: { Eng: ../engine/telo.yaml }
---
kind: Eng.Connection
metadata: { name: db }
---
kind: Eng.Table
metadata: { name: messages }
---
kind: Eng.Query
metadata: { name: read }
connection: !ref messages
`,
      "REFERENCE_KIND_MISMATCH",
    );
    expect(found).toEqual([
      "Eng.Query (AcmeStore.Query)/read: reference at 'connection' → 'Eng.Table' (AcmeEngine.Table) " +
        "(capability 'Telo.Provider') does not implement 'AcmeStore.Connection' " +
        "(known implementations: Eng.Connection (AcmeEngine.Connection))",
    ]);
  });

  it("names an unsatisfied zone requirement's operation, zone and key through the engine's alias", async () => {
    const found = await messages(
      `kind: Telo.Application
metadata: { name: Orders }
imports: { Eng: ../engine/telo.yaml }
targets: [!ref place]
---
kind: Eng.Connection
metadata: { name: db }
---
kind: Telo.Sequence
metadata: { name: place }
steps:
  - name: send
    invoke: { kind: Eng.Enqueue, connection: !ref db }
`,
      "ZONE_REQUIREMENT_UNSATISFIED",
    );
    expect(found).toEqual([
      "the inline Eng.Enqueue (AcmeStore.Enqueue) requires a Eng.Transaction (AcmeStore.Transaction) zone on " +
        "Eng.Connection (AcmeEngine.Connection) 'db', and the path the inline Eng.Enqueue (AcmeStore.Enqueue) → " +
        "place → Orders.targets[0] reaches the application's boot targets, which nothing encloses. " +
        "the message would be stored apart from the data.",
    ]);
  });
});

describe("a canonical kind's printed name", () => {
  it("refuses a declaration naming no kind with a coded error", () => {
    let thrown: unknown;
    try {
      canonicalKindName(undefined as unknown as string);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "ERR_FATAL", message: "No kind to print: the declaration names none (got undefined)." });
  });
});
