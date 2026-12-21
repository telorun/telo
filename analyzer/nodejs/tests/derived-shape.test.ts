import { describe, expect, it } from "vitest";
import type { ResourceManifest } from "@telorun/sdk";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { listRequests } from "../src/declaration-requests.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { namedShapeReading } from "../src/named-shape-reading.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A declaration of a `Telo.Type` kind whose schema root synthesizes is a named
 * shape: the analysis registers what the root computes under its canonical id,
 * and every shape reader — the named-shape reading, a rule's `resolve:`, a
 * root-typed context, contract typing — reads it.
 */
function source(files: Record<string, string>): ManifestSource {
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

const URL_ = "/app/telo.yaml";

const BASE = `kind: Telo.Application
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Recording }
extends: Telo.Type
schema:
  type: object
  required: [source]
  properties:
    source: { x-telo-ref: { kind: Telo.Operation, use: schema } }
  x-telo-synthesized-schema: { omit: { from: 0/source/inputType }, names: [time] }
---
kind: Telo.JsonSchema
metadata: { name: Unit }
schema: { type: object, properties: { label: { type: string } } }
---
kind: Telo.JsonSchema
metadata: { name: RecorderInput }
schema:
  type: object
  additionalProperties: false
  properties:
    time: { type: string }
    at: { $ref: "telo://Self/Unit" }
    n: { type: integer }
---
kind: Telo.Value
metadata: { name: recorder }
inputType: !ref RecorderInput
value: !cel "inputs.n"
---
kind: Self.Recording
metadata: { name: Recorded }
source: !ref recorder
`;

const DERIVED = {
  type: "object",
  properties: { at: { $ref: "telo:Acme/Unit" }, n: { type: "integer" } },
  additionalProperties: false,
};

async function analyze(body = "") {
  const graph = await new Loader([source({ [URL_]: BASE + body })]).loadGraph(URL_, { desugarImports: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  const diagnostics = new StaticAnalyzer().analyze(manifests, {}, registry);
  return { diagnostics, manifests, registry };
}

const findings = (diagnostics: Array<{ code?: unknown; message: string; severity?: unknown }>) =>
  diagnostics.filter((d) => d.severity === 1).map((d) => `${String(d.code)}: ${d.message}`);

describe("a derived named shape", () => {
  it("is registered, and read across a reference, as the shape its kind's root computes", async () => {
    const { diagnostics, manifests, registry } = await analyze();
    expect(findings(diagnostics)).toEqual([]);
    expect(registry.shapeLookup("telo:Acme/Recorded")).toEqual(DERIVED);
    const recorded = manifests.find((m) => m.metadata?.name === "Recorded") as ResourceManifest;
    const read = namedShapeReading(listRequests(manifests, { derivedShapes: registry.shapeLookup }));
    expect((read(recorded) as { schema?: unknown }).schema).toEqual(DERIVED);
  });

  it("is what a rule's `resolve:` reads, by reference and inline", async () => {
    const { diagnostics } = await analyze(`---
kind: Telo.Definition
metadata: { name: Form }
extends: Telo.Type
schema:
  type: object
  required: [model, fields]
  properties:
    model: { x-telo-ref: { kind: Telo.Type, use: schema } }
    fields: { type: array, items: { type: string } }
  x-telo-resource-rules:
    - resolve: [/model]
      condition: !cel "self.fields.all(f, f in self.model.schema.properties)"
      code: FORM_FIELD_UNDECLARED
      message: names a field its model does not declare.
---
kind: Self.Form
metadata: { name: ByReference }
model: !ref Recorded
fields: [at, time]
---
kind: Self.Form
metadata: { name: ByReferenceDeclared }
model: !ref Recorded
fields: [at, n]
---
kind: Self.Form
metadata: { name: Inline }
model: { kind: Self.Recording, source: !ref recorder }
fields: [n, time]
---
kind: Self.Form
metadata: { name: InlineDeclared }
model: { kind: Self.Recording, source: !ref recorder }
fields: [n]
`);
    expect(findings(diagnostics)).toEqual([
      "RESOURCE_RULE_VIOLATED: Self.Form (Acme.Form)/ByReference: names a field its model does not declare.",
      "RESOURCE_RULE_VIOLATED: Self.Form (Acme.Form)/Inline: names a field its model does not declare.",
    ]);
  });

  it("types a binding a context reads from the slot naming it", async () => {
    const { diagnostics } = await analyze(`---
kind: Telo.Definition
metadata: { name: Editor }
extends: Telo.Type
schema:
  type: object
  properties:
    model: { x-telo-ref: { kind: Telo.Type, use: schema } }
    label:
      type: string
      x-telo-eval: compile
      x-telo-context:
        type: object
        properties:
          row: { x-telo-context-from-root: model, x-telo-context-eval: compile }
---
kind: Self.Editor
metadata: { name: ByReference }
model: !ref Recorded
label: !cel "string(row.n) + string(row.time)"
---
kind: Self.Editor
metadata: { name: Inline }
model: { kind: Self.Recording, source: !ref recorder }
label: !cel "row.at.label + string(row.time)"
`);
    expect(findings(diagnostics)).toEqual([
      "CEL_UNKNOWN_FIELD: Self.Editor (Acme.Editor)/ByReference: !cel: 'row.time' is not defined (available: at, n)",
      "CEL_UNKNOWN_FIELD: Self.Editor (Acme.Editor)/Inline: !cel: 'row.time' is not defined (available: at, n)",
    ]);
  });

  it("types a contract naming it", async () => {
    const { diagnostics } = await analyze(`---
kind: Telo.Value
metadata: { name: typed }
inputType: !ref Recorded
value: !cel "inputs.n + inputs.time"
`);
    expect(findings(diagnostics)).toEqual([
      "CEL_UNKNOWN_FIELD: Telo.Value/typed: !cel: 'inputs.time' is not defined (available: at, n)",
    ]);
  });
});
