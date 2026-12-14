import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import { costApplication, loadGenerated, type CostHolding } from "./configuration-cost-fixtures.js";

const RESOURCES = 30;

/** Per declaration name, how often one analysis walks it for its driven slots
 *  and for its outcome lists: with no choice (the plain driver), or at one
 *  configuration, where every tenth resource holds a choice (the analysis over
 *  every configuration). */
async function siteWalks(holding: CostHolding, configurations: 0 | 1): Promise<Map<string, { driven: number; outcomes: number }>> {
  const loaded = await loadGenerated(
    `throws-site-reading-${holding}-${configurations}.yaml`,
    costApplication("isolated", configurations, RESOURCES, holding),
  );
  const walks = new Map<string, { driven: number; outcomes: number }>();
  const stop = observeKeyCosts((cost) => {
    if (cost.kind !== "site-walk") return;
    const name = String((cost.declaration as { metadata?: { name?: unknown } }).metadata?.name);
    const counts = walks.get(name) ?? { driven: 0, outcomes: 0 };
    counts[cost.walk]++;
    walks.set(name, counts);
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return walks;
}

/** Per declaration name, how many of its catch lists the throws stage judges
 *  in its own connectives at one configuration, where nothing varies. */
async function conditionedCatchLists(): Promise<Map<string, number>> {
  const loaded = await loadGenerated("throws-site-reading-judged.yaml", costApplication("isolated", 1, RESOURCES, "catching"));
  const judged = new Map<string, number>();
  const stop = observeKeyCosts((cost) => {
    if (cost.kind !== "conditioned-catch-list") return;
    const name = String((cost.declaration as { metadata?: { name?: unknown } }).metadata?.name);
    judged.set(name, (judged.get(name) ?? 0) + 1);
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return judged;
}

/** The resources holding no choice at one configuration. */
const optionFree = Array.from({ length: RESOURCES }, (_, i) => i).filter((i) => i % 10 !== 0).map((i) => `r${i}`);

describe("the throws sites of a declaration holding no choice are read once per analysis", () => {
  it("walks each one once for its driven slots and once for its outcome lists, in both drivers", async () => {
    const plain = await siteWalks("catching", 0);
    const union = await siteWalks("catching", 1);
    for (const name of optionFree) {
      expect(plain.get(name), name).toEqual({ driven: 1, outcomes: 1 });
      expect(union.get(name), name).toEqual(plain.get(name));
    }
  });

  it("never walks a declaration whose kind holds no throws site", async () => {
    for (const configurations of [0, 1] as const) {
      const walks = await siteWalks("value", configurations);
      for (const name of optionFree) expect(walks.get(name), name).toBeUndefined();
      // The target every catching resource calls declares no slot and no list.
      expect((await siteWalks("catching", configurations)).get("target")).toBeUndefined();
    }
  });
});

describe("where nothing varies, the catch list of a declaration holding no choice", () => {
  it("is judged off the one configuration's catch ladder, never in the throws stage's own connectives", async () => {
    const judged = await conditionedCatchLists();
    for (const name of optionFree) expect(judged.get(name), name).toBeUndefined();
    // A declaration holding a choice keeps its own judgement.
    expect(judged.get("r0")).toBe(1);
  });
});
