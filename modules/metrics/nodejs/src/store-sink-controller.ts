import {
  metricBatchPointCount,
  TEARDOWN_LAST,
  type MetricBatch,
  type MetricSinkInstance,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { isMetricsStore, type MetricsStore } from "./store-contract.js";

/** Batches held while the store is busy; the oldest is dropped (and counted) past it. */
const MAX_PENDING_BATCHES = 16;

interface StoreSinkResource {
  kind?: string;
  metadata?: { name?: string };
  store: unknown;
}

/** Metrics.StoreSink — each export batch is handed to the store, one at a time and in order. */
class StoreSink implements MetricSinkInstance {
  readonly #pending: MetricBatch[] = [];
  #draining: Promise<void> | undefined;
  #closed = false;

  constructor(
    readonly sinkId: string,
    private readonly resource: StoreSinkResource,
    private readonly ctx: ResourceContext,
  ) {}

  write(batch: MetricBatch): void {
    if (this.#closed) return;
    if (this.#pending.length >= MAX_PENDING_BATCHES) {
      const lost = this.#pending.shift()!;
      this.ctx.logging.recordDrop(this.sinkId, "buffer_full", metricBatchPointCount(lost));
    }
    this.#pending.push(batch);
    this.#draining ??= this.#drain().finally(() => {
      this.#draining = undefined;
    });
  }

  async #drain(): Promise<void> {
    for (let batch = this.#pending.shift(); batch; batch = this.#pending.shift()) await this.#deliver(batch);
  }

  async #deliver(batch: MetricBatch): Promise<void> {
    const points = metricBatchPointCount(batch);
    try {
      const outcome = await this.#store().ingest(batch);
      const rejected = outcome.rejected.reduce((total, series) => total + series.points, 0);
      if (rejected > 0) {
        this.ctx.logging.recordDrop(this.sinkId, "sink_error", rejected);
        this.ctx.log.warn(`Metric store refused ${rejected} points over its series limit`, {
          "telo.sink.id": this.sinkId,
          "telo.sink.dropped": rejected,
        });
      }
    } catch (error) {
      this.ctx.logging.recordDrop(this.sinkId, "sink_error", points);
      this.ctx.log.warn(`Metric store write failed: ${error instanceof Error ? error.message : String(error)}`, {
        "telo.sink.id": this.sinkId,
        "telo.sink.dropped": points,
      });
    }
  }

  #store(): MetricsStore {
    return this.ctx.resolveRef(
      this.resource.store,
      isMetricsStore,
      () => `Metrics.StoreSink "${this.sinkId}": 'store'`,
      "Metrics.Store",
    );
  }

  async flush(): Promise<void> {
    while (this.#draining) await this.#draining;
  }

  flushSync(): void {
    // A store write is asynchronous and cannot complete synchronously.
  }

  async close(): Promise<void> {
    await this.flush();
    this.#closed = true;
  }
}

export async function create(resource: StoreSinkResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const sinkId = resource.metadata?.name ?? resource.kind ?? "Metrics.StoreSink";
  // The instance IS the sink: the kernel attaches it when `metrics.sinks` lists it.
  return Object.assign(new StoreSink(sinkId, resource, ctx), { teardownPriority: TEARDOWN_LAST }) as unknown as ResourceInstance;
}
