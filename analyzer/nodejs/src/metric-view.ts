import type { MetricInstrumentType } from "@telorun/sdk";

/**
 * The reader of a `metrics.views[]` entry (`kernel/specs/metrics.md` §4) and the
 * instruments the runtime records itself — one reader for `telo check`
 * (`METRIC_VIEW_INVALID`) and the kernel's load (`ERR_METRIC_VIEW_INVALID`).
 */

/** The aggregations of the `MetricAggregation` fragment, in its order. */
export const METRIC_AGGREGATIONS = [
  "drop",
  "sum",
  "lastValue",
  "explicitBucketHistogram",
  "base2ExponentialBucketHistogram",
] as const;

export type MetricAggregationKey = (typeof METRIC_AGGREGATIONS)[number];

/** The instrumentation scope the runtime records its own instruments under. */
export const RUNTIME_METER_SCOPE = "telo";

/** The prefix no instrument but the runtime's may use. */
export const RUNTIME_INSTRUMENT_PREFIX = "telo.";

export interface RuntimeInstrument {
  name: string;
  type: MetricInstrumentType;
  unit: string;
  description: string;
}

/** Bucket bounds of `telo.dispatch.duration`, in seconds. */
export const DISPATCH_DURATION_BOUNDARIES: readonly number[] = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
];

/** Every instrument the runtime records, under {@link RUNTIME_METER_SCOPE}. */
export const RUNTIME_INSTRUMENTS: readonly RuntimeInstrument[] = [
  { name: "telo.dispatch.duration", type: "histogram", unit: "s", description: "Duration of each dispatch." },
  { name: "telo.dispatch.active", type: "upDownCounter", unit: "{dispatch}", description: "Dispatches in flight." },
  { name: "telo.sink.dropped", type: "counter", unit: "{record}", description: "Records, spans and metric points a sink dropped." },
  { name: "process.cpu.time", type: "observableCounter", unit: "s", description: "Total CPU seconds broken down by mode." },
  { name: "process.memory.usage", type: "observableUpDownCounter", unit: "By", description: "The amount of physical memory in use." },
  { name: "process.memory.virtual", type: "observableUpDownCounter", unit: "By", description: "The amount of committed virtual memory." },
  { name: "process.thread.count", type: "observableUpDownCounter", unit: "{thread}", description: "Process threads count." },
  {
    name: "process.open_file_descriptor.count",
    type: "observableUpDownCounter",
    unit: "{file_descriptor}",
    description: "Number of file descriptors in use by the process.",
  },
  { name: "process.uptime", type: "observableGauge", unit: "s", description: "The time the process has been running." },
];

/** The instrument kinds each aggregation applies to. */
const AGGREGATION_TAKES: Record<MetricAggregationKey, readonly MetricInstrumentType[]> = {
  drop: ["counter", "upDownCounter", "histogram", "gauge", "observableCounter", "observableUpDownCounter", "observableGauge"],
  sum: ["counter", "upDownCounter", "histogram", "observableCounter", "observableUpDownCounter"],
  lastValue: ["gauge", "observableGauge"],
  explicitBucketHistogram: ["counter", "histogram"],
  base2ExponentialBucketHistogram: ["counter", "histogram"],
};

const INSTRUMENT_WORDS: Record<MetricInstrumentType, string> = {
  counter: "a counter",
  upDownCounter: "an up-down counter",
  histogram: "a histogram",
  gauge: "a gauge",
  observableCounter: "an observable counter",
  observableUpDownCounter: "an observable up-down counter",
  observableGauge: "an observable gauge",
};

/** The default aggregation of an instrument kind. */
export function defaultAggregationOf(type: MetricInstrumentType): MetricAggregationKey {
  if (type === "histogram") return "explicitBucketHistogram";
  if (type === "gauge" || type === "observableGauge") return "lastValue";
  return "sum";
}

/** Why `aggregation` cannot aggregate an instrument of `type`, or undefined when it can. */
export function aggregationRefusal(aggregation: MetricAggregationKey, type: MetricInstrumentType): string | undefined {
  if (AGGREGATION_TAKES[aggregation].includes(type)) return undefined;
  const fits = METRIC_AGGREGATIONS.filter((key) => AGGREGATION_TAKES[key].includes(type));
  return `aggregation '${aggregation}' cannot aggregate ${INSTRUMENT_WORDS[type]}: use one of ${fits.join(", ")}`;
}

/** A view's one aggregation key, when it holds exactly one known key. */
export function viewAggregationKey(view: Record<string, unknown>): MetricAggregationKey | undefined {
  const aggregation = view.aggregation;
  if (!isPlainObject(aggregation)) return undefined;
  const keys = Object.keys(aggregation).filter((key): key is MetricAggregationKey =>
    (METRIC_AGGREGATIONS as readonly string[]).includes(key),
  );
  return keys.length === 1 && Object.keys(aggregation).length === 1 ? keys[0] : undefined;
}

/** True when `pattern` (with `*` any run, `?` one character) matches `name`. */
export function instrumentPatternMatches(pattern: string, name: string): boolean {
  if (!/[*?]/.test(pattern)) return pattern === name;
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${source}$`).test(name);
}

/** True when a view selects an instrument of `name` recorded under `scope`. */
export function viewSelects(view: Record<string, unknown>, name: string, scope: string): boolean {
  if (typeof view.instrument !== "string" || !instrumentPatternMatches(view.instrument, name)) return false;
  return typeof view.scope !== "string" || view.scope === scope;
}

export interface MetricViewProblem {
  /** Below the view: `aggregation`, `aggregation.explicitBucketHistogram.boundaries`, `name`. */
  path: string;
  message: string;
}

/**
 * Every reason a view cannot be applied, read off its literal values — a value
 * an expression computes is judged where it is evaluated. An instrument the
 * runtime records is judged against the aggregation the view names; one a
 * controller creates is judged when it is created.
 */
export function metricViewProblems(view: unknown): MetricViewProblem[] {
  if (!isPlainObject(view)) return [];
  const problems: MetricViewProblem[] = [];
  const instrument = view.instrument;
  if (typeof view.name === "string" && typeof instrument === "string" && /[*?]/.test(instrument)) {
    problems.push({
      path: "name",
      message: `renames the stream to '${view.name}', but its instrument selector '${instrument}' may match more than one instrument: name one instrument, or drop 'name'`,
    });
  }
  const aggregation = view.aggregation;
  if (!isPlainObject(aggregation)) return problems;
  const keys = Object.keys(aggregation);
  if (keys.length !== 1) {
    problems.push({
      path: "aggregation",
      message:
        keys.length === 0
          ? `names no aggregation: write exactly one of ${METRIC_AGGREGATIONS.join(", ")}, or leave 'aggregation' out to keep the instrument's default`
          : `names ${keys.length} aggregations (${keys.join(", ")}): a view takes exactly one`,
    });
    return problems;
  }
  const histogram = aggregation.explicitBucketHistogram;
  const boundaries = isPlainObject(histogram) ? histogram.boundaries : undefined;
  if (Array.isArray(boundaries) && boundaries.every((bound) => typeof bound === "number")) {
    const at = boundaries.findIndex((bound, index) => index > 0 && !(bound > (boundaries[index - 1] as number)));
    if (at > 0) {
      problems.push({
        path: `aggregation.explicitBucketHistogram.boundaries[${at}]`,
        message: `bucket boundaries must be strictly increasing, but ${boundaries[at]} follows ${boundaries[at - 1]}`,
      });
    }
  }
  const key = viewAggregationKey(view);
  if (key !== undefined && typeof instrument === "string") {
    for (const runtime of RUNTIME_INSTRUMENTS) {
      if (!viewSelects(view, runtime.name, RUNTIME_METER_SCOPE)) continue;
      const refusal = aggregationRefusal(key, runtime.type);
      if (refusal) problems.push({ path: "aggregation", message: `selects '${runtime.name}': ${refusal}` });
    }
  }
  return problems;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
