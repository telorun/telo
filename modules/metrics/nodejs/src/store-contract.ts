import type {
  AnyValue, ExponentialHistogramDataPoint, HistogramDataPoint, InvokeContext, MetricData, MetricExemplar, NumberDataPoint,
} from "@telorun/sdk";
import type { Matcher } from "./promql/expression.js";

/**
 * The store write contract — what a `Metrics.Store` backend implements so
 * `Metrics.StoreSink`, `Metrics.Write` and a receiver can hand it points in the
 * OpenTelemetry data model.
 *
 * Engine-neutral: nothing here names a database. A store is recognised by its
 * methods (`isMetricsStore`), never by having imported this module. The read
 * half, {@link MetricsSource}, is what the query engine reads points through.
 */

/** One instrumentation scope: the module that declared the instrument, and its version. */
export interface IngestScope {
  scope: { name: string; version?: string };
  metrics: IngestMetric[];
}

/** One quantile of a summary point; `quantile` is within [0, 1]. */
export interface SummaryQuantile {
  quantile: number;
  value: number;
}

export interface SummaryDataPoint {
  attributes: Record<string, AnyValue>;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  exemplars: MetricExemplar[];
  count: number;
  sum: number;
  quantiles: SummaryQuantile[];
}

/** A summary — what an OTLP sender may still send, and no instrument here records. */
export interface SummaryMetric {
  name: string;
  description: string;
  unit: string;
  type: "summary";
  points: SummaryDataPoint[];
}

/**
 * One metric with its points, as OTLP carries it: a sum (cumulative or delta, monotonic or
 * not), a gauge, an explicit-bucket or exponential histogram, or a summary, each point with
 * its exemplars. The runtime's own batch (`MetricBatch`) is an `IngestRequest`.
 */
export type IngestMetric = MetricData | SummaryMetric;

/** One export: the sender's resource attributes and the scopes it measured under. */
export interface IngestRequest {
  resource: { attributes: Record<string, AnyValue> };
  scopes: IngestScope[];
}

/** A series a store refused for a limit of its own. */
export interface IngestRejection {
  name: string;
  scope: { name: string; version?: string };
  attributes: Record<string, AnyValue>;
  /** The target the series was measured on; `""` when absent. */
  job: string;
  instance: string;
  /** The points of this request that were dropped with it. */
  points: number;
  reason: "series_limit";
}

/** What a store reports for one request. Every point is counted exactly once. */
export interface IngestOutcome {
  /** Points stored by this call. */
  accepted: number;
  /** Points already held for their series and instant — a retried request stores nothing twice. */
  duplicates: number;
  rejected: IngestRejection[];
}

/** The store's own limits, read from its declaration. Durations are milliseconds. */
export interface StoreSettings {
  /** How long raw points are kept. */
  retentionMs: number;
  /** Coarser tiers: points older than `afterMs` roll up to one per `resolutionMs`, kept for `retentionMs`. */
  downsampling: readonly { resolutionMs: number; afterMs: number; retentionMs: number }[];
  /** Active series one metric may hold — those with a point in the last hour on the store's clock; 0 is no limit. */
  maxSeriesPerMetric: number;
}

/** What one query may touch, from the source's declaration. */
export interface SourceLimits {
  maxSeries: number;
  maxSamples: number;
}

/** What kind of points a series holds, as OTLP sent them. */
export interface SeriesDescriptor {
  name: string;
  scope: { name: string; version?: string };
  /** `service.namespace/service.name` (or `service.name`) of the sender's resource; `""` when it named none. */
  job: string;
  /** `service.instance.id` of the sender's resource; `""` when it named none. */
  instance: string;
  attributes: Record<string, AnyValue>;
  unit: string;
  description: string;
  type: IngestMetric["type"];
  /** Sums and histograms only. */
  temporality?: "cumulative" | "delta";
  /** Sums only. */
  isMonotonic?: boolean;
}

export type StoredPoint = NumberDataPoint | HistogramDataPoint | ExponentialHistogramDataPoint | SummaryDataPoint;

export interface StoredSeries extends SeriesDescriptor {
  /** Ascending by `timeUnixNano`. */
  points: StoredPoint[];
}

/**
 * Which series a read touches. `matchers` run over a series' label view — every attribute as
 * text, plus `job`, `instance`, `otel_scope_name` / `otel_scope_version` (`seriesLabelView`) — and never name
 * `__name__`; `names` limits the metrics read, absent for every metric. A source may return
 * more series than the matchers admit (the engine re-applies them) but never fewer.
 */
export interface SeriesSelection {
  names?: string[];
  matchers: Matcher[];
  /** Exclusive. */
  startUnixNano: bigint;
  /** Inclusive. */
  endUnixNano: bigint;
}

export interface ReadPointsRequest extends SeriesSelection {
  maxSeries: number;
  maxPoints: number;
}

/**
 * A read; `exceeded` names the bound the source stopped at, and the series are then incomplete.
 * `duration` is answered by {@link MetricsBoundedReadSource.readPointsWithin} alone.
 */
export interface ReadPointsResult {
  series: StoredSeries[];
  exceeded?: "series" | "points" | "duration";
}

export interface ListSeriesRequest extends SeriesSelection {
  maxSeries: number;
}

export interface ListSeriesResult {
  series: SeriesDescriptor[];
  /** `duration` is answered by {@link MetricsBoundedReadSource.listSeriesWithin} alone. */
  exceeded?: "series" | "duration";
}

/**
 * The read half of a metrics backend: its query limits and the points it holds. A store that
 * reads is a source, and a source that also ingests is a store.
 */
export interface MetricsSource {
  limits(): SourceLimits;
  /** Every series with a point in the window, with its points there, as they were ingested. */
  readPoints(request: ReadPointsRequest, ctx?: InvokeContext): Promise<ReadPointsResult>;
  /** Every series with a point in the window, without its points. */
  listSeries(request: ListSeriesRequest, ctx?: InvokeContext): Promise<ListSeriesResult>;
}

/**
 * A source that can end a read and a listing: at a time limit, or when its caller leaves.
 * Optional, both members or neither; a consumer that needs them tests with
 * {@link boundsSourceReads} when it is created.
 */
export interface MetricsBoundedReadSource extends MetricsSource {
  /**
   * `readPoints` for at most `timeoutMs` milliseconds, answering `exceeded: "duration"` once
   * they pass. The read must have stopped where it runs, not only be waited for no longer.
   */
  readPointsWithin(request: ReadPointsRequest, timeoutMs: number, ctx?: InvokeContext): Promise<ReadPointsResult>;
  /** `listSeries` under the same bound as {@link readPointsWithin}. */
  listSeriesWithin(request: ListSeriesRequest, timeoutMs: number, ctx?: InvokeContext): Promise<ListSeriesResult>;
}

/** A store: a source that also accepts points. */
export interface MetricsStore extends MetricsSource {
  settings(): StoreSettings;
  /**
   * Stores every point of `request` that is not already held. MUST be idempotent per series
   * and instant: a series is identified by the digest `seriesToStore(request)` gives it (name, scope,
   * `job`, `instance` and attributes), a point by that digest and `timeUnixNano`, so a request
   * sent twice stores nothing the second time. A store MUST store exactly the series
   * `seriesToStore(request)` returns. A series that would exceed `maxSeriesPerMetric` active
   * series is reported in `rejected`, never stored.
   * A store failure rejects with an error; a coded `InvokeError` passes through unchanged.
   */
  ingest(request: IngestRequest, ctx?: InvokeContext): Promise<IngestOutcome>;
}

export function isMetricsSource(value: unknown): value is MetricsSource {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as MetricsSource).limits === "function" &&
    typeof (value as MetricsSource).readPoints === "function" &&
    typeof (value as MetricsSource).listSeries === "function"
  );
}

/** True for a source that can end a read and a listing at a limit. */
export function boundsSourceReads(value: unknown): value is MetricsBoundedReadSource {
  if (!isMetricsSource(value)) return false;
  const bounded = value as Partial<MetricsBoundedReadSource>;
  return typeof bounded.readPointsWithin === "function" && typeof bounded.listSeriesWithin === "function";
}

export function isMetricsStore(value: unknown): value is MetricsStore {
  return (
    isMetricsSource(value) &&
    typeof (value as MetricsStore).settings === "function" &&
    typeof (value as MetricsStore).ingest === "function"
  );
}

/** The terminal-or-retryable code `Metrics.Write` raises when a store's storage fails. */
export const ERR_METRICS_STORE_UNAVAILABLE = "ERR_METRICS_STORE_UNAVAILABLE";

/** A query that would read more than the source's `maxSeries` / `maxSamples`. */
export const ERR_METRICS_QUERY_TOO_LARGE = "ERR_METRICS_QUERY_TOO_LARGE";

/** PromQL text that does not parse, or a tree that fails at evaluation. */
export const ERR_METRICS_EXPRESSION_INVALID = "ERR_METRICS_EXPRESSION_INVALID";

/** A selector's `component` on an instrument that has none (only a histogram has buckets, a count and a sum). */
export const ERR_METRICS_COMPONENT_INVALID = "ERR_METRICS_COMPONENT_INVALID";

/** A selector reading a histogram instrument whole, with nothing above it turning it into a number. */
export const ERR_METRICS_HISTOGRAM_NOT_REDUCED = "ERR_METRICS_HISTOGRAM_NOT_REDUCED";
