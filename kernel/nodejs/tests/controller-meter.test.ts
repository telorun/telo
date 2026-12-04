import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * `ctx.meter` on each carrier the Node kernel hosts controllers on
 * (`kernel/specs/controller-protocol.md` §9.5, `kernel/specs/metrics.md` §9): a
 * JavaScript controller in the kernel's process and a Rust one over napi each
 * create a counter, a histogram and an observable gauge, record to them, and the
 * points reach the attached `Telo.LogMetricSink` under the scope of the module
 * declaring the resource — and what each records through `ctx.controllerMeter`
 * under the scope of the module declaring its kind; a conflicting instrument
 * reaches the controller as the kernel's refusal, under its code.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/controller-meter/app/telo.yaml");

type Point = { msg: string; attributes: Record<string, unknown> };

describe("ctx.meter across the carriers", () => {
  it(
    "exports what a JavaScript and a Rust controller record, and refuses a conflict to each",
    async () => {
      const chunks: string[] = [];
      const stdout = { write: (chunk: string) => void chunks.push(String(chunk)) } as never;
      const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, stdout });
      await kernel.load(APP);
      await kernel.boot();
      try {
        for (const [kind, name] of [
          ["ControllerMeterKinds.JsMeterProbe", "jsProbe"],
          ["ControllerMeterKinds.RustMeterProbe", "rustProbe"],
        ]) {
          await kernel.invoke(`${kind}.${name}`, {});
          await kernel.invoke(`${kind}.${name}`, {});
          await expect(kernel.invoke(`${kind}.${name}`, { conflict: true })).resolves.toEqual({
            conflict: "ERR_METRIC_INSTRUMENT_CONFLICT",
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 1300));
      } finally {
        await kernel.teardown();
      }

      const points = chunks
        .join("")
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, any>)
        .filter((record) => record.event_name === "telo.metric") as Point[];
      // The last export of each instrument: cumulative, so it holds every call.
      const last = (name: string) => points.filter((point) => point.msg === name).at(-1)?.attributes;

      for (const prefix of ["acme.js", "acme.rust"]) {
        expect(last(`${prefix}.calls`), prefix).toMatchObject({
          "telo.metric.value": 2,
          "telo.metric.unit": "{call}",
          "telo.metric.scope": "ControllerMeterApp",
          channel: "web",
        });
        expect(last(`${prefix}.own`), prefix).toMatchObject({
          "telo.metric.value": 2,
          "telo.metric.scope": "ControllerMeterKinds",
        });
        expect(last(`${prefix}.size`), prefix).toMatchObject({
          "telo.metric.count": 2,
          "telo.metric.sum": 84,
          "telo.metric.bounds": [10, 100],
          "telo.metric.bucket_counts": [0, 2, 0],
        });
        expect(last(`${prefix}.depth`), prefix).toMatchObject({ "telo.metric.value": 7, queue: "orders" });
      }
    },
    // The Rust controller is built from source on its first load.
    600_000,
  );
});
