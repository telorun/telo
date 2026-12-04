import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { OWN_STAGES, type OwnStage } from "../src/analysis-families.js";
import { observeKeyCosts, observeOwnStages } from "../src/cel-site-judgements.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadFile, ROOT } from "./configuration-corpus.js";
import { flagTargets, loadGenerated } from "./configuration-cost-fixtures.js";

/** How often each per-declaration own stage is evaluated while `analyze` runs,
 *  and whether any evaluation ran inside a configuration run. */
function stageEvaluations(analyze: () => void): { counts: Map<OwnStage, number>; inRuns: OwnStage[] } {
  const counts = new Map<OwnStage, number>();
  const inRuns: OwnStage[] = [];
  const stop = observeOwnStages((stage, configurationRun) => {
    counts.set(stage, (counts.get(stage) ?? 0) + 1);
    if (configurationRun) inRuns.push(stage);
  });
  try {
    analyze();
  } finally {
    stop();
  }
  return { counts, inRuns };
}

describe("the per-declaration own stages", () => {
  it("are evaluated once per key of a declaration's own region and in no run: fixture S at N=1, 4 and 8 — linear in its choices, not in its configurations", async () => {
    const totals: number[] = [];
    for (const n of [1, 4, 8]) {
      const loaded = await loadGenerated(`own-stage-count-S-${n}.yaml`, flagTargets(n));
      const { counts, inRuns } = stageEvaluations(() => new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments }));
      expect(inRuns).toEqual([]);
      // Every stage judges the same keys' declarations.
      const evaluated = new Set(OWN_STAGES.filter((stage) => counts.has(stage)).map((stage) => counts.get(stage)));
      expect(evaluated.size).toBe(1);
      for (const stage of ["kindSite", "includePlacement", "untaggedInterpolation", "importInputs", "importAndSinkLogging", "callableInstances", "valueTypeSlots", "contractInputsForm", "textKeysPlacement"] as const) {
        expect(counts.get(stage), `${stage} at N=${n}`).toBeGreaterThan(0);
      }
      totals.push([...evaluated][0]!);
    }
    // 2, 16 and 256 configurations: the keys grow by one choice's worth each.
    expect((totals[2]! - totals[1]!) / 4).toBe((totals[1]! - totals[0]!) / 3);
  }, 240_000);
});

describe("a named shape's own reference-slot checks", () => {
  it("are evaluated per key of the shape's own region and in no run", async () => {
    const text = readFileSync(fileURLToPath(new URL("../../../tests/__fixtures__/configurations/shape-ref-slot-choice.yaml", import.meta.url)), "utf8");
    const loaded = await loadGenerated("own-stage-count-shape.yaml", text);
    const { counts, inRuns } = stageEvaluations(() => new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments }));
    expect(inRuns).toEqual([]);
    expect(counts.get("shapeRefSlots")).toBeGreaterThan(0);
  }, 60_000);
});

describe("an own-check site at a slot a varying named shape declares", () => {
  /** How often each schema site of the fixture's `route` is judged, by where
   *  it is written, and what the analysis finds. */
  const routeDoors = async (fixture: string, kind: string) => {
    const loaded = await loadFile(join(ROOT, "tests/__fixtures__/configurations", fixture));
    const route = JSON.stringify([kind, "route"]);
    const doors = new Map<string, number>();
    const stop = observeKeyCosts((cost) => {
      if (cost.kind !== "door" || cost.family !== "schema") return;
      const [kind, name, , written] = JSON.parse(cost.site) as [string, string, string, (string | number)[]];
      if (JSON.stringify([kind, name]) === route) doors.set(written.join("."), (doors.get(written.join(".")) ?? 0) + 1);
    });
    try {
      const found = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });
      return { doors: Object.fromEntries(doors), found };
    } finally {
      stop();
    }
  };

  it("judges each of two independently varying slots in two keys of its own, each finding under its own slot's condition", async () => {
    const { doors, found } = await routeDoors("shape-inline-slot-two-choices.yaml", "ShapeInlineSlotTwoChoices.Route");
    // The root reads neither slot's shape; each slot's site reads its own.
    expect(doors).toEqual({ "": 1, first: 2, second: 2 });
    expect(
      found.map((d) => ({ code: d.code, path: (d.data as { path?: string }).path, configurations: (d.data as { configurations?: unknown }).configurations })),
    ).toEqual([
      { code: "SCHEMA_VIOLATION", path: "first", configurations: [{ "variables.flag1": false }] },
      { code: "SCHEMA_VIOLATION", path: "second", configurations: [{ "variables.flag2": true }] },
    ]);
  }, 60_000);

  it("judges a declaration drawn out at a varying slot by sites of its own, so a slot inside it does not split the holder's", async () => {
    const { doors } = await routeDoors("shape-inline-slot-nested-choice.yaml", "ShapeInlineSlotNestedChoice.Route");
    // The outer slot's site: the reference where it holds, the content where
    // not; the inner slot's, beneath the drawn-out declaration, the same.
    expect(doors).toEqual({ "": 1, handler: 2, "handler.child": 2 });
  }, 60_000);
});
