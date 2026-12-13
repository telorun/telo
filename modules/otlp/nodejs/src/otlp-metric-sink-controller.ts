import { gzip } from "node:zlib";
import { promisify } from "node:util";
import {
  integerInput,
  metricBatchPointCount,
  TEARDOWN_LAST,
  type AnyValue,
  type MetricBatch,
  type MetricData,
  type MetricSinkInstance,
  type ControllerContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { slotMs } from "./duration-slot.js";
import { toOtlpMetricsPayload, toOtlpMetricsProtobuf } from "./encode-otlp-metrics.js";
import { DEFAULT_TIMEOUT_MS } from "./otlp-exporter.js";
import { readPartialSuccess } from "./partial-success.js";

/**
 * `OTLP.MetricSink` — export the runtime's metric batches to an OpenTelemetry
 * collector over OTLP/HTTP (`kernel/specs/metrics.md` §5).
 *
 * A batch is split into requests of at most `maxExportBatchSize` data points and
 * queued. One request is in flight at a time, in order. A request the collector
 * could not take for now (`429`, `502`, `503`, `504`, a network failure) is sent
 * again after `Retry-After`, else after an exponential backoff, until it is taken;
 * one it refused (any other status) is dropped. The queue holds at most `buffer`
 * data points and drops its oldest requests past that, counting every point it
 * drops in `telo.sink.dropped`.
 */
export function register(_ctx: ControllerContext): void {}

const gzipped = promisify(gzip);

const DEFAULT_BUFFER = 10_000;
const DEFAULT_MAX_EXPORT_BATCH_SIZE = 512;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

export interface OtlpMetricSinkConfig {
  endpoint: string;
  headers?: Record<string, string>;
  resourceAttributes?: Record<string, unknown>;
  timeout?: unknown;
  protocol?: "http/protobuf" | "http/json";
  compression?: "none" | "gzip";
  buffer?: number | bigint;
  maxExportBatchSize?: number | bigint;
  metadata?: { name?: string };
  kind?: string;
}

export interface RetryTiming {
  initialBackoffMs: number;
  maxBackoffMs: number;
  /** A number in [0, 1) scaling the jitter of a backoff. */
  random: () => number;
}

const DEFAULT_TIMING: RetryTiming = { initialBackoffMs: 1000, maxBackoffMs: 30_000, random: Math.random };

interface Chunk {
  batch: MetricBatch;
  points: number;
  sending: boolean;
}

type Attempt =
  | { kind: "sent" }
  | { kind: "retry"; reason: string; retryAfterMs?: number }
  | { kind: "refused"; reason: string };

export class OtlpMetricSink implements MetricSinkInstance {
  readonly #queue: Chunk[] = [];
  readonly #timeoutMs: number;
  readonly #buffer: number;
  readonly #maxBatch: number;
  readonly #protocol: "http/protobuf" | "http/json";
  readonly #compression: "none" | "gzip";
  #queuedPoints = 0;
  #pump: Promise<void> | undefined;
  #wake: (() => void) | undefined;
  #waiters: (() => void)[] = [];
  #closing = false;

  constructor(
    readonly sinkId: string,
    private readonly config: OtlpMetricSinkConfig,
    private readonly ctx: ResourceContext,
    private readonly timing: RetryTiming = DEFAULT_TIMING,
  ) {
    this.#timeoutMs = slotMs(config.timeout, DEFAULT_TIMEOUT_MS, `Sink "${sinkId}": 'timeout'`);
    this.#buffer = positive(config.buffer, DEFAULT_BUFFER, `Sink "${sinkId}": 'buffer'`);
    this.#maxBatch = positive(config.maxExportBatchSize, DEFAULT_MAX_EXPORT_BATCH_SIZE, `Sink "${sinkId}": 'maxExportBatchSize'`);
    this.#protocol = config.protocol ?? "http/protobuf";
    this.#compression = config.compression ?? "none";
  }

  write(batch: MetricBatch): void {
    if (this.#closing) return;
    for (const piece of splitBatch(batch, this.#maxBatch)) {
      const points = metricBatchPointCount(piece);
      this.#queue.push({ batch: piece, points, sending: false });
      this.#queuedPoints += points;
    }
    this.#dropOverflow();
    this.#pump ??= this.#run().finally(() => {
      this.#pump = undefined;
    });
  }

  #dropOverflow(): void {
    while (this.#queuedPoints > this.#buffer) {
      const oldest = this.#queue.find((chunk) => !chunk.sending);
      if (!oldest) return;
      this.#remove(oldest);
      this.ctx.logging.recordDrop(this.sinkId, "buffer_full", oldest.points);
    }
  }

  #remove(chunk: Chunk): void {
    this.#queue.splice(this.#queue.indexOf(chunk), 1);
    this.#queuedPoints -= chunk.points;
  }

  async #run(): Promise<void> {
    let failures = 0;
    for (let chunk = this.#queue[0]; chunk; chunk = this.#queue[0]) {
      chunk.sending = true;
      const attempt = await this.#send(chunk.batch);
      chunk.sending = false;
      if (attempt.kind === "sent") {
        this.#remove(chunk);
        failures = 0;
        continue;
      }
      if (attempt.kind === "refused" || this.#closing) {
        this.#remove(chunk);
        this.#lost(chunk.points, attempt.reason);
        failures = 0;
        continue;
      }
      this.#settle();
      await this.#sleep(attempt.retryAfterMs ?? this.#backoff(failures++));
    }
    this.#settle();
  }

  #backoff(failures: number): number {
    const { initialBackoffMs, maxBackoffMs, random } = this.timing;
    const base = Math.min(maxBackoffMs, initialBackoffMs * 2 ** failures);
    return base * (0.8 + 0.4 * random());
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      // Background: nothing awaits a retry of an export.
      const disarm = this.ctx.clock.schedule(ms, done, { background: true });
      this.#wake = done;
      function done() {
        disarm();
        resolve();
      }
    });
  }

  /** Wake whatever waits for the queue to settle: it is empty, or its head just failed. */
  #settle(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const resolve of waiters) resolve();
  }

  #lost(points: number, reason: string): void {
    this.ctx.logging.recordDrop(this.sinkId, "sink_error", points);
    this.ctx.log.warn(`Metric export to ${this.config.endpoint} dropped ${points} points: ${reason}`, {
      "telo.sink.id": this.sinkId,
      "telo.sink.dropped": points,
    });
  }

  async #send(batch: MetricBatch): Promise<Attempt> {
    const resourceAttributes = this.config.resourceAttributes as Record<string, AnyValue> | undefined;
    const json = this.#protocol === "http/json";
    const raw = json
      ? Buffer.from(JSON.stringify(toOtlpMetricsPayload(batch, resourceAttributes)))
      : Buffer.from(toOtlpMetricsProtobuf(batch, resourceAttributes));
    const gzipBody = this.#compression === "gzip";
    const body = gzipBody ? await gzipped(raw) : raw;
    const controller = new AbortController();
    // Background: the request's own socket keeps the process up while it runs.
    const disarm = this.ctx.clock.schedule(this.#timeoutMs, () => controller.abort(), { background: true });
    try {
      const response = await fetch(this.config.endpoint, {
        method: "POST",
        headers: {
          "content-type": json ? "application/json" : "application/x-protobuf",
          ...(gzipBody ? { "content-encoding": "gzip" } : {}),
          ...(this.config.headers ?? {}),
        },
        body,
        signal: controller.signal,
      });
      const text = await response.arrayBuffer().then((bytes) => Buffer.from(bytes));
      if (response.ok) {
        this.#reportPartialSuccess(response.headers.get("content-type") ?? "", text);
        return { kind: "sent" };
      }
      const reason = `HTTP ${response.status} ${response.statusText} ${text.toString("utf8").slice(0, 200)}`.trim();
      if (!RETRYABLE_STATUS.has(response.status)) return { kind: "refused", reason };
      return { kind: "retry", reason, retryAfterMs: retryAfterMs(response.headers.get("retry-after")) };
    } catch (err) {
      return { kind: "retry", reason: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
    } finally {
      disarm();
    }
  }

  /** The collector took the request but kept only part of it, which it will not take again. */
  #reportPartialSuccess(contentType: string, body: Buffer): void {
    if (body.length === 0) return;
    const partial = readPartialSuccess(contentType, body);
    if (partial === undefined) {
      this.ctx.log.warn(`Metric export to ${this.config.endpoint} was answered with a body that is not an OTLP response`, {
        "telo.sink.id": this.sinkId,
      });
      return;
    }
    if (partial.rejectedDataPoints > 0) {
      this.ctx.logging.recordDrop(this.sinkId, "sink_error", partial.rejectedDataPoints);
      this.ctx.log.warn(
        `Collector ${this.config.endpoint} rejected ${partial.rejectedDataPoints} data points${partial.errorMessage ? `: ${partial.errorMessage}` : ""}`,
        { "telo.sink.id": this.sinkId, "telo.sink.dropped": partial.rejectedDataPoints },
      );
    }
  }

  /** Delivers what is queued: resolves once the queue is empty, or its head failed and waits to be retried. */
  async flush(): Promise<void> {
    if (!this.#pump) return;
    const settled = new Promise<void>((resolve) => this.#waiters.push(resolve));
    this.#wake?.();
    await settled;
  }

  flushSync(): void {
    // A network round-trip cannot complete synchronously.
  }

  /** Gives each queued request one last attempt; one the collector still cannot take is dropped and counted. */
  async close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    this.#wake?.();
    while (this.#pump) await this.#pump;
  }
}

/** `Retry-After`: whole seconds or an HTTP date, as milliseconds from now. */
function retryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  const text = header.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function positive(value: number | bigint | undefined, fallback: number, describe: string): number {
  if (value === undefined) return fallback;
  const n = integerInput(value);
  if (n === undefined || n < 1) throw new Error(`${describe} must be a positive integer, got ${String(value)}`);
  return n;
}

/** The batch cut into batches of at most `max` data points, each metric's header repeated where it is cut. */
function splitBatch(batch: MetricBatch, max: number): MetricBatch[] {
  const out: MetricBatch[] = [];
  let current: MetricBatch | undefined;
  let held = 0;
  for (const { scope, metrics } of batch.scopes) {
    for (const metric of metrics) {
      for (let from = 0; from < metric.points.length; ) {
        if (current === undefined || held >= max) {
          current = { resource: batch.resource, scopes: [] };
          out.push(current);
          held = 0;
        }
        const take = Math.min(max - held, metric.points.length - from);
        let scoped = current.scopes.find((s) => s.scope === scope);
        if (!scoped) current.scopes.push((scoped = { scope, metrics: [] }));
        scoped.metrics.push({ ...metric, points: metric.points.slice(from, from + take) } as MetricData);
        from += take;
        held += take;
      }
    }
  }
  return out;
}

export async function create(resource: OtlpMetricSinkConfig, ctx: ResourceContext): Promise<ResourceInstance> {
  const sinkId = resource.metadata?.name ?? resource.kind ?? "OTLP.MetricSink";
  const sink = new OtlpMetricSink(sinkId, resource, ctx);
  // The instance IS the sink: the kernel attaches it when `metrics.sinks` lists it.
  return Object.assign(sink, { teardownPriority: TEARDOWN_LAST }) as unknown as ResourceInstance;
}
