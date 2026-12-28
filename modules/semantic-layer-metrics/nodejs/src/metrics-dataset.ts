import {
  boundsSourceReads,
  evaluateInstant,
  isMetricsSource,
  matcherMatches,
  pinnedNames,
  PromqlEvaluationError,
  seriesLabelView,
  windowSelections,
  type EvaluationWindow,
  type ExpressionNode,
  type MetricsBoundedReadSource,
  type SelectorSpan,
} from "@telorun/metrics";
import {
  InvokeError,
  timestampMillis,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import {
  declareDataset,
  filteredPeriod,
  writtenDeclaration,
  passesFilter,
  rowOrder,
  type Dataset,
  type DatasetFilter,
  type DatasetRangeResult,
  type DatasetReadRequest,
  type DatasetReadResult,
  type DatasetResource,
  type DatasetRow,
  type DeclaredDataset,
  type FieldValue,
} from "@telorun/semantic-layer";
import { isExpressionDeclaration, type ExpressionDeclaration } from "./expression-measure.js";
import { dayOf, labelValue } from "./label-values.js";
import {
  countedInstants,
  Exceeded,
  GroupSeries,
  hasSampleIn,
  matchersKey,
  readSelections,
  shiftsBySelection,
  type Period,
} from "./metric-records.js";

interface MetricsDatasetResource extends DatasetResource {
  source: unknown;
}

/** Labels every stored series carries, whatever its instrument declares. */
const EVERY_SERIES = new Set(["job", "instance", "otel_scope_name", "otel_scope_version"]);
const NEVER_A_DIMENSION = new Set(["le", "__name__"]);
/** How long windows are evaluated before the rest of the application gets to run. */
const BREATHE_EVERY_MS = 5;

/** A measure with what it reads over the whole of a question's period. */
interface Reading {
  name: string;
  declaration: ExpressionDeclaration;
  spans: SelectorSpan[];
}

/** One group of a question: its values of the label dimensions, and the series holding them. */
interface Group {
  values: Record<string, FieldValue>;
  series: GroupSeries;
  /** The first instant a sample of the group counts at. */
  earliest: number;
}

/** A window a row is answered over, and the value the time dimension has there. */
interface Bucket {
  at?: number;
  window: EvaluationWindow;
}

/**
 * A dataset over a metrics source. Filters and the restriction pick the series, the question's
 * dimensions split them, and each measure is evaluated over each group's series alone, with the
 * bucket asked about as its window.
 */
class MetricsDataset implements ResourceInstance, Dataset {
  readonly init: DeclaredDataset["init"];
  readonly restriction: DeclaredDataset["restriction"];
  readonly #declared: DeclaredDataset;
  readonly #owner: string;
  readonly #source: MetricsBoundedReadSource;
  readonly #measures: ReadonlyMap<string, ExpressionDeclaration>;
  /** The label each dimension but the time dimension is read from. */
  readonly #labels: ReadonlyMap<string, string>;

  constructor(
    resource: MetricsDatasetResource,
    private readonly ctx: ResourceContext,
  ) {
    this.#owner = `SemanticLayerMetrics.Dataset "${resource.metadata.name}"`;
    const source = ctx.resolveRef(resource.source, isMetricsSource, () => `${this.#owner}: 'source'`, "Metrics.Source");
    if (!boundsSourceReads(source)) {
      throw new Error(
        `${this.#owner}: its source cannot end a running read here, so a question could run without limit. ` +
          "Start the application with Node.js or the telo executable, or read a metrics source that can.",
      );
    }
    this.#source = source;
    this.#declared = declareDataset(
      resource,
      ctx,
      resource.cache?.name == null ? null : writtenDeclaration({ source: resource.source }, ctx),
    );
    this.init = this.#declared.init;
    this.restriction = this.#declared.restriction;

    const { settings, dimensionFields, measures } = this.#declared;
    this.#measures = new Map(
      Object.entries(measures).flatMap(([name, measure]) => {
        if (measure.computed !== "source") return [];
        if (!isExpressionDeclaration(measure)) {
          throw new InvokeError("ERR_INVALID_VALUE", `${this.#owner}: the measure '${name}' is of no kind a metrics source can be asked for.`);
        }
        return [[name, measure]];
      }),
    );
    const labels = new Map<string, string>();
    for (const [name, field] of Object.entries(dimensionFields)) {
      if (typeof field !== "string") {
        throw new InvokeError(
          "ERR_SEMANTIC_LAYER_DIMENSION_FIELD_INVALID",
          `${this.#owner}: 'dimensions.${name}.field' is no text, and a metrics source is read without a database. Name a label.`,
        );
      }
      if (name === settings.timeDimension) continue;
      this.#assertLabel(name, field);
      labels.set(name, field);
    }
    this.#labels = labels;
  }

  /** The twin of `SEMANTIC_LAYER_DIMENSION_UNKNOWN_LABEL`, for what no rule sees. */
  #assertLabel(dimension: string, label: string): void {
    if (EVERY_SERIES.has(label)) return;
    for (const [measure, { metrics }] of this.#measures) {
      const lacking = metrics.find((metric) => metric.labels && (NEVER_A_DIMENSION.has(label) || !metric.labels.includes(label)));
      if (!lacking) continue;
      throw new InvokeError(
        "ERR_SEMANTIC_LAYER_DIMENSION_UNKNOWN_LABEL",
        `${this.#owner}: the dimension '${dimension}' reads the label '${label}', which '${lacking.name}', read by the measure ` +
          `'${measure}', does not declare. Every dimension is a label of every metric the measures read.`,
      );
    }
  }

  settings() {
    return this.#declared.settings;
  }

  async read(request: DatasetReadRequest, ctx?: InvokeContext): Promise<DatasetReadResult> {
    try {
      return await this.#read(request, ctx);
    } catch (error) {
      return { rows: [], ...exceededOf(error) };
    }
  }

  async range(request: Parameters<Dataset["range"]>[0], ctx?: InvokeContext): Promise<DatasetRangeResult> {
    try {
      const found = await this.#range(request, this.#remaining(request.timeoutMs), ctx);
      return found ? { range: found } : {};
    } catch (error) {
      return exceededOf(error);
    }
  }

  async #read(request: DatasetReadRequest, ctx?: InvokeContext): Promise<DatasetReadResult> {
    const { dimensions, maxRows } = request;
    const remaining = this.#remaining(request.timeoutMs);
    const { timeDimension } = this.settings();
    const names = dimensions.map(({ name }) => name);
    const byTime = timeDimension === undefined ? undefined : dimensions.find(({ name }) => name === timeDimension);
    const labelled = names.filter((name) => name !== timeDimension);
    const period = this.#period(request.filters);
    const filters = request.filters.filter(({ dimension }) => dimension !== timeDimension);

    let rows: DatasetRow[];
    if (request.measures.length === 0 && !byTime) {
      rows = names.length === 0 ? [{}] : await this.#choices(labelled, filters, period, remaining, ctx);
    } else {
      rows = [];
      // With no measure asked, the values are those of every series a measure selects.
      const asked = request.measures.length === 0 ? [...this.#measures.keys()] : request.measures;
      const { readings, groups } = await this.#load(asked, labelled, filters, period, remaining, ctx);
      // No dimension asks for one row over everything, whether or not a record passes.
      if (names.length === 0 && groups.size === 0) groups.set("", { values: {}, series: new GroupSeries(period), earliest: period.until });
      const answer = async (group: Group, { at, window }: Bucket) => {
        const row: Record<string, FieldValue> = { ...group.values };
        if (byTime) row[byTime.name] = at!;
        for (const { name, declaration } of readings) {
          if (request.measures.length === 0) break;
          row[name] = await this.#evaluate(name, declaration.tree, group, { ...window, period: periodOf(period) });
        }
        rows.push(row);
      };
      const breathe = this.#breather();
      for (const group of groups.values()) {
        // A period with no start begins, for each group, at its own earliest point.
        const within = { from: period.from ?? group.earliest, until: period.until };
        let answered = false;
        for (const bucket of this.#buckets(group, readings, byTime, { ...period, ...within })) {
          await breathe();
          remaining();
          ctx?.cancellation.throwIfCancelled();
          if (!holdsSample(group, readings, bucket.window, period)) continue;
          answered = true;
          await answer(group, bucket);
        }
        // No dimension asks for one row, whether or not a sample lies in the period.
        if (names.length === 0 && !answered) await answer(group, { window: { from: period.until, until: period.until } });
      }
    }
    rows.sort(rowOrder(request.sort, names));
    const answered = rows.slice(0, request.limit);
    return answered.length > maxRows ? { rows: [], exceeded: "rows" } : { rows: answered };
  }

  /** What is left of the question's time; throws once none is. */
  #remaining(timeoutMs: number): () => number {
    const endsAt = this.ctx.clock.monotonicNow() + timeoutMs;
    return () => {
      const left = endsAt - this.ctx.clock.monotonicNow();
      if (left <= 0) throw new Exceeded("duration");
      return left;
    };
  }

  /** The period the filters on the time dimension leave, never reaching past now. */
  #period(filters: readonly DatasetFilter[]): Period {
    const { timeDimension, dimensions } = this.settings();
    const own = timeDimension === undefined ? [] : filters.filter(({ dimension }) => dimension === timeDimension);
    const ofDays = timeDimension !== undefined && dimensions[timeDimension].type === "date";
    const { from, until = Infinity } = timeDimension === undefined ? {} : filteredPeriod(own, timeDimension, ofDays);
    return {
      ...(from === undefined ? {} : { from: Math.max(from, 0) }),
      until: Math.min(until, timestampMillis(this.ctx.now()) + 1),
      gaps: own.some(({ operator }) => operator === "in" || operator === "absent"),
      counts: (instant) => own.every((filter) => passesFilter(ofDays ? dayOf(instant) : instant, filter)),
    };
  }

  /** The label dimensions of one series, or nothing where it fails a filter. */
  #valuesOf(labels: Readonly<Record<string, string>>, filters: readonly DatasetFilter[]) {
    const value = (dimension: string): FieldValue => {
      const label = this.#labels.get(dimension)!;
      return labelValue(labels[label], this.settings().dimensions[dimension].type, `${this.#owner}: the label '${label}'`);
    };
    return filters.every((filter) => passesFilter(value(filter.dimension), filter)) ? value : undefined;
  }

  /** Reads the points the measures asked for select, and splits the series that pass into groups. */
  async #load(
    measures: readonly string[],
    labelled: readonly string[],
    filters: readonly DatasetFilter[],
    period: Period,
    remaining: () => number,
    ctx: InvokeContext | undefined,
  ): Promise<{ readings: Reading[]; groups: Map<string, Group> }> {
    const window = { from: period.from ?? 0, until: Math.max(period.until, period.from ?? 0), period: periodOf(period) };
    const readings = measures.map((name): Reading => {
      const declaration = this.#measures.get(name);
      if (!declaration) throw new Error(`${this.#owner} is asked for '${name}', which it does not compute.`);
      return { name, declaration, spans: windowSelections(declaration.tree, window) };
    });
    const spans = readings.flatMap((reading) => reading.spans);
    const loaded = await readSelections(this.#source, spans, remaining, ctx);
    const shifts = shiftsBySelection(spans);

    const groups = new Map<string, Group>();
    for (const [key, series] of loaded) {
      for (const one of series) {
        const value = this.#valuesOf(one.labels, filters);
        if (!value) continue;
        const values = Object.fromEntries(labelled.map((name) => [name, value(name)]));
        const groupKey = JSON.stringify(Object.values(values), (_, v) => (typeof v === "bigint" ? `${v}n` : v));
        const group = groups.get(groupKey) ?? { values, series: new GroupSeries(period), earliest: period.until };
        for (const shift of shifts.get(key)!) {
          for (const first of countedInstants(one, shift, period)) {
            group.earliest = Math.min(group.earliest, first);
            break;
          }
        }
        group.series.add(key, one);
        groups.set(groupKey, group);
      }
    }
    return { readings, groups };
  }

  /**
   * Lets the rest of the application run between windows: an evaluation awaits nothing but what
   * is already answered, so no timer, request or departing caller is otherwise seen until it ends.
   */
  #breather(): () => Promise<void> {
    const { clock } = this.ctx;
    let since = clock.monotonicNow();
    return async () => {
      if (clock.monotonicNow() - since < BREATHE_EVERY_MS) return;
      await new Promise<void>((resolve) => clock.schedule(0, resolve));
      since = clock.monotonicNow();
    };
  }

  /** The windows of one group a question may answer, those holding no sample included. */
  #buckets(
    group: Group,
    readings: readonly Reading[],
    byTime: DatasetReadRequest["dimensions"][number] | undefined,
    period: Period & { from: number },
  ): Bucket[] {
    if (period.from >= period.until) return [];
    if (!byTime) return [{ window: { from: period.from, until: period.until } }];
    if (byTime.buckets) {
      const { buckets } = byTime;
      return buckets.slice(0, -1).flatMap((start, index) => {
        const window = { from: Math.max(start, period.from), until: Math.min(buckets[index + 1], period.until) };
        return window.from < window.until ? [{ at: start, window }] : [];
      });
    }
    // With no grain each instant a sample counts at, or its day, is a group of its own.
    const ofDays = this.settings().dimensions[byTime.name].type === "date";
    const instants = new Set<number>();
    for (const instant of instantsOf(group, readings, period)) instants.add(ofDays ? dayOf(instant) : instant);
    return [...instants].map((instant) => ({
      at: instant,
      window: { from: Math.max(instant, period.from), until: Math.min(instant + (ofDays ? 86_400_000 : 1), period.until) },
    }));
  }

  /** A measure over one group's series in one window. */
  async #evaluate(name: string, tree: ExpressionNode, group: Group, window: EvaluationWindow): Promise<FieldValue> {
    if (window.from >= window.until) return null;
    let value;
    try {
      value = await evaluateInstant(tree, group.series.reader(window), window.until - 1, { window });
    } catch (error) {
      if (!(error instanceof PromqlEvaluationError)) throw error;
      throw new InvokeError("ERR_METRICS_EXPRESSION_INVALID", `${this.#owner}: '${name}': ${error.message}`, undefined, { cause: error });
    }
    let found: number | undefined;
    if (value.type === "scalar") found = value.value;
    else if (value.type === "vector" && value.samples.length <= 1 && !value.samples[0]?.h) found = value.samples[0]?.f;
    else {
      throw new InvokeError(
        "ERR_METRICS_EXPRESSION_INVALID",
        `${this.#owner}: '${name}' yields no single number; wrap a native histogram in histogram_count, histogram_sum or histogram_quantile.`,
      );
    }
    if (found === undefined || !Number.isFinite(found)) return null;
    if (this.settings().measures[name].type === "integer" && !Number.isInteger(found)) {
      throw new Error(`${this.#owner}: the measure '${name}' answered ${found}, which is not a whole number.`);
    }
    return found;
  }

  /** The distinct values of label dimensions, from the series listed without their points. */
  async #choices(
    labelled: readonly string[],
    filters: readonly DatasetFilter[],
    period: Period,
    remaining: () => number,
    ctx: InvokeContext | undefined,
  ): Promise<DatasetRow[]> {
    const rows = new Map<string, DatasetRow>();
    for (const labels of await this.#listed(period, remaining, ctx)) {
      const value = this.#valuesOf(labels, filters);
      if (!value) continue;
      const row = Object.fromEntries(labelled.map((name) => [name, value(name)]));
      rows.set(JSON.stringify(Object.values(row), (_, v) => (typeof v === "bigint" ? `${v}n` : v)), row);
    }
    return [...rows.values()];
  }

  /** The labels of every series a measure selects with a sample in the period. */
  async #listed(period: Period, remaining: () => number, ctx: InvokeContext | undefined): Promise<Record<string, string>[]> {
    const from = period.from ?? 0;
    if (from >= period.until) return [];
    const selections = new Map<string, SelectorSpan["matchers"]>();
    for (const { tree } of this.#measures.values()) {
      for (const { matchers } of windowSelections(tree, { from, until: period.until })) selections.set(matchersKey(matchers), matchers);
    }
    const { maxSeries } = this.#source.limits();
    const found: Record<string, string>[] = [];
    for (const matchers of selections.values()) {
      // A bucket bound is a label of the samples a histogram is read as, not of the series listed.
      const stored = matchers.filter((m) => m.label !== "__name__" && m.label !== "le");
      const left = remaining();
      const result = await this.#source.listSeriesWithin(
        {
          names: pinnedNames(matchers),
          matchers: stored,
          startUnixNano: BigInt(Math.max(from - 1, 0)) * 1_000_000n,
          endUnixNano: BigInt(period.until - 1) * 1_000_000n,
          maxSeries,
        },
        left,
        ctx,
      );
      if (result.exceeded === "duration") throw new Exceeded("duration");
      if (result.exceeded || found.length + result.series.length > maxSeries) {
        throw new Exceeded("source", new Error(`the query reads more than the source's maxSeries (${maxSeries})`));
      }
      for (const series of result.series) {
        const labels = seriesLabelView(series);
        if (stored.every((m) => matcherMatches(m, labels[m.label] ?? ""))) found.push(labels);
      }
    }
    return found;
  }

  /** The first and last instant of a dimension holding a time, among the records that pass. */
  async #range(
    { dimension, filters }: Parameters<Dataset["range"]>[0],
    remaining: () => number,
    ctx: InvokeContext | undefined,
  ): Promise<{ minimum: number; maximum: number } | undefined> {
    const { timeDimension } = this.settings();
    const period = this.#period(filters);
    const others = filters.filter((filter) => filter.dimension !== timeDimension);
    let minimum = Infinity;
    let maximum = -Infinity;
    const take = (instant: number) => {
      minimum = Math.min(minimum, instant);
      maximum = Math.max(maximum, instant);
    };
    if (dimension === timeDimension) {
      const ofDays = this.settings().dimensions[dimension].type === "date";
      const { readings, groups } = await this.#load([...this.#measures.keys()], [], others, period, remaining, ctx);
      for (const group of groups.values()) {
        for (const instant of instantsOf(group, readings, period)) take(ofDays ? dayOf(instant) : instant);
      }
    } else {
      for (const labels of await this.#listed(period, remaining, ctx)) {
        const value = this.#valuesOf(labels, others)?.(dimension);
        if (value != null) take(Number(value));
      }
    }
    return minimum === Infinity ? undefined : { minimum, maximum };
  }
}

/** Whether a window holds a sample of a measure asked for. */
const holdsSample = (group: Group, readings: readonly Reading[], window: EvaluationWindow, period: Period): boolean =>
  readings.some(({ spans }) =>
    spans.some((span) => (group.series.bySelection.get(matchersKey(span.matchers)) ?? []).some((one) => hasSampleIn(one, span, window, period))),
  );

/** Every instant of the period the samples of a group count at. */
function* instantsOf(group: Group, readings: readonly Reading[], period: Period): Generator<number> {
  for (const [key, shifts] of shiftsBySelection(readings.flatMap(({ spans }) => spans))) {
    for (const series of group.series.bySelection.get(key) ?? []) {
      for (const shift of shifts) yield* countedInstants(series, shift, period);
    }
  }
}

/** The period a window is a part of, as the evaluator takes it. */
const periodOf = ({ from }: Period): { from?: number } => (from === undefined ? {} : { from });

/** A read stopped at a bound, as the dataset contract answers it; anything else is thrown on. */
function exceededOf(error: unknown): { exceeded: "duration" | "source"; cause?: unknown } {
  if (!(error instanceof Exceeded)) throw error;
  return { exceeded: error.bound, ...(error.cause === undefined ? {} : { cause: error.cause }) };
}

export async function create(resource: MetricsDatasetResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new MetricsDataset(resource, ctx);
}
