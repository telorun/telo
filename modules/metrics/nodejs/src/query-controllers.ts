/**
 * The PromQL invocables over a `Metrics.Source`: `Query` (a declared tree),
 * `Evaluate` and `EvaluateRange` (a tree per call), and the series API —
 * `Series`, `LabelNames`, `LabelValues`, `Metadata`, `Exemplars`.
 */

import {
  RuntimeError, Stream, isInvokeError, celTimestampFromMillis, isCelTimestamp, timestampMillis,
  type InvokeContext, type ResourceContext, type ResourceInstance,
} from "@telorun/sdk";
import type { ExpressionNode, MetricRef, SelectorNode } from "./promql/expression.js";
import { matcherMatches } from "./promql/parser.js";
import { NAME_LABEL } from "./promql/values.js";
import {
  durationMillis, expressionInvalid, instantFloats, queryTooLarge, jsonNumber, rangeFloats, readExpression, selectorsOf,
  type MetricResolver,
} from "./query-engine.js";
import { attributeText, msToNanos, pinnedNames, toRawSeries } from "./stored-series.js";
import { selectorMatchers } from "./promql/evaluator.js";
import { unreducedSelectors } from "./promql/histogram-reduction.js";
import {
  ERR_METRICS_COMPONENT_INVALID, ERR_METRICS_HISTOGRAM_NOT_REDUCED, isMetricsSource, type MetricsSource, type SeriesDescriptor,
} from "./store-contract.js";

interface SourceResource {
  metadata: { name: string };
  source: unknown;
}

function sourceOf(resource: SourceResource, ctx: ResourceContext, kind: string): MetricsSource {
  return ctx.resolveRef(resource.source, isMetricsSource, () => `${kind} "${resource.metadata.name}": 'source'`, "Metrics.Source");
}

function millisOf(value: unknown, where: string): number {
  if (isCelTimestamp(value)) return timestampMillis(value);
  throw expressionInvalid(`${where} is not a timestamp`);
}

const resultStream = (results: { labels: Record<string, string>; value: number }[], required: readonly string[] = []) =>
  new Stream((async function* () {
    for (const r of results) yield { labels: withRequiredLabels(r.labels, required), value: jsonNumber(r.value) };
  })());

/** A sample's labels holding every label its type requires: a stored series has no
 *  attribute recorded as an empty string, so such a label is written back as `""`. */
function withRequiredLabels(labels: Record<string, string>, required: readonly string[]): Record<string, string> {
  const missing = required.filter((name) => !Object.hasOwn(labels, name));
  return missing.length === 0 ? labels : { ...labels, ...Object.fromEntries(missing.map((name) => [name, ""])) };
}

/** The labels the schema a query's tree synthesizes requires. */
function requiredLabelsOf(schema: Record<string, unknown> | undefined): string[] {
  const required = schema?.required;
  return Array.isArray(required) ? required.filter((name): name is string => typeof name === "string") : [];
}

/** What an instrument reference resolves to: its wire name, whether it has buckets, a count and a
 *  sum, and the scope it is created under — absent for an instrument the runtime records. */
interface InstrumentView {
  snapshot(): { name: string };
  type?: string;
  scope?: { name: string; version?: string };
}

const isInstrument = (value: unknown): value is InstrumentView =>
  value !== null && typeof value === "object" && typeof (value as InstrumentView).snapshot === "function"
  && typeof (value as InstrumentView).snapshot().name === "string";

/** Metrics.Query — a tree declared once, evaluated at the instant each call names. */
class MetricsQuery implements ResourceInstance<{ time: unknown }, unknown> {
  constructor(
    private readonly resource: SourceResource & { expr: unknown },
    private readonly ctx: ResourceContext,
    private readonly tree: ExpressionNode,
    private readonly requiredLabels: readonly string[],
  ) {}

  async invoke(inputs: { time: unknown }, invokeCtx?: InvokeContext) {
    const source = sourceOf(this.resource, this.ctx, "Metrics.Query");
    return { samples: resultStream(await instantFloats(source, this.tree, millisOf(inputs.time, "'time'"), invokeCtx), this.requiredLabels) };
  }

  snapshot() {
    return {};
  }
}

export const Query = {
  async create(resource: SourceResource & { expr: unknown }, ctx: ResourceContext) {
    const label = `Metrics.Query "${resource.metadata.name}"`;
    const referenced: { where: string; instrument: InstrumentView }[] = [];
    const resolve: MetricResolver = (metric, where) => {
      if (typeof metric === "string") return metric;
      const instrument = ctx.resolveRef(metric, isInstrument, () => `${label}: '${where}'`, "Metrics.Instrument");
      referenced.push({ where, instrument });
      const scope = instrument.scope;
      const ref: MetricRef = { name: instrument.snapshot().name, ...(scope ? { scope } : {}) };
      return ref;
    };
    let tree: ExpressionNode;
    try {
      tree = readExpression(resource.expr, resolve);
    } catch (error) {
      if (!isInvokeError(error)) throw error;
      throw new RuntimeError(error.code as never, `${label}: ${error.message}`);
    }
    const unreduced = unreducedSelectors(tree);
    for (const selector of selectorsOf(tree)) {
      if (typeof selector.metric !== "object") continue;
      const entry = referenced.find((c) => c.instrument.snapshot().name === (selector.metric as MetricRef).name);
      if (entry?.instrument.type === "histogram" && unreduced.has(selector)) {
        throw new RuntimeError(
          ERR_METRICS_HISTOGRAM_NOT_REDUCED as never,
          `${label}: '${entry.where}' reads the histogram ${JSON.stringify(selector.metric.name)} whole, and nothing above it turns it into a number. ` +
            "Read a 'component', or apply a function such as histogram_quantile or histogram_count.",
        );
      }
      if (selector.component !== undefined && entry && entry.instrument.type !== "histogram") {
        throw new RuntimeError(
          ERR_METRICS_COMPONENT_INVALID as never,
          `${label}: '${entry.where}' names ${JSON.stringify((selector.metric as MetricRef).name)}, which has no ${selector.component}: only a histogram has buckets, a count and a sum`,
        );
      }
    }
    const synthesized = ctx.resolveSynthesizedSchema?.bind(ctx);
    if (!synthesized) {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${label}: this host cannot read synthesized schemas, which giving each sample the labels its type requires needs.`,
      );
    }
    return new MetricsQuery(resource, ctx, tree, requiredLabelsOf(synthesized("/expr")));
  },
};

class MetricsEvaluate implements ResourceInstance<{ time: unknown; expr: unknown }, unknown> {
  constructor(private readonly resource: SourceResource, private readonly ctx: ResourceContext) {}

  async invoke(inputs: { time: unknown; expr: unknown }, invokeCtx?: InvokeContext) {
    const source = sourceOf(this.resource, this.ctx, "Metrics.Evaluate");
    const tree = readExpression(inputs.expr);
    return { samples: resultStream(await instantFloats(source, tree, millisOf(inputs.time, "'time'"), invokeCtx)) };
  }

  snapshot() {
    return {};
  }
}

export const Evaluate = {
  create: async (resource: SourceResource, ctx: ResourceContext) => new MetricsEvaluate(resource, ctx),
};

interface RangeInputs { start: unknown; end: unknown; step: unknown; expr: unknown }

class MetricsEvaluateRange implements ResourceInstance<RangeInputs, unknown> {
  constructor(private readonly resource: SourceResource, private readonly ctx: ResourceContext) {}

  async invoke(inputs: RangeInputs, invokeCtx?: InvokeContext) {
    const source = sourceOf(this.resource, this.ctx, "Metrics.EvaluateRange");
    const tree = readExpression(inputs.expr);
    const series = await rangeFloats(
      source, tree, millisOf(inputs.start, "'start'"), millisOf(inputs.end, "'end'"), durationMillis(inputs.step, "'step'"), invokeCtx,
    );
    return {
      series: series.map((s) => ({
        labels: s.labels,
        points: s.points.map((p) => ({ time: celTimestampFromMillis(p.time), value: jsonNumber(p.value) })),
      })),
    };
  }

  snapshot() {
    return {};
  }
}

export const EvaluateRange = {
  create: async (resource: SourceResource, ctx: ResourceContext) => new MetricsEvaluateRange(resource, ctx),
};

interface WindowInputs { match?: unknown[]; start?: unknown; end?: unknown }

/** The window a series-API call reads: `end` defaults to now, `start` to the epoch. */
function windowOf(inputs: WindowInputs, ctx: ResourceContext): [number, number] {
  const end = inputs.end === undefined ? timestampMillis(ctx.now()) : millisOf(inputs.end, "'end'");
  const start = inputs.start === undefined ? 0 : millisOf(inputs.start, "'start'");
  if (end < start) throw expressionInvalid("'end' is before 'start'");
  return [start, end];
}

function matchSelectors(match: unknown[] | undefined): SelectorNode[] {
  return (match ?? [{ matchers: [{ label: NAME_LABEL, op: "=~", value: ".+" }] }]).map((m, i) => {
    const node = readExpression(m, undefined, `match[${i}]`);
    if (typeof node !== "object" || !selectorsOf(node).includes(node as SelectorNode)) {
      throw expressionInvalid(`match[${i}] must be a selector`);
    }
    return node as SelectorNode;
  });
}

/** Every label set with a sample in the window, as PromQL sees it (components included). */
export async function seriesInWindow(source: MetricsSource, selectors: SelectorNode[], start: number, end: number, invokeCtx?: InvokeContext) {
  const limits = source.limits();
  const seen = new Map<string, Record<string, string>>();
  for (const selector of selectors) {
    const matchers = selectorMatchers(selector);
    const result = await source.readPoints({
      names: pinnedNames(matchers),
      matchers: matchers.filter((m) => m.label !== NAME_LABEL),
      startUnixNano: msToNanos(start - 1),
      endUnixNano: msToNanos(end),
      maxSeries: limits.maxSeries,
      maxPoints: limits.maxSamples,
    }, invokeCtx);
    if (result.exceeded) {
      throw queryTooLarge(`the request reads more than the source's ${result.exceeded === "series" ? "maxSeries" : "maxSamples"}`);
    }
    for (const raw of result.series.flatMap(toRawSeries)) {
      if (raw.samples.length === 0) continue;
      if (!matchers.every((m) => matcherMatches(m, raw.labels[m.label] ?? ""))) continue;
      seen.set(JSON.stringify(Object.entries(raw.labels).sort()), { ...raw.labels });
    }
  }
  return [...seen.values()];
}

function seriesApi<I extends WindowInputs, O>(kind: string, answer: (labelsets: Record<string, string>[], inputs: I) => O) {
  return {
    create: async (resource: SourceResource, ctx: ResourceContext) => ({
      async invoke(inputs: I, invokeCtx?: InvokeContext) {
        const source = sourceOf(resource, ctx, kind);
        const [start, end] = windowOf(inputs, ctx);
        return answer(await seriesInWindow(source, matchSelectors(inputs.match), start, end, invokeCtx), inputs);
      },
      snapshot: () => ({}),
    }) as ResourceInstance<I, O>,
  };
}

const byLabels = (a: Record<string, string>, b: Record<string, string>) =>
  JSON.stringify(Object.entries(a).sort()) < JSON.stringify(Object.entries(b).sort()) ? -1 : 1;

export const Series = seriesApi("Metrics.Series", (labelsets) => ({ series: labelsets.sort(byLabels) }));

export const LabelNames = seriesApi("Metrics.LabelNames", (labelsets) =>
  ({ names: [...new Set(labelsets.flatMap((l) => Object.keys(l)))].sort() }));

export const LabelValues = seriesApi<WindowInputs & { label: string }, { values: string[] }>("Metrics.LabelValues", (labelsets, inputs) =>
  ({ values: [...new Set(labelsets.map((l) => l[inputs.label]).filter((v): v is string => v !== undefined))].sort() }));

/** Prometheus' metric type for an OTLP metric. */
function promType(series: SeriesDescriptor): string {
  switch (series.type) {
    case "sum": return series.isMonotonic ? "counter" : "gauge";
    case "gauge": return "gauge";
    case "summary": return "summary";
    default: return "histogram";
  }
}

/** Every metric the source holds (or the one named), by name with its distinct type, help and unit, up to `limit` metrics. */
export async function metadataOf(
  source: MetricsSource,
  now: number,
  inputs: { metric?: string; limit?: number },
  invokeCtx?: InvokeContext,
): Promise<Record<string, { type: string; help: string; unit: string }[]>> {
  const limits = source.limits();
  const result = await source.listSeries({
    names: inputs.metric === undefined ? undefined : [inputs.metric],
    matchers: [],
    startUnixNano: 0n,
    endUnixNano: msToNanos(now),
    maxSeries: limits.maxSeries,
  }, invokeCtx);
  if (result.exceeded) throw queryTooLarge("the request lists more than the source's maxSeries series");
  const out: Record<string, { type: string; help: string; unit: string }[]> = {};
  for (const s of result.series) {
    const entry = { type: promType(s), help: s.description, unit: s.unit };
    const list = (out[s.name] ??= []);
    if (!list.some((e) => e.type === entry.type && e.help === entry.help && e.unit === entry.unit)) list.push(entry);
  }
  const names = Object.keys(out).sort();
  const kept = inputs.limit === undefined || inputs.limit < 0 ? names : names.slice(0, inputs.limit);
  return Object.fromEntries(kept.map((n) => [n, out[n]!]));
}

export const Metadata = {
  create: async (resource: SourceResource, ctx: ResourceContext) => ({
    async invoke(inputs: { metric?: string; limit?: number }, invokeCtx?: InvokeContext) {
      const source = sourceOf(resource, ctx, "Metrics.Metadata");
      return metadataOf(source, timestampMillis(ctx.now()), inputs, invokeCtx);
    },
    snapshot: () => ({}),
  }) as ResourceInstance,
};

export interface ExemplarEntry {
  labels: Record<string, string>;
  value: number;
  /** Milliseconds since the epoch. */
  timeMs: number;
}

/** The exemplars of every series a tree's selectors read in `[startMs, endMs]`, grouped by series. */
export async function exemplarsOf(
  source: MetricsSource,
  tree: ExpressionNode,
  startMs: number,
  endMs: number,
  invokeCtx?: InvokeContext,
): Promise<{ seriesLabels: Record<string, string>; exemplars: ExemplarEntry[] }[]> {
  const limits = source.limits();
  const out = new Map<string, { seriesLabels: Record<string, string>; exemplars: ExemplarEntry[] }>();
  for (const selector of selectorsOf(tree)) {
    const matchers = selectorMatchers(selector);
    const result = await source.readPoints({
      names: pinnedNames(matchers),
      matchers: matchers.filter((m) => m.label !== NAME_LABEL),
      startUnixNano: msToNanos(startMs - 1),
      endUnixNano: msToNanos(endMs),
      maxSeries: limits.maxSeries,
      maxPoints: limits.maxSamples,
    }, invokeCtx);
    if (result.exceeded) throw queryTooLarge(`the request reads more than the source's ${result.exceeded === "series" ? "maxSeries" : "maxSamples"}`);
    for (const stored of result.series) {
      const seriesLabels: Record<string, string> = { ...toRawSeries(stored)[0]!.labels, [NAME_LABEL]: stored.name };
      if (!matchers.filter((m) => m.label !== NAME_LABEL).every((m) => matcherMatches(m, seriesLabels[m.label] ?? ""))) continue;
      const key = JSON.stringify(Object.entries(seriesLabels).sort());
      for (const point of stored.points) {
        for (const e of point.exemplars) {
          const entry = out.get(key) ?? { seriesLabels, exemplars: [] as ExemplarEntry[] };
          out.set(key, entry);
          const labels: Record<string, string> = { trace_id: e.traceId, span_id: e.spanId };
          for (const [k, v] of Object.entries(e.filteredAttributes ?? {})) labels[k] = attributeText(v);
          entry.exemplars.push({ labels, value: e.value, timeMs: Number(e.timeUnixNano / 1_000_000n) });
        }
      }
    }
  }
  return [...out.values()];
}

export const Exemplars = {
  create: async (resource: SourceResource, ctx: ResourceContext) => ({
    async invoke(inputs: { expr: unknown; start: unknown; end: unknown }, invokeCtx?: InvokeContext) {
      const source = sourceOf(resource, ctx, "Metrics.Exemplars");
      const found = await exemplarsOf(source, readExpression(inputs.expr), millisOf(inputs.start, "'start'"), millisOf(inputs.end, "'end'"), invokeCtx);
      return {
        series: found.map(({ seriesLabels, exemplars }) => ({
          seriesLabels,
          exemplars: exemplars.map((e) => ({ labels: e.labels, value: jsonNumber(e.value), time: celTimestampFromMillis(e.timeMs) })),
        })),
      };
    },
    snapshot: () => ({}),
  }) as ResourceInstance,
};
