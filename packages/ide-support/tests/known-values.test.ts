import { AnalysisRegistry } from "@telorun/analyzer";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { buildCompletions } from "../src/completions/build.js";
import { buildHover } from "../src/hover/build-hover.js";

/**
 * Completion and hover offer the analyzer's known values at a field — a
 * resource's own field and a call's argument — through `knownValuesAt`, never
 * by reading `x-telo-known-values`.
 */

const KNOWN = { "x-telo-known-values": { keysOf: "/catalog/names", description: "/description" } };

const def = (name: string, capability: string, schema: object, extra: object = {}) =>
  ({
    kind: "Telo.Definition",
    metadata: { name, module: "acme" },
    capability,
    schema,
    ...extra,
  }) as unknown as ResourceDefinition;

const CATALOG = def("Catalog", "Telo.Invocable", { type: "object" });
const POLICY = def(
  "Policy",
  "Telo.Invocable",
  {
    type: "object",
    properties: {
      catalog: { "x-telo-ref": { kind: "Acme.Catalog", use: "dependency" } },
      fallback: { type: "string", ...KNOWN },
      grants: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: { action: { type: "string", ...KNOWN } },
        },
      },
    },
  },
  { inputType: { type: "object", properties: { action: { type: "string", ...KNOWN } } } },
);
const GATE = def("Gate", "Telo.Invocable", {
  type: "object",
  properties: {
    policy: { "x-telo-ref": { kind: "Acme.Policy", use: "call", inputs: "/inputs" } },
    inputs: { type: "object", default: {} },
  },
});

const manifests = [
  {
    kind: "Acme.Catalog",
    metadata: { name: "catalog", module: "app" },
    names: { "notes.read": { description: "Read every note" }, "notes.write": { description: { text: "Create notes" } } },
  },
  {
    kind: "Acme.Policy",
    metadata: { name: "policy", module: "app" },
    catalog: { kind: "Acme.Catalog", name: "catalog" },
    fallback: "notes.read",
  },
  {
    kind: "Acme.Gate",
    metadata: { name: "gate", module: "app" },
    policy: { kind: "Acme.Policy", name: "policy" },
    inputs: { action: "notes.write" },
  },
] as unknown as ResourceManifest[];

function setup() {
  const registry = new AnalysisRegistry();
  registry.registerModuleIdentity("std", "acme");
  registry.registerImport("Acme", "acme", ["Catalog", "Policy", "Gate"]);
  for (const d of [CATALOG, POLICY, GATE]) registry.registerDefinition(d);
  return { registry, analysis: registry.analysisOf(manifests) };
}

const OWN = ["kind: Acme.Policy", "metadata:", "  name: policy", "catalog: !ref catalog", "fallback: "].join("\n");
const CALL = ["kind: Acme.Gate", "metadata:", "  name: gate", "policy: !ref policy", "inputs:", "  action: "].join("\n");

describe("known values", () => {
  it("completes a resource's own field with each value and its description", async () => {
    const { registry, analysis } = setup();
    const results = await buildCompletions(OWN, 4, 10, registry, undefined, undefined, analysis);
    expect(results.map((r) => [r.label, r.detail, r.documentation])).toEqual([
      ["notes.read", "known value", "Read every note"],
      ["notes.write", "known value", "Create notes"],
    ]);
  });

  it("completes a call's argument from the callee's field", async () => {
    const { registry, analysis } = setup();
    const results = await buildCompletions(CALL, 5, 10, registry, undefined, undefined, analysis);
    expect(results.map((r) => r.label)).toEqual(["notes.read", "notes.write"]);
  });

  it("completes beneath a map key holding a dot", async () => {
    const { registry, analysis } = setup();
    const text = [...OWN.split("\n").slice(0, 3), "catalog: !ref catalog", "grants:", "  a.b:", "    action: "].join("\n");
    const results = await buildCompletions(text, 6, 12, registry, undefined, undefined, analysis);
    expect(results.map((r) => r.label)).toEqual(["notes.read", "notes.write"]);
  });

  it("hovers a literal known value with its description", () => {
    const { registry, analysis } = setup();
    const text = OWN + "notes.read";
    const hover = buildHover(text, 4, 12, registry, undefined, analysis);
    expect(hover?.contents).toContain("Read every note");
  });
});
