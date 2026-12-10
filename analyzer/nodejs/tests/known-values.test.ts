import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ResourceManifest } from "@telorun/sdk";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { ManifestAnalysis } from "../src/manifest-analysis.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

// What an editor is offered at a field. `VALUE_UNKNOWN` and the annotation's
// strict half are pinned by `analyzer/check-conformance/` (`known-values-*`).

const APP = join(ROOT, "analyzer/nodejs/tests/__fixtures__/known-values/telo.yaml");

const KNOWN = [
  { value: "notes.read", description: "Read every note" },
  { value: "notes.write", description: { text: "Create notes", context: "permission" } },
  { value: "notes.admin" },
];

let analysis: ManifestAnalysis;
let manifests: ResourceManifest[];

const named = (name: string) =>
  manifests.find((m) => m.metadata?.name === name && (m.metadata as { module?: string }).module === "KnownQueryApp")!;

beforeAll(async () => {
  const loaded = await loadFile(APP);
  manifests = loaded.manifests;
  const registry = new AnalysisRegistry();
  const diagnostics = new StaticAnalyzer().analyze(manifests, { moduleDocuments: loaded.moduleDocuments }, registry);
  expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  analysis = registry.analysisOf(manifests);
});

describe("knownValuesAt", () => {
  it("answers a resource's own field from the map its pointer reaches across a reference", () => {
    expect(analysis.knownValuesAt(named("policy"), ["fallback"])).toEqual(KNOWN);
  });

  it("answers a call's argument from the callee its contract's pointer is read from", () => {
    expect(analysis.knownValuesAt(named("gate"), ["inputs", "action"])).toEqual(KNOWN);
  });

  it("answers nothing at a field declaring no known values", () => {
    expect(analysis.knownValuesAt(named("policy"), ["label"])).toEqual([]);
  });
});
