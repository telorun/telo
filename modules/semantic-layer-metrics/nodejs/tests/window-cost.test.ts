import { evaluateInstant, type ExpressionNode, type RawSample, type RawSeries } from "@telorun/metrics";
import { describe, expect, it } from "vitest";
import { GroupSeries, matchersKey } from "../src/metric-records.js";

/**
 * A question is evaluated window by window over one read, so what a window costs must not grow with
 * the samples outside it, those the question leaves out included.
 */

const SAMPLES = 10_000;
const WINDOWS = 500;
const STEP = 1_000;
const WIDTH = (SAMPLES / WINDOWS) * STEP;

/** The samples, counting every one looked at; the first half is left out by a filter. */
function counted() {
  let visits = 0;
  const samples: RawSample[] = Array.from({ length: SAMPLES }, (_, i) => ({
    t: i * STEP,
    f: i,
    ...(i < SAMPLES / 2 ? { skipped: true } : {}),
  }));
  const watched = new Proxy(samples, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) visits++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { samples: watched, visits: () => visits };
}

describe("evaluating windows over one read", () => {
  /** What `expr` over `x` answers summed over every window, and the samples it looked at. */
  async function evaluated(expr: unknown) {
    const { samples, visits } = counted();
    const series: RawSeries[] = [{ labels: { __name__: "x" }, samples }];
    const group = new GroupSeries({ from: 0, until: WINDOWS * WIDTH, gaps: false, counts: () => true });
    for (const one of series) group.add(matchersKey([{ label: "__name__", op: "=", value: "x" }]), one);
    let total = 0;
    for (let index = 0; index < WINDOWS; index++) {
      const window = { from: index * WIDTH, until: (index + 1) * WIDTH, period: { from: 0 } };
      const value = await evaluateInstant(expr as ExpressionNode, group.reader(window), window.until - 1, { window });
      if (value.type === "vector") total += value.samples[0]?.f ?? 0;
    }
    return { total, visits: visits() };
  }

  const bound = 4 * SAMPLES + 100 * WINDOWS;

  it("looks at samples in proportion to the samples and the windows, not their product, for a range", async () => {
    const increase = { call: "increase", args: [{ range: "window", selector: { metric: "x" } }] };
    const { total, visits } = await evaluated({ aggregate: "sum", expr: increase });
    // Each sample counted grows by one, the first of them over the one left out before it.
    expect(total).toBe(SAMPLES / 2);
    expect(visits).toBeLessThan(bound);
  });

  it("does the same for a level", async () => {
    const { total, visits } = await evaluated({ aggregate: "sum", expr: { metric: "x" } });
    // The last sample of every window of the counted half.
    expect(total).toBeGreaterThan(0);
    expect(visits).toBeLessThan(bound);
  });
});
