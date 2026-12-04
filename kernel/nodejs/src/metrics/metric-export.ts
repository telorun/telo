import {
  durationMs,
  metricBatchPointCount,
  type AggregationTemporality,
  type MetricBatch,
  type MetricSinkInstance,
} from "@telorun/sdk";
import type { KernelMeter, MetricReader } from "./kernel-meter.js";

/**
 * One attached `Telo.MetricSink` — `kernel/specs/metrics.md` §5: a reader of
 * the meter collected every `interval` of the sink's own, in its temporality
 * preference, the batch written straight to the sink. A collection still
 * running when the next tick fires is not overlapped; the timer never keeps the
 * process alive. Detaching collects once more, so the last interval reaches the sink.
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
  readonly #timer: ReturnType<typeof setInterval>;
  #running: Promise<void> | undefined;
  #stopped = false;

  constructor(
    private readonly meter: KernelMeter,
    private readonly sink: MetricSinkInstance,
    settings: MetricSinkSettings,
    /** A sink that throws from `write`: the batch's points are counted dropped and reported. */
    private readonly onSinkError: (sinkId: string, error: unknown, points: number) => void,
  ) {
    this.#reader = meter.addReader(settings.temporality);
    this.#timer = setInterval(() => void this.#export(), settings.intervalMs);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  /** Stop the timer, export what the last interval recorded, and leave the meter. */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#timer);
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
