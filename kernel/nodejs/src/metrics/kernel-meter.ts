import {
  aggregationRefusal,
  defaultAggregationOf,
  DISPATCH_DURATION_BOUNDARIES,
  RUNTIME_INSTRUMENT_PREFIX,
  RUNTIME_INSTRUMENTS,
  RUNTIME_METER_SCOPE,
  viewAggregationKey,
  viewSelects,
} from "@telorun/analyzer";
import {
  RuntimeError,
  type AggregationTemporality,
  type AnyValue,
  type InstrumentOptions,
  type Logger,
  type Meter,
  type MetricAttributes,
  type MetricBatch,
  type MetricData,
  type MetricExemplar,
  type MetricInstrumentType,
  type MetricScopeData,
  type ObservableCallback,
  type ObservableRegistration,
} from "@telorun/sdk";
import {
  DEFAULT_EXPONENTIAL_MAX_SCALE,
  DEFAULT_EXPONENTIAL_MAX_SIZE,
  DEFAULT_HISTOGRAM_BOUNDARIES,
  newAccumulation,
  type AggregationConfig,
  type AnyAccumulation,
} from "./metric-aggregation.js";
import { CLOCK_START_HOST_VALUE, SYSTEM_CLOCK, type KernelClock } from "../kernel-clock.js";

/**
 * The kernel's meter — `kernel/specs/metrics.md`: instruments, the streams
 * views make of them, the series each stream holds, and a collection per
 * attached reader in that reader's temporality. One instance per kernel.
 *
 * Off (no metric sink listed) a recording returns at its first branch, so
 * recording costs nothing; instrument identities are still checked, so turning
 * metrics on never uncovers a conflict.
 *
 * Every stamp is read from the kernel's clock and never decreases; none is
 * issued while off, before the kernel has fixed its clock.
 */

export const DEFAULT_CARDINALITY_LIMIT = 2000;
export const OVERFLOW_ATTRIBUTE = "otel.metric.overflow";

export interface InstrumentScope {
  name: string;
  version?: string;
}

interface InstrumentDescriptor {
  name: string;
  type: MetricInstrumentType;
  unit: string;
  description: string;
  scope: InstrumentScope;
  boundaries?: readonly number[];
}

/** An attached metric sink's half of collection. */
export interface MetricReader {
  readonly id: number;
  readonly temporality: AggregationTemporality;
  /** When the reader was attached or last collected. */
  lastCollection: bigint;
}

/** The span a measurement was made in, as its exported record names it. */
export interface ExemplarSpan {
  traceId: string;
  spanId: string;
}

type Attributes = Record<string, AnyValue>;
type ExportedAggregation = Exclude<AggregationConfig, { kind: "drop" }>;

interface Series {
  attributes: Attributes;
  start: bigint;
  cumulative: AnyAccumulation;
  /** Per delta reader: what was recorded since that reader last collected. */
  deltas: Map<number, AnyAccumulation>;
}

class Stream {
  readonly series = new Map<string, Series>();
  overflow: Series | undefined;
  /** Per delta reader, an observable counter's last observed totals. */
  readonly lastObserved = new Map<number, Map<string, number>>();

  constructor(
    readonly name: string,
    readonly description: string,
    readonly unit: string,
    readonly instrumentType: MetricInstrumentType,
    readonly aggregation: ExportedAggregation,
    readonly keep: ReadonlySet<string> | undefined,
    readonly limit: number,
    /** Absent for a stream made while metrics were off: it starts when they are turned on. */
    readonly start: bigint | undefined,
    private readonly stamp: () => bigint,
  ) {}

  /** The series an attribute set records into: its own, or the overflow series
   *  once the stream holds `limit` series. */
  seriesFor(attributes: Attributes): Series {
    const key = seriesKey(attributes);
    const found = this.series.get(key);
    if (found) return found;
    if (this.series.size >= this.limit) {
      this.overflow ??= this.newSeries({ [OVERFLOW_ATTRIBUTE]: true });
      return this.overflow;
    }
    const created = this.newSeries(attributes);
    this.series.set(key, created);
    return created;
  }

  allSeries(): Series[] {
    return this.overflow ? [...this.series.values(), this.overflow] : [...this.series.values()];
  }

  /** Split `attributes` into what the stream keeps and what its view drops. */
  split(attributes: Attributes): [Attributes, Attributes | undefined] {
    if (!this.keep) return [attributes, undefined];
    const kept: Attributes = {};
    let dropped: Attributes | undefined;
    for (const [key, value] of Object.entries(attributes)) {
      if (this.keep.has(key)) kept[key] = value;
      else (dropped ??= {})[key] = value;
    }
    return [kept, dropped];
  }

  /** True when this stream's points follow a reader's delta preference. */
  get deltaCapable(): boolean {
    return (
      (this.instrumentType === "counter" ||
        this.instrumentType === "histogram" ||
        this.instrumentType === "observableCounter") &&
      this.aggregation.kind !== "lastValue"
    );
  }

  private newSeries(attributes: Attributes): Series {
    return { attributes, start: this.stamp(), cumulative: newAccumulation(this.aggregation), deltas: new Map() };
  }
}

class InstrumentEntry {
  streams: Stream[] = [];
  readonly callbacks = new Set<ObservableCallback>();
  warned = false;

  constructor(readonly descriptor: InstrumentDescriptor) {}

  get observable(): boolean {
    return this.descriptor.type.startsWith("observable");
  }
}

const INSTRUMENT_WORDS: Record<MetricInstrumentType, string> = {
  counter: "counter",
  upDownCounter: "up-down counter",
  histogram: "histogram",
  gauge: "gauge",
  observableCounter: "observable counter",
  observableUpDownCounter: "observable up-down counter",
  observableGauge: "observable gauge",
};

export class KernelMeter {
  /** The span a measurement is made in, when tracing is on. */
  spanProvider: () => ExemplarSpan | undefined = () => undefined;
  /** Where a failed callback and a refused measurement are reported. */
  log: Logger | undefined;
  #resource: Attributes = {};
  #views: Record<string, unknown>[] = [];
  readonly #entries: InstrumentEntry[] = [];
  readonly #byName = new Map<string, InstrumentEntry[]>();
  readonly #readers = new Set<MetricReader>();
  #deltaReaders: MetricReader[] = [];
  #nextReader = 0;
  readonly #scopedMeters = new Map<string, Meter>();
  readonly #runtime: {
    dispatchDuration: InstrumentEntry;
    dispatchActive: InstrumentEntry;
    sinkDropped: InstrumentEntry;
  };
  readonly #clock: () => KernelClock;
  #enabled = false;
  /** When metrics were first turned on. */
  #start: bigint | undefined;
  #lastStamp = 0n;
  #lastCollection: bigint | undefined;

  constructor(clock: () => KernelClock = () => SYSTEM_CLOCK) {
    this.#clock = clock;
    const runtime = (name: string, boundaries?: readonly number[]) => {
      const declared = RUNTIME_INSTRUMENTS.find((instrument) => instrument.name === name)!;
      return this.#create({
        ...declared,
        scope: { name: RUNTIME_METER_SCOPE },
        ...(boundaries ? { boundaries } : {}),
      });
    };
    this.#runtime = {
      dispatchDuration: runtime("telo.dispatch.duration", DISPATCH_DURATION_BOUNDARIES),
      dispatchActive: runtime("telo.dispatch.active"),
      sinkDropped: runtime("telo.sink.dropped"),
    };
  }

  /** On while the root Application lists an attached metric sink. */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** Turning metrics on refuses a clock before the Unix epoch, which no point's time can carry. */
  set enabled(on: boolean) {
    if (on && !this.#enabled) {
      const { offsetMs } = this.#clock();
      if (Date.now() + offsetMs < 0) {
        throw new RuntimeError(
          "ERR_CLOCK_START_INVALID",
          `The kernel's clock, ${offsetMs} ms from the host's, reads before 1970-01-01T00:00:00Z, which a metric ` +
            `point's time cannot carry. Set ${CLOCK_START_HOST_VALUE} to an instant from 1970 on, or attach no ` +
            `sink in the \`metrics:\` block.`,
        );
      }
      this.#start ??= this.#stamp();
    }
    this.#enabled = on;
  }

  /** The attributes every batch carries: `service.name`, `service.version`, `service.instance.id`. */
  setResource(attributes: Attributes): void {
    this.#resource = attributes;
  }

  /**
   * Apply the root Application's views. Every instrument's streams are rebuilt
   * when they changed; one a view cannot aggregate is refused here, which is at
   * load for the runtime's own instruments.
   */
  configure(views: readonly Record<string, unknown>[]): void {
    if (JSON.stringify(views) === JSON.stringify(this.#views)) return;
    this.#views = [...views];
    for (const entry of this.#entries) entry.streams = this.#streamsOf(entry.descriptor);
  }

  /** The meter creating instruments under `scope`. */
  meterFor(scope: InstrumentScope): Meter {
    const key = `${scope.name}@${scope.version ?? ""}`;
    let meter = this.#scopedMeters.get(key);
    if (meter) return meter;
    const kernel = this;
    const sync = (type: MetricInstrumentType) => (name: string, options?: InstrumentOptions) => {
      const entry = kernel.#createFor(scope, name, type, options);
      const record = (value: number, attributes?: MetricAttributes) => kernel.#record(entry, value, attributes);
      return { add: record, record };
    };
    const observable =
      (type: MetricInstrumentType) =>
      (name: string, callback: ObservableCallback, options?: InstrumentOptions): ObservableRegistration => {
        const entry = kernel.#createFor(scope, name, type, options);
        entry.callbacks.add(callback);
        return { remove: () => void entry.callbacks.delete(callback) };
      };
    meter = {
      scope: { name: scope.name, ...(scope.version === undefined ? {} : { version: scope.version }) },
      createCounter: sync("counter"),
      createUpDownCounter: sync("upDownCounter"),
      createHistogram: sync("histogram"),
      createGauge: sync("gauge"),
      createObservableCounter: observable("observableCounter"),
      createObservableUpDownCounter: observable("observableUpDownCounter"),
      createObservableGauge: observable("observableGauge"),
    };
    this.#scopedMeters.set(key, meter);
    return meter;
  }

  /** Register a callback of a runtime observable instrument (`process.*`). */
  observeRuntime(name: string, callback: ObservableCallback): void {
    const declared = RUNTIME_INSTRUMENTS.find((instrument) => instrument.name === name);
    if (!declared || !declared.type.startsWith("observable")) {
      throw new RuntimeError("ERR_FATAL", `'${name}' is no observable runtime instrument`);
    }
    this.#create({ ...declared, scope: { name: RUNTIME_METER_SCOPE } }).callbacks.add(callback);
  }

  /** A dispatch started: `telo.dispatch.active` + 1. */
  dispatchStarted(kind: string, name: string): void {
    if (!this.#enabled) return;
    this.#record(this.#runtime.dispatchActive, 1, { "telo.resource.kind": kind, "telo.resource.name": name });
  }

  /** A dispatch ended: `telo.dispatch.active` − 1 and its duration, exemplified by its own span. */
  dispatchEnded(
    kind: string,
    name: string,
    seconds: number,
    outcome: string,
    errorType: string | undefined,
    span: ExemplarSpan | undefined,
  ): void {
    if (!this.#enabled) return;
    const resource = { "telo.resource.kind": kind, "telo.resource.name": name };
    this.#record(this.#runtime.dispatchActive, -1, resource);
    this.#record(
      this.#runtime.dispatchDuration,
      seconds,
      { ...resource, "telo.dispatch.outcome": outcome, ...(errorType !== undefined ? { "error.type": errorType } : {}) },
      span,
    );
  }

  /** `telo.sink.dropped` for `count` records a sink lost. */
  sinkDropped(sinkId: string, cause: string, count: number): void {
    if (!this.#enabled) return;
    this.#record(this.#runtime.sinkDropped, count, { "telo.sink.id": sinkId, "telo.sink.drop_cause": cause });
  }

  addReader(temporality: AggregationTemporality): MetricReader {
    const reader: MetricReader = { id: (this.#nextReader += 1), temporality, lastCollection: this.#stamp() };
    this.#readers.add(reader);
    this.#deltaReaders = [...this.#readers].filter((r) => r.temporality === "delta");
    return reader;
  }

  removeReader(reader: MetricReader): void {
    this.#readers.delete(reader);
    this.#deltaReaders = [...this.#readers].filter((r) => r.temporality === "delta");
    for (const entry of this.#entries) {
      for (const stream of entry.streams) {
        stream.lastObserved.delete(reader.id);
        for (const series of stream.allSeries()) series.deltas.delete(reader.id);
      }
    }
  }

  /** One batch for `reader`: every observable callback run once, then each
   *  stream's points in the temporality the reader assigns its instrument. */
  async collect(reader: MetricReader): Promise<MetricBatch> {
    const observations = await this.#observe();
    const time = this.#collectionTime();
    const scopes = new Map<string, MetricScopeData>();
    for (const entry of this.#entries) {
      for (const stream of entry.streams) {
        const data = entry.observable
          ? this.#observedData(stream, observations.get(entry) ?? [], reader, time)
          : this.#recordedData(stream, reader, time);
        if (!data || data.points.length === 0) continue;
        const { scope } = entry.descriptor;
        const key = `${scope.name}@${scope.version ?? ""}`;
        let scopeData = scopes.get(key);
        if (!scopeData) scopes.set(key, (scopeData = { scope: { ...scope }, metrics: [] }));
        scopeData.metrics.push(data);
      }
    }
    reader.lastCollection = time;
    return { resource: { attributes: { ...this.#resource } }, scopes: [...scopes.values()] };
  }

  #createFor(
    scope: InstrumentScope,
    name: string,
    type: MetricInstrumentType,
    options: InstrumentOptions | undefined,
  ): InstrumentEntry {
    if (name.toLowerCase().startsWith(RUNTIME_INSTRUMENT_PREFIX)) {
      throw new RuntimeError(
        "ERR_METRIC_INSTRUMENT_CONFLICT",
        `Instrument '${name}' of scope '${scope.name}' is under the '${RUNTIME_INSTRUMENT_PREFIX}' prefix, which is ` +
          `reserved for the runtime's own instruments: name it under your module's own prefix.`,
      );
    }
    return this.#create({
      name,
      type,
      unit: options?.unit ?? "",
      description: options?.description ?? "",
      scope,
      ...(options?.advice?.explicitBucketBoundaries
        ? { boundaries: [...options.advice.explicitBucketBoundaries] }
        : {}),
    });
  }

  /** The instrument `descriptor` names: an identical one already created, a new
   *  one, or the refusal of a name another instrument holds with another kind or unit. */
  #create(descriptor: InstrumentDescriptor): InstrumentEntry {
    const key = descriptor.name.toLowerCase();
    const named = this.#byName.get(key) ?? [];
    for (const existing of named) {
      const held = existing.descriptor;
      if (held.type !== descriptor.type || held.unit !== descriptor.unit) {
        throw new RuntimeError(
          "ERR_METRIC_INSTRUMENT_CONFLICT",
          `Instrument '${descriptor.name}' is created as a ${INSTRUMENT_WORDS[descriptor.type]} in ` +
            `'${descriptor.unit}' by scope '${descriptor.scope.name}', but scope '${held.scope.name}' already ` +
            `created it as a ${INSTRUMENT_WORDS[held.type]} in '${held.unit}': instruments sharing a name share ` +
            `its kind and unit, so rename one.`,
        );
      }
    }
    const same = named.find(
      (existing) =>
        existing.descriptor.scope.name === descriptor.scope.name &&
        existing.descriptor.scope.version === descriptor.scope.version,
    );
    if (same) return same;
    const entry = new InstrumentEntry(descriptor);
    entry.streams = this.#streamsOf(descriptor);
    named.push(entry);
    this.#byName.set(key, named);
    this.#entries.push(entry);
    return entry;
  }

  /** The streams the views make of an instrument; its default stream when none selects it. */
  #streamsOf(descriptor: InstrumentDescriptor): Stream[] {
    const selecting = this.#views
      .map((view, index) => ({ view, index }))
      .filter(({ view }) => viewSelects(view, descriptor.name, descriptor.scope.name));
    if (selecting.length === 0) {
      const key = defaultAggregationOf(descriptor.type);
      return key === "drop" ? [] : [this.#stream(descriptor, key, {}, undefined)];
    }
    const streams: Stream[] = [];
    for (const { view, index } of selecting) {
      const key = viewAggregationKey(view) ?? defaultAggregationOf(descriptor.type);
      const refusal = aggregationRefusal(key, descriptor.type);
      if (refusal) {
        throw new RuntimeError(
          "ERR_METRIC_VIEW_INVALID",
          `metrics.views[${index}] selects '${descriptor.name}': ${refusal}.`,
        );
      }
      if (key === "drop") continue;
      const config = (view.aggregation as Record<string, Record<string, unknown>> | undefined)?.[key] ?? {};
      streams.push(this.#stream(descriptor, key, config, view));
    }
    return streams;
  }

  #stream(
    descriptor: InstrumentDescriptor,
    key: Exclude<ReturnType<typeof defaultAggregationOf>, "drop">,
    config: Record<string, unknown>,
    view: Record<string, unknown> | undefined,
  ): Stream {
    const aggregation: ExportedAggregation =
      key === "explicitBucketHistogram"
        ? {
            kind: key,
            boundaries: Array.isArray(config.boundaries)
              ? (config.boundaries as number[])
              : (descriptor.boundaries ?? DEFAULT_HISTOGRAM_BOUNDARIES),
          }
        : key === "base2ExponentialBucketHistogram"
          ? {
              kind: key,
              maxSize: typeof config.maxSize === "number" ? config.maxSize : DEFAULT_EXPONENTIAL_MAX_SIZE,
              maxScale: typeof config.maxScale === "number" ? config.maxScale : DEFAULT_EXPONENTIAL_MAX_SCALE,
            }
          : { kind: key };
    return new Stream(
      typeof view?.name === "string" ? view.name : descriptor.name,
      typeof view?.description === "string" ? view.description : descriptor.description,
      descriptor.unit,
      descriptor.type,
      aggregation,
      Array.isArray(view?.attributes) ? new Set(view.attributes as string[]) : undefined,
      typeof view?.cardinalityLimit === "number" ? view.cardinalityLimit : DEFAULT_CARDINALITY_LIMIT,
      this.#enabled ? this.#stamp() : undefined,
      () => this.#stamp(),
    );
  }

  /** The kernel clock's reading in nanoseconds, held at the last stamp while the host's clock steps back. */
  #stamp(): bigint {
    const now = BigInt(Math.floor(Date.now() + this.#clock().offsetMs)) * 1_000_000n;
    if (now > this.#lastStamp) this.#lastStamp = now;
    return this.#lastStamp;
  }

  /** A stamp later than the previous collection's, so two collections never share a point identity. */
  #collectionTime(): bigint {
    const stamp = this.#stamp();
    const time =
      this.#lastCollection !== undefined && stamp <= this.#lastCollection ? this.#lastCollection + 1n : stamp;
    this.#lastCollection = this.#lastStamp = time;
    return time;
  }

  #record(entry: InstrumentEntry, value: number, attributes: MetricAttributes | undefined, span?: ExemplarSpan): void {
    if (!this.#enabled) return;
    if (!Number.isFinite(value) || (entry.descriptor.type === "counter" && value < 0)) {
      this.#refuseMeasurement(entry, value);
      return;
    }
    const exemplarSpan = span ?? this.spanProvider();
    const time = exemplarSpan ? this.#stamp() : 0n;
    const deltaReaders = this.#deltaReaders;
    for (const stream of entry.streams) {
      const [kept, dropped] = stream.split((attributes ?? {}) as Attributes);
      const exemplar: MetricExemplar | undefined = exemplarSpan
        ? { value, timeUnixNano: time, ...exemplarSpan, ...(dropped ? { filteredAttributes: dropped } : {}) }
        : undefined;
      const series = stream.seriesFor(kept);
      series.cumulative.record(value, exemplar);
      if (!stream.deltaCapable) continue;
      for (const reader of deltaReaders) {
        let delta = series.deltas.get(reader.id);
        if (!delta) series.deltas.set(reader.id, (delta = newAccumulation(stream.aggregation)));
        delta.record(value, exemplar);
      }
    }
  }

  /** A measurement no aggregation can take — not finite, or negative on a counter — is
   *  dropped and reported once per instrument, never thrown into the caller. */
  #refuseMeasurement(entry: InstrumentEntry, value: number): void {
    if (entry.warned) return;
    entry.warned = true;
    this.log?.warn(
      `Instrument '${entry.descriptor.name}' was given ${value}, which a ${INSTRUMENT_WORDS[entry.descriptor.type]} ` +
        `cannot record; the measurement is dropped, as is every later one like it.`,
      { "telo.metric.name": entry.descriptor.name },
      { eventName: "telo.metric.measurement_refused" },
    );
  }

  /** Every observable callback, run once; a failing one is reported and contributes nothing. */
  async #observe(): Promise<Map<InstrumentEntry, Array<{ value: number; attributes: Attributes }>>> {
    const observed = new Map<InstrumentEntry, Array<{ value: number; attributes: Attributes }>>();
    for (const entry of this.#entries) {
      if (!entry.observable || entry.callbacks.size === 0) continue;
      const list: Array<{ value: number; attributes: Attributes }> = [];
      for (const callback of entry.callbacks) {
        const collected: Array<{ value: number; attributes: Attributes }> = [];
        try {
          await callback({
            observe: (value, attributes) => {
              if (Number.isFinite(value)) collected.push({ value, attributes: { ...(attributes ?? {}) } as Attributes });
            },
          });
          list.push(...collected);
        } catch (error) {
          this.log?.error(
            `The callback of instrument '${entry.descriptor.name}' failed; its observations are left out of this export.`,
            { "telo.metric.name": entry.descriptor.name },
            { error, eventName: "telo.metric.callback_failed" },
          );
        }
      }
      observed.set(entry, list);
    }
    return observed;
  }

  #temporality(stream: Stream, reader: MetricReader): AggregationTemporality {
    return reader.temporality === "delta" && stream.deltaCapable ? "delta" : "cumulative";
  }

  #recordedData(stream: Stream, reader: MetricReader, time: bigint): MetricData | undefined {
    const temporality = this.#temporality(stream, reader);
    const points: Array<{ accumulation: AnyAccumulation; frame: { attributes: Attributes; startTimeUnixNano: bigint; timeUnixNano: bigint } }> = [];
    for (const series of stream.allSeries()) {
      if (temporality === "delta") {
        const delta = series.deltas.get(reader.id);
        series.deltas.delete(reader.id);
        if (!delta?.touched) continue;
        const start = reader.lastCollection > series.start ? reader.lastCollection : series.start;
        points.push({ accumulation: delta, frame: { attributes: series.attributes, startTimeUnixNano: start, timeUnixNano: time } });
      } else {
        if (!series.cumulative.touched) continue;
        points.push({
          accumulation: series.cumulative,
          frame: { attributes: series.attributes, startTimeUnixNano: series.start, timeUnixNano: time },
        });
      }
    }
    return dataOf(stream, temporality, points.map(({ accumulation, frame }) => accumulation.point(frame)));
  }

  #observedData(
    stream: Stream,
    observations: Array<{ value: number; attributes: Attributes }>,
    reader: MetricReader,
    time: bigint,
  ): MetricData | undefined {
    const temporality = this.#temporality(stream, reader);
    const meterStart = this.#start ?? time;
    const totals = new Map<string, { attributes: Attributes; value: number }>();
    for (const observation of observations) {
      const [kept] = stream.split(observation.attributes);
      const series = stream.seriesFor(kept);
      const key = seriesKey(series.attributes);
      const held = totals.get(key);
      if (!held) totals.set(key, { attributes: series.attributes, value: observation.value });
      else held.value = stream.aggregation.kind === "sum" ? held.value + observation.value : observation.value;
    }
    let last = stream.lastObserved.get(reader.id);
    if (temporality === "delta" && !last) stream.lastObserved.set(reader.id, (last = new Map()));
    const points = [...totals].map(([key, { attributes, value }]) => {
      const previous = last?.get(key);
      last?.set(key, value);
      const startTimeUnixNano =
        temporality === "delta" && previous !== undefined ? reader.lastCollection : (stream.start ?? meterStart);
      return {
        attributes,
        startTimeUnixNano,
        timeUnixNano: time,
        value: temporality === "delta" ? value - (previous ?? 0) : value,
        exemplars: [],
      };
    });
    return dataOf(stream, temporality, points);
  }
}

function dataOf(stream: Stream, temporality: AggregationTemporality, points: unknown[]): MetricData | undefined {
  const base = { name: stream.name, description: stream.description, unit: stream.unit };
  switch (stream.aggregation.kind) {
    case "sum":
      return {
        ...base,
        type: "sum",
        isMonotonic:
          stream.instrumentType === "counter" ||
          stream.instrumentType === "observableCounter" ||
          stream.instrumentType === "histogram",
        temporality,
        points: points as never,
      };
    case "lastValue":
      return { ...base, type: "gauge", points: points as never };
    case "explicitBucketHistogram":
      return { ...base, type: "histogram", temporality, points: points as never };
    case "base2ExponentialBucketHistogram":
      return { ...base, type: "exponentialHistogram", temporality, points: points as never };
  }
}

/** One attribute set's identity, independent of key order. */
function seriesKey(attributes: Attributes): string {
  return JSON.stringify(
    Object.keys(attributes)
      .sort()
      .map((key) => [key, attributes[key]]),
  );
}
