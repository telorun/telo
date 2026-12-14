import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import { bodyInputRow, flagSequence, flagTargets, loadGenerated, shapeChain } from "./configuration-cost-fixtures.js";

/**
 * What independent choices cost the whole analysis. V (a sequence whose step k
 * chooses on flagK), S (N jobs each declared and started under its own flag),
 * C(k) (k named shapes chained through each other, each varying under its own
 * flag) and N definitions each choosing on its own input in its body: each
 * doubling of the choices at most 2.5× the time. Time is this process's CPU
 * time, the median of five analyses after one discarded, the sizes of a row
 * measured in turn so a slower stretch of the runner falls on all of them.
 *
 * Narrowed by `within` to the first configuration, V and S cost no more than
 * analysed whole, counted as the work of every key: its door's nodes, the
 * regions normalized and each normalization.
 */

const RATIO = 2.5;
const RUNS = 5;

function cpuMilliseconds(): number {
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
}

const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1]!;

/** The median CPU time of analysing each fixture, by its size. */
async function timesOf(name: string, sizes: readonly number[], text: (n: number) => string): Promise<Map<number, number>> {
  const runs = await Promise.all(
    sizes.map(async (n) => {
      const loaded = await loadGenerated(`${name}-${n}.yaml`, text(n));
      return [n, () => new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions })] as const;
    }),
  );
  for (const [, analyze] of runs) analyze();
  const times = new Map<number, number[]>(sizes.map((n) => [n, []]));
  for (let round = 0; round < RUNS; round++) {
    for (const [n, analyze] of runs) {
      const started = cpuMilliseconds();
      analyze();
      times.get(n)!.push(cpuMilliseconds() - started);
    }
  }
  return new Map([...times].map(([n, each]) => [n, median(each)]));
}

function expectDoublings(times: ReadonlyMap<number, number>, doublings: readonly (readonly [number, number])[]): void {
  const shown = [...times].map(([n, ms]) => `t(${n}) = ${ms.toFixed(0)} ms`).join(", ");
  for (const [from, to] of doublings) {
    expect.soft(times.get(to)! / times.get(from)!, `t(${to})/t(${from}): ${shown}`).toBeLessThanOrEqual(RATIO);
  }
}

describe("independent choices", () => {
  it("cost linearly on V", async () => {
    expectDoublings(await timesOf("independent-choices-v", [4, 8, 16], flagSequence), [[4, 8], [8, 16]]);
  }, 300_000);

  it("cost linearly on S", async () => {
    expectDoublings(await timesOf("independent-choices-s", [4, 8, 16], flagTargets), [[4, 8], [8, 16]]);
  }, 300_000);

  it("cost linearly on C(k), the analysis whole", async () => {
    expectDoublings(await timesOf("independent-choices-c", [4, 8, 16], (k) => shapeChain(k)), [[4, 8], [8, 16]]);
  }, 300_000);

  it("cost linearly in definitions each choosing in its body", async () => {
    expectDoublings(await timesOf("independent-choices-body", [8, 16], bodyInputRow), [[8, 16]]);
  }, 300_000);
});

/** The work of every key an analysis judges. */
async function workOf(text: string, name: string, within?: Record<string, unknown>): Promise<number> {
  const loaded = await loadGenerated(name, text);
  let work = 0;
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "door-nodes" || cost.kind === "region") work += cost.nodes;
    if (cost.kind === "normalization") work++;
  });
  try {
    new StaticAnalyzer().analyze(loaded.manifests, {
      moduleDocuments: loaded.moduleDocuments,
      positions: loaded.positions,
      ...(within ? { within } : {}),
    });
  } finally {
    stop();
  }
  return work;
}

describe("an analysis within the first configuration", () => {
  for (const [fixture, text, flags] of [
    ["V", flagSequence, (n: number) => n],
    ["S", flagTargets, (n: number) => Math.max(n, 2)],
  ] as const) {
    it(`costs no more than the whole analysis on ${fixture}`, async () => {
      for (const n of [1, 4, 8, 16]) {
        const first = Object.fromEntries(Array.from({ length: flags(n) }, (_, i) => [`variables.flag${i + 1}`, false]));
        const name = `within-first-${fixture}-${n}.yaml`;
        const whole = await workOf(text(n), name);
        const within = await workOf(text(n), name, first);
        expect.soft(within, `${fixture} at N=${n}: within ${within}, whole ${whole}`).toBeLessThanOrEqual(whole);
      }
    }, 300_000);
  }
});
