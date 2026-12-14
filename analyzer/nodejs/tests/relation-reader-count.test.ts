import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { type RelationStage } from "../src/analysis-families.js";
import { observeRelationStages } from "../src/cel-site-judgements.js";
import { loadGenerated, relationReaderPadding } from "./configuration-cost-fixtures.js";

const READERS: readonly RelationStage[] = ["ruleCalls", "slotWiring", "fillCycles", "applicationNeeds"];

/** How often each stage is evaluated while `analyze` runs. */
function stageEvaluations(analyze: () => unknown): { counts: Map<RelationStage, number>; found: unknown } {
  const counts = new Map<RelationStage, number>();
  const stop = observeRelationStages((stage) => {
    counts.set(stage, (counts.get(stage) ?? 0) + 1);
  });
  try {
    const found = analyze();
    return { counts, found };
  } finally {
    stop();
  }
}

describe("the relation readers of rule calls, reference-slot wiring, context fill cycles and application needs", () => {
  it("judge each relation once: fixture S at N=1, 4 and 8, whose 2, 16 and 256 configurations add no relation", async () => {
    const perN: number[][] = [];
    for (const n of [1, 4, 8]) {
      const loaded = await loadGenerated(`relation-reader-count-S-${n}.yaml`, relationReaderPadding(n));
      const { counts, found } = stageEvaluations(() =>
        new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, applicationSources: loaded.applicationSources }),
      );
      const codes = (found as { code: string }[]).map((d) => d.code);
      for (const code of ["CONTEXT_FILL_CYCLE", "CONTRACT_INPUTS_AT_RUN_SITE", "NEED_FORWARD_INCOMPATIBLE"]) {
        expect(codes, `${code} at N=${n}`).toContain(code);
      }
      for (const stage of READERS) expect(counts.get(stage), `${stage} at N=${n}`).toBeGreaterThan(0);
      perN.push(READERS.map((stage) => counts.get(stage)!));
    }
    // The rule, the entry list and the child application read no flag; the
    // slots of the application's own `targets:` do, one more choice each.
    for (const index of [0, 2, 3]) expect([perN[1]![index], perN[2]![index]]).toEqual([perN[0]![index], perN[0]![index]]);
    const wiring = READERS.indexOf("slotWiring");
    expect((perN[2]![wiring]! - perN[1]![wiring]!) / 4).toBe((perN[1]![wiring]! - perN[0]![wiring]!) / 3);
  }, 240_000);
});
