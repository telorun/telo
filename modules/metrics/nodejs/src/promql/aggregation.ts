/** PromQL's aggregation operators, as Prometheus 3's engine computes them. */

import type { AggregateNode } from "./expression.js";
import { labelsHash } from "./labels-hash.js";
import { IncompatibleHistogramsError, histogramString, kahanSumInc, type FloatHistogram } from "./native-histogram.js";
import { NAME_LABEL, PromqlEvaluationError, labelsKey, onlyLabels, withoutLabels, type Labels, type Sample, type Value } from "./values.js";

const MAX_UINT64 = 18446744073709551615;

export function groupingLabels(node: AggregateNode, labels: Labels): Record<string, string> {
  if (node.without) return withoutLabels(labels, [NAME_LABEL, ...node.without]);
  return onlyLabels(labels, node.by ?? []);
}

interface Group {
  labels: Record<string, string>;
  samples: Sample[];
}

function groupSamples(node: AggregateNode, samples: Sample[], labelsOf = (s: Sample) => groupingLabels(node, s.labels)): Group[] {
  const groups = new Map<string, Group>();
  for (const s of samples) {
    const labels = labelsOf(s);
    const key = labelsKey(labels);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { labels, samples: [] });
    group.samples.push(s);
  }
  return [...groups.values()];
}

function scalarParam(param: Value | undefined, op: string): number {
  if (!param || param.type !== "scalar") throw new PromqlEvaluationError(`${op} needs a scalar parameter`);
  return param.value;
}

export function aggregate(node: AggregateNode, param: Value | undefined, samples: Sample[]): Sample[] {
  switch (node.aggregate) {
    case "topk": case "bottomk": case "limitk": case "limit_ratio":
      return aggregateK(node, param, samples);
    case "count_values": return countValues(node, param, samples);
  }
  const q = node.aggregate === "quantile" ? scalarParam(param, "quantile") : 0;
  const out: Sample[] = [];
  for (const group of groupSamples(node, samples)) {
    const value = aggregateGroup(node.aggregate, group.samples, q);
    if (value) out.push({ labels: group.labels, f: value.f, h: value.h, t: 0, dropName: group.samples[0]!.dropName });
  }
  return out;
}

function aggregateGroup(op: string, samples: Sample[], q: number): { f: number; h?: FloatHistogram } | undefined {
  const floats = samples.filter((s) => !s.h).map((s) => s.f);
  const histograms = samples.filter((s) => s.h).map((s) => s.h!);
  switch (op) {
    case "sum": {
      if (floats.length > 0 && histograms.length > 0) return undefined;
      if (histograms.length > 0) {
        try {
          return { f: 0, h: histograms.slice(1).reduce((acc, h) => acc.add(h), histograms[0]!.copy()) };
        } catch (error) {
          if (error instanceof IncompatibleHistogramsError) return undefined;
          throw error;
        }
      }
      let sum = 0;
      let c = 0;
      for (const f of floats) [sum, c] = kahanSumInc(f, sum, c);
      return { f: sum + c };
    }
    case "avg": {
      if (floats.length > 0 && histograms.length > 0) return undefined;
      if (histograms.length > 0) {
        try {
          let mean = histograms[0]!.copy();
          for (let i = 1; i < histograms.length; i++) {
            const n = i + 1;
            mean = mean.add(histograms[i]!.div(n).sub(mean.div(n)));
          }
          return { f: 0, h: mean };
        } catch (error) {
          if (error instanceof IncompatibleHistogramsError) return undefined;
          throw error;
        }
      }
      return { f: floatMean(floats) };
    }
    case "count": return { f: samples.length };
    case "group": return { f: 1 };
    case "min": case "max": {
      if (floats.length === 0) return undefined;
      let v = floats[0]!;
      for (const f of floats.slice(1)) {
        if (op === "max" ? v < f || Number.isNaN(v) : v > f || Number.isNaN(v)) v = f;
      }
      return { f: v };
    }
    case "stddev": case "stdvar": {
      if (floats.length === 0) return undefined;
      let count = 1;
      let mean = floats[0]!;
      let value = Number.isFinite(floats[0]!) ? 0 : NaN;
      for (const f of floats.slice(1)) {
        count++;
        const delta = f - mean;
        mean += delta / count;
        value += delta * (f - mean);
      }
      return { f: op === "stdvar" ? value / count : Math.sqrt(value / count) };
    }
    case "quantile":
      if (floats.length === 0) return undefined;
      return { f: quantile(q, floats) };
  }
  throw new PromqlEvaluationError(`unknown aggregation ${op}`);
}

/** Prometheus' mean: a Kahan sum, switching to an incremental mean once the sum overflows. */
export function floatMean(values: number[]): number {
  let sum = values[0]!;
  let c = 0;
  let mean = 0;
  let incremental = false;
  for (let i = 1; i < values.length; i++) {
    const count = i + 1;
    const f = values[i]!;
    if (!incremental) {
      const [nv, nc] = kahanSumInc(f, sum, c);
      if (nv !== Infinity && nv !== -Infinity) {
        sum = nv;
        c = nc;
        continue;
      }
      incremental = true;
      mean = sum / (count - 1);
      c /= count - 1;
    }
    const q = (count - 1) / count;
    [mean, c] = kahanSumInc(f / count, q * mean, q * c);
  }
  if (incremental) return mean + c;
  return sum / values.length + c / values.length;
}

/** Prometheus' `quantile` over plain values (φ-quantile with linear interpolation). */
export function quantile(q: number, values: number[]): number {
  if (values.length === 0 || Number.isNaN(q)) return NaN;
  if (q < 0) return -Infinity;
  if (q > 1) return Infinity;
  const sorted = [...values].sort((a, b) => (Number.isNaN(a) ? -1 : Number.isNaN(b) ? 1 : a - b));
  const n = sorted.length;
  const rank = q * (n - 1);
  const lower = Math.max(0, Math.floor(rank));
  const upper = Math.min(n - 1, lower + 1);
  const weight = rank - Math.floor(rank);
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

function aggregateK(node: AggregateNode, param: Value | undefined, samples: Sample[]): Sample[] {
  const p = scalarParam(param, node.aggregate);
  const out: Sample[] = [];
  if (node.aggregate === "limit_ratio") {
    if (Number.isNaN(p)) throw new PromqlEvaluationError(`Ratio value ${p} is NaN`);
    if (p === 0) return [];
    const r = Math.max(-1, Math.min(1, p));
    for (const group of groupSamples(node, samples)) {
      for (const s of group.samples) {
        const offset = Number(labelsHash(s.labels)) / MAX_UINT64;
        if ((r >= 0 && offset < r) || (r < 0 && offset >= 1 + r)) out.push(s);
      }
    }
    return out;
  }
  if (!Number.isFinite(p) || Math.abs(p) >= 2 ** 63) throw new PromqlEvaluationError(`Scalar value ${p} overflows int64`);
  const k = Math.trunc(p);
  if (k < 1) return [];
  for (const group of groupSamples(node, samples)) {
    if (node.aggregate === "limitk") {
      out.push(...group.samples.slice(0, k));
      continue;
    }
    const floats = group.samples.filter((s) => !s.h);
    const desc = node.aggregate === "topk";
    // NaN ranks below every number for both directions.
    const ordered = [...floats].sort((a, b) => {
      if (Number.isNaN(a.f)) return Number.isNaN(b.f) ? 0 : 1;
      if (Number.isNaN(b.f)) return -1;
      return desc ? b.f - a.f : a.f - b.f;
    });
    out.push(...ordered.slice(0, k));
  }
  return out;
}

function countValues(node: AggregateNode, param: Value | undefined, samples: Sample[]): Sample[] {
  if (!param || param.type !== "string") throw new PromqlEvaluationError("count_values needs a string parameter");
  const label = param.value;
  if (label === "" || /[\uD800-\uDFFF]/.test(label.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))) {
    throw new PromqlEvaluationError(`invalid label name ${JSON.stringify(label)}`);
  }
  const groups = groupSamples(node, samples, (s) => ({
    ...groupingLabels(node, s.labels),
    [label]: s.h ? histogramText(s.h) : formatFloat(s.f),
  }));
  return groups.map((g) => ({ labels: g.labels, f: g.samples.length, t: 0 }));
}

/** Go's `strconv.FormatFloat(f, 'f', -1, 64)`, as `count_values` writes a value. */
export function formatFloat(f: number): string {
  if (Number.isNaN(f)) return "NaN";
  if (f === Infinity) return "+Inf";
  if (f === -Infinity) return "-Inf";
  const text = String(f);
  if (!/e/i.test(text)) return text;
  return f.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 340 });
}

function histogramText(h: FloatHistogram): string {
  return histogramString(h);
}
