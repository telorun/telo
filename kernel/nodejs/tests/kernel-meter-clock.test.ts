import type { MetricBatch } from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Kernel } from "../src/kernel.js";
import { kernelClock } from "../src/kernel-clock.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { KernelMeter } from "../src/metrics/kernel-meter.js";

/** Metric stamps are read from the kernel's clock (`kernel/specs/metrics.md` §5.1). */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/metrics-export/telo.yaml");
const DAY_MS = 86_400_000;
const span = { traceId: "a".repeat(32), spanId: "b".repeat(16) };

interface Stamps {
  starts: bigint[];
  times: bigint[];
  exemplars: bigint[];
}

function stampsOf(batch: MetricBatch): Stamps {
  const stamps: Stamps = { starts: [], times: [], exemplars: [] };
  for (const metric of batch.scopes.flatMap((scope) => scope.metrics)) {
    for (const point of metric.points as Array<{
      startTimeUnixNano: bigint;
      timeUnixNano: bigint;
      exemplars: Array<{ timeUnixNano: bigint }>;
    }>) {
      expect(point.startTimeUnixNano).toBeLessThanOrEqual(point.timeUnixNano);
      stamps.starts.push(point.startTimeUnixNano);
      stamps.times.push(point.timeUnixNano);
      stamps.exemplars.push(...point.exemplars.map((exemplar) => exemplar.timeUnixNano));
    }
  }
  return stamps;
}

const clockMillis = (offsetMs: number) => BigInt(Date.now() + offsetMs);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("KernelMeter stamps", () => {
  it.each([-400 * DAY_MS, 400 * DAY_MS])(
    "stamps every point and exemplar within the kernel clock's range, %i ms from the host's",
    async (offsetMs) => {
      const meter = new KernelMeter(() => kernelClock(offsetMs));
      meter.configure([]);
      const acme = meter.meterFor({ name: "Acme" });
      // Made while off: its stream starts when metrics are turned on.
      acme.createObservableCounter("acme.observed", (result) => result.observe(3));
      const before = clockMillis(offsetMs);
      meter.enabled = true;
      const cumulative = meter.addReader("cumulative");
      const delta = meter.addReader("delta");
      meter.spanProvider = () => span;
      acme.createCounter("acme.count").add(1);
      acme.createHistogram("acme.latency").record(2);
      const batches = [await meter.collect(cumulative), await meter.collect(delta)];
      const after = clockMillis(offsetMs);

      const stamps = batches.map(stampsOf);
      const all = stamps.flatMap(({ starts, times, exemplars }) => [...starts, ...times, ...exemplars]);
      expect(stamps.every(({ times, exemplars }) => times.length === 3 && exemplars.length === 2)).toBe(true);
      // The clock reads whole milliseconds; a later collection in the same one is a nanosecond on.
      for (const stamp of all) {
        expect(stamp / 1_000_000n).toBeGreaterThanOrEqual(before);
        expect(stamp / 1_000_000n).toBeLessThanOrEqual(after);
      }
    },
  );

  it("never decreases its stamps when the host's clock steps back, and gives each collection a later time", async () => {
    let host = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => host);
    const meter = new KernelMeter(() => kernelClock(-1000));
    meter.configure([]);
    meter.enabled = true;
    const reader = meter.addReader("delta");
    const counter = meter.meterFor({ name: "Acme" }).createCounter("acme.count");
    meter.spanProvider = () => span;

    counter.add(1);
    const first = stampsOf(await meter.collect(reader));
    host -= 60_000;
    counter.add(1);
    const stepped = stampsOf(await meter.collect(reader));
    counter.add(1);
    const sameMillisecond = stampsOf(await meter.collect(reader));

    const firstTime = first.times[0]!;
    expect(firstTime).toBe(BigInt(host + 60_000 - 1000) * 1_000_000n);
    expect(stepped.times).toEqual([firstTime + 1n]);
    expect(stepped.starts).toEqual([firstTime]);
    expect(stepped.exemplars).toEqual([firstTime]);
    expect(sameMillisecond.times).toEqual([firstTime + 2n]);
    expect(sameMillisecond.starts).toEqual([firstTime + 1n]);
  });

  it("refuses a load attaching a metric sink while the kernel clock reads before 1970", async () => {
    const env = { TELO_HOST_CLOCK_START: "1969-06-01T00:00:00Z" };
    const refused = new Kernel({ sources: [new LocalFileSource()], env, stdout: { write: () => true } as never });
    await expect(refused.load(APP)).rejects.toMatchObject({
      code: "ERR_CLOCK_START_INVALID",
      message: expect.stringMatching(/TELO_HOST_CLOCK_START[\s\S]*`metrics:`/),
    });

    // No sink attached, metrics stay off and nothing is refused.
    const off = new Kernel({
      sources: [new LocalFileSource()],
      env: { ...env, EXPORT_METRICS: "false" },
      stdout: { write: () => true } as never,
    });
    await off.load(APP);
    await off.teardown();
  });
});
