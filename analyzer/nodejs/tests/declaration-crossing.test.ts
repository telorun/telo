import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ResourceManifest } from "@telorun/sdk";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { DeclarationCrossing } from "../src/declaration-crossing.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

// What the analysis's crossing answers, and where it places a declaration of
// record. Its agreement with the kernel's crossing, hop kind by hop kind, is
// pinned in the kernel's `declaration-crossing.test.ts` over the same fixture.

const APP = join(ROOT, "tests/__fixtures__/declaration-crossing/app/telo.yaml");

let crossing: DeclarationCrossing;
let manifests: ResourceManifest[];

const named = (name: string) =>
  manifests.find((m) => m.metadata?.name === name && (m.metadata as { module?: string }).module === "CrossingApp")!;

beforeAll(async () => {
  const loaded = await loadFile(APP);
  manifests = loaded.manifests;
  const registry = new AnalysisRegistry();
  const diagnostics = new StaticAnalyzer().analyze(manifests, { moduleDocuments: loaded.moduleDocuments }, registry);
  expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  crossing = registry.analysisOf(manifests).crossing;
});

describe("the crossing's answers", () => {
  it("answers a reached declaration with a reference bound to it", () => {
    const answer = crossing.cross(named("viaExport"), "/target/connection");
    expect(answer.kind).toBe("reached");
    if (answer.kind !== "reached") return;
    expect(answer.reference).toMatchObject({ kind: "Base.Connection", name: "sharedDb", bound: { module: "Acme" } });
    expect(crossing.declarationBound(answer.reference as { name: string; bound: object })).toBe(answer.declaration);
  });

  it("answers nothing where a key on the way holds nothing", () => {
    expect(crossing.cross(named("viaExport"), "/absent/connection")).toEqual({ kind: "nothing" });
  });

  it("refuses a pointer that is no self-relative JSON pointer", () => {
    expect(crossing.cross(named("viaExport"), "target").kind).toBe("malformed");
    expect(crossing.cross(named("viaExport"), "/target//connection").kind).toBe("malformed");
    expect(crossing.cross(named("viaExport"), "/target/~2").kind).toBe("malformed");
  });

  it("refuses a pointer ending where the kind holds no reference", () => {
    const answer = crossing.cross(named("viaExport"), "/target/label");
    expect(answer).toMatchObject({ kind: "malformed" });
    expect(crossing.cross(named("viaExport"), "/label").kind).toBe("malformed");
  });
});

describe("placement", () => {
  it("places a root declaration in its own module", () => {
    const viaExport = named("viaExport");
    expect(crossing.placementOf(viaExport)).toMatchObject({ module: "CrossingApp" });
    expect(crossing.placementOf(viaExport).consumer).toBeUndefined();
  });

  it("places a body entry in its consumer's module, as its view for that consumer", () => {
    const pair = named("pair");
    const reader = crossing.bodyEntry(pair, ["reader"])!;
    const placement = crossing.placementOf(reader);
    expect(placement.module).toBe("CrossingApp");
    expect(placement.consumer).toBe(crossing.placementOf(pair).declaration);
    expect(placement.entry).toEqual({ kind: "Acme.Probe", name: "reader" });
  });

  it("places an entry of a nested template in the outermost consumer's module", () => {
    const outer = named("outer");
    const reader = crossing.bodyEntry(outer, ["inner", "reader"])!;
    const placement = crossing.placementOf(reader);
    expect(placement.module).toBe("CrossingApp");
    expect(placement.consumer).toBe(crossing.placementOf(outer).declaration);
    expect(placement.entry).toEqual({ kind: "Acme.Probe", name: "reader" });
  });

  it("places a library's own declaration in that library", () => {
    const internal = crossing.declarationBound({ name: "sharedDb", bound: { module: "Acme" } })!;
    expect(crossing.placementOf(internal)).toMatchObject({ module: "Acme", declaration: internal });
  });
});
