import { InvokeError, type Clock, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { AnswerCache, type CachedAnswer } from "./answer-cache.js";
import { bucketBoundaries, bucketOf, finestGrain, movedStart, type Grain, type Offset, type WeekStart } from "./calendar.js";
import { comparedBuckets, comparedPeriod } from "./compared-period.js";
import type {
  Dataset,
  DatasetExceeded,
  DatasetFilter,
  DatasetReadRequest,
  DatasetRow,
  DatasetSettings,
  FieldValue,
  WrittenFilter,
} from "./dataset-contract.js";
import { cumulativeMeasures, groupKey, sourceMeasures, withDerivedMeasures } from "./derived-measures.js";
import { computedQuestion } from "./computed-question.js";
import { filteredPeriod, readFilters } from "./filter-values.js";
import { writeValue } from "./instant-values.js";
import { isTime } from "./model-fields.js";
import { passes } from "./record-groups.js";
import { END_OF_INSTANTS, FIRST_INSTANT, withinYears } from "./supported-years.js";
import { rowOrder, type Sort } from "./value-order.js";

/** What is asked: `SemanticLayer.QueryDefinition` without its dataset, every value evaluated. */
export interface DatasetQuestion {
  dimensions?: readonly string[] | null;
  measures?: readonly string[] | null;
  grains?: Readonly<Record<string, Grain | "auto">> | null;
  filters?: readonly WrittenFilter[] | null;
  sort?: readonly { property: string; direction?: Sort["direction"] }[] | null;
  limit?: number | bigint | null;
  comparison?: { dimension: string; offset: { unit: Grain; count: number | bigint } } | null;
}

/** Who asks, and in which calendar. */
export interface DatasetCaller {
  principal: Readonly<Record<string, unknown>> | null;
  /** Narrow the question's own; they never replace them. */
  filters?: readonly WrittenFilter[] | null;
  timeZone?: string | null;
  weekStart?: WeekStart | null;
}

/** A row holds text, numbers and booleans, a time as text or as a timestamp, as `model` types it. */
export type AnswerRow = Record<string, unknown>;

export interface DatasetAnswer {
  rows: AnswerRow[];
  /** With a `comparison`: the row of the compared period beside each of `rows`, or null. */
  previous?: (AnswerRow | null)[];
  /**
   * For each time dimension asked for, the period the filters put on it, null at an end they leave
   * open: whole buckets where it is cut into them, `max` the first instant past it. Absent where
   * the question asks for no time. The dataset's restriction is no part of it.
   */
  domains?: Record<string, { min: unknown; max: unknown }>;
  /** The zone the days of the rows begin in. */
  timeZone: string;
}

/** What the reader takes from its own resource's context. */
export type AskingHost = Pick<ResourceContext, "clock" | "log" | "resolveTimeZone" | "zoneAttributes">;

const AUTO_BUCKETS = 300;

const inputInvalid = (message: string) => new InvokeError("ERR_INPUT_INVALID", message);

/**
 * Asks a dataset: the one entry every read of one goes through. It adds the restriction of who
 * asks, refuses what is past the limits, serves and keeps answers in the cache, cuts time into
 * buckets, reads the compared period, works out ratios and running totals, and orders and cuts
 * the rows, all statements of one question under one deadline.
 */
export async function askDataset(
  dataset: Dataset,
  question: DatasetQuestion,
  caller: DatasetCaller,
  host: AskingHost,
  ctx?: InvokeContext,
): Promise<DatasetAnswer> {
  const settings = dataset.settings();
  const asked = readQuestion(computedQuestion(question), settings);
  const calendar = { timeZone: caller.timeZone ?? "UTC", weekStart: caller.weekStart ?? "monday" };
  const filters = [
    ...readFilters(question.filters ?? [], settings, calendar.timeZone, "filter"),
    ...readFilters(caller.filters ?? [], settings, calendar.timeZone, "filter given with the call"),
  ];
  // Its days are the application's: in the caller's zone, whoever asks could move where they begin.
  const restriction = readFilters(
    dataset.restriction(caller.principal),
    settings,
    host.resolveTimeZone([]),
    `The dataset ${settings.name}: filter of its restriction`,
    "ERR_INVALID_VALUE",
  );
  const deadline = new Deadline(host.clock, settings);
  ctx?.cancellation.throwIfCancelled();

  // What an open transaction has written is seen by its caller alone, and may be undone.
  const uncommitted = host.zoneAttributes(ctx).some(({ attributes }) => attributes.atomic !== undefined);
  const cache = settings.cache && !uncommitted ? new AnswerCache(settings.cache, { asked, calendar, filters, restriction }, host.clock, host.log) : undefined;
  let answer = await cache?.get(settings.limits.durationMs, ctx?.cancellation);
  if (!answer) {
    answer = await new Asking(dataset, settings, asked, calendar, filters, restriction, deadline, ctx).answer();
    cache?.set(answer);
  }

  const written = (row: DatasetRow): AnswerRow => {
    const out: AnswerRow = {};
    for (const name of asked.dimensions) out[name] = writeValue(row[name], settings.dimensions[name]);
    for (const name of asked.measures) out[name] = writeValue(row[name], settings.measures[name]);
    return out;
  };
  const domains = Object.entries(answer.domains).map(([name, { min, max }]) => {
    const field = settings.dimensions[name];
    return [name, { min: writeValue(min, field), max: writeValue(max, field) }] as const;
  });
  return {
    rows: answer.rows.map(written),
    ...(answer.previous && { previous: answer.previous.map((row) => row && written(row)) }),
    ...(domains.length > 0 && { domains: Object.fromEntries(domains) }),
    timeZone: calendar.timeZone,
  };
}

/** A question whose names are all the dataset's and whose size its limits allow. */
interface ReadQuestion {
  dimensions: string[];
  measures: string[];
  grains: Record<string, Grain | "auto">;
  sort: Sort[];
  limit?: number;
  comparison?: { dimension: string; offset: Offset };
}

function readQuestion(question: DatasetQuestion, settings: DatasetSettings): ReadQuestion {
  const dimensions = [...new Set(question.dimensions ?? [])];
  const measures = [...new Set(question.measures ?? [])];
  const known = (name: string, of: "dimensions" | "measures") => {
    if (Object.hasOwn(settings[of], name)) return;
    throw inputInvalid(`'${name}' is none of the ${of} of ${settings.name}. It has ${Object.keys(settings[of]).join(", ") || "none"}.`);
  };
  dimensions.forEach((name) => known(name, "dimensions"));
  measures.forEach((name) => known(name, "measures"));
  for (const [what, names] of [["dimensions", dimensions], ["measures", measures]] as const) {
    const maximum = settings.limits[what];
    if (names.length > maximum) {
      throw limitExceeded(what, maximum, `The dataset ${settings.name} takes at most ${maximum} ${what} in one question, and this one names ${names.length}.`);
    }
  }
  const grains: ReadQuestion["grains"] = {};
  for (const [name, grain] of Object.entries(question.grains ?? {})) {
    if (!dimensions.includes(name) || !isTime(settings.dimensions[name])) {
      throw inputInvalid(`'grains' names '${name}', which the question does not group by or which holds no time.`);
    }
    grains[name] = grain;
  }
  const sort = (question.sort ?? []).map(({ property, direction }) => {
    if (dimensions.includes(property) || measures.includes(property)) return { property, direction: direction ?? "ascending" };
    throw inputInvalid(`'sort' names '${property}', which the question does not ask for.`);
  });
  const { comparison, limit } = question;
  if (comparison) {
    known(comparison.dimension, "dimensions");
    const { type } = settings.dimensions[comparison.dimension];
    if (type !== "date" && type !== "instant") throw inputInvalid(`'comparison' names '${comparison.dimension}', which holds no time.`);
    if (type === "instant" && dimensions.includes(comparison.dimension) && !grains[comparison.dimension]) {
      throw inputInvalid(
        `'comparison' names '${comparison.dimension}', which the question groups by as single instants, so nothing stands beside them. Give it a grain, such as 'day'.`,
      );
    }
  }
  return {
    dimensions,
    measures,
    grains,
    sort,
    ...(limit == null ? {} : { limit: Number(limit) }),
    ...(comparison && {
      comparison: { dimension: comparison.dimension, offset: { unit: comparison.offset.unit, count: Number(comparison.offset.count) } },
    }),
  };
}

/** `maximum` is left out for a limit of the source's own, where a number without its unit says nothing. */
const limitExceeded = (limit: string, maximum: number | undefined, message: string, cause?: unknown) =>
  new InvokeError(
    "ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED",
    message,
    { limit, ...(maximum === undefined ? {} : { maximum }) },
    cause === undefined ? undefined : { cause },
  );

/** The one time limit of a question; each of its statements gets what is left. */
class Deadline {
  readonly #endsAt: number;

  constructor(private readonly clock: Clock, private readonly settings: DatasetSettings) {
    this.#endsAt = clock.monotonicNow() + settings.limits.durationMs;
  }

  remainingMs(): number {
    const remaining = this.#endsAt - this.clock.monotonicNow();
    if (remaining <= 0) throw this.passed();
    return remaining;
  }

  passed(): InvokeError {
    const { name, limits } = this.settings;
    return new InvokeError("ERR_SEMANTIC_LAYER_TIMEOUT", `The dataset ${name} did not answer within its limit of ${limits.durationMs / 1000} s.`);
  }
}

/** A time dimension cut into buckets: the grain, and every start with the last one's end. */
interface Axis {
  grain: Grain;
  boundaries: number[];
}

/** One question being worked out. */
class Asking {
  readonly #sourceMeasures: string[];
  readonly #cumulative: string[];

  constructor(
    private readonly dataset: Dataset,
    private readonly settings: DatasetSettings,
    private readonly asked: ReadQuestion,
    private readonly calendar: { timeZone: string; weekStart: WeekStart },
    private readonly filters: readonly DatasetFilter[],
    private readonly restriction: readonly DatasetFilter[],
    private readonly deadline: Deadline,
    private readonly ctx: InvokeContext | undefined,
  ) {
    this.#sourceMeasures = sourceMeasures(asked.measures, settings.measures);
    this.#cumulative = cumulativeMeasures(asked.measures, settings.measures);
  }

  async answer(): Promise<CachedAnswer> {
    const { dimensions, measures, sort, limit, comparison } = this.asked;
    const filters = [...this.filters, ...this.restriction];
    const period = comparison && this.#comparedPeriod(comparison);
    // A compared day is a bucket of its own, so that one only the compared period has gives a row.
    const days = comparison && period && dimensions.includes(comparison.dimension) ? { [comparison.dimension]: "day" as const } : {};
    const axes = await this.#axes(filters, { ...days, ...this.asked.grains });
    const domains = this.#domains(axes);
    // The dataset orders and cuts the rows itself wherever everything that decides is its own.
    const cutByDataset =
      !comparison &&
      this.#cumulative.length === 0 &&
      sort.every(({ property }) => dimensions.includes(property) || this.settings.measures[property].computed === "source");
    const read = await this.#read(filters, axes, cutByDataset ? { sort, ...(limit === undefined ? {} : { limit }) } : { sort: [] });
    if (!comparison) {
      const rows = withDerivedMeasures(read, measures, dimensions, this.settings.measures);
      return { rows: cutByDataset ? rows : this.#cut(rows, (row) => row), domains };
    }
    if (!period) {
      const rows = this.#cut(withDerivedMeasures(read, measures, dimensions, this.settings.measures), (row) => row);
      return { rows, previous: rows.map(() => null), domains };
    }
    const pairs = this.#cut(await this.#compare(read, axes, period, comparison), (pair) => pair.row);
    return { rows: pairs.map(({ row }) => row), previous: pairs.map(({ previous }) => previous), domains };
  }

  /** The buckets of every dimension `grains` cuts, under `filters`: over the data where the filters leave an end open. */
  async #axes(filters: readonly DatasetFilter[], grains: Readonly<Record<string, Grain | "auto">>): Promise<Map<string, Axis>> {
    const axes = new Map<string, Axis>();
    const { limits, name: dataset } = this.settings;
    for (const [dimension, written] of Object.entries(grains)) {
      const { ofDays, ...calendar } = this.#calendarOf(dimension);
      let { from, until } = filteredPeriod(filters, dimension, ofDays);
      if (from === undefined || until === undefined) {
        const found = this.#within(
          await this.dataset.range({ dimension, filters, maxRows: limits.rows, timeoutMs: this.deadline.remainingMs() }, this.ctx),
        ).range;
        from ??= found?.minimum ?? 0;
        until ??= found ? found.maximum + 1 : from;
      }
      const grain = written === "auto" ? finestGrain({ from, until }, calendar, Math.min(AUTO_BUCKETS, limits.timeBuckets), ofDays) : written;
      const boundaries = bucketBoundaries({ from, until }, grain, calendar, limits.timeBuckets);
      if (!boundaries) {
        throw limitExceeded(
          "timeBuckets",
          limits.timeBuckets,
          `The dataset ${dataset} cuts a time into at most ${limits.timeBuckets} buckets, and by ${grain} this period has more.`,
        );
      }
      // The first bucket of year 1 begins with it, wherever the zone or the week began.
      if (boundaries.length > 1 && boundaries[1] > FIRST_INSTANT) boundaries[0] = Math.max(boundaries[0], FIRST_INSTANT);
      axes.set(dimension, { grain, boundaries });
    }
    return axes;
  }

  /** A day has no zone, so its weeks and months are those of its own dates. */
  #calendarOf(dimension: string) {
    const ofDays = this.settings.dimensions[dimension].type === "date";
    return { ofDays, timeZone: ofDays ? "UTC" : this.calendar.timeZone, weekStart: this.calendar.weekStart };
  }

  async #read(
    filters: readonly DatasetFilter[],
    axes: ReadonlyMap<string, { boundaries: readonly number[] }>,
    { sort, limit }: Pick<DatasetReadRequest, "sort" | "limit">,
  ): Promise<readonly DatasetRow[]> {
    const { dimensions } = this.asked;
    // A period of nothing has no bucket to hold a record.
    if ([...axes.values()].some(({ boundaries }) => boundaries.length === 0)) return [];
    if (dimensions.length === 0 && this.#sourceMeasures.length === 0) return [{}];
    const result = await this.dataset.read(
      {
        dimensions: dimensions.map((name) => {
          const axis = axes.get(name);
          return axis ? { name, buckets: axis.boundaries } : { name };
        }),
        measures: this.#sourceMeasures,
        filters,
        sort,
        ...(limit === undefined ? {} : { limit }),
        maxRows: this.settings.limits.rows,
        timeoutMs: this.deadline.remainingMs(),
      },
      this.ctx,
    );
    return this.#within(result).rows;
  }

  #within<R extends { exceeded?: DatasetExceeded; cause?: unknown }>(result: R): R {
    if (result.exceeded === "duration") throw this.deadline.passed();
    if (result.exceeded === "rows") throw this.#tooManyRows();
    if (result.exceeded === "source") throw this.#beyondSource(result.cause);
    return result;
  }

  #beyondSource(cause: unknown): InvokeError {
    return limitExceeded(
      "source",
      undefined,
      `The dataset ${this.settings.name} cannot answer this: it covers more data than its source reads for one question. ` +
        "A shorter period or a narrower filter may fit.",
      cause,
    );
  }

  #tooManyRows(): InvokeError {
    const { name, limits } = this.settings;
    return limitExceeded("rows", limits.rows, `The dataset ${name} reads or answers at most ${limits.rows} rows for one question, and this one needs more.`);
  }

  /** The rows in the order asked, cut at the limit asked, and refused past the dataset's own. */
  #cut<T>(items: readonly T[], rowOf: (item: T) => DatasetRow): T[] {
    const { sort, dimensions, limit } = this.asked;
    const order = rowOrder(sort, dimensions);
    const cut = [...items].sort((left, right) => order(rowOf(left), rowOf(right))).slice(0, limit);
    if (cut.length > this.settings.limits.rows) throw this.#tooManyRows();
    return cut;
  }

  /** The period asked for along a time. The restriction gives none: it narrows what is seen, not what was asked. */
  #askedPeriod(dimension: string) {
    return filteredPeriod(this.filters, dimension, this.#calendarOf(dimension).ofDays);
  }

  /** The period asked for along every time asked for, each end moved outwards to its bucket's. */
  #domains(axes: ReadonlyMap<string, Axis>): CachedAnswer["domains"] {
    const domains: CachedAnswer["domains"] = {};
    for (const dimension of this.asked.dimensions.filter((name) => isTime(this.settings.dimensions[name]))) {
      const { from, until } = this.#askedPeriod(dimension);
      // A period of nothing is no stretch of time to show.
      if (from !== undefined && until !== undefined && from >= until) {
        domains[dimension] = { min: null, max: null };
        continue;
      }
      const grain = axes.get(dimension)?.grain;
      const bucket = (instant: number) => bucketOf(instant, grain!, this.#calendarOf(dimension));
      const min = from === undefined || !grain ? from : Math.max(bucket(from).start, FIRST_INSTANT);
      const max = until === undefined || !grain ? until : bucket(until - 1).end;
      // The end of year 9999 is no instant a row can be past.
      domains[dimension] = { min: min ?? null, max: max === undefined || max >= END_OF_INSTANTS ? null : max };
    }
    return domains;
  }

  /** The period compared with, or none where the filters leave an end open. */
  #comparedPeriod({ dimension, offset }: NonNullable<ReadQuestion["comparison"]>) {
    const { timeZone } = this.#calendarOf(dimension);
    const { from, until } = this.#askedPeriod(dimension);
    if (from === undefined || until === undefined) return undefined;
    return comparedPeriod({ from, until: Math.max(from, until) }, offset, timeZone);
  }

  /** The times the filters on a dimension list, where one does, and only those every other filter on it leaves. */
  #listedTimes(dimension: string): number[] | undefined {
    const own = this.filters.filter((filter) => filter.dimension === dimension);
    const list = own.find((filter) => filter.operator === "in");
    return list && list.value.filter((value) => own.every((filter) => passes(value, filter))).map(Number);
  }

  /** Each row beside its counterpart, a group only the compared period has in a row holding nothing. */
  async #compare(
    current: readonly DatasetRow[],
    axes: ReadonlyMap<string, Axis>,
    period: { from: number; until: number },
    { dimension, offset }: NonNullable<ReadQuestion["comparison"]>,
  ): Promise<{ row: DatasetRow; previous: DatasetRow | null }[]> {
    const { dimensions, measures } = this.asked;
    const { timeZone } = this.#calendarOf(dimension);
    // Listed times move one by one; what lies between them was not asked for.
    const listed = this.#listedTimes(dimension);
    const compares = (
      listed
        ? [{ dimension, operator: "in", value: [...new Set(listed.map((instant) => movedStart(instant, offset, timeZone)))] } as const]
        : [{ dimension, operator: "gte", value: period.from } as const, { dimension, operator: "lt", value: period.until } as const]
    ).map(withinYears);
    const filters = [...this.filters.filter((filter) => filter.dimension !== dimension), ...compares, ...this.restriction];
    const axis = axes.get(dimension);
    // Any other time is cut as it was in the asked period, over the compared one's own records.
    const others = [...axes].filter(([name]) => name !== dimension).map(([name, { grain }]) => [name, grain] as const);
    const comparedAxes = await this.#axes(filters, Object.fromEntries(others));
    /** Where the asked period's own value of `dimension` lies for one of the compared period. */
    let currentOf: (value: FieldValue) => FieldValue | undefined = () => undefined;
    if (axis) {
      const starts = axis.boundaries.slice(0, -1).filter((start, index) => {
        return !listed || listed.some((instant) => start <= instant && instant < axis.boundaries[index + 1]);
      });
      const buckets = comparedBuckets(starts, axis.grain, offset, timeZone, period);
      comparedAxes.set(dimension, { grain: axis.grain, boundaries: buckets.boundaries });
      currentOf = (value) => buckets.currentStart.get(Number(value));
    }

    const compared = withDerivedMeasures(await this.#read(filters, comparedAxes, { sort: [] }), measures, dimensions, this.settings.measures);
    const counterparts = new Map<string, { group: DatasetRow; row: DatasetRow }>();
    for (const row of compared) {
      let group = row;
      if (dimensions.includes(dimension)) {
        const at = currentOf(row[dimension]);
        // What lies in no compared bucket counts in the running totals alone.
        if (at === undefined) continue;
        group = { ...row, [dimension]: at };
      }
      counterparts.set(groupKey(group, dimensions), { group, row });
    }

    const rows: DatasetRow[] = [...current];
    const present = new Set(current.map((row) => groupKey(row, dimensions)));
    for (const [key, { group }] of counterparts) {
      if (present.has(key)) continue;
      const empty: Record<string, FieldValue> = {};
      for (const name of dimensions) empty[name] = group[name];
      for (const name of this.#sourceMeasures) {
        const measure = this.settings.measures[name];
        empty[name] = measure.computed === "source" ? measure.empty : null;
      }
      rows.push(empty);
    }
    return withDerivedMeasures(rows, measures, dimensions, this.settings.measures).map((row) => ({
      row,
      previous: counterparts.get(groupKey(row, dimensions))?.row ?? null,
    }));
  }
}
