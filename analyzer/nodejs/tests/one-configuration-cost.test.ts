import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import { costApplication, loadGenerated, type CostHolding, type CostShape } from "./configuration-cost-fixtures.js";

/** The distinct keys an analysis of `shape` at one configuration judges, and
 *  what it derives for keys: key texts, key environments and regions. */
async function keyDerivations(shape: CostShape, resources: number) {
  const loaded = await loadGenerated(`one-configuration-${shape}-${resources}.yaml`, costApplication(shape, 1, resources));
  const texts = new Set<string>();
  const derived = { texts: 0, environments: 0, regions: 0 };
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "key-text") {
      texts.add(cost.text);
      derived.texts++;
    }
    if (cost.kind === "varying") derived.environments++;
    if (cost.kind === "region") derived.regions++;
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return { keys: texts.size, ...derived };
}

/** The call graph's builds and the need table's declaration readings an
 *  analysis of `shape` at one configuration makes. */
async function stageWalks(shape: CostShape, resources: number) {
  const loaded = await loadGenerated(`one-configuration-walks-${shape}-${resources}.yaml`, costApplication(shape, 1, resources));
  const walks = { graphBuilds: 0, needTableReadings: 0 };
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "graph-build") walks.graphBuilds++;
    if (cost.kind === "pass-reading" && cost.pass === "needTable") walks.needTableReadings++;
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return walks;
}

/** The elements the call graph enters in its condition overlay, by the name
 *  of the declaration each belongs to, in an analysis of `holding` at one
 *  configuration. */
async function overlayRecords(holding: CostHolding, resources: number) {
  const loaded = await loadGenerated(`one-configuration-records-${holding}-${resources}.yaml`, costApplication("isolated", 1, resources, holding));
  const records: Record<string, number> = {};
  const stop = observeKeyCosts((cost) => {
    if (cost.kind !== "graph-record") return;
    const name = String((cost.declaration as { manifest: { metadata?: { name?: unknown } } }).manifest.metadata?.name);
    records[name] = (records[name] ?? 0) + 1;
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
  } finally {
    stop();
  }
  return records;
}

describe("an analysis whose choices decide nothing", () => {
  // One configuration: an enum of one value read by every resource
  // (`reached`) or by none (`isolated`), and a one-case `!switch` on every
  // tenth resource. Every key is the empty one, so neither the keys nor what
  // is derived for them grows with the resources.
  it.each(["reached", "isolated"] as const)("judges the same keys, deriving the same, at 30 and at 60 resources (%s)", async (shape) => {
    const small = await keyDerivations(shape, 30);
    expect(small.keys).toBeGreaterThan(0);
    expect(await keyDerivations(shape, 60)).toEqual(small);
  });

  // The plain work once: one call graph build per layer of views, whatever
  // the resources, and the need table read once per declaration.
  it.each(["reached", "isolated"] as const)("builds the call graph as often, and reads the need table once more per resource, at 30 and at 60 resources (%s)", async (shape) => {
    const small = await stageWalks(shape, 30);
    const large = await stageWalks(shape, 60);
    expect(large.graphBuilds).toBe(small.graphBuilds);
    expect(large.needTableReadings - small.needTableReadings).toBe(30);
  });

  // A declaration holding no choice is read as written: none of its elements
  // enters the overlay. One holding the one-case `!switch` (every tenth) is
  // read per chain of its options, and each of its elements enters once: its
  // node and one view per chain — the empty one and the case's — and, holding
  // a reference outside the choice, that edge.
  it.each([
    ["value", 3],
    ["reference", 4],
  ] as const)("enters only the elements of the declarations holding a choice in the call graph's condition overlay (%s)", async (holding, perChoice) => {
    expect(await overlayRecords(holding, 30)).toEqual({ r0: perChoice, r10: perChoice, r20: perChoice });
  });
});
