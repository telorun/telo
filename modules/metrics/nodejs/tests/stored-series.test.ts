import { describe, expect, it } from "vitest";
import { evaluateInstant, type SampleReader } from "../src/promql/evaluator.js";
import { matcherMatches, parsePromql } from "../src/promql/parser.js";
import type { Sample } from "../src/promql/values.js";
import { toRawSeries } from "../src/stored-series.js";
import type { StoredSeries } from "../src/store-contract.js";

const MINUTE = 60_000_000_000n;
const scope = { name: "Shop", version: "1.2.0" };

function reader(stored: StoredSeries[]): SampleReader {
  const raw = stored.flatMap(toRawSeries);
  return {
    select: (matchers, start, end) =>
      raw
        .filter((s) => matchers.every((m) => matcherMatches(m, s.labels[m.label] ?? "")))
        .map((s) => ({ labels: s.labels, samples: s.samples.filter((p) => p.t >= start && p.t <= end) })),
  };
}

async function floats(expr: string, stored: StoredSeries[], minutes: number) {
  const value = await evaluateInstant(parsePromql(expr), reader(stored), minutes * 60_000);
  if (value.type === "scalar") return value.value;
  return (value as { samples: Sample[] }).samples.map((s) => ({ labels: s.labels, value: s.f }));
}

const sum = (temporality: "cumulative" | "delta", values: number[], starts?: number[]): StoredSeries => ({
  name: "orders", scope, job: "", instance: "", attributes: { reason: "payment" }, unit: "", description: "", type: "sum", temporality, isMonotonic: true,
  points: values.map((value, i) => ({
    attributes: { reason: "payment" }, startTimeUnixNano: BigInt(starts?.[i] ?? 0) * MINUTE, timeUnixNano: BigInt(i + 1) * MINUTE, exemplars: [], value,
  })),
});

describe("stored series as PromQL reads them", () => {
  it("labels a series with its attributes and its instrumentation scope", () => {
    expect(toRawSeries(sum("cumulative", [1]))[0]!.labels).toEqual({
      __name__: "orders", reason: "payment", otel_scope_name: "Shop", otel_scope_version: "1.2.0",
    });
  });

  it("reads a cumulative and a delta sum of the same counts alike", async () => {
    const cumulative = await floats("increase(orders[3m])", [sum("cumulative", [2, 5, 9, 10])], 4);
    const delta = await floats("increase(orders[3m])", [sum("delta", [2, 3, 4, 1])], 4);
    expect(delta).toEqual(cumulative);
  });

  it("reads an explicit histogram as a native histogram and its bucket, count and sum series", async () => {
    const stored: StoredSeries = {
      name: "latency", scope, job: "", instance: "", attributes: {}, unit: "s", description: "", type: "histogram", temporality: "delta",
      points: [1, 2].map((i) => ({
        attributes: {}, startTimeUnixNano: 0n, timeUnixNano: BigInt(i) * MINUTE, exemplars: [],
        count: 4, sum: 2, bucketCounts: [1, 2, 1], explicitBounds: [0.1, 1],
      })),
    };
    expect(await floats("latency_bucket", [stored], 2)).toEqual([
      { labels: { __name__: "latency_bucket", le: "0.1", otel_scope_name: "Shop", otel_scope_version: "1.2.0" }, value: 2 },
      { labels: { __name__: "latency_bucket", le: "1", otel_scope_name: "Shop", otel_scope_version: "1.2.0" }, value: 6 },
      { labels: { __name__: "latency_bucket", le: "+Inf", otel_scope_name: "Shop", otel_scope_version: "1.2.0" }, value: 8 },
    ]);
    expect(await floats("scalar(histogram_count(latency))", [stored], 2)).toBe(8);
    expect(await floats("scalar(latency_sum)", [stored], 2)).toBe(4);
  });

  it("reads an exponential histogram's OTLP bucket k as Prometheus bucket k + 1", async () => {
    // Scale 0, offset 0: one value in (1, 2] and one in (2, 4].
    const stored: StoredSeries = {
      name: "size", scope, job: "", instance: "", attributes: {}, unit: "By", description: "", type: "exponentialHistogram", temporality: "cumulative",
      points: [{
        attributes: {}, startTimeUnixNano: 0n, timeUnixNano: MINUTE, exemplars: [], count: 2, sum: 4.5, scale: 0, zeroCount: 0,
        positive: { offset: 0, bucketCounts: [1, 1] }, negative: { offset: 0, bucketCounts: [] },
      }],
    };
    expect(await floats("scalar(histogram_fraction(0, 2, size))", [stored], 1)).toBe(0.5);
  });

  it("reads a summary as its quantile series and its count and sum", async () => {
    const stored: StoredSeries = {
      name: "rpc", scope, job: "", instance: "", attributes: {}, unit: "s", description: "", type: "summary",
      points: [{ attributes: {}, startTimeUnixNano: 0n, timeUnixNano: MINUTE, exemplars: [], count: 3, sum: 1.5, quantiles: [{ quantile: 0.5, value: 0.4 }] }],
    };
    expect(await floats("rpc", [stored], 1)).toEqual([
      { labels: { __name__: "rpc", quantile: "0.5", otel_scope_name: "Shop", otel_scope_version: "1.2.0" }, value: 0.4 },
    ]);
    expect(await floats("scalar(rpc_count) + scalar(rpc_sum)", [stored], 1)).toBe(4.5);
  });

  it("marks a cumulative histogram whose start time moved as a reset", async () => {
    const point = (i: number, start: number, count: number) => ({
      attributes: {}, startTimeUnixNano: BigInt(start) * MINUTE, timeUnixNano: BigInt(i) * MINUTE, exemplars: [],
      count, sum: count, bucketCounts: [count], explicitBounds: [],
    });
    const stored: StoredSeries = {
      name: "jobs", scope, job: "", instance: "", attributes: {}, unit: "", description: "", type: "histogram", temporality: "cumulative",
      points: [point(1, 0, 5), point(2, 0, 5), point(3, 2, 5)],
    };
    expect(await floats("scalar(resets(jobs[5m]))", [stored], 3)).toBe(1);
  });
});
