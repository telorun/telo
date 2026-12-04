import type { AnyValue } from "./log-record.js";

/**
 * The metrics signal — `kernel/specs/metrics.md`.
 *
 * On the module-author surface for the reason the log- and trace-sink contracts
 * are: a controller records through `ctx.meter`, and a metric sink is an
 * ordinary module's resource implementing {@link MetricSinkInstance}.
 * The instrument model and the exported point shapes are OpenTelemetry's.
 */

/** The seven OpenTelemetry instrument kinds. */
export type MetricInstrumentType =
  | "counter"
  | "upDownCounter"
  | "histogram"
  | "gauge"
  | "observableCounter"
  | "observableUpDownCounter"
  | "observableGauge";

/** One attribute value: a scalar or a homogeneous list of scalars. */
export type MetricAttributeValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];

export type MetricAttributes = Readonly<Record<string, MetricAttributeValue>>;

export interface InstrumentOptions {
  /** A UCUM unit (`s`, `By`, `{request}`). Part of the instrument's identity. */
  unit?: string;
  description?: string;
  /** Advisory parameters a view may override. */
  advice?: {
    /** Bucket upper bounds of a histogram's default aggregation, strictly increasing. */
    explicitBucketBoundaries?: readonly number[];
  };
}

/** A monotonic sum: `add` takes a non-negative value. */
export interface Counter {
  add(value: number, attributes?: MetricAttributes): void;
}

/** A sum that rises and falls (items in flight, a pool's size). */
export interface UpDownCounter {
  add(value: number, attributes?: MetricAttributes): void;
}

/** A distribution of measurements (a latency, a payload size). */
export interface Histogram {
  record(value: number, attributes?: MetricAttributes): void;
}

/** A value whose latest measurement is what matters (a temperature). */
export interface Gauge {
  record(value: number, attributes?: MetricAttributes): void;
}

/** What an observable instrument's callback reports into, once per collection. */
export interface ObservableResult {
  observe(value: number, attributes?: MetricAttributes): void;
}

/**
 * Called once per collection. An observable counter or up-down counter reports
 * its cumulative total; an observable gauge its current value. A callback that
 * throws or rejects is reported on the kernel's log and its observations dropped.
 */
export type ObservableCallback = (result: ObservableResult) => void | Promise<void>;

/**
 * An observable instrument's callback, registered. `remove` is the registration's
 * inverse: a controller places it in the chain of the effect that registered it.
 */
export interface ObservableRegistration {
  remove(): void;
}

/**
 * `ctx.meter` / `ctx.controllerMeter` — creates instruments under one
 * instrumentation scope: the module declaring the resource, or the module
 * declaring its kind. Creating an instrument a second time
 * with the same name, kind and unit returns the same instrument; the same name
 * with another kind or unit is refused (`ERR_METRIC_INSTRUMENT_CONFLICT`), as is
 * a name under the runtime's reserved `telo.` prefix. Recording costs nothing
 * while the application lists no metric sink.
 */
export interface Meter {
  /** The instrumentation scope every instrument this meter creates carries: a
   *  module's name, and its version when the module declares one. */
  readonly scope: InstrumentScope;
  createCounter(name: string, options?: InstrumentOptions): Counter;
  createUpDownCounter(name: string, options?: InstrumentOptions): UpDownCounter;
  createHistogram(name: string, options?: InstrumentOptions): Histogram;
  createGauge(name: string, options?: InstrumentOptions): Gauge;
  createObservableCounter(name: string, callback: ObservableCallback, options?: InstrumentOptions): ObservableRegistration;
  createObservableUpDownCounter(
    name: string,
    callback: ObservableCallback,
    options?: InstrumentOptions,
  ): ObservableRegistration;
  createObservableGauge(name: string, callback: ObservableCallback, options?: InstrumentOptions): ObservableRegistration;
}

/** How a sum or histogram point accumulates: since its stream started, or since the previous batch. */
export type AggregationTemporality = "cumulative" | "delta";

/** A measurement recorded inside a span, linking a point to its trace. */
export interface MetricExemplar {
  value: number;
  timeUnixNano: bigint;
  /** 32 lowercase hex characters. */
  traceId: string;
  /** 16 lowercase hex characters: the span's id as its exported record carries it. */
  spanId: string;
  /** The measurement's attributes a view's `attributes` filter removed. */
  filteredAttributes?: Record<string, AnyValue>;
}

interface PointBase {
  attributes: Record<string, AnyValue>;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  exemplars: MetricExemplar[];
}

export interface NumberDataPoint extends PointBase {
  value: number;
}

export interface HistogramDataPoint extends PointBase {
  count: number;
  sum: number;
  /** Absent when the point holds no measurement. */
  min?: number;
  max?: number;
  /** One count per bucket: `explicitBounds.length + 1` entries. */
  bucketCounts: number[];
  explicitBounds: number[];
}

export interface ExponentialHistogramBuckets {
  offset: number;
  bucketCounts: number[];
}

export interface ExponentialHistogramDataPoint extends PointBase {
  count: number;
  sum: number;
  min?: number;
  max?: number;
  scale: number;
  zeroCount: number;
  positive: ExponentialHistogramBuckets;
  negative: ExponentialHistogramBuckets;
}

interface MetricBase {
  name: string;
  description: string;
  unit: string;
}

export type MetricData =
  | (MetricBase & {
      type: "sum";
      isMonotonic: boolean;
      temporality: AggregationTemporality;
      points: NumberDataPoint[];
    })
  | (MetricBase & { type: "gauge"; points: NumberDataPoint[] })
  | (MetricBase & { type: "histogram"; temporality: AggregationTemporality; points: HistogramDataPoint[] })
  | (MetricBase & {
      type: "exponentialHistogram";
      temporality: AggregationTemporality;
      points: ExponentialHistogramDataPoint[];
    });

/** An instrumentation scope: the module instruments belong to. */
export interface InstrumentScope {
  readonly name: string;
  readonly version?: string;
}

export interface MetricScopeData {
  scope: InstrumentScope;
  metrics: MetricData[];
}

/** One export: everything a metric sink is handed per `interval`. */
export interface MetricBatch {
  /** `service.name`, `service.version`, `service.instance.id`. */
  resource: { attributes: Record<string, AnyValue> };
  scopes: MetricScopeData[];
}

/** The number of data points a batch holds — what a sink counts as dropped when it loses one. */
export function metricBatchPointCount(batch: MetricBatch): number {
  let count = 0;
  for (const scope of batch.scopes) for (const metric of scope.metrics) count += metric.points.length;
  return count;
}

/** A `Telo.MetricSink` instance: where export batches go. The runtime attaches
 *  the instances the root Application's `metrics.sinks` lists and writes to them
 *  directly, at each sink's own `interval`. */
export interface MetricSinkInstance {
  readonly sinkId: string;
  /** Accept one batch. MUST NOT throw — a sink failure is the sink's to report. */
  write(batch: MetricBatch): void;
  flush(): Promise<void>;
  flushSync(): void;
  close(): Promise<void>;
}
