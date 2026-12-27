import * as v8 from "node:v8";
import * as vm from "node:vm";
import { describe, expect, it } from "vitest";
import { Document } from "yaml";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import type { LoadedFile } from "../src/loaded-types.js";
import { Loader } from "../src/manifest-loader.js";
import { modulesRead } from "../src/modules-read.js";
import type { ManifestSource } from "../src/types.js";

v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc") as () => void;

const FILES: Record<string, string> = {
  // `protocol: tcp` is rewritten by a core migration, `old` by the library's.
  "/app/telo.yaml": `kind: Telo.Application
metadata: { name: App }
lang: en
imports:
  Lib: ../lib/telo.yaml
  Words:
    source: ../words/telo.yaml
    variables: { greeting: hello }
include: [./things.yaml]
ports: { http: { env: PORT, protocol: tcp } }
---
kind: Lib.Thing
metadata: { name: first }
old: 1
`,
  "/app/things.yaml": `kind: Lib.Thing
metadata: { name: second }
old: 2
`,
  "/lib/telo.yaml": `kind: Telo.Library
metadata: { name: Lib }
exports: { kinds: [Thing] }
migrations:
  LIB_THING_RENAMED:
    reason: Old is renamed.
    rules:
      - { rewrite: Self.Thing, match: { type: object, required: [old] }, move: { /old: /renamed } }
---
kind: Telo.Definition
metadata: { name: Thing }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { renamed: { type: integer } } }
`,
  "/words/telo.yaml": `kind: Telo.Library
metadata: { name: Words }
variables: { greeting: { type: string } }
`,
};

const source: ManifestSource = {
  supports: () => true,
  async read(url: string) {
    const text = FILES[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
};

/** Everything a file reads through its parse. */
const derived = (file: LoadedFile) => ({
  source: file.source,
  positions: file.positions.map(({ sourceLine, positionIndex }) => ({ sourceLine, table: [...positionIndex] })),
  documents: file.documents.map((document) => document.toJSON()),
  ast: JSON.stringify(file.astDocuments),
});

const parsesOf = (file: LoadedFile): WeakRef<object>[] =>
  [...file.documents, ...file.astDocuments, ...file.positions.map((position) => position.positionIndex)].map(
    (each) => new WeakRef<object>(each),
  );

const alive = (parses: readonly WeakRef<object>[]) => {
  collect();
  return parses.filter((each) => each.deref()).length;
};

describe("a loader releasing its parses", () => {
  it("leaves no file holding one, and every file reading the same positions and documents again", async () => {
    const loader = new Loader([source]);
    const graph = await loader.loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });
    registerLoadedGraph(graph, new AnalysisRegistry());
    const written = await loader.loadFile("/app/telo.yaml");
    const files = [...[...modulesRead(graph).values()].flatMap(({ owner, partials }) => [owner, ...partials]), written];

    const app = graph.entry.owner;
    expect(app.documentCount).toBe(2);
    expect(app.manifests.slice(2).map((manifest) => manifest?.metadata?.name)).toEqual(["Lib", "Words"]);
    expect(app.migrations.diagnostics.map(({ code }) => code)).toEqual(["DEPRECATED_PORT_TRANSPORT_PROTOCOL"]);
    expect([app, ...graph.entry.partials].map((file) => file.manifests.at(app === file ? 1 : 0))).toMatchObject([
      { renamed: 1 },
      { renamed: 2 },
    ]);

    const before = files.map(derived);
    const parses = files.flatMap(parsesOf);
    loader.releaseParses();
    await expect.poll(() => alive(parses)).toBe(0);
    expect(files.map(derived)).toEqual(before);
  });

  it("refuses the same schemas in a file parsed again, each read as the empty one in the graph alone", async () => {
    let deep = "{ type: string }";
    for (let level = 1; level < 100; level++) deep = `{ if: true, then: ${deep} }`;
    const text = `kind: Telo.Library
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Shape }
extends: Telo.Type
schema: { type: object, properties: { schema: { type: object } } }
---
kind: Telo.JsonSchema
metadata: { name: Parcel }
schema: ${deep}
---
kind: Self.Shape
metadata: { name: Tree }
schema: ${deep}
`;
    const loader = new Loader([{ ...source, read: async (url: string) => ({ text, source: url }) }]);
    const load = async () => {
      const graph = await loader.loadGraph("/acme/telo.yaml", { desugarImports: true, migrate: true });
      registerLoadedGraph(graph, new AnalysisRegistry());
      return graph;
    };
    const read = (graph: Awaited<ReturnType<typeof load>>) => ({
      ...derived(graph.entry.owner),
      schemas: graph.entry.owner.manifests.slice(2).map((manifest) => (manifest as { schema?: unknown }).schema),
      refused: graph.parseDiagnostics.map((d) => [d.code, d.range?.start.line, d.message.slice(0, d.message.indexOf(" cannot"))]),
    });
    const graph = await load();
    const before = read(graph);
    expect([before.schemas, before.refused]).toEqual([
      [{}, {}],
      [
        ["SCHEMA_NESTING_EXCEEDED", 10, "Telo.JsonSchema/Parcel: 'schema'"],
        ["SCHEMA_NESTING_EXCEEDED", 14, "Self.Shape (Acme.Shape)/Tree: 'schema'"],
      ],
    ]);

    const parses = parsesOf(graph.entry.owner);
    loader.releaseParses();
    await expect.poll(() => alive(parses)).toBe(0);
    expect(read(graph)).toEqual(before);
    expect(read(await load())).toEqual(before);
    // The kind of the second is known only to the graph: its file keeps what it writes.
    const written = await loader.loadFile("/acme/telo.yaml");
    expect(written.manifests.slice(2)).toEqual([
      { kind: "Telo.JsonSchema", metadata: { name: "Parcel" }, schema: {} },
      written.documents[3]!.toJS(),
    ]);
  });

  it("keeps one read while it holds, and none read once it released", async () => {
    const loader = new Loader([source]);
    const words = async () => {
      loader.forget("/words/telo.yaml");
      const file = await loader.loadFile("/words/telo.yaml");
      return { file, parses: parsesOf(file) };
    };
    loader.releaseParses();
    const late = await words();
    await expect.poll(() => alive(late.parses)).toBe(0);
    expect(late.file.positions).toHaveLength(1);

    loader.holdParses();
    const held = await words();
    // Collected by a pass the held parse has to survive.
    const garbage = [new WeakRef<object>({})];
    await expect.poll(() => alive(garbage)).toBe(0);
    expect(alive(held.parses)).toBe(held.parses.length);
    expect(held.file.positions).toHaveLength(1);
  });

  it("frees the parses of a loader that is gone before the event loop turns", async () => {
    // Awaits only promises already settled, so everything here runs in one turn.
    const load = async () => void (await new Loader([source]).loadGraph("/app/telo.yaml", { desugarImports: true }));
    const documents = () => v8.queryObjects(Document, { format: "count" }) as unknown as number;
    await load();
    const once = documents();
    for (let i = 0; i < 20; i++) await load();
    expect(documents()).toBeLessThanOrEqual(once);
  });
});
