import { describe, expect, it } from "vitest";
import { evaluateInstant, type SampleReader } from "../src/promql/evaluator.js";
import { parsePromql } from "../src/promql/parser.js";
import type { ExpressionNode, RangeNode } from "../src/promql/expression.js";
import type { RawSample, Sample } from "../src/promql/values.js";

/** `<fn>(orders[window])` over `[from, until)` of a period beginning at `periodFrom`, all in ms. */
async function over(fn: string, samples: RawSample[], from: number, until: number, periodFrom = from) {
  const tree = parsePromql(`${fn}(orders[5m])`) as { args: ExpressionNode[] } & ExpressionNode;
  (tree.args[0] as RangeNode).range = "window";
  const reader: SampleReader = { select: () => [{ labels: { __name__: "orders" }, samples }] };
  const window = { from, until, period: { from: periodFrom } };
  const value = await evaluateInstant(tree, reader, until - 1, { window });
  return (value as { samples: Sample[] }).samples.map((s) => s.f);
}

const MINUTE = 60_000;

describe("a staleness marker under a window", () => {
  const at = (minute: number, f: number): RawSample => ({ t: minute * MINUTE, f, start: 9 * MINUTE });
  const series = [at(10, 3), at(11, 5), at(13, 9)];
  const marked = [series[0]!, series[1]!, { t: 12 * MINUTE, f: 0, stale: true }, series[2]!];

  it("changes no window's growth", async () => {
    const windows = [[10, 11], [11, 12], [12, 13], [13, 14], [10, 14]] as const;
    const grown = (samples: RawSample[]) =>
      Promise.all(windows.map(([from, until]) => over("increase", samples, from * MINUTE, until * MINUTE, 10 * MINUTE)));
    expect(await grown(marked)).toEqual(await grown(series));
    expect(await grown(marked)).toEqual([[3], [2], [], [4], [9]]);
  });
});

describe("a counter that restarts under a window", () => {
  const before: RawSample = { t: 1_060_000, f: 10, start: 1_000_000 };
  const after = (start: number): RawSample => ({ t: 1_120_000, f: 12, start });
  const read = (fn: string, start: number) => over(fn, [before, after(start)], 1_000_000, 1_200_000);

  it("counts whole the sample of a series begun after the one before, though its value is higher", async () => {
    expect(await read("increase", 1_070_000)).toEqual([22]);
    expect(await read("resets", 1_070_000)).toEqual([1]);
    expect(await read("irate", 1_070_000)).toEqual([12 / 50]);
  });

  it("counts the difference where the start is not after the sample before", async () => {
    expect(await read("increase", 1_060_000)).toEqual([12]);
    expect(await read("resets", 1_060_000)).toEqual([0]);
  });
});
