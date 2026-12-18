import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { isExportedShape } from "../src/contract-mark-reach.js";
import { needGraphFromLoadedGraph, needGraphScopeOf, resolveNeedTable } from "../src/need-table.js";
import { resolvedReference } from "../src/resolved-reference.js";
import { resourceInputBinding } from "../src/resource-input-binding.js";
import { AliasResolver } from "../src/alias-resolver.js";
import { Loader } from "../src/manifest-loader.js";
import {
  claimModuleIdentities,
  moduleIdentitiesOf,
  moduleIdentityOfDocument,
  moduleSourceDigest,
  portableModuleSource,
} from "../src/module-identity.js";
import type { AnalysisDiagnostic, ManifestSource } from "../src/types.js";
import type { ResourceManifest } from "@telorun/sdk";

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      const resolved = new URL(relative, `file://${base}`).pathname;
      return /\.[^/]+$/.test(resolved) ? resolved : `${resolved}/telo.yaml`;
    },
  };
}

function load(files: Record<string, string>, entry = "/app/telo.yaml") {
  return new Loader([inMemorySource(files)]).loadGraph(entry, { desugarImports: true });
}

const library = (name: string, version: string) => `kind: Telo.Library\nmetadata: { name: ${name}, version: ${version} }\n`;

/** A library named `Shared` exporting `Client` and its instance `client`,
 *  whose input contract takes `output` of `type`. */
const sharedLibrary = (type: string) => `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
exports: { kinds: [Client], resources: [client] }
---
kind: Telo.Definition
metadata: { name: Client }
capability: Telo.Invocable
controllers: [pkg:npm/@acme/client@1.0.0#Client]
schema: { type: object }
inputType: { type: object, properties: { output: { type: ${type} } }, required: [output] }
---
kind: Self.Client
metadata: { name: client }
`;

const twoClients = (a: string, b: string) => `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { A: ./a, B: ./b }
targets:
  - invoke: !ref A.client
    inputs: { output: ${a} }
  - invoke: !ref B.client
    inputs: { output: ${b} }
`;

/** The entry's own analysis — what a kernel's load refuses with — without the
 *  dependency verdicts `analyzeLoadedGraph` adds. */
function entryAnalysis(graph: Awaited<ReturnType<typeof load>>): AnalysisDiagnostic[] {
  const registered = registerLoadedGraph(graph, new AnalysisRegistry());
  return new StaticAnalyzer().analyzeRegistered(
    registered.manifests,
    { moduleDocuments: registered.moduleDocuments, applicationSources: registered.applicationSources },
    registered.registration,
  );
}

/** An application importing `a/` and `b/`, two libraries named `Shared`;
 *  `b/`, sorting second, holds the suffixed identity. */
const sharedPair = (b: string, imports = "{ A: ./a, B: ./b }") => ({
  "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\nimports: ${imports}\n`,
  "/app/a/telo.yaml": library("Shared", "1.0.0"),
  "/app/b/telo.yaml": b,
});

/** No message names a module by an identity's digest suffix. */
function expectNoIdentityInMessages(diagnostics: readonly AnalysisDiagnostic[]): void {
  for (const d of diagnostics) expect(d.message).not.toMatch(/-[0-9a-f]{12}\b/);
}

describe("module identity", () => {
  it("judges each of two libraries sharing a name against its own contract", async () => {
    const files = { "/app/a/telo.yaml": sharedLibrary("integer"), "/app/b/telo.yaml": sharedLibrary("string") };

    const matching = await analyzeLoadedGraph(await load({ ...files, "/app/telo.yaml": twoClients("7", "b") }));
    expect(matching.diagnostics).toEqual([]);

    const swapped = await analyzeLoadedGraph(await load({ ...files, "/app/telo.yaml": twoClients("seven", "8") }));
    expect(
      swapped.diagnostics.map((d) => ({ code: d.code, path: (d.data as { path?: string }).path })),
    ).toEqual([
      { code: "CONTRACT_INPUTS_MISMATCH", path: "targets[0].inputs.output" },
      { code: "CONTRACT_INPUTS_MISMATCH", path: "targets[1].inputs.output" },
    ]);
    expectNoIdentityInMessages(swapped.diagnostics);
  });

  it("suffixes the later of two same-named libraries by its portable source", async () => {
    const shared = library("Shared", "1.0.0");
    const app = `kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\nimports: { A: ./a, B: ./b }\n`;
    const identities = moduleIdentitiesOf(
      await load({ "/app/telo.yaml": app, "/app/a/telo.yaml": shared, "/app/b/telo.yaml": shared }),
    );
    expect(identities.identityOf("/app/a/telo.yaml")).toBe("Shared");
    // SHA-256 of `b/telo.yaml`, the same wherever the application is checked out.
    expect(identities.identityOf("/app/b/telo.yaml")).toBe("Shared-a5a2cdfd6264");
  });

  it("assigns the same identities and outline wherever the tree is checked out", async () => {
    const sweeper = `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
exports: { kinds: [Sweeper], resources: [sweeper] }
---
kind: Telo.Definition
metadata: { name: Sweeper }
capability: Telo.Runnable
controllers: [pkg:npm/@acme/sweeper@1.0.0#Sweeper]
schema: { type: object }
---
kind: Self.Sweeper
metadata: { name: sweeper }
`;
    const app = `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { A: ./a, B: ./b }
targets: [!ref A.sweeper, !ref B.sweeper]
`;
    const at = async (root: string) => {
      const graph = await load(
        { [`${root}/telo.yaml`]: app, [`${root}/a/telo.yaml`]: sweeper, [`${root}/b/telo.yaml`]: sweeper },
        `${root}/telo.yaml`,
      );
      const registry = new AnalysisRegistry();
      const { registration, manifests, moduleDocuments } = registerLoadedGraph(graph, registry);
      expect(new StaticAnalyzer().analyzeRegistered(manifests, { moduleDocuments }, registration)).toEqual([]);
      const root_ = manifests.find((m) => m.kind === "Telo.Application");
      const options = { root: root_, entryModule: moduleIdentityOfDocument(root_)! };
      const outline = registry.analysisOf(manifests).outline(registry.moduleGraphDeps(manifests, options), options);
      return { identities: [...moduleIdentitiesOf(graph).entries()], outline: JSON.parse(JSON.stringify(outline)) };
    };
    const here = await at("/home/one/app");
    const there = await at("/srv/two/checkouts/app");
    expect(here.identities).toEqual([["Acme", "Acme"], ["Shared", "Shared"], ["Shared-a5a2cdfd6264", "Shared"]]);
    expect(there).toEqual(here);
  });

  it("spells a file source relative to the entry's directory and any other as its URL", () => {
    expect(portableModuleSource("/app/b/telo.yaml", "/app/telo.yaml")).toBe("b/telo.yaml");
    expect(portableModuleSource("file:///ws/lib/b/telo.yaml", "file:///ws/app/telo.yaml")).toBe("../lib/b/telo.yaml");
    expect(portableModuleSource("/app/a b/telo.yaml", "/app/telo.yaml")).toBe("a%20b/telo.yaml");
    expect(portableModuleSource("oci://y.example/dup@1.0.0", "/app/telo.yaml")).toBe("oci://y.example/dup@1.0.0");
    expect(portableModuleSource("/app/b/telo.yaml", "oci://y.example/app@1.0.0")).toBe("file:///app/b/telo.yaml");
  });

  it("gives the bare name to the entry, then to reached modules by source, never to a reconciled version", async () => {
    const graph = await load(
      {
        "/ws/telo.yaml": `kind: Telo.Application
metadata: { name: Shared, version: 1.0.0 }
imports:
  Lib: /a/telo.yaml
  Old: oci://x.example/dup@0.1.0
  New: oci://x.example/dup@0.2.0
  Other: oci://y.example/dup@1.0.0
`,
        "/a/telo.yaml": library("Shared", "1.0.0"),
        "oci://x.example/dup@0.1.0": library("Dup", "0.1.0"),
        "oci://x.example/dup@0.2.0": library("Dup", "0.2.0"),
        "oci://y.example/dup@1.0.0": library("Dup", "1.0.0"),
      },
      "/ws/telo.yaml",
    );
    const identities = moduleIdentitiesOf(graph);
    const suffixed = async (name: string, source: string) =>
      `${name}-${await moduleSourceDigest(portableModuleSource(source, "/ws/telo.yaml"))}`;

    // `/a` sorts before `/ws`, yet the entry claims first.
    expect(identities.identityOf("/ws/telo.yaml")).toBe("Shared");
    expect(identities.identityOf("/a/telo.yaml")).toBe(await suffixed("Shared", "/a/telo.yaml"));
    // The 0.1.0 source sorts first but lost reconciliation: it is its winner's.
    expect(identities.identityOf("oci://x.example/dup@0.2.0")).toBe("Dup");
    expect(identities.identityOf("oci://x.example/dup@0.1.0")).toBe("Dup");
    expect(identities.identityOf("oci://y.example/dup@1.0.0")).toBe(await suffixed("Dup", "oci://y.example/dup@1.0.0"));
    expect(identities.nameOf(await suffixed("Dup", "oci://y.example/dup@1.0.0"))).toBe("Dup");
  });

  it("lets a graph read after the load claim after everything the load holds, in its own claim order", async () => {
    const loaded = await load({
      "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\nimports: { S: ./s }\n`,
      "/app/s/telo.yaml": library("Shared", "1.0.0"),
    });
    const record = moduleIdentitiesOf(loaded);
    const late = await load(
      {
        "/late/telo.yaml": `kind: Telo.Library
metadata: { name: Late, version: 1.0.0 }
imports:
  Z: /z/telo.yaml
  S: /b/telo.yaml
  Old: oci://x.example/dup@0.1.0
  New: oci://x.example/dup@0.2.0
`,
        "/z/telo.yaml": library("Shared", "1.0.0"),
        "/b/telo.yaml": library("Shared", "2.0.0"),
        "oci://x.example/dup@0.1.0": library("Dup", "0.1.0"),
        "oci://x.example/dup@0.2.0": library("Dup", "0.2.0"),
      },
      "/late/telo.yaml",
    );
    await claimModuleIdentities(late, record);
    // A late claim digests against the load's entry, as the record holds it.
    const suffixed = async (source: string) => `Shared-${await moduleSourceDigest(portableModuleSource(source, "/app/telo.yaml"))}`;

    // The load's module keeps the bare name; the late graph's claim in its
    // own order — its entry, then by source — each held name suffixed.
    expect(record.identityOf("/app/s/telo.yaml")).toBe("Shared");
    expect([...record.entries()]).toEqual([
      ["Acme", "Acme"],
      ["Shared", "Shared"],
      ["Late", "Late"],
      [await suffixed("/b/telo.yaml"), "Shared"],
      [await suffixed("/z/telo.yaml"), "Shared"],
      ["Dup", "Dup"],
    ]);
    // A reconciled loser of the late graph reads its winner's identity.
    const edges = late.importEdges.get("/late/telo.yaml")!;
    expect(edges.get("Old")!.targetModule).toBe("Dup");
    expect(edges.get("S")!.targetModule).toBe(await suffixed("/b/telo.yaml"));
  });

  it("names a suffixed library's kinds by its name in a table resolved outside an analysis", async () => {
    const graph = await load({
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports:
  A: ./a
  B: { source: ./b, needs: { store: { other: x } } }
`,
      "/app/a/telo.yaml": library("Shared", "1.0.0"),
      "/app/b/telo.yaml": `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
needs:
  store: { kind: Self.Store }
---
kind: Telo.NeedType
metadata: { name: Store }
fields:
  url: { type: string }
required: [url]
`,
    });
    // The table a host resolves over the whole graph — `telo needs report`'s.
    const registry = new AnalysisRegistry();
    registerLoadedGraph(graph, registry);
    const entry = moduleIdentitiesOf(graph).identityOf(graph.rootSource);
    const { problems } = resolveNeedTable(needGraphFromLoadedGraph(graph, needGraphScopeOf(registry, entry)));
    expect(problems.map((p) => ({ code: p.code, message: p.message }))).toEqual([
      {
        code: "NEED_FIELD_UNDECLARED",
        message: "Import 'B': need 'store': field 'other' is not declared by need type 'Self.Store' (Shared.Store). Fields: url.",
      },
      {
        code: "NEED_SLOT_MISMATCH",
        message:
          "Import 'B': need 'store' does not yield the required field 'url' of need type 'Self.Store' (Shared.Store) — " +
          "a fulfilment is every required field of its type.",
      },
    ]);
  });

  it("reads the choices of the suffixed library of a pair", async () => {
    const { diagnostics } = await analyzeLoadedGraph(
      await load(
        sharedPair(`kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
variables:
  mode: { type: string, enum: [a, b], default: a }
--- !if
metadata: { name: picked }
if: !cel "variables.mode + 'x'"
then: { kind: Telo.Value, value: 1 }
else: { kind: Telo.Value, value: 2 }
`),
      ),
    );
    expect(diagnostics.map((d) => ({ code: d.code, filePath: (d.data as { filePath?: string }).filePath }))).toEqual([
      { code: "BRANCH_CONDITION_INVALID", filePath: "/app/b/telo.yaml" },
    ]);
    expectNoIdentityInMessages(diagnostics);
  });

  it("reads module fields in a template body of the suffixed library of a pair", async () => {
    const { diagnostics } = await analyzeLoadedGraph(
      await load(
        sharedPair(`kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
---
kind: Telo.Definition
metadata: { name: Greeter }
capability: Telo.Invocable
schema: { type: object }
resources:
  - kind: Telo.Value
    metadata: { name: answer }
    value: !if
      if: !cel "module.version == '1.0.0'"
      then: 1
      else: !cel "1 + 'x'"
invoke: !ref answer
`),
      ),
    );
    // `module.version` is the library's own: the `else:` branch is never taken.
    expect(diagnostics.map((d) => ({ code: d.code, message: d.message }))).toEqual([
      {
        code: "BRANCH_CASE_UNREACHABLE",
        message:
          "Telo.Definition/Greeter: The 'else:' branch of '!if' is taken for no value the definition can be given — " +
          "its condition is the same for every one. It is still checked.",
      },
    ]);
  });

  it("judges a browser export against the suffixed library's own entries", async () => {
    const { diagnostics } = await analyzeLoadedGraph(
      await load({
        ...sharedPair(`kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
exports:
  browser: [{ specifier: "@acme/ui", path: ./ui.js, source: ./ui.ts, exports: [Pill] }]
---
kind: Telo.Definition
metadata: { name: Widget }
capability: Telo.Invocable
controllers: [pkg:npm/@acme/widget@1.0.0#Widget]
schema:
  type: object
  properties:
    entry: { type: string }
    export: { type: string, x-telo-browser-export: { entry: /entry } }
---
kind: Self.Widget
metadata: { name: pill }
entry: "@acme/ui"
export: Pill
`),
        "/app/b/ui.ts": "export const Pill = 1;\n",
      }),
    );
    expect(diagnostics).toEqual([]);
  });

  it("reads an exported shape of the suffixed library as exported", () => {
    const library = {
      kind: "Telo.Library",
      metadata: { name: "Shared", module: "Shared-0123456789ab" },
      exports: { resources: ["X"] },
    } as unknown as ResourceManifest;
    const shape = { kind: "Telo.JsonSchema", metadata: { name: "X", module: "Shared-0123456789ab" } } as unknown as ResourceManifest;
    expect(isExportedShape(shape, [library, shape])).toBe(true);
  });

  it("binds a resource input of a suffixed shared library through every import of it", () => {
    const importOf = (alias: string) =>
      ({
        kind: "Telo.Import",
        metadata: {
          name: alias,
          module: "Acme",
          resolvedModule: "Single-0123456789ab",
          sharedLibrary: true,
          requiredResources: { conn: { kind: "Acme.Db" } },
        },
        resources: { conn: resolvedReference("Acme.Db", "db") },
      }) as unknown as ResourceManifest;
    const binding = resourceInputBinding(
      [importOf("C"), importOf("D")],
      { inModule: (name, module) => `${module}:${name}` },
      new AliasResolver(),
      new Map(),
    );
    // A shared library's instance path is its name.
    expect(binding.bound("conn", "Single-0123456789ab", ["Single"])).toBe("Acme:db");
  });

  it("refuses at the entry's import a need-table finding of the suffixed library of a pair", async () => {
    const diagnostics = entryAnalysis(
      await load(sharedPair("kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nneeds:\n  store: { kind: Nope.Thing }\n")),
    );
    expect(diagnostics.map((d) => ({ code: d.code, data: d.data }))).toEqual([
      {
        code: "NEED_TYPE_UNRESOLVED",
        data: {
          filePath: "/app/telo.yaml",
          path: "",
          resource: { kind: "Telo.Import", name: "B" },
          writtenAt: { filePath: "/app/b/telo.yaml", path: "needs.store.kind", resource: { kind: "Telo.Library", name: "Shared" } },
          needTable: true,
        },
      },
    ]);
    expect(diagnostics[0]!.message).toMatch(/^Imported library 'Shared', reached through import 'B': /);
  });

  it("refuses an import aliased like the suffixed library's own name", async () => {
    const { diagnostics } = await analyzeLoadedGraph(
      await load({
        ...sharedPair("kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nimports: { Shared: ../c }\n"),
        "/app/c/telo.yaml": library("Cee", "1.0.0"),
      }),
    );
    expect(diagnostics.map((d) => ({ code: d.code, data: d.data }))).toEqual([
      {
        code: "DUPLICATE_RESOURCE_NAME",
        data: expect.objectContaining({ filePath: "/app/b/telo.yaml", resource: { kind: "Telo.Import", name: "Shared" } }),
      },
    ]);
    expectNoIdentityInMessages(diagnostics);
  });

  it("refuses two shared libraries sharing a name that spell one need path", async () => {
    const shared = `kind: Telo.Library
metadata: { name: Single, version: 1.0.0 }
lifecycle: shared
needs:
  store: { kind: Telo.DurableDirectory }
`;
    const graph = await load({
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { C: ./c, D: ./d }
`,
      "/app/c/telo.yaml": shared,
      "/app/d/telo.yaml": shared,
    });
    const { diagnostics } = await analyzeLoadedGraph(graph);
    expect(diagnostics.map((d) => ({ code: d.code, data: d.data }))).toEqual([
      {
        code: "NEED_PATH_COLLISION",
        data: { filePath: "/app/telo.yaml", needTable: true, path: "", resource: { kind: "Telo.Import", name: "D" } },
      },
    ]);
    // Naming both libraries' sources and the path they share.
    expect(diagnostics[0]!.message).toContain("/app/c/telo.yaml");
    expect(diagnostics[0]!.message).toContain("/app/d/telo.yaml");
    expect(diagnostics[0]!.message).toContain("'Single.store'");
    expectNoIdentityInMessages(diagnostics);
  });

  it("refuses two shared libraries sharing a name that run one child application path", async () => {
    const shared = `kind: Telo.Library
metadata: { name: Single, version: 1.0.0 }
lifecycle: shared
---
kind: Telo.Definition
metadata: { name: Runner }
capability: Telo.Service
controllers: ["pkg:npm/@acme/runner@1.0.0#Runner"]
schema:
  type: object
  properties:
    source: { type: string, x-telo-application-source: {} }
---
kind: Self.Runner
metadata: { name: web }
source: ./child/telo.yaml
`;
    const child = `kind: Telo.Application\nmetadata: { name: Child, version: 1.0.0 }\n`;
    const graph = await load({
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { C: ./c, D: ./d }
`,
      "/app/c/telo.yaml": shared,
      "/app/d/telo.yaml": shared,
      "/app/c/child/telo.yaml": child,
      "/app/d/child/telo.yaml": child,
    });
    const { diagnostics } = await analyzeLoadedGraph(graph);
    expect(diagnostics.map((d) => ({ code: d.code, data: d.data, message: d.message }))).toEqual([
      {
        code: "NEED_PATH_COLLISION",
        data: { filePath: "/app/telo.yaml", needTable: true, path: "", resource: { kind: "Telo.Import", name: "D" } },
        message:
          "Library 'Single' (/app/d/telo.yaml) and library 'Single' (/app/c/telo.yaml) are two 'lifecycle: shared' " +
          "libraries of one name, so both spell application path 'Single.web': both child applications would keep " +
          "their state in 'apps/Single.web'. Only one of them can run in this application: remove the import that " +
          "reaches one of them, or give one of them another `metadata.name`.",
      },
    ]);
  });
});
