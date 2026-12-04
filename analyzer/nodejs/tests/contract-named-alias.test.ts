import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ResourceDefinition } from "@telorun/sdk";
import { StaticAnalyzer } from "../src/analyzer.js";
import { ancestorChain, effectiveAuthorSchema, importerDefResolver } from "../src/extends-resolution.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/** A kind name written in a module is read in that module: an application may
 *  import an engine under the name of the contract the engine implements. */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/contract-named-alias");

const analyze = async (file: string) => {
  const loaded = await loadFile(join(FIXTURES, file));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
    .map((d) => `${d.code} ${d.data?.resource?.name}`);
};

describe("an engine imported under its contract's name", () => {
  it("checks clean, the extends chain resolved through its writers' modules", async () => {
    expect(await analyze("telo.yaml")).toEqual([]);
  }, 120_000);

  it("still judges the schema the contract requires and its slot's slot across the chain", async () => {
    expect(await analyze("refused.yaml")).toEqual(["SCHEMA_VIOLATION store", "REFERENCE_KIND_MISMATCH other"]);
  }, 120_000);
});

describe("a definition's canonical extends", () => {
  const def = (module: string, name: string, extendsKind?: string, schema: object = {}) =>
    ({ kind: "Telo.Definition", metadata: { name, module }, extends: extendsKind, schema }) as unknown as ResourceDefinition;
  const contract = def("Acme", "Store", undefined, { required: ["label"] });
  const shared = def("AcmeShared", "Store", "Acme.Store");
  const engine = def("AcmeEngine", "Store", "AcmeShared.Store");
  const registry = new Map([contract, shared, engine].map((d) => [`${d.metadata.module}.${d.metadata.name}`, d]));
  const defs = { resolve: (kind: string) => registry.get(kind) };
  // The importer's alias `Acme` names the engine.
  const resolve = importerDefResolver(defs, { resolveKind: (kind) => kind.replace(/^Acme\./, "AcmeEngine.") });

  it("is looked up as written, never through the importer's aliases", () => {
    expect(ancestorChain(engine, resolve)).toEqual([shared, contract]);
    expect(resolve("Acme.Store")).toBe(engine);
  });

  it("ends on a definition that extends itself", () => {
    const loop = def("Loop", "Store", "Loop.Store", { required: ["a"] });
    const looped = importerDefResolver({ resolve: () => loop }, { resolveKind: () => undefined });
    expect(effectiveAuthorSchema(loop, looped)).toMatchObject({ required: ["a"] });
  });
});
