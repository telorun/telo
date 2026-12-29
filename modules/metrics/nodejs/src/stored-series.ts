/**
 * OTLP points as a store holds them → the samples PromQL evaluates. Sums and
 * gauges become floats (a delta sum a running total), an explicit histogram a
 * native histogram with custom buckets plus its classic `_bucket` / `_count` /
 * `_sum` series, an exponential histogram a native histogram, a summary its
 * `quantile` series plus `_count` / `_sum`.
 */

import type {
  AnyValue, ExponentialHistogramDataPoint, HistogramDataPoint, InvokeContext, NumberDataPoint,
} from "@telorun/sdk";
import type { SampleReader } from "./promql/evaluator.js";
import type { Matcher } from "./promql/expression.js";
import { CUSTOM_BUCKETS_SCHEMA, FloatHistogram } from "./promql/native-histogram.js";
import { formatFloat } from "./promql/aggregation.js";
import { NAME_LABEL, type RawSample, type RawSeries } from "./promql/values.js";
import {
  boundsSourceReads,
  type MetricsSource,
  type SeriesDescriptor,
  type StoredPoint,
  type StoredSeries,
  type SummaryDataPoint,
} from "./store-contract.js";

export const SCOPE_NAME_LABEL = "otel_scope_name";
export const SCOPE_VERSION_LABEL = "otel_scope_version";

export function attributeText(value: AnyValue): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (value === null || value === undefined) return "";
  return JSON.stringify(value, (k, v) => (typeof v === "bigint" ? v.toString() : v));
}

/** Label names a series' own attributes may not take: the view fills them from the series. */
export const RESERVED_LABEL_NAMES = [NAME_LABEL, "job", "instance", SCOPE_NAME_LABEL, SCOPE_VERSION_LABEL] as const;
const RESERVED_LABELS: ReadonlySet<string> = new Set(RESERVED_LABEL_NAMES);

/** `le` is a histogram's own label as well. */
export function isReservedLabel(name: string, type?: SeriesDescriptor["type"]): boolean {
  return RESERVED_LABELS.has(name) || (type === "histogram" && name === "le");
}

/**
 * The labels a series is matched by: every attribute as text, its target (`job`,
 * `instance`) and its instrumentation scope. An attribute named like a label the view
 * fills (`isReservedLabel`) appears as `exported_<name>`, and a label with no text is absent.
 */
export function seriesLabelView(
  series: Pick<SeriesDescriptor, "attributes" | "scope" | "job" | "instance"> & { type?: SeriesDescriptor["type"] },
): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(series.attributes)) {
    const text = attributeText(value);
    if (text !== "") labels[isReservedLabel(key, series.type) ? `exported_${key}` : key] = text;
  }
  const own: [string, string | undefined][] = [
    [SCOPE_NAME_LABEL, series.scope.name],
    [SCOPE_VERSION_LABEL, series.scope.version],
    ["job", series.job],
    ["instance", series.instance],
  ];
  for (const [name, text] of own) if (text) labels[name] = text;
  return labels;
}

const nanosToMs = (t: bigint) => Number(t / 1_000_000n);
/** When a point's counter started; OTLP spells an unknown start as zero or the point's own instant. */
const startedAt = ({ startTimeUnixNano, timeUnixNano }: { startTimeUnixNano: bigint; timeUnixNano: bigint }) =>
  startTimeUnixNano > 0n && startTimeUnixNano < timeUnixNano ? { start: nanosToMs(startTimeUnixNano) } : {};
export const msToNanos = (t: number) => BigInt(Math.floor(t)) * 1_000_000n;

const COMPONENT_SUFFIXES = ["_bucket", "_count", "_sum"] as const;

/** The metric names a series name may be read from: itself, and the histogram or summary its component suffix names. */
export function candidateNames(name: string): string[] {
  const out = [name];
  for (const suffix of COMPONENT_SUFFIXES) if (name.endsWith(suffix) && name.length > suffix.length) out.push(name.slice(0, -suffix.length));
  return out;
}

/** Every series PromQL sees for one stored series. */
export function toRawSeries(series: StoredSeries): RawSeries[] {
  const base = { ...seriesLabelView(series) };
  const named = (name: string, extra: Record<string, string> = {}) => ({ ...base, ...extra, [NAME_LABEL]: name });
  const delta = series.temporality === "delta";
  switch (series.type) {
    case "gauge":
      return [{ labels: named(series.name), samples: (series.points as NumberDataPoint[]).map((p) => ({ t: nanosToMs(p.timeUnixNano), f: p.value })) }];
    case "sum": {
      let total = 0;
      return [{
        labels: named(series.name),
        samples: (series.points as NumberDataPoint[]).map((p) => {
          total = delta ? total + p.value : p.value;
          return { t: nanosToMs(p.timeUnixNano), f: total, ...startedAt(p), ...(delta ? { added: p.value } : {}) };
        }),
      }];
    }
    case "histogram": return explicitHistogram(series, named, delta);
    case "exponentialHistogram": return exponentialHistogram(series, named, delta);
    case "summary": return summary(series, named);
  }
}

type Namer = (name: string, extra?: Record<string, string>) => Record<string, string>;

function explicitHistogram(series: StoredSeries, named: Namer, delta: boolean): RawSeries[] {
  const points = series.points as HistogramDataPoint[];
  const native: RawSample[] = [];
  const count: RawSample[] = [];
  const sum: RawSample[] = [];
  const buckets = new Map<string, RawSample[]>();
  let running: FloatHistogram | undefined;
  let previousStart: bigint | undefined;
  for (const p of points) {
    const t = nanosToMs(p.timeUnixNano);
    let h = new FloatHistogram(CUSTOM_BUCKETS_SCHEMA, 0, 0, p.count, p.sum);
    h.customValues = [...p.explicitBounds];
    p.bucketCounts.forEach((c, i) => { if (c !== 0) h.positive.set(i, c); });
    const own = delta ? h : undefined;
    if (delta) {
      running = running && running.customValues!.join() === h.customValues.join() ? running.add(h) : h;
      h = running.copy();
    } else if (previousStart !== undefined && p.startTimeUnixNano !== previousStart) h.counterResetHint = "reset";
    previousStart = p.startTimeUnixNano;
    const start = startedAt(p);
    const added = <T>(value: T) => (own ? { added: value } : {});
    native.push({ t, h, ...start, ...added(own!) });
    count.push({ t, f: h.count, ...start, ...added(p.count) });
    sum.push({ t, f: h.sum, ...start, ...added(p.sum) });
    let cumulative = 0;
    let pointCumulative = 0;
    const bounds = [...h.customValues!, Infinity];
    bounds.forEach((bound, i) => {
      cumulative += h.positive.get(i) ?? 0;
      const le = formatFloat(bound);
      if (!buckets.has(le)) buckets.set(le, []);
      pointCumulative += own?.positive.get(i) ?? 0;
      buckets.get(le)!.push({ t, f: cumulative, ...start, ...added(pointCumulative) });
    });
  }
  return [
    { labels: named(series.name), samples: native },
    { labels: named(`${series.name}_count`), samples: count },
    { labels: named(`${series.name}_sum`), samples: sum },
    ...[...buckets].map(([le, samples]) => ({ labels: named(`${series.name}_bucket`, { le }), samples })),
  ];
}

function exponentialHistogram(series: StoredSeries, named: Namer, delta: boolean): RawSeries[] {
  const points = series.points as ExponentialHistogramDataPoint[];
  let running: FloatHistogram | undefined;
  let previousStart: bigint | undefined;
  const samples = points.map((p) => {
    let h = new FloatHistogram(p.scale, 0, p.zeroCount, p.count, p.sum);
    // OTLP bucket k covers (base^k, base^(k+1)]; Prometheus bucket i covers (base^(i-1), base^i].
    p.positive.bucketCounts.forEach((c, i) => { if (c !== 0) h.positive.set(p.positive.offset + i + 1, c); });
    p.negative.bucketCounts.forEach((c, i) => { if (c !== 0) h.negative.set(p.negative.offset + i + 1, c); });
    const own = delta ? h : undefined;
    if (delta) {
      running = running ? running.add(h) : h.copy();
      h = running.copy();
    } else if (previousStart !== undefined && p.startTimeUnixNano !== previousStart) h.counterResetHint = "reset";
    previousStart = p.startTimeUnixNano;
    return { t: nanosToMs(p.timeUnixNano), h, ...startedAt(p), ...(own ? { added: own } : {}) };
  });
  return [{ labels: named(series.name), samples }];
}

function summary(series: StoredSeries, named: Namer): RawSeries[] {
  const points = series.points as SummaryDataPoint[];
  const quantiles = new Map<string, RawSample[]>();
  for (const p of points) {
    const t = nanosToMs(p.timeUnixNano);
    for (const q of p.quantiles) {
      const key = formatFloat(q.quantile);
      if (!quantiles.has(key)) quantiles.set(key, []);
      quantiles.get(key)!.push({ t, f: q.value });
    }
  }
  return [
    ...[...quantiles].map(([quantile, samples]) => ({ labels: named(series.name, { quantile }), samples })),
    { labels: named(`${series.name}_count`), samples: points.map((p) => ({ t: nanosToMs(p.timeUnixNano), f: p.count })) },
    { labels: named(`${series.name}_sum`), samples: points.map((p) => ({ t: nanosToMs(p.timeUnixNano), f: p.sum })) },
  ];
}

export class SourceLimitExceeded extends Error {
  constructor(readonly limit: "series" | "points" | "duration", message: string) {
    super(message);
  }
}

/** The names a selector's `__name__` matchers pin, or `undefined` when they pin none. */
export function pinnedNames(matchers: Matcher[]): string[] | undefined {
  const equal = matchers.find((m) => m.label === NAME_LABEL && m.op === "=");
  return equal ? candidateNames(equal.value) : undefined;
}

/**
 * The evaluator's reader over a `MetricsSource`, bounded by the source's limits. With
 * `timeoutMs`, each read ends at that limit, which takes a source that {@link boundsSourceReads}.
 */
export function sourceReader(source: MetricsSource, ctx?: InvokeContext, timeoutMs?: number): SampleReader {
  const limits = source.limits();
  return {
    async select(matchers, start, end): Promise<RawSeries[]> {
      const request = {
        names: pinnedNames(matchers),
        matchers: matchers.filter((m) => m.label !== NAME_LABEL),
        startUnixNano: msToNanos(start - 1),
        endUnixNano: msToNanos(end),
        maxSeries: limits.maxSeries,
        maxPoints: limits.maxSamples,
      };
      let result;
      if (timeoutMs === undefined) result = await source.readPoints(request, ctx);
      else if (boundsSourceReads(source)) result = await source.readPointsWithin(request, timeoutMs, ctx);
      else throw new Error("The metrics source cannot end a read at a time limit.");
      if (result.exceeded === "duration") throw new SourceLimitExceeded("duration", "the read ran past its time limit");
      if (result.exceeded) {
        throw new SourceLimitExceeded(result.exceeded, result.exceeded === "series"
          ? `the query reads more than the source's maxSeries (${limits.maxSeries}) series`
          : `the query reads more than the source's maxSamples (${limits.maxSamples}) samples`);
      }
      return result.series.flatMap(toRawSeries);
    },
  };
}

export type { StoredPoint };
