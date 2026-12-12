import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeShapeVerdicts } from "../src/named-shape-reader.js";
import { loadFile, ROOT } from "./configuration-corpus.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

const FIXTURES = join(ROOT, "tests/__fixtures__/configurations");

async function findings(name: string, code: string): Promise<string[]> {
  const loaded = await loadFile(join(FIXTURES, name));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, applicationSources: loaded.applicationSources, positions: loaded.positions })
    .filter((d) => d.code === code)
    .map((d) => d.message);
}

const shadowed = (message: string) => ({
  alias: /Import alias '(\w+)'/.exec(message)?.[1],
  kind: /variable ([\w.]+) puts/.exec(message)?.[1],
  label: /\((when [^)]*)\)$/.exec(message)?.[1],
});

describe("an import alias a kind puts in CEL scope", () => {
  it("is worded by the kind of the first declaration present in each configuration", async () => {
    expect((await findings("module-call-name-kinds-choice.yaml", "IMPORT_ALIAS_SHADOWS_CONTEXT")).map(shadowed)).toEqual([
      { alias: "Billing", kind: "Self.Alpha", label: "when variables.flag1 is true" },
      { alias: "Billing", kind: "Self.Beta", label: "when variables.flag1 is false" },
    ]);
  });

  it("names the kind first in written order, not first in the run's list of declarations", async () => {
    expect((await findings("module-call-name-order.yaml", "IMPORT_ALIAS_SHADOWS_CONTEXT")).map(shadowed)).toEqual([
      { alias: "Billing", kind: "Self.Beta", label: undefined },
    ]);
  });

  it("is not reported for a scoped import, and still is for a top-level one", async () => {
    expect((await findings("module-call-name-scoped-import.yaml", "IMPORT_ALIAS_SHADOWS_CONTEXT")).map(shadowed)).toEqual([
      { alias: "Billing", kind: "Self.Gate", label: undefined },
    ]);
  });

  it("is labelled for a binding inside a named shape only some configuration reaches, and not for the kind's own", async () => {
    expect((await findings("module-call-name-shape-choice.yaml", "IMPORT_ALIAS_SHADOWS_CONTEXT")).map(shadowed)).toEqual([
      { alias: "Billing", kind: "Self.Table", label: "when variables.flag1 is true" },
      { alias: "Ledger", kind: "Self.Table", label: undefined },
    ]);
  });

  it("reads each class's names once, however long the chain of shapes: N=1, 4 and 8", async () => {
    const counts: number[] = [];
    for (const n of [1, 4, 8]) {
      const flags = Array.from({ length: n }, (_, i) => `  flag${i + 1}: { env: FLAG_${i + 1}, type: boolean, default: false }`).join("\n");
      const shapes = Array.from({ length: n }, (_, k) => {
        const i = k + 1;
        const next = i < n ? `inner: { $ref: "telo://Self/S${i + 1}" }` : `cell: { type: string, x-telo-eval: runtime, x-telo-context: { type: object, properties: { Billing: { type: object } } } }`;
        return [
          "---",
          "!if",
          `metadata: { name: S${i} }`,
          `if: !cel "variables.flag${i}"`,
          `then: { kind: Telo.JsonSchema, schema: { type: object, properties: { ${next} } } }`,
          `else: { kind: Telo.JsonSchema, schema: { type: object, properties: { other: { type: string } } } }`,
        ].join("\n");
      }).join("\n");
      const text = [
        "kind: Telo.Application",
        "metadata: { name: ShapeChain }",
        "imports: { Billing: ../../../modules/run }",
        `variables:\n${flags}`,
        shapes,
        "---",
        "kind: Telo.Definition",
        "metadata: { name: Table }",
        "capability: Telo.Runnable",
        "controllers: [pkg:telo/local/js?path=./probe.mjs#Probe]",
        'schema: { type: object, properties: { shaped: { $ref: "telo://Self/S1" } } }',
        "---",
        "kind: Self.Table",
        "metadata: { name: table }",
        "shaped: {}",
        "",
      ].join("\n");
      const loaded = await loadGenerated(`module-population-chain-${n}.yaml`, text);
      const computed: string[] = [];
      const stop = observeShapeVerdicts((verdict, id, index) => {
        if (verdict.startsWith("contextNames")) computed.push(JSON.stringify([verdict, id, index]));
      });
      let found: string[];
      try {
        found = new StaticAnalyzer()
          .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
          .filter((d) => d.code === "IMPORT_ALIAS_SHADOWS_CONTEXT")
          .map((d) => shadowed(d.message).label ?? "");
      } finally {
        stop();
      }
      expect(new Set(computed).size).toBe(computed.length);
      // The binding sits at the end of the chain: reached only where every flag holds.
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("variables.flag1 is true");
      counts.push(computed.length);
    }
    // Two contents per shape, never one read per configuration.
    expect(counts[1]! - counts[0]!).toBe(2 * 3);
    expect(counts[2]! - counts[1]!).toBe(2 * 4);
  }, 240_000);
});

describe("a library's export entry naming nothing", () => {
  it("holds where no declaration of the name is present", async () => {
    expect(await findings("export-resource-choice.yaml", "EXPORT_RESOURCE_UNKNOWN")).toEqual([
      "Telo.Library/ExportResourceChoice: 'exports.resources: shown' names no resource declared in this library. Declared: other. (when variables.flag1 is false)",
    ]);
  });
});

describe("a referrer rule whose condition does not compile", () => {
  it("is reported once, naming the kind of the declaration present where each configuration holds", async () => {
    const found = await findings("referrer-rule-uncompiled-choice.yaml", "REFERRER_RULE_INVALID");
    expect(found.map((message) => [/on kind '([\w.]+)'/.exec(message)?.[1], /\((when [^)]*)\)$/.exec(message)?.[1]])).toEqual([
      ["Self.Table", "when variables.flag1 is true"],
      ["Self.WideTable", "when variables.flag1 is false"],
    ]);
  });
});
