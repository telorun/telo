import { describe, expect, it } from "vitest";
import { parseManifestDocuments } from "../src/yaml-ast.js";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { observeDefinitionRegistrations, registerDefinitions } from "../src/definition-registration.js";
import { collectModuleDocuments, declarationPlaneOf } from "../src/flatten-for-analyzer.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { readLibraryMigrations } from "../src/library-migrations/declaration.js";
import { applyMigrationRule } from "../src/library-migrations/rule-application.js";
import { runLibraryMigrationStage, takeLibraryMigrationCopies } from "../src/library-migrations/stage.js";
import type { LoadedFile } from "../src/loaded-types.js";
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

const yaml = (text: string) => parseManifestDocuments(text)[0]!.toJSON();

const MIGRATIONS = (blocks: string) => `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Thing, Other] }
migrations:
${blocks}
---
kind: Telo.Definition
metadata: { name: Thing }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { renamed: { type: integer } } }
---
kind: Telo.Definition
metadata: { name: Other }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { moved: { type: integer } } }
`;

const THING_RULE = `  LIB_THING_RENAMED:
    reason: Old is renamed.
    rules:
      - { rewrite: Self.Thing, match: { type: object, required: [old] }, move: { /old: /renamed } }`;
const OTHER_RULE = `  LIB_OTHER_MOVED:
    reason: Before is moved.
    rules:
      - { rewrite: Self.Other, match: { type: object, required: [before] }, move: { /before: /moved } }`;

const APP = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
---
kind: L.Thing
metadata: { name: thing }
old: 1
---
kind: L.Other
metadata: { name: other }
before: 2
`;

const load = (files: Record<string, string>) =>
  new Loader([inMemorySource(files)]).loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });

const docsOf = (graph: Awaited<ReturnType<typeof load>>) => graph.entry.owner.manifests.slice(1, 3);

describe("library migration rule application", () => {
  const rule = readLibraryMigrations(
    yaml(`kind: Telo.Library
metadata: { name: Ui }
migrations:
  UI_LINK_HREF_MOVED:
    reason: r
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [href] }
        move: { /href: /to/href }
        set: { to: { kind: Self.Navigate } }
`),
  )[0]!.rules[0]!;
  const spell = (written: string) => ({ kind: written.replace("Self.", "U.") });

  for (const [label, href] of [
    ["a map holding a reference", "{ path: !ref authors }"],
    ["a choice", '!if { if: !cel "variables.x", then: /a, else: /b }'],
    ["an expression", '!cel "row.id"'],
  ] as const) {
    it(`places ${label} at the destination exactly as written`, () => {
      const node = yaml(`{ type: link, text: T, href: ${href} }`) as Record<string, unknown>;
      const applied = applyMigrationRule(node, rule, spell);
      expect(applied).toEqual({
        value: { type: "link", text: "T", to: { kind: "U.Navigate", href: node.href } },
        moves: [{ from: ["href"], to: ["to", "href"] }],
      });
      expect(((applied as { value: { to: { href: unknown } } }).value.to.href)).toBe(node.href);
    });
  }
});

describe("library migration rule removals", () => {
  it("judges every removed list item against the node as found", () => {
    const rule = readLibraryMigrations(
      yaml(`kind: Telo.Library
metadata: { name: Ui }
migrations:
  UI_NODE_ITEMS_REMOVED:
    reason: r
    rules:
      - { rewrite: Self.Node, match: { type: object, required: [a] }, remove: [/a/0, /a/1] }
`),
    )[0]!.rules[0]!;
    const applied = applyMigrationRule(yaml("{ a: [x, y, z, w] }"), rule, (written) => ({ kind: written }));
    expect(applied).toEqual({ value: { a: ["z", "w"] } });
  });
});

describe("library migration stage", () => {
  it("allocates nothing for a closure declaring no migrations", async () => {
    const graph = await load({ "/app/telo.yaml": APP, "/lib/telo.yaml": MIGRATIONS("  {}").replace("migrations:\n  {}\n", "") });
    const before = [...graph.modules.values()];
    await analyzeLoadedGraph(graph);
    expect(graph.libraryMigrations).toBeUndefined();
    expect([...graph.modules.values()]).toEqual(before);
    expect([...graph.modules.values()].every((m, i) => m === before[i])).toBe(true);
  });

  it("migrates the graph's own copies, never the loader's cached files, once per root", async () => {
    const files = { "/app/telo.yaml": APP, "/lib/telo.yaml": MIGRATIONS(THING_RULE) };
    const loader = new Loader([inMemorySource(files)]);
    const options = { desugarImports: true, migrate: true };
    let registrations = 0;
    const stop = observeDefinitionRegistrations(() => registrations++);
    const migrated = await loader.loadGraph("/app/telo.yaml", options);
    const analysis = await analyzeLoadedGraph(migrated);
    stop();
    expect(analysis.diagnostics.map((d) => d.code)).toContain("LIB_THING_RENAMED");
    // One registration per analysed root: the entry, and each library verdict.
    expect(registrations).toBe(1 + analysis.dependencies.verdicts.length);
    expect(docsOf(migrated)[0]).toMatchObject({ renamed: 1 });
    expect(docsOf(migrated)[0]).not.toHaveProperty("old");
    const cached = await loader.loadModule("/app/telo.yaml", options);
    expect(cached.owner.manifests[1]).toMatchObject({ old: 1 });
    expect(cached.owner).not.toBe(migrated.entry.owner);
  });

  it("changes only the nodes of a rule when another rule is deleted", async () => {
    const both = await load({ "/app/telo.yaml": APP, "/lib/telo.yaml": MIGRATIONS(`${THING_RULE}\n${OTHER_RULE}`) });
    const one = await load({ "/app/telo.yaml": APP, "/lib/telo.yaml": MIGRATIONS(THING_RULE) });
    await analyzeLoadedGraph(both);
    await analyzeLoadedGraph(one);
    expect(docsOf(both)[0]).toEqual(docsOf(one)[0]);
    expect(docsOf(both)[1]).toMatchObject({ moved: 2 });
    expect(docsOf(one)[1]).toMatchObject({ before: 2 });
  });
});

describe("library migration named shapes", () => {
  it("recognizes a named shape declared through a kind extending Telo.JsonSchema", async () => {
    const lib = `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Thing, Shape] }
migrations:
  LIB_NODE_RENAMED:
    reason: Old is renamed.
    rules:
      - { rewrite: Self.Node, match: { type: object, required: [old] }, move: { /old: /renamed } }
---
kind: Telo.Definition
metadata: { name: Shape }
extends: Telo.JsonSchema
---
kind: Self.Shape
metadata: { name: Node }
schema: { type: object, additionalProperties: false, properties: { renamed: { type: integer } } }
---
kind: Telo.Definition
metadata: { name: Thing }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { node: { $ref: "telo://Self/Node" } } }
`;
    const app = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
---
kind: L.Thing
metadata: { name: thing }
node: { old: 1 }
`;
    const graph = await load({ "/app/telo.yaml": app, "/lib/telo.yaml": lib });
    const analysis = await analyzeLoadedGraph(graph);
    expect(analysis.diagnostics.map((d) => d.code)).toContain("LIB_NODE_RENAMED");
    expect(graph.entry.owner.manifests[1]).toMatchObject({ node: { renamed: 1 } });
  });
});

describe("library migration stage gating and retyping", () => {
  it("runs no stage over a load that is not migrated", async () => {
    const files = { "/app/telo.yaml": APP, "/lib/telo.yaml": MIGRATIONS(THING_RULE) };
    const loader = new Loader([inMemorySource(files)]);
    const options = { desugarImports: true, migrate: false };
    const graph = await loader.loadGraph("/app/telo.yaml", options);
    expect(graph.migrate).toBe(false);
    const before = [...graph.modules.values()];
    await analyzeLoadedGraph(graph);
    expect(graph.libraryMigrations).toBeUndefined();
    expect([...graph.modules.values()].every((m, i) => m === before[i])).toBe(true);
    expect(docsOf(graph)[0]).toMatchObject({ old: 1 });
  });

  const RETYPE = (first: [string, string], second: [string, string]) => `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [New, Other] }
migrations:
  ${first[0]}:
    reason: Old is replaced.
    rules:
      - { rewrite: Self.Old, match: { type: object, required: [a] }, set: { kind: ${first[1]} } }
  ${second[0]}:
    reason: Old is replaced again.
    rules:
      - { rewrite: Self.Old, match: { type: object, required: [b] }, set: { kind: ${second[1]} } }
---
kind: Telo.Definition
metadata: { name: New }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: {} }
---
kind: Telo.Definition
metadata: { name: Other }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: {} }
`;
  const PANEL = `kind: Telo.Library
metadata: { name: Panel }
lang: en
imports: { L: ../lib/telo.yaml }
resources:
  input: { kind: L.Old, optional: true }
`;
  const retyped = async (library: string) => {
    const graph = await new Loader([
      inMemorySource({
        "/app/telo.yaml": "kind: Telo.Application\nmetadata: { name: App }\nlang: en\nimports: { P: ../panel/telo.yaml }\ntargets: []\n",
        "/panel/telo.yaml": PANEL,
        "/lib/telo.yaml": library,
      }),
    ]).loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });
    await analyzeLoadedGraph(graph);
    const panel = graph.modules.get("/panel/telo.yaml")!.owner.manifests[0] as { resources: { input: { kind: string } } };
    return panel.resources.input.kind;
  };

  it("retypes a kind-only declaration by the kinds its rules write, whatever order their codes sort in", async () => {
    expect(await retyped(RETYPE(["AAA_OLD_REPLACED", "Self.New"], ["ZZZ_OLD_REPLACED", "Self.New"]))).toBe("L.New");
    expect(await retyped(RETYPE(["ZZZ_OLD_REPLACED", "Self.New"], ["AAA_OLD_REPLACED", "Self.New"]))).toBe("L.New");
    expect(await retyped(RETYPE(["AAA_OLD_REPLACED", "Self.New"], ["ZZZ_OLD_REPLACED", "Self.Other"]))).toBe("L.Old");
    expect(await retyped(RETYPE(["AAA_OLD_REPLACED", "Self.Other"], ["ZZZ_OLD_REPLACED", "Self.New"]))).toBe("L.Old");
  });
});

describe("library migration targets", () => {
  const gone = (set: string) =>
    MIGRATIONS(`  LIB_GONE_RENAMED:
    reason: Gone is renamed.
    rules:
      - { rewrite: Self.Gone, match: { type: object, required: [old] }, move: { /old: /renamed }${set} }`);
  const APP_GONE = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
---
kind: L.Gone
metadata: { name: gone }
old: 1
`;
  it("reads an undeclared target as a removed kind only when a rule gives it a kind", async () => {
    const untouched = await load({ "/app/telo.yaml": APP_GONE, "/lib/telo.yaml": gone("") });
    await analyzeLoadedGraph(untouched);
    expect(untouched.entry.owner.manifests[1]).toMatchObject({ kind: "L.Gone", old: 1 });
    const migrated = await load({ "/app/telo.yaml": APP_GONE, "/lib/telo.yaml": gone(", set: { kind: Self.Thing }") });
    await analyzeLoadedGraph(migrated);
    expect(migrated.entry.owner.manifests[1]).toMatchObject({ kind: "L.Thing", renamed: 1 });
  });
});

describe("library migration shapes read off the graph", () => {
  const LIB = `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Box], resources: [Item, Base] }
migrations:
  LIB_ITEM_OLD_RENAMED:
    reason: Old is the label.
    rules:
      - { rewrite: Self.Item, match: { type: object, required: [old] }, move: { /old: /label } }
  LIB_BOX_BAD_MOVED:
    reason: Bad is the item's size.
    rules:
      - { rewrite: Self.Box, match: { type: object, required: [bad] }, move: { /bad: /item/size } }
---
kind: Telo.JsonSchema
metadata: { name: Base }
schema: { type: object, properties: { label: { type: string } } }
---
kind: Telo.JsonSchema
metadata: { name: Item }
extends: Base
schema:
  type: object
  additionalProperties: false
  $defs: { Size: { type: integer } }
  properties: { size: { $ref: "#/$defs/Size" } }
---
kind: Telo.Definition
metadata: { name: Box }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { item: { $ref: "telo://Self/Item" } } }
`;
  const app = (item: string) => `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
---
kind: L.Box
metadata: { name: box }
${item}
`;
  it("validates a converged shape value against the shape with its parents folded and its local references kept", async () => {
    const inherited = await load({ "/app/telo.yaml": app("item: { old: Hi }"), "/lib/telo.yaml": LIB });
    const { diagnostics: clean } = await analyzeLoadedGraph(inherited);
    expect(clean.filter((d) => d.code === "MIGRATION_FAILED")).toEqual([]);
    expect(inherited.entry.owner.manifests[1]).toMatchObject({ item: { label: "Hi" } });
    const local = await load({ "/app/telo.yaml": app("bad: wide"), "/lib/telo.yaml": LIB });
    const { diagnostics } = await analyzeLoadedGraph(local);
    expect(diagnostics.find((d) => d.code === "MIGRATION_FAILED")?.message).toContain("fails the current schema at /item/size");
  });
});

describe("library migration bindings across libraries", () => {
  const ACME = `kind: Telo.Library
metadata: { name: Acme }
lang: en
exports: { kinds: [Source], resources: [Relation] }
migrations:
  ACME_RELATION_SOURCE_REMOVED:
    reason: A relation names its path.
    rules:
      - rewrite: Self.Relation
        match: { type: object, required: [source] }
        resolve: { source: { at: /source } }
        remove: [/source]
        copy: { source#/basePath: /path }
---
kind: Telo.JsonSchema
metadata: { name: Relation }
schema: { type: object, additionalProperties: false, properties: { path: { type: string }, label: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Source }
extends: Telo.Provider
schema: { type: object, additionalProperties: false, properties: { basePath: { type: string } } }
`;
  const ADMIN = `kind: Telo.Library
metadata: { name: AcmeAdmin }
lang: en
imports: { Acme: ../acme/telo.yaml }
exports: { kinds: [Admin] }
migrations:
  ACME_ADMIN_LINKS_MOVED:
    reason: Links are relations.
    rules:
      - { rewrite: Self.Admin, match: { type: object, required: [links] }, move: { /links: /relations } }
---
kind: Telo.Definition
metadata: { name: Admin }
extends: Telo.Provider
schema:
  type: object
  additionalProperties: false
  properties:
    relations: { type: object, additionalProperties: { $ref: "telo://Acme/Relation" } }
`;
  const APP_ADMIN = `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { Acme: ../acme/telo.yaml, Admin: ../admin/telo.yaml }
targets: []
---
kind: Acme.Source
metadata: { name: authors }
basePath: /api/authors
---
kind: Admin.Admin
metadata: { name: admin }
links:
  author: { source: !ref authors, label: Name }
`;

  it("resolves a reference one library's rule moved where another's reads it in the module that wrote it", async () => {
    const graph = await load({ "/app/telo.yaml": APP_ADMIN, "/acme/telo.yaml": ACME, "/admin/telo.yaml": ADMIN });
    const { diagnostics } = await analyzeLoadedGraph(graph);
    expect(diagnostics.filter((d) => d.code === "MIGRATION_FAILED")).toEqual([]);
    expect(graph.entry.owner.manifests[2]).toEqual({
      kind: "Admin.Admin",
      metadata: { name: "admin" },
      relations: { author: { path: "/api/authors", label: "Name" } },
    });
  });
});

describe("library migration whole-node replacement", () => {
  const LIB = `kind: Telo.Library
metadata: { name: Lib }
lang: en
exports: { kinds: [Page, Element, Label] }
migrations:
  LIB_WRAPPER_DROPPED:
    reason: A wrapper is the element it holds.
    rules:
      - rewrite: Self.Node
        match: { type: object, required: [type, ref], properties: { kind: false, type: { const: wrapper } } }
        remove: [/type]
        move: { /ref: "" }
---
kind: Telo.JsonSchema
metadata: { name: Node }
schema: { x-telo-ref: { kind: Self.Element, use: dependency } }
---
kind: Telo.Abstract
metadata: { name: Element }
extends: Telo.Operation
---
kind: Telo.Definition
metadata: { name: Label }
extends: Self.Element
schema: { type: object, additionalProperties: false, properties: { text: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Page }
extends: Telo.Operation
schema:
  type: object
  additionalProperties: false
  properties: { children: { type: array, items: { $ref: "telo://Self/Node" } } }
`;
  const APP_OF = (children: string) => `kind: Telo.Application
metadata: { name: App }
lang: en
imports: { L: ../lib/telo.yaml }
targets: []
---
kind: L.Page
metadata: { name: home }
children:
${children}
`;

  it("reports a finding inside the moved value where the author wrote it", async () => {
    const graph = await load({
      "/lib/telo.yaml": LIB,
      "/app/telo.yaml": APP_OF("  - { type: wrapper, ref: { kind: L.Label, text: 5 } }"),
    });
    const { diagnostics } = await analyzeLoadedGraph(graph);
    const found = diagnostics.filter((d) => d.code === "SCHEMA_VIOLATION");
    expect(found.map((d) => (d.data as { path?: string }).path)).toEqual(["children[0].ref.text"]);
  });
});

// The stage alone, over shapes placed in the graph's own copies: an analysis of the
// same graph reads each of them by other walks as well, and copies what it is given.
describe("the named shapes the library migration stage reads", () => {
  interface Shape {
    readonly name: string;
    readonly schema: object;
    readonly extends?: string[];
    /** Told each time the stage looks at what the document is called. */
    readonly looked?: () => void;
  }

  /** What stops each `[shape, value]` from being migrated, in the order written; `value.old` moves to `value.moved`. */
  async function migrated(shapes: readonly Shape[], values: readonly (readonly [shape: string, value: object])[]) {
    const read = [...new Set(values.map(([shape]) => shape))];
    const rules = read.map((name) => ({ rewrite: `Self.${name}`, match: { type: "object", required: ["old"] }, move: { "/old": "/moved" } }));
    const properties = Object.fromEntries(read.map((name) => [name, { $ref: `telo://Self/${name}` }]));
    const graph = await load({
      "/lib/telo.yaml": `kind: Telo.Library
metadata: { name: Lib }
lang: en
migrations: ${JSON.stringify({ LIB_OLD_MOVED: { reason: "Old is moved.", rules } })}
---
kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Provider
schema: ${JSON.stringify({ type: "object", properties })}
`,
      "/app/telo.yaml": [
        "kind: Telo.Application\nmetadata: { name: App }\nlang: en\nimports: { L: ../lib/telo.yaml }",
        ...values.map(([shape, value], at) => `kind: L.Holder\nmetadata: { name: r${at} }\n${shape}: ${JSON.stringify(value)}`),
      ].join("\n---\n"),
    });
    const registry = new AnalysisRegistry();
    const pending = takeLibraryMigrationCopies(graph)!;
    registerDefinitions(declarationPlaneOf(graph).manifests, registry, collectModuleDocuments(graph));
    const library = [...graph.modules.values()].find((mod) => mod !== graph.entry)!.owner as { manifests: LoadedFile["manifests"] };
    for (const { name, looked, ...shape } of shapes) {
      (library.manifests as unknown[]).push({
        kind: "Telo.JsonSchema",
        get metadata() {
          looked?.();
          return { name };
        },
        ...shape,
      });
    }
    const { findings } = runLibraryMigrationStage(graph, pending, registry._context().definitions!);
    return values.map((_, at) => {
      const found = findings.filter((finding) => finding.at.document === at + 1);
      expect(found).toHaveLength(1);
      return found[0]!.code === "MIGRATION_FAILED" ? found[0]!.cause : undefined;
    });
  }

  it("fold alike in a cycle of `extends`, whichever is read first", async () => {
    // Each shape's own member, and one per other shape that all but it declare: the winner of the rest.
    const shape = (name: string, parents: string[]) => ({
      name,
      extends: parents,
      schema: {
        additionalProperties: false,
        properties: {
          moved: {},
          [`of${name}`]: {},
          ...Object.fromEntries(["A", "B", "C"].filter((other) => other !== name).map((other) => [`beside${other}`, { const: name }])),
        },
      },
    });
    const cycles = [
      { shapes: [shape("A", ["B"]), shape("B", ["A"])], winners: { A: "B", B: "A" } },
      { shapes: [shape("A", ["B"]), shape("B", ["C"]), shape("C", ["A"])], winners: { A: "B", B: "C", C: "A" } },
      { shapes: [shape("A", ["B", "C"]), shape("B", ["C"]), shape("C", ["A"])], winners: { A: "C", B: "C", C: "A" } },
    ];
    for (const { shapes, winners } of cycles) {
      const names = shapes.map(({ name }) => name);
      const value = (name: string, winner: string) => [
        name,
        { old: 1, [`beside${name}`]: winner, ...Object.fromEntries(names.map((other) => [`of${other}`, 1])) },
      ] as const;
      for (let first = 0; first < names.length; first++) {
        const order = [...names.slice(first), ...names.slice(0, first)];
        for (const read of [order, [...order].reverse()]) {
          const values = read.map((name) => value(name, (winners as Record<string, string>)[name]!));
          expect(await migrated(shapes, values), `read in the order ${read}`).toEqual(read.map(() => undefined));
        }
      }
    }
  });

  it("fold a long chain, and are looked for by name", async () => {
    const chain = (links: number, looked?: () => void): Shape[] =>
      Array.from({ length: links }, (_, i) => ({
        name: `S${i}`,
        looked,
        schema: i === links - 1 ? { additionalProperties: false, properties: { same: {}, moved: {} } } : { properties: { same: { const: i } } },
        ...(i === links - 1 ? {} : { extends: [`S${i + 1}`] }),
      }));
    const values = [["S0", { old: 1, same: 0 }], ["S0", { old: 1, same: 1 }], ["S0", { old: 1, other: 1 }]] as const;
    const answers = [
      undefined,
      "the result fails the current schema at /same: /same must be equal to constant",
      "the result fails the current schema at /other: / must NOT have additional properties ('other' is not allowed)",
    ];
    let before: number | undefined;
    for (const links of [250, 500, 1_000]) {
      let looked = 0;
      expect(await migrated(chain(links, () => looked++), values)).toEqual(answers);
      if (before !== undefined) expect(looked).toBeLessThanOrEqual(2.5 * before);
      before = looked;
    }
    expect(await migrated(chain(10_000), values)).toEqual(answers);
  }, 60_000); // A hang guard: ten thousand documents are looked through.

  it("are inlined along a long chain of references", async () => {
    const links = 10_000;
    const shapes = Array.from({ length: links }, (_, i) => ({
      name: `S${i}`,
      schema:
        i === links - 1
          ? { type: "object", properties: { end: { type: "string" } } }
          : { type: "object", properties: { moved: {}, next: { $ref: `telo://Self/S${i + 1}` } } },
    }));
    expect(
      await migrated(shapes, [["S0", { old: 1, next: { next: {} } }], ["S0", { old: 1, next: { next: 5 } }]]),
    ).toEqual([undefined, "the result fails the current schema at /next/next: /next/next must be object"]);
  }, 60_000); // A hang guard: a schema of ten thousand definitions is compiled.
});
