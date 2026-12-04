import type { MetricBatch, MetricData } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { exponentialIndex } from "../src/metrics/metric-aggregation.js";
import { KernelMeter, OVERFLOW_ATTRIBUTE } from "../src/metrics/kernel-meter.js";

/** The kernel's meter (`kernel/specs/metrics.md`): aggregation, temporality, views, overflow, exemplars. */

const scope = { name: "Acme", version: "1.0.0" };

function meterOn(views: Record<string, unknown>[] = []) {
  const meter = new KernelMeter();
  meter.configure(views);
  meter.enabled = true;
  return meter;
}

function metricOf(batch: MetricBatch, name: string): MetricData | undefined {
  return batch.scopes.flatMap((s) => s.metrics).find((metric) => metric.name === name);
}

describe("KernelMeter", () => {
  it("aggregates counters as sums, gauges as the last value and histograms into buckets with min and max", async () => {
    const meter = meterOn();
    const reader = meter.addReader("cumulative");
    const acme = meter.meterFor(scope);
    const requests = acme.createCounter("acme.requests", { unit: "{request}" });
    requests.add(2, { route: "/a" });
    requests.add(3, { route: "/a" });
    requests.add(1, { route: "/b" });
    acme.createGauge("acme.temperature").record(20);
    acme.createGauge("acme.temperature").record(21);
    const latency = acme.createHistogram("acme.latency", { advice: { explicitBucketBoundaries: [1, 10] } });
    for (const value of [0.5, 1, 5, 50]) latency.record(value);

    const batch = await meter.collect(reader);
    expect(batch.scopes.find((s) => s.scope.name === "Acme")?.scope).toEqual(scope);
    const sum = metricOf(batch, "acme.requests");
    expect(sum).toMatchObject({ type: "sum", isMonotonic: true, temporality: "cumulative", unit: "{request}" });
    expect(sum!.points.map((p) => [p.attributes.route, (p as { value: number }).value])).toEqual([
      ["/a", 5],
      ["/b", 1],
    ]);
    expect(metricOf(batch, "acme.temperature")).toMatchObject({ type: "gauge", points: [{ value: 21 }] });
    expect(metricOf(batch, "acme.latency")).toMatchObject({
      type: "histogram",
      points: [{ count: 4, sum: 56.5, min: 0.5, max: 50, bucketCounts: [2, 1, 1], explicitBounds: [1, 10] }],
    });
  });

  it("aggregates into base-2 exponential buckets, downscaling to stay within maxSize", async () => {
    expect([1, 2, 3, 4].map((v) => exponentialIndex(v, 0))).toEqual([-1, 0, 1, 1]);
    expect(exponentialIndex(1.5, 1)).toBe(1);
    const meter = meterOn([
      { instrument: "acme.size", aggregation: { base2ExponentialBucketHistogram: { maxSize: 4, maxScale: 20 } } },
    ]);
    const reader = meter.addReader("cumulative");
    const size = meter.meterFor(scope).createHistogram("acme.size");
    for (const value of [1, 2, 4, 8, 16, 0, -3]) size.record(value);
    const point = (metricOf(await meter.collect(reader), "acme.size") as { points: any[] }).points[0];
    expect(point).toMatchObject({ count: 7, zeroCount: 1, min: -3, max: 16 });
    expect(point.positive.bucketCounts.length).toBeLessThanOrEqual(4);
    expect(point.positive.bucketCounts.reduce((a: number, b: number) => a + b, 0)).toBe(5);
    expect(point.negative.bucketCounts.reduce((a: number, b: number) => a + b, 0)).toBe(1);
    // Every recorded value lies inside the bucket that holds it at the final scale.
    const base = 2 ** (2 ** -point.scale);
    for (const value of [1, 2, 4, 8, 16]) {
      const index = exponentialIndex(value, point.scale) - point.positive.offset;
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(point.positive.bucketCounts.length);
      expect(value).toBeLessThanOrEqual(base ** (exponentialIndex(value, point.scale) + 1) * (1 + 1e-12));
    }
  });

  it("exports counters, observable counters and histograms as deltas to a delta reader, up-down counters and gauges as they are", async () => {
    const meter = meterOn();
    const delta = meter.addReader("delta");
    const cumulative = meter.addReader("cumulative");
    const acme = meter.meterFor(scope);
    const counter = acme.createCounter("acme.count");
    const upDown = acme.createUpDownCounter("acme.inflight");
    const histogram = acme.createHistogram("acme.latency");
    let total = 10;
    acme.createObservableCounter("acme.observed", (result) => result.observe(total));

    counter.add(5);
    upDown.add(3);
    histogram.record(1);
    const first = await meter.collect(delta);
    counter.add(2);
    upDown.add(-1);
    total = 14;
    const second = await meter.collect(delta);

    const value = (batch: MetricBatch, name: string) => (metricOf(batch, name) as any)?.points[0]?.value;
    expect(metricOf(first, "acme.count")).toMatchObject({ temporality: "delta" });
    expect([value(first, "acme.count"), value(second, "acme.count")]).toEqual([5, 2]);
    expect(metricOf(second, "acme.inflight")).toMatchObject({ temporality: "cumulative", points: [{ value: 2 }] });
    expect([value(first, "acme.observed"), value(second, "acme.observed")]).toEqual([10, 4]);
    // A histogram with nothing recorded in the interval has no delta point.
    expect(metricOf(second, "acme.latency")).toBeUndefined();
    // The cumulative reader is untouched by the delta reader's collections.
    expect(value(await meter.collect(cumulative), "acme.count")).toBe(7);
  });

  it("applies a view's rename, attribute filter, aggregation, drop and cardinality limit", async () => {
    const meter = meterOn([
      { instrument: "acme.requests", name: "requests.total", description: "All requests.", attributes: ["route"] },
      { instrument: "acme.latency", aggregation: { sum: {} } },
      { instrument: "acme.noise*", aggregation: { drop: {} } },
      { instrument: "acme.users", cardinalityLimit: 2 },
    ]);
    const reader = meter.addReader("cumulative");
    const acme = meter.meterFor(scope);
    acme.createCounter("acme.requests").add(1, { route: "/a", user: "u1" });
    acme.createCounter("acme.requests").add(1, { route: "/a", user: "u2" });
    acme.createHistogram("acme.latency").record(2);
    acme.createHistogram("acme.latency").record(3);
    acme.createCounter("acme.noise.level").add(1);
    for (const user of ["a", "b", "c", "d"]) acme.createCounter("acme.users").add(1, { user });

    const batch = await meter.collect(reader);
    expect(metricOf(batch, "acme.requests")).toBeUndefined();
    expect(metricOf(batch, "requests.total")).toMatchObject({
      description: "All requests.",
      points: [{ attributes: { route: "/a" }, value: 2 }],
    });
    expect(metricOf(batch, "acme.latency")).toMatchObject({ type: "sum", points: [{ value: 5 }] });
    expect(metricOf(batch, "acme.noise.level")).toBeUndefined();
    expect((metricOf(batch, "acme.users") as any).points.map((p: any) => [p.attributes, p.value])).toEqual([
      [{ user: "a" }, 1],
      [{ user: "b" }, 1],
      [{ [OVERFLOW_ATTRIBUTE]: true }, 2],
    ]);
  });

  it("holds at most 2000 series per stream, folding the rest into one overflow series", async () => {
    const meter = meterOn();
    const reader = meter.addReader("cumulative");
    const counter = meter.meterFor(scope).createCounter("acme.hits");
    for (let i = 0; i < 3000; i++) counter.add(1, { id: i });
    const points = (metricOf(await meter.collect(reader), "acme.hits") as any).points;
    expect(points).toHaveLength(2001);
    expect(points.filter((p: any) => p.attributes[OVERFLOW_ATTRIBUTE] === true)).toEqual([
      expect.objectContaining({ value: 1000 }),
    ]);
  });

  it("attaches the measuring span as an exemplar, with the attributes a view filtered out", async () => {
    const meter = meterOn([{ instrument: "acme.requests", attributes: ["route"] }]);
    const reader = meter.addReader("cumulative");
    const span = { traceId: "a".repeat(32), spanId: "b".repeat(16) };
    meter.spanProvider = () => span;
    meter.meterFor(scope).createCounter("acme.requests").add(1, { route: "/a", user: "u1" });
    meter.spanProvider = () => undefined;
    meter.meterFor(scope).createCounter("acme.requests").add(1, { route: "/b" });
    const points = (metricOf(await meter.collect(reader), "acme.requests") as any).points;
    expect(points[0].exemplars).toEqual([
      expect.objectContaining({ value: 1, ...span, filteredAttributes: { user: "u1" } }),
    ]);
    expect(points[1].exemplars).toEqual([]);
  });

  it("records nothing while off, yet refuses a conflicting or reserved instrument", async () => {
    const meter = new KernelMeter();
    meter.configure([]);
    const acme = meter.meterFor(scope);
    acme.createCounter("acme.count").add(1);
    meter.dispatchStarted("Acme.Thing", "t");
    meter.enabled = true;
    expect((await meter.collect(meter.addReader("cumulative"))).scopes).toEqual([]);
    expect(() => meter.meterFor({ name: "Other" }).createHistogram("acme.count")).toThrow(
      expect.objectContaining({ code: "ERR_METRIC_INSTRUMENT_CONFLICT" }),
    );
    expect(() => acme.createCounter("acme.count", { unit: "s" })).toThrow(
      expect.objectContaining({ code: "ERR_METRIC_INSTRUMENT_CONFLICT" }),
    );
    expect(() => acme.createCounter("telo.mine")).toThrow(
      expect.objectContaining({ code: "ERR_METRIC_INSTRUMENT_CONFLICT" }),
    );
  });
});
