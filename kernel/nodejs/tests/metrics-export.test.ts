import { ManualClock, type MetricBatch, type MetricSinkInstance } from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it, vi } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { KernelMeter } from "../src/metrics/kernel-meter.js";
import { MetricExport } from "../src/metrics/metric-export.js";

/**
 * Metric export (`kernel/specs/metrics.md`): a root Application's `metrics.sinks`
 * with an attached `Telo.LogMetricSink` turns metrics on, and every exported
 * point reaches the logging pipeline as one record.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/metrics-export/telo.yaml");

type Record_ = Record<string, any>;

/** One macrotask turn, so an export a timer started has written its batch. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function bootApp(env: Record<string, string> = {}) {
  const chunks: string[] = [];
  const stdout = { write: (chunk: string) => void chunks.push(String(chunk)) } as never;
  const clock = new ManualClock(Date.parse("2026-03-01T09:00:00Z"));
  const kernel = new Kernel({ sources: [new LocalFileSource()], env, stdout, clock });
  await kernel.load(APP);
  await kernel.boot();
  const points = (): Record_[] =>
    chunks
      .join("")
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record_)
      .filter((record) => record.event_name === "telo.metric");
  return { kernel, points, clock };
}

describe("metric export", () => {
  it("logs telo.dispatch.duration per resource and outcome at the sink's interval", async () => {
    const { kernel, points, clock } = await bootApp();
    await kernel.invoke("Telo.Value.greet", {});
    await kernel.invoke("Telo.Value.greet", {});
    await expect(kernel.invoke("Telo.Sequence.refuse", {})).rejects.toMatchObject({ code: "ERR_REFUSED" });
    clock.advance(1000);
    // The collection reads the process's own files, so its batch lands a few turns later.
    await vi.waitFor(() => expect(points().some((p) => p.msg === "telo.dispatch.duration")).toBe(true));

    const durations = points().filter((p) => p.msg === "telo.dispatch.duration");
    const byResource = new Map(durations.map((p) => [`${p.attributes["telo.resource.name"]}/${p.attributes["telo.dispatch.outcome"]}`, p]));
    expect(byResource.get("greet/ok")?.attributes).toMatchObject({
      "telo.resource.kind": "Telo.Value",
      "telo.metric.count": 2,
      "telo.metric.unit": "s",
      "telo.metric.scope": "telo",
    });
    expect(byResource.get("refuse/rejected")?.attributes).toMatchObject({ "error.type": "ERR_REFUSED" });
    expect(points().some((p) => p.msg === "process.uptime")).toBe(true);
    await kernel.teardown();
  });

  it("records nothing when no metric sink is attached", async () => {
    const { kernel, points } = await bootApp({ EXPORT_METRICS: "false" });
    await kernel.invoke("Telo.Value.greet", {});
    await kernel.teardown();
    expect(points()).toEqual([]);
  });

  it("collects each sink at its own interval", async () => {
    const clock = new ManualClock(0);
    const meter = new KernelMeter();
    meter.configure([]);
    meter.enabled = true;
    const counter = meter.meterFor({ name: "Acme" }).createCounter("acme.count");
    const sink = (batches: MetricBatch[]): MetricSinkInstance => ({
      sinkId: "s",
      write: (batch) => void batches.push(batch),
      flush: async () => {},
      flushSync: () => {},
      close: async () => {},
    });
    const fast: MetricBatch[] = [];
    const slow: MetricBatch[] = [];
    const fail = () => {
      throw new Error("unexpected sink failure");
    };
    const exports = [
      new MetricExport(meter, sink(fast), { intervalMs: 1000, temporality: "cumulative" }, clock, fail),
      new MetricExport(meter, sink(slow), { intervalMs: 3000, temporality: "cumulative" }, clock, fail),
    ];
    counter.add(1);
    for (let second = 0; second < 6; second++) {
      clock.advance(1000);
      await settle();
    }
    expect([fast.length, slow.length]).toEqual([6, 2]);
    for (const exported of exports) await exported.stop();
    // Stopping exports the last interval once more.
    expect([fast.length, slow.length]).toEqual([7, 3]);
  });

  it("refuses at load a view the kernel cannot apply", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, stdout: { write: () => {} } as never });
    await expect(kernel.load(path.resolve(here, "__fixtures__/metrics-export/invalid-view.yaml"))).rejects.toMatchObject({
      code: "ERR_METRIC_VIEW_INVALID",
      message: expect.stringContaining("bucket boundaries must be strictly increasing, but 1 follows 1"),
    });
  });
});
