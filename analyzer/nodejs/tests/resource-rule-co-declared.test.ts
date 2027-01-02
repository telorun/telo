import { join } from "node:path";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { coDeclaredGroups, type RuleDoor } from "../src/resource-rule-relation.js";
import { readResourceRules } from "../src/resource-rule.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/** A resource rule's `coDeclared: true` — the other declarations of the same
 *  module the rule judges. */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/resource-rule-co-declared");

async function findings(file: string): Promise<string[]> {
  const loaded = await loadFile(join(FIXTURES, file));
  return new StaticAnalyzer()
    .analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments })
    .filter((d) => d.code.startsWith("RESOURCE_RULE_"))
    .map((d) => `${d.code} ${d.data?.resource?.name} ${(d.data as { path?: string }).path ?? ""}`.trimEnd())
    .sort();
}

describe("resource rules — coDeclared", () => {
  it("binds the module's other declarations the rule judges, scope members and rule-inheriting children included", async () => {
    // `distinct` meets only `renamed` (a `base:` child, judged by no rule of
    // its parent); `unrelated` is of a kind the rule does not judge.
    expect(await findings("telo.yaml")).toEqual([
      "RESOURCE_RULE_INVALID ByFalse schema.x-telo-resource-rules[0].coDeclared",
      "RESOURCE_RULE_INVALID ByText schema.x-telo-resource-rules[0].coDeclared",
      "RESOURCE_RULE_VIOLATED beside",
      "RESOURCE_RULE_VIOLATED first",
      "RESOURCE_RULE_VIOLATED run with[0]",
      "RESOURCE_RULE_VIOLATED second",
    ]);
  }, 120_000);

  it("skips, rather than passes, where a co-declared name is computed", async () => {
    expect(await findings("computed/telo.yaml")).toEqual([
      "RESOURCE_RULE_SKIPPED computed name",
      "RESOURCE_RULE_SKIPPED first",
    ]);
  }, 120_000);

  it("builds each module's set once, however many resources of it the rule judges", () => {
    const definition = {
      kind: "Telo.Definition",
      metadata: { name: "Gauge", module: "Acme" },
      extends: "Telo.Provider",
      schema: {
        type: "object",
        "x-telo-resource-rules": [
          { coDeclared: true, condition: "coDeclared.size() == 0", code: "UNIQUE", message: "m" },
        ],
      },
    } as unknown as ResourceDefinition;
    const [rule] = readResourceRules(definition.schema);
    const gauges = Array.from({ length: 200 }, (_, i) => ({
      kind: "Acme.Gauge",
      metadata: { name: `gauge${i}`, module: "Acme" },
    })) as unknown as ResourceManifest[];
    let listed = 0;
    let declared = 0;
    const door = {
      requests: {
        declaredInModule: (module: string) => {
          listed++;
          return module === "Acme" ? gauges : [];
        },
      },
      declared: () => {
        declared++;
        return { status: "ok", definition, analysisOnly: false };
      },
    } as unknown as RuleDoor;
    const group = coDeclaredGroups(door, definition, () => undefined);
    for (const gauge of gauges) expect(group(rule!, gauge)).toHaveLength(gauges.length - 1);
    expect(listed).toBe(1);
    // Each member judged once when the set is built, and each subject asked
    // once whether it is a view.
    expect(declared).toBe(2 * gauges.length);
  });
});
