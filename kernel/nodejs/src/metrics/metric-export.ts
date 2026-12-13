import {
  durationMs,
  metricBatchPointCount,
  type AggregationTemporality,
  type Clock,
  type MetricBatch,
  type MetricSinkInstance,
} from "@telorun/sdk";
import { scheduleEvery } from "../kernel-clock.js";
import type { KernelMeter, MetricReader } from "./kernel-meter.js";

/**
 * One attached `Telo.MetricSink` — `kernel/specs/metrics.md` §5: a reader of
 * the meter collected every `interval` of the sink's own on the kernel's clock, in its temporality
 * preference, the batch written straight to the sink. A collection still
 * running when the next tick fires is not overlapped; the timer is background, so
 * it never keeps the host's run pending. Detaching collects once more, so the last interval reaches the sink.
 */

export const DEFAULT_EXPORT_INTERVAL_MS = 60_000;

export interface MetricSinkSettings {
  intervalMs: number;
  temporality: AggregationTemporality;
}

/** A metric sink's `interval` and `temporalityPreference` as its configuration holds them. */
export function metricSinkSettings(configuration: Record<string, unknown> | undefined): MetricSinkSettings {
  const intervalMs = durationMs(configuration?.interval);
  return {
    intervalMs: intervalMs !== undefined && intervalMs > 0 ? intervalMs : DEFAULT_EXPORT_INTERVAL_MS,
    temporality: configuration?.temporalityPreference === "delta" ? "delta" : "cumulative",
  };
}

export class MetricExport {
  readonly #reader: MetricReader;
  readonly #disarm: () => void;
  #running: Promise<void> | undefined;
  #stopped = false;

  constructor(
    private readonly meter: KernelMeter,
    private readonly sink: MetricSinkInstance,
    settings: MetricSinkSettings,
    clock: Clock,
    /** A sink that throws from `write`: the batch's points are counted dropped and reported. */
    private readonly onSinkError: (sinkId: string, error: unknown, points: number) => void,
  ) {
    this.#reader = meter.addReader(settings.temporality);
    this.#disarm = scheduleEvery(clock, settings.intervalMs, () => void this.#export(), { background: true });
  }

  /** Stop the timer, export what the last interval recorded, and leave the meter. */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#disarm();
    await this.#running;
    await this.#collectAndWrite();
    this.meter.removeReader(this.#reader);
  }

  #export(): Promise<void> {
    if (this.#running || this.#stopped) return Promise.resolve();
    this.#running = this.#collectAndWrite().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #collectAndWrite(): Promise<void> {
    const batch: MetricBatch = await this.meter.collect(this.#reader);
    if (batch.scopes.length === 0) return;
    try {
      this.sink.write(batch);
    } catch (error) {
      this.onSinkError(this.sink.sinkId, error, metricBatchPointCount(batch));
    }
  }
}
