import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  readApplicationContract,
  collectModuleDocuments,
  flattenForAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { celCompletionAt } from "../src/completions/cel-completion-at.js";
import { buildViewModel } from "../src/view-model/build-view-model.js";
import { outputSlotSites } from "../src/view-model/output-refusals.js";
import { KindSchemas } from "../src/view-model/kind-schemas.js";

const OWNER = fileURLToPath(new URL("./__fixtures__/view-model/telo.yaml", import.meta.url));
const uriOf = (source: string) => pathToFileURL(source).href;

class DiskSource implements ManifestSource {
  supports(url: string): boolean {
    return isAbsolute(url);
  }
  async read(url: string) {
    const path = statSync(url).isDirectory() ? join(url, "telo.yaml") : url;
    return { text: readFileSync(path, "utf8"), source: path };
  }
  resolveRelative(base: string, relative: string): string {
    return resolve(dirname(base), relative);
  }
  async exists(base: string, relative: string) {
    return existsSync(resolve(dirname(base), relative));
  }
}

/** The owner analysed exactly as `telo check` analyses it, fresh each call. */
async function analyse(owner = OWNER) {
  const graph = await new Loader([new DiskSource()]).loadGraph(owner, { desugarImports: true, migrate: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  return { graph, registry, analysis: registry.analysisOf(manifests) };
}

async function viewModel() {
  return buildViewModel({ owner: uriOf(OWNER), revision: 3, ...(await analyse()), uriOfSource: uriOf, documents: {} });
}

describe("buildViewModel configurations", () => {
  const DIALECT = fileURLToPath(new URL("../../../tests/__fixtures__/configurations/dialect.yaml", import.meta.url));

  async function dialect(configuration?: Record<string, unknown>) {
    const graph = await new Loader([new DiskSource()]).loadGraph(DIALECT, { desugarImports: true, migrate: true });
    const manifests = flattenForAnalyzer(graph);
    const registry = new AnalysisRegistry();
    new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
    return buildViewModel({
      owner: uriOf(DIALECT),
      revision: 1,
      graph,
      registry,
      analysis: registry.analysisOf(manifests),
      uriOfSource: uriOf,
      documents: {},
      ...(configuration ? { configuration } : {}),
    });
  }

  it("offers the dimensions and draws the picked configuration, the choice's box keeping its id", async () => {
    const byDefault = await dialect();
    expect(byDefault.configurations).toEqual({
      dimensions: [{ key: "variables.dialect", values: ["sqlite", "memory"], default: "sqlite" }],
      selected: { "variables.dialect": "sqlite" },
    });
    const picked = await dialect({ "variables.dialect": "memory" });
    const box = (m: typeof byDefault) => m.moduleGraph!.nodes.find((n) => n.name === "db")!;
    expect(box(picked).id).toBe(box(byDefault).id);
    expect([box(byDefault).kind, box(picked).kind]).toEqual(["SQLite.Connection", "Telo.Value"]);
    expect(box(picked).choice?.selected).toBe("memory");
  });
});

describe("buildViewModel applicationContract", () => {
  const APP = fileURLToPath(new URL("./__fixtures__/contract/telo.yaml", import.meta.url));
  const LIBRARY = fileURLToPath(new URL("./__fixtures__/view-model/jobs/telo.yaml", import.meta.url));
  const modelOf = async (owner: string) =>
    buildViewModel({ owner: uriOf(owner), revision: 1, ...(await analyse(owner)), uriOfSource: uriOf, documents: {} });

  it("is the analyzer's contract of an Application, ports carrying transport and exposure", async () => {
    const { analysis, graph } = await analyse(APP);
    const root = graph.entry.owner.manifests.find((m) => m.kind === "Telo.Application")!;
    const expected = readApplicationContract(root, analysis.applicationRequirements!);
    const contract = (await modelOf(APP)).applicationContract;
    expect(contract).toEqual(JSON.parse(JSON.stringify(expected)));
    expect(contract!.ports.map(({ name, protocol, transport, exposure }) => ({ name, protocol, transport, exposure }))).toEqual([
      { name: "web", protocol: "http", transport: "tcp", exposure: "network" },
      { name: "admin", protocol: "http", transport: "tcp", exposure: "local" },
      { name: "dns", protocol: "dns", transport: "udp", exposure: "network" },
    ]);
  });

  it("is null for a Library", async () => {
    expect((await modelOf(LIBRARY)).applicationContract).toBeNull();
  });
});

describe("buildViewModel", () => {
  it("is plain JSON", async () => {
    const model = await viewModel();
    expect(JSON.parse(JSON.stringify(model))).toEqual(model);
  });

  it("draws the owner as the analyzer's module graph rooted at its module document", async () => {
    const model = await viewModel();
    const { analysis, registry } = await analyse();
    const root = analysis.manifests.find((m) => m.kind === "Telo.Application")!;
    const options = { root, entryModule: "Shop" };
    const expected = analysis.moduleGraph(registry.moduleGraphDeps(analysis.manifests, options), options);
    expect(model.moduleGraph).toEqual(
      JSON.parse(
        JSON.stringify({
          root: expected.root,
          nodes: expected.nodes,
          edges: expected.edges,
          regions: expected.regions,
          kinds: expected.kinds,
        }),
      ),
    );
  });

  it("draws each templated kind's body, its definition addressed by URI", async () => {
    const { templates } = await viewModel();
    expect(Object.keys(templates)).toEqual(["Shop.Pipeline"]);
    const pipeline = templates["Shop.Pipeline"]!;
    expect(pipeline).toMatchObject({ kindId: "Shop.Pipeline", name: "Pipeline", module: "Shop", role: "Telo.Task" });
    expect((pipeline.definition.metadata as { source: string }).source).toBe(uriOf(OWNER));
    const named = (name: string) => pipeline.graph.nodes.find((n) => n.name === name)!.id;
    expect(pipeline.graph.edges.some((e) => e.from === named("first") && e.to === named("second"))).toBe(true);
  });

  it("lists every reference the owner's documents write, the module document as a resource", async () => {
    expect((await viewModel()).referenceSites).toEqual([
      { source: { kind: "Work.Task", name: "main" }, path: "next", target: "tail" },
      { source: { kind: "Work.Task", name: "main" }, path: "source", target: "words" },
      { source: { kind: "Telo.Definition", name: "Pipeline" }, path: "run", target: "first" },
      { source: { kind: "Telo.Application", name: "Shop" }, path: "targets[0]", target: "main" },
    ]);
  });

  it("carries the registry's answers about kinds, constraints and contracts", async () => {
    const model = await viewModel();
    const { registry } = await analyse();
    expect(model.kindSpellings["Work.Task"]).toBe("Jobs.Task");
    expect(model.refConstraints["Jobs.Task"]).toEqual({
      accepted: [...registry.acceptedKindsForRef("Jobs.Task")!].sort(),
      userFacing: registry.userFacingKindsForRef("Jobs.Task"),
    });
    expect(model.refConstraints["Jobs.Task"]!.userFacing).toEqual(["Work.Task"]);
    expect(model.contracts["Jobs.Source"]).toEqual({ outputType: registry.outputTypeForKind("Jobs.Source") });
    expect(model.moduleRootSchema).toEqual(registry.resolveDefinitionIn("Telo.Application")!.schema);
  });

  it("names a kind spelling written only in a template body", async () => {
    expect((await viewModel()).kindSpellings["Work.Count"]).toBe("Jobs.Count");
  });

  it("refuses an owner resource at a slot, addressed by its kind and pointer, whose outputType it does not return", async () => {
    const { outputRefusals } = await viewModel();
    expect(outputRefusals.map(({ kind, pointer, refusals }) => ({ kind, pointer, refused: Object.keys(refusals) }))).toEqual([
      { kind: "Jobs.Task", pointer: "/properties/source", refused: ["words", "main", "tail"] },
    ]);
  });

  it("judges a template body's entries in the body's own scope, never by an owner resource of the same name", async () => {
    const { templates } = await viewModel();
    const refusals = templates["Shop.Pipeline"]!.outputRefusals;
    expect(refusals.map(({ kind, pointer, refusals }) => ({ kind, pointer, refused: Object.keys(refusals) }))).toEqual([
      { kind: "Jobs.Task", pointer: "/properties/source", refused: ["first", "second", "src"] },
    ]);
  });
});

describe("KindSchemas", () => {
  /** Every value an `x-telo-*` key holds beneath `node`, under its key. */
  function annotations(node: unknown, found: [string, unknown][] = []): [string, unknown][] {
    if (Array.isArray(node)) node.forEach((item) => annotations(item, found));
    else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key.startsWith("x-telo-")) found.push([key, value]);
        annotations(value, found);
      }
    }
    return found;
  }

  it("serves a kind's schema naming every kind its annotations hold canonically, a linked shape's included", async () => {
    const { graph, registry } = await analyse();
    const answer = await new KindSchemas(graph, registry).answer("Jobs.Task");
    const held = annotations(answer!.schema);
    expect(held.filter(([, value]) => JSON.stringify(value).includes("Self."))).toEqual([]);
    const refs = held.filter(([key]) => key === "x-telo-ref").map(([, value]) => (value as { kind: string }).kind);
    expect(refs.sort()).toEqual(["Jobs.Task", "Jobs.Task", "Telo.Operation"]);
  });

  it("answers the same new declaration for an unchanged kind of a later analysis without composing it again", async () => {
    const first = await analyse();
    const second = await analyse();
    expect(second.registry).not.toBe(first.registry);
    const before = await new KindSchemas(first.graph, first.registry).answer("Jobs.Task");
    const after = await new KindSchemas(second.graph, second.registry).answer("Jobs.Task");
    expect(before!.newDeclaration).toBeDefined();
    expect(after!.newDeclaration).toBe(before!.newDeclaration);
    expect(after!.digest).toBe(before!.digest);
  });
});

describe("buildViewModel over a malformed module document", () => {
  const modelOf = async (fixture: string) => {
    const owner = fileURLToPath(new URL(`./__fixtures__/${fixture}/telo.yaml`, import.meta.url));
    return buildViewModel({ owner: uriOf(owner), revision: 1, ...(await analyse(owner)), uriOfSource: uriOf, documents: {} });
  };

  it("draws no root for a module document whose name is not text, which the loader refuses", async () => {
    const owner = fileURLToPath(new URL("./__fixtures__/numeric-module-name/telo.yaml", import.meta.url));
    const { graph } = await analyse(owner);
    expect(graph.parseDiagnostics.map((d) => [d.code, d.data?.path])).toEqual([["SCHEMA_VIOLATION", "metadata.name"]]);
    // An empty graph, valid under the protocol, rather than a root named by a
    // number; every graph lists the built-in kinds a module may declare.
    const graphData = (await modelOf("numeric-module-name")).moduleGraph!;
    expect({ ...graphData, kinds: graphData.kinds.filter((kind) => !kind.builtin) }).toEqual({
      nodes: [],
      edges: [],
      regions: [],
      kinds: [],
    });
  });

  it("is built for a module document with no metadata", async () => {
    const { registry } = await analyse(fileURLToPath(new URL("./__fixtures__/no-metadata/telo.yaml", import.meta.url)));
    expect((await modelOf("no-metadata")).moduleRootSchema).toEqual(registry.resolveDefinitionIn("Telo.Application")!.schema);
  });
});

describe("outputSlotSites", () => {
  it("addresses each output-constrained slot by its JSON Pointer, escaping each segment", () => {
    const outputType = { type: "object" };
    const sites = outputSlotSites({
      properties: {
        "a/b~c": { "x-telo-ref": { kind: "Telo.Operation", use: "call", outputType } },
        plain: { "x-telo-ref": { kind: "Telo.Operation", use: "call" } },
      },
    });
    expect(sites.map((s) => s.pointer)).toEqual(["/properties/a~1b~0c"]);
    expect(sites[0]!.slot.outputType).toBe(outputType);
  });
});

describe("celCompletionAt", () => {
  it("completes a field's CEL value against the field's scope", async () => {
    const { analysis } = await analyse();
    const labels = celCompletionAt(analysis, {
      resource: { kind: "Work.Task", name: "main" },
      path: "label",
      tag: "cel",
      text: "Self.",
      offset: "Self.".length,
    }).map((r) => r.label);
    expect(labels).toEqual(["shout"]);
  });
});
