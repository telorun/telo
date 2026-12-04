/** Every PromQL function, as Prometheus 3's engine computes it. */

import { RE2JS } from "re2js";
import { floatMean, quantile } from "./aggregation.js";
import type { CallNode, SelectorNode } from "./expression.js";
import {
  IncompatibleHistogramsError, histogramFraction, histogramQuantile, histogramVariance, kahanSumInc,
  type FloatHistogram,
} from "./native-histogram.js";
import { histogramsEqualForChanges } from "./histogram-equality.js";
import { NAME_LABEL, PromqlEvaluationError, compareLabels, labelsKey, withoutLabels, type FloatPoint, type Sample, type Series, type Value } from "./values.js";

export interface MatrixArgument {
  /** The window's length, its exclusive start and inclusive end (ms). */
  range: number;
  start: number;
  end: number;
  /** The range selector the matrix came from; absent for a subquery. */
  selector?: SelectorNode;
}

export interface CallContext {
  time: number;
  matrix?: MatrixArgument;
  /** The first argument when it is an instant selector. */
  argumentSelector?: SelectorNode;
}

type Fn = (args: Value[], ctx: CallContext, node: CallNode) => Value;

const vector = (samples: Sample[]): Value => ({ type: "vector", samples });

function vectorArg(v: Value | undefined): Sample[] {
  if (!v || v.type !== "vector") throw new PromqlEvaluationError("expected an instant vector argument");
  return v.samples;
}

function matrixArg(v: Value | undefined): Series[] {
  if (!v || v.type !== "matrix") throw new PromqlEvaluationError("expected a range vector argument");
  return v.series;
}

function scalarArg(v: Value | undefined): number {
  if (!v || v.type !== "scalar") throw new PromqlEvaluationError("expected a scalar argument");
  return v.value;
}

function stringArg(v: Value | undefined): string {
  if (!v || v.type !== "string") throw new PromqlEvaluationError("expected a string argument");
  return v.value;
}

/** A float function over every float sample; histogram samples are dropped. */
const floatFn = (f: (x: number) => number): Fn => (args, ctx) =>
  vector(vectorArg(args[0]).filter((s) => !s.h).map((s) => ({ labels: s.labels, f: f(s.f), t: ctx.time, dropName: true })));

const histogramFn = (f: (h: FloatHistogram) => number): Fn => (args, ctx) =>
  vector(vectorArg(args[0]).filter((s) => s.h).map((s) => ({ labels: s.labels, f: f(s.h!), t: ctx.time, dropName: true })));

/** A function of each series' window, one float result per series (or none). */
const overTime = (f: (s: Series, args: Value[], ctx: CallContext) => number | FloatHistogram | undefined, keepName = false): Fn =>
  (args, ctx) => {
    const series = matrixArg(args.find((a) => a.type === "matrix"));
    const out: Sample[] = [];
    for (const s of series) {
      const r = f(s, args, ctx);
      if (r === undefined) continue;
      out.push(typeof r === "number"
        ? { labels: s.labels, f: r, t: ctx.time, dropName: keepName ? s.dropName : true }
        : { labels: s.labels, f: 0, h: r, t: ctx.time, dropName: keepName ? s.dropName : true });
    }
    return vector(out);
  };

const floatsOnly = (f: (floats: FloatPoint[], args: Value[], ctx: CallContext) => number | undefined) =>
  overTime((s, args, ctx) => (s.floats.length === 0 ? undefined : f(s.floats, args, ctx)));

function calendar(f: (d: Date) => number): Fn {
  return (args, ctx) => {
    const samples: Sample[] = args.length === 0
      ? [{ labels: {}, f: ctx.time / 1000, t: ctx.time }]
      : vectorArg(args[0]).filter((s) => !s.h);
    return vector(samples.map((s) => ({ labels: s.labels, f: f(new Date(s.f * 1000)), t: ctx.time, dropName: true })));
  };
}

function absentLabels(selector: SelectorNode | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const repeated = new Set<string>();
  for (const m of selector?.matchers ?? []) {
    if (m.label === NAME_LABEL) continue;
    if (m.op === "=" && !repeated.has(m.label)) {
      if (m.label in out) {
        repeated.add(m.label);
        delete out[m.label];
      } else out[m.label] = m.value;
    } else if (m.op === "=") repeated.add(m.label);
  }
  for (const m of selector?.matchers ?? []) {
    if (m.op !== "=" && m.label in out && m.label !== NAME_LABEL) {
      // A label constrained twice is not one value.
      repeated.add(m.label);
      delete out[m.label];
    }
  }
  return out;
}

/** Prometheus' `extrapolatedRate` behind `rate`, `increase` and `delta`. */
function extrapolatedRate(s: Series, m: MatrixArgument, isCounter: boolean, isRate: boolean): number | FloatHistogram | undefined {
  const floats = s.floats;
  const histograms = s.histograms;
  if (floats.length + histograms.length < 2) return undefined;
  if (floats.length > 0 && histograms.length > 0) return undefined;
  let firstT: number;
  let lastT: number;
  let numMinusOne: number;
  let resultFloat = 0;
  let resultHistogram: FloatHistogram | undefined;
  if (histograms.length > 0) {
    resultHistogram = histogramRate(histograms.map((p) => p.h), isCounter);
    if (!resultHistogram) return undefined;
    firstT = histograms[0]!.t;
    lastT = histograms[histograms.length - 1]!.t;
    numMinusOne = histograms.length - 1;
  } else {
    resultFloat = floats[floats.length - 1]!.f - floats[0]!.f;
    if (isCounter) {
      let prev = floats[0]!.f;
      for (const p of floats.slice(1)) {
        if (p.f < prev) resultFloat += prev;
        prev = p.f;
      }
    }
    firstT = floats[0]!.t;
    lastT = floats[floats.length - 1]!.t;
    numMinusOne = floats.length - 1;
  }
  let durationToStart = (firstT - m.start) / 1000;
  let durationToEnd = (m.end - lastT) / 1000;
  const sampledInterval = (lastT - firstT) / 1000;
  const averageInterval = sampledInterval / numMinusOne;
  const threshold = averageInterval * 1.1;
  if (durationToStart >= threshold) durationToStart = averageInterval / 2;
  if (isCounter && resultFloat > 0 && floats.length > 0 && floats[0]!.f >= 0) {
    const durationToZero = sampledInterval * (floats[0]!.f / resultFloat);
    if (durationToZero < durationToStart) durationToStart = durationToZero;
  }
  if (durationToEnd >= threshold) durationToEnd = averageInterval / 2;
  let factor = (sampledInterval + durationToStart + durationToEnd) / sampledInterval;
  if (isRate) factor /= m.range / 1000;
  if (resultHistogram) return resultHistogram.mul(factor);
  return resultFloat * factor;
}

function compatible(a: FloatHistogram, b: FloatHistogram): boolean {
  if (a.usesCustomBuckets() !== b.usesCustomBuckets()) return false;
  return !a.usesCustomBuckets() || JSON.stringify(a.customValues) === JSON.stringify(b.customValues);
}

/** The increase over a window of histograms; a layout change between first and last counts as a reset at the start. */
function histogramRate(points: FloatHistogram[], isCounter: boolean): FloatHistogram | undefined {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const minSchema = Math.min(...points.map((h) => (h.usesCustomBuckets() ? Infinity : h.schema)));
  try {
    let h: FloatHistogram;
    let from: number;
    if (compatible(first, last)) {
      h = last.reduceResolution(Number.isFinite(minSchema) ? minSchema : last.schema).sub(first);
      from = 1;
    } else {
      if (!isCounter) return undefined;
      h = last.copy();
      from = 2;
    }
    if (isCounter) {
      for (let i = from; i < points.length; i++) {
        if (points[i]!.detectReset(points[i - 1]!)) h = h.add(points[i - 1]!);
      }
    }
    h.counterResetHint = "gauge";
    return h;
  } catch (error) {
    if (error instanceof IncompatibleHistogramsError) return undefined;
    throw error;
  }
}

/** Prometheus' `instantValue` behind `irate` and `idelta`. */
function instantValue(s: Series, isRate: boolean): number | FloatHistogram | undefined {
  const all = [...s.floats.map((p) => ({ t: p.t, f: p.f, h: undefined as FloatHistogram | undefined })), ...s.histograms.map((p) => ({ t: p.t, f: 0, h: p.h as FloatHistogram | undefined }))]
    .sort((a, b) => a.t - b.t);
  if (all.length < 2) return undefined;
  const last = all[all.length - 1]!;
  const prev = all[all.length - 2]!;
  const interval = last.t - prev.t;
  if (interval === 0) return undefined;
  if (!!last.h !== !!prev.h) return undefined;
  if (last.h && prev.h) {
    if (!isRate && !compatible(last.h, prev.h)) return undefined;
    let h: FloatHistogram;
    try {
      h = isRate && last.h.detectReset(prev.h) ? last.h.copy() : last.h.sub(prev.h);
    } catch (error) {
      if (error instanceof IncompatibleHistogramsError) return undefined;
      throw error;
    }
    h.counterResetHint = "gauge";
    return isRate ? h.div(interval / 1000) : h;
  }
  let v = last.f - prev.f;
  if (isRate && last.f < prev.f) v = last.f;
  return isRate ? v / (interval / 1000) : v;
}

export function linearRegression(points: FloatPoint[], interceptTime: number): [number, number] {
  let n = 0, sumX = 0, cX = 0, sumY = 0, cY = 0, sumXY = 0, cXY = 0, sumX2 = 0, cX2 = 0;
  const initY = points[0]!.f;
  let constY = true;
  points.forEach((p, i) => {
    if (constY && i > 0 && p.f !== initY) constY = false;
    n += 1;
    const x = (p.t - interceptTime) / 1000;
    [sumX, cX] = kahanSumInc(x, sumX, cX);
    [sumY, cY] = kahanSumInc(p.f, sumY, cY);
    [sumXY, cXY] = kahanSumInc(x * p.f, sumXY, cXY);
    [sumX2, cX2] = kahanSumInc(x * x, sumX2, cX2);
  });
  if (constY) {
    if (!Number.isFinite(initY) && !Number.isNaN(initY)) return [NaN, NaN];
    return [0, initY];
  }
  sumX += cX; sumY += cY; sumXY += cXY; sumX2 += cX2;
  const covXY = sumXY - (sumX * sumY) / n;
  const varX = sumX2 - (sumX * sumX) / n;
  const slope = covXY / varX;
  return [slope, sumY / n - (slope * sumX) / n];
}

function doubleExponentialSmoothing(floats: FloatPoint[], sf: number, tf: number): number | undefined {
  if (!(sf > 0 && sf < 1)) throw new PromqlEvaluationError(`invalid smoothing factor. Expected: 0 < sf < 1, got: ${sf}`);
  if (!(tf > 0 && tf < 1)) throw new PromqlEvaluationError(`invalid trend factor. Expected: 0 < tf < 1, got: ${tf}`);
  if (floats.length < 2) return undefined;
  let s0 = 0;
  let s1 = floats[0]!.f;
  let b = floats[1]!.f - floats[0]!.f;
  for (let i = 1; i < floats.length; i++) {
    const x = sf * floats[i]!.f;
    b = i - 1 === 0 ? b : tf * (s1 - s0) + (1 - tf) * b;
    const y = (1 - sf) * (s1 + b);
    [s0, s1] = [s1, x + y];
  }
  return s1;
}

function stddevOverTime(floats: FloatPoint[]): number {
  let count = 0, mean = 0, cMean = 0, aux = 0, cAux = 0;
  for (const p of floats) {
    count++;
    const delta = p.f - (mean + cMean);
    [mean, cMean] = kahanSumInc(delta / count, mean, cMean);
    [aux, cAux] = kahanSumInc(delta * (p.f - (mean + cMean)), aux, cAux);
  }
  return (aux + cAux) / count;
}

function sumHistograms(hs: FloatHistogram[]): FloatHistogram | undefined {
  try {
    return hs.slice(1).reduce((acc, h) => acc.add(h), hs[0]!.copy());
  } catch (error) {
    if (error instanceof IncompatibleHistogramsError) return undefined;
    throw error;
  }
}

function avgHistograms(hs: FloatHistogram[]): FloatHistogram | undefined {
  try {
    let mean = hs[0]!.copy();
    for (let i = 1; i < hs.length; i++) mean = mean.add(hs[i]!.div(i + 1).sub(mean.div(i + 1)));
    return mean;
  } catch (error) {
    if (error instanceof IncompatibleHistogramsError) return undefined;
    throw error;
  }
}

/** Go's `regexp.Expand`: `$1`, `${1}`, `$name`, `${name}`, `$$`. */
function expandTemplate(template: string, groupValue: (ref: string) => string): string {
  let out = "";
  for (let i = 0; i < template.length; i++) {
    const c = template[i]!;
    if (c !== "$") { out += c; continue; }
    const next = template[i + 1];
    if (next === "$") { out += "$"; i++; continue; }
    let name: string;
    if (next === "{") {
      const close = template.indexOf("}", i + 2);
      if (close < 0) { out += c; continue; }
      name = template.slice(i + 2, close);
      if (!/^[A-Za-z0-9_]+$/.test(name)) { out += c; continue; }
      i = close;
    } else {
      const m = /^[A-Za-z0-9_]+/.exec(template.slice(i + 1));
      if (!m) { out += c; continue; }
      name = m[0];
      i += name.length;
    }
    out += groupValue(name);
  }
  return out;
}

const VALID_LABEL_NAME = (name: string) => name.length > 0 && !/[\uD800-\uDFFF]/.test(name.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""));

function assertUniqueLabelsets(samples: Sample[]): void {
  const seen = new Set<string>();
  for (const s of samples) {
    const key = labelsKey(s.dropName ? withoutLabels(s.labels, [NAME_LABEL]) : s.labels);
    if (seen.has(key)) throw new PromqlEvaluationError("vector cannot contain metrics with the same labelset");
    seen.add(key);
  }
}

function labelReplace(args: Value[]): Value {
  const [dst, replacement, src, regexText] = [stringArg(args[1]), stringArg(args[2]), stringArg(args[3]), stringArg(args[4])];
  let regex: RE2JS;
  try {
    regex = RE2JS.compile(`^(?s:${regexText})$`);
  } catch (error) {
    throw new PromqlEvaluationError(`invalid regular expression in label_replace(): ${regexText}`);
  }
  if (!VALID_LABEL_NAME(dst)) throw new PromqlEvaluationError(`invalid destination label name in label_replace(): ${dst}`);
  const names = regex.namedGroups();
  const out = vectorArg(args[0]).map((s) => {
    const m = regex.matcher(s.labels[src] ?? "");
    if (!m.matches()) return s;
    const value = expandTemplate(replacement, (ref) => {
      const index = /^\d+$/.test(ref) ? Number(ref) : names[ref];
      if (index === undefined || index > m.groupCount()) return "";
      return m.group(index) ?? "";
    });
    const labels: Record<string, string> = { ...s.labels };
    if (value === "") delete labels[dst];
    else labels[dst] = value;
    return { ...s, labels, dropName: dst === NAME_LABEL ? false : s.dropName };
  });
  assertUniqueLabelsets(out);
  return vector(out);
}

function labelJoin(args: Value[]): Value {
  const dst = stringArg(args[1]);
  const separator = stringArg(args[2]);
  const sources = args.slice(3).map(stringArg);
  if (!VALID_LABEL_NAME(dst)) throw new PromqlEvaluationError(`invalid destination label name in label_join(): ${dst}`);
  for (const src of sources) {
    if (!VALID_LABEL_NAME(src)) throw new PromqlEvaluationError(`invalid source label name in label_join(): ${src}`);
  }
  const out = vectorArg(args[0]).map((s) => {
    const value = sources.map((src) => s.labels[src] ?? "").join(separator);
    const labels: Record<string, string> = { ...s.labels };
    if (value === "") delete labels[dst];
    else labels[dst] = value;
    return { ...s, labels, dropName: dst === NAME_LABEL ? false : s.dropName };
  });
  assertUniqueLabelsets(out);
  return vector(out);
}

/** Natural order: digit runs compare by value. */
function naturalCompare(a: string, b: string): number {
  const re = /(\d+|\D+)/g;
  const pa = a.match(re) ?? [];
  const pb = b.match(re) ?? [];
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i]!;
    const y = pb[i]!;
    if (x === y) continue;
    const nx = /^\d/.test(x);
    const ny = /^\d/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
      return x.length - y.length;
    }
    return x < y ? -1 : 1;
  }
  return pa.length - pb.length;
}

function sortByLabel(args: Value[], desc: boolean): Value {
  const names = args.slice(1).map(stringArg);
  const samples = [...vectorArg(args[0])];
  samples.sort((a, b) => {
    for (const name of names) {
      const c = naturalCompare(a.labels[name] ?? "", b.labels[name] ?? "");
      if (c !== 0) return desc ? -c : c;
    }
    const c = compareLabels(a.labels, b.labels);
    return desc ? -c : c;
  });
  return vector(samples);
}

/** Classic histograms: float buckets grouped by every label but `le`. */
function classicBuckets(samples: Sample[]): Map<string, { labels: Record<string, string>; buckets: { upper: number; count: number }[]; dropName: boolean }> {
  const groups = new Map<string, { labels: Record<string, string>; buckets: { upper: number; count: number }[]; dropName: boolean }>();
  for (const s of samples) {
    if (s.h) continue;
    const le = s.labels.le;
    if (le === undefined) continue;
    const upper = parseGoFloat(le);
    if (Number.isNaN(upper) && le.toLowerCase() !== "nan") continue;
    const labels = withoutLabels(s.labels, ["le"]);
    const key = labelsKey(labels);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { labels, buckets: [], dropName: true });
    g.buckets.push({ upper, count: s.f });
  }
  return groups;
}

function parseGoFloat(text: string): number {
  const t = text.trim().toLowerCase();
  if (t === "+inf" || t === "inf" || t === "infinity" || t === "+infinity") return Infinity;
  if (t === "-inf" || t === "-infinity") return -Infinity;
  if (t === "nan") return NaN;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(t) && !/^[+-]?0x[0-9a-f]+(\.[0-9a-f]*)?(p[+-]?\d+)?$/.test(t)) return NaN;
  return Number(t);
}

function coalesce(buckets: { upper: number; count: number }[]): { upper: number; count: number }[] {
  const sorted = [...buckets].sort((a, b) => a.upper - b.upper);
  const out: { upper: number; count: number }[] = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && last.upper === b.upper) last.count += b.count;
    else out.push({ ...b });
  }
  return out;
}

function almostEqual(a: number, b: number, epsilon: number): boolean {
  if (a === b) return true;
  const absSum = Math.abs(a) + Math.abs(b);
  const diff = Math.abs(a - b);
  if (a === 0 || b === 0 || absSum < 2.2250738585072014e-308) return diff < epsilon * 2.2250738585072014e-308;
  return diff / Math.min(absSum, Number.MAX_VALUE) < epsilon;
}

export function bucketQuantile(q: number, input: { upper: number; count: number }[]): number {
  if (Number.isNaN(q)) return NaN;
  if (q < 0) return -Infinity;
  if (q > 1) return Infinity;
  const sorted = [...input].sort((a, b) => a.upper - b.upper);
  if (sorted.length === 0 || sorted[sorted.length - 1]!.upper !== Infinity) return NaN;
  const buckets = coalesce(sorted);
  let prev = buckets[0]!.count;
  for (let i = 1; i < buckets.length; i++) {
    const curr = buckets[i]!.count;
    if (curr === prev) continue;
    if (almostEqual(prev, curr, 1e-12)) { buckets[i]!.count = prev; continue; }
    if (curr < prev) { buckets[i]!.count = prev; continue; }
    prev = curr;
  }
  if (buckets.length < 2) return NaN;
  const observations = buckets[buckets.length - 1]!.count;
  if (observations === 0) return NaN;
  let rank = q * observations;
  let b = 0;
  while (b < buckets.length - 1 && !(buckets[b]!.count >= rank)) b++;
  if (b === buckets.length - 1) return buckets[buckets.length - 2]!.upper;
  if (b === 0 && buckets[0]!.upper <= 0) return buckets[0]!.upper;
  let start = 0;
  const end = buckets[b]!.upper;
  let count = buckets[b]!.count;
  if (b > 0) {
    start = buckets[b - 1]!.upper;
    count -= buckets[b - 1]!.count;
    rank -= buckets[b - 1]!.count;
  }
  return start + (end - start) * (rank / count);
}

export function bucketFraction(lower: number, upper: number, input: { upper: number; count: number }[]): number {
  const sorted = [...input].sort((a, b) => a.upper - b.upper);
  if (sorted.length === 0 || sorted[sorted.length - 1]!.upper !== Infinity) return NaN;
  const buckets = coalesce(sorted);
  const count = buckets[buckets.length - 1]!.count;
  if (count === 0 || Number.isNaN(lower) || Number.isNaN(upper)) return NaN;
  if (lower >= upper) return 0;
  let rank = 0, lowerRank = 0, upperRank = 0;
  let lowerSet = false, upperSet = false;
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i]!;
    const lowerBound = i > 0 ? buckets[i - 1]!.upper : -Infinity;
    const upperBound = b.upper;
    const linear = (v: number) => rank + ((b.count - rank) * (v - lowerBound)) / (upperBound - lowerBound);
    if (!lowerSet && lowerBound >= lower) { lowerRank = rank; lowerSet = true; }
    if (!upperSet && lowerBound >= upper) { upperRank = rank; upperSet = true; }
    if (lowerSet && upperSet) break;
    if (!lowerSet && lowerBound < lower && upperBound > lower) { lowerRank = linear(lower); lowerSet = true; }
    if (!upperSet && lowerBound < upper && upperBound > upper) { upperRank = linear(upper); upperSet = true; }
    if (lowerSet && upperSet) break;
    rank = b.count;
  }
  if (!lowerSet || lowerRank > count) lowerRank = count;
  if (!upperSet || upperRank > count) upperRank = count;
  return (upperRank - lowerRank) / count;
}

function histogramQuantileFn(args: Value[], ctx: CallContext): Value {
  const q = scalarArg(args[0]);
  const samples = vectorArg(args[1]);
  const out: Sample[] = [];
  const classic = classicBuckets(samples);
  for (const s of samples) {
    if (!s.h || classic.has(labelsKey(s.labels))) continue;
    out.push({ labels: s.labels, f: histogramQuantile(q, s.h), t: ctx.time, dropName: true });
  }
  const nativeKeys = new Set(samples.filter((s) => s.h).map((s) => labelsKey(s.labels)));
  for (const [key, g] of classic) {
    if (nativeKeys.has(key)) continue;
    out.push({ labels: g.labels, f: bucketQuantile(q, g.buckets), t: ctx.time, dropName: true });
  }
  return vector(out);
}

function histogramFractionFn(args: Value[], ctx: CallContext): Value {
  const lower = scalarArg(args[0]);
  const upper = scalarArg(args[1]);
  const samples = vectorArg(args[2]);
  const out: Sample[] = [];
  const classic = classicBuckets(samples);
  for (const s of samples) {
    if (!s.h || classic.has(labelsKey(s.labels))) continue;
    out.push({ labels: s.labels, f: histogramFraction(lower, upper, s.h), t: ctx.time, dropName: true });
  }
  const nativeKeys = new Set(samples.filter((s) => s.h).map((s) => labelsKey(s.labels)));
  for (const [key, g] of classic) {
    if (nativeKeys.has(key)) continue;
    out.push({ labels: g.labels, f: bucketFraction(lower, upper, g.buckets), t: ctx.time, dropName: true });
  }
  return vector(out);
}

const FUNCTIONS: Record<string, Fn> = {
  abs: floatFn(Math.abs),
  ceil: floatFn(Math.ceil),
  floor: floatFn(Math.floor),
  exp: floatFn(Math.exp),
  sqrt: floatFn(Math.sqrt),
  ln: floatFn(Math.log),
  log2: floatFn(Math.log2),
  log10: floatFn(Math.log10),
  sin: floatFn(Math.sin),
  cos: floatFn(Math.cos),
  tan: floatFn(Math.tan),
  asin: floatFn(Math.asin),
  acos: floatFn(Math.acos),
  atan: floatFn(Math.atan),
  sinh: floatFn(Math.sinh),
  cosh: floatFn(Math.cosh),
  tanh: floatFn(Math.tanh),
  asinh: floatFn(Math.asinh),
  acosh: floatFn(Math.acosh),
  atanh: floatFn(Math.atanh),
  deg: floatFn((x) => (x * 180) / Math.PI),
  rad: floatFn((x) => (x * Math.PI) / 180),
  sgn: floatFn((x) => (x > 0 ? 1 : x < 0 ? -1 : x)),
  pi: () => ({ type: "scalar", value: Math.PI }),
  time: (args, ctx) => ({ type: "scalar", value: ctx.time / 1000 }),
  vector: (args, ctx) => vector([{ labels: {}, f: scalarArg(args[0]), t: ctx.time }]),
  scalar: (args) => {
    const samples = vectorArg(args[0]);
    const floats = samples.filter((s) => !s.h);
    return { type: "scalar", value: floats.length === 1 ? floats[0]!.f : NaN };
  },
  timestamp: (args, ctx) =>
    vector(vectorArg(args[0]).map((s) => ({ labels: s.labels, f: (ctx.argumentSelector ? s.t : ctx.time) / 1000, t: ctx.time, dropName: true }))),
  round: (args, ctx) => {
    const toNearest = args.length > 1 ? scalarArg(args[1]) : 1;
    const inverse = 1 / toNearest;
    return floatFn((x) => Math.floor(x * inverse + 0.5) / inverse)(args, ctx, undefined as never);
  },
  clamp: (args, ctx) => {
    const min = scalarArg(args[1]);
    const max = scalarArg(args[2]);
    if (max < min) return vector([]);
    return floatFn((x) => goMax(min, goMin(max, x)))(args, ctx, undefined as never);
  },
  clamp_min: (args, ctx) => floatFn((x) => goMax(scalarArg(args[1]), x))(args, ctx, undefined as never),
  clamp_max: (args, ctx) => floatFn((x) => goMin(scalarArg(args[1]), x))(args, ctx, undefined as never),
  absent: (args, ctx) => (vectorArg(args[0]).length > 0 ? vector([]) : vector([{ labels: absentLabels(ctx.argumentSelector), f: 1, t: ctx.time }])),
  absent_over_time: (args, ctx) => (matrixArg(args[0]).length > 0 ? vector([]) : vector([{ labels: absentLabels(ctx.matrix?.selector), f: 1, t: ctx.time }])),
  present_over_time: overTime(() => 1),
  count_over_time: overTime((s) => s.floats.length + s.histograms.length),
  last_over_time: overTime((s) => {
    const f = s.floats[s.floats.length - 1];
    const h = s.histograms[s.histograms.length - 1];
    if (h && (!f || h.t > f.t)) return h.h;
    return f?.f;
  }, true),
  sum_over_time: overTime((s) => {
    if (s.floats.length > 0 && s.histograms.length > 0) return undefined;
    if (s.histograms.length > 0) return sumHistograms(s.histograms.map((p) => p.h));
    let sum = 0;
    let c = 0;
    for (const p of s.floats) [sum, c] = kahanSumInc(p.f, sum, c);
    return sum + c;
  }),
  avg_over_time: overTime((s) => {
    if (s.floats.length > 0 && s.histograms.length > 0) return undefined;
    if (s.histograms.length > 0) return avgHistograms(s.histograms.map((p) => p.h));
    return floatMean(s.floats.map((p) => p.f));
  }),
  min_over_time: floatsOnly((floats) => floats.reduce((v, p) => (v > p.f || Number.isNaN(v) ? p.f : v), floats[0]!.f)),
  max_over_time: floatsOnly((floats) => floats.reduce((v, p) => (v < p.f || Number.isNaN(v) ? p.f : v), floats[0]!.f)),
  ts_of_min_over_time: floatsOnly((floats) => tsOfExtreme(floats, (cur, best) => cur <= best)),
  ts_of_max_over_time: floatsOnly((floats) => tsOfExtreme(floats, (cur, best) => cur >= best)),
  ts_of_last_over_time: overTime((s) => {
    const f = s.floats[s.floats.length - 1];
    const h = s.histograms[s.histograms.length - 1];
    return Math.max(f?.t ?? -Infinity, h?.t ?? -Infinity) / 1000;
  }),
  stddev_over_time: floatsOnly((floats) => Math.sqrt(stddevOverTime(floats))),
  stdvar_over_time: floatsOnly((floats) => stddevOverTime(floats)),
  quantile_over_time: floatsOnly((floats, args) => quantile(scalarArg(args[0]), floats.map((p) => p.f))),
  mad_over_time: floatsOnly((floats) => {
    const values = floats.map((p) => p.f);
    const median = quantile(0.5, values);
    return quantile(0.5, values.map((v) => Math.abs(v - median)));
  }),
  changes: overTime((s) => {
    const points = mergedPoints(s);
    let changes = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      if (!!a.h !== !!b.h) changes++;
      else if (a.h && b.h) { if (!histogramsEqualForChanges(a.h, b.h)) changes++; }
      else if (a.f !== b.f && !(Number.isNaN(a.f) && Number.isNaN(b.f))) changes++;
    }
    return changes;
  }),
  resets: overTime((s) => {
    const points = mergedPoints(s);
    let resets = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      if (a.h && b.h) { if (b.h.detectReset(a.h)) resets++; }
      else if (!a.h && !b.h) { if (b.f < a.f) resets++; }
      else resets++;
    }
    return resets;
  }),
  rate: overTime((s, args, ctx) => extrapolatedRate(s, ctx.matrix!, true, true)),
  increase: overTime((s, args, ctx) => extrapolatedRate(s, ctx.matrix!, true, false)),
  delta: overTime((s, args, ctx) => extrapolatedRate(s, ctx.matrix!, false, false)),
  irate: overTime((s) => instantValue(s, true)),
  idelta: overTime((s) => instantValue(s, false)),
  deriv: floatsOnly((floats) => (floats.length < 2 ? undefined : linearRegression(floats, floats[0]!.t)[0])),
  predict_linear: floatsOnly((floats, args, ctx) => {
    if (floats.length < 2) return undefined;
    const [slope, intercept] = linearRegression(floats, ctx.time);
    return slope * scalarArg(args[1]) + intercept;
  }),
  double_exponential_smoothing: floatsOnly((floats, args) => doubleExponentialSmoothing(floats, scalarArg(args[1]), scalarArg(args[2]))),
  holt_winters: floatsOnly((floats, args) => doubleExponentialSmoothing(floats, scalarArg(args[1]), scalarArg(args[2]))),
  day_of_month: calendar((d) => d.getUTCDate()),
  day_of_week: calendar((d) => d.getUTCDay()),
  day_of_year: calendar((d) => Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1),
  days_in_month: calendar((d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()),
  hour: calendar((d) => d.getUTCHours()),
  minute: calendar((d) => d.getUTCMinutes()),
  month: calendar((d) => d.getUTCMonth() + 1),
  year: calendar((d) => d.getUTCFullYear()),
  sort: (args) => vector(sortByValue(vectorArg(args[0]), false)),
  sort_desc: (args) => vector(sortByValue(vectorArg(args[0]), true)),
  sort_by_label: (args) => sortByLabel(args, false),
  sort_by_label_desc: (args) => sortByLabel(args, true),
  label_replace: (args) => labelReplace(args),
  label_join: (args) => labelJoin(args),
  histogram_count: histogramFn((h) => h.count),
  histogram_sum: histogramFn((h) => h.sum),
  histogram_avg: histogramFn((h) => h.sum / h.count),
  histogram_stdvar: histogramFn((h) => histogramVariance(h)),
  histogram_stddev: histogramFn((h) => Math.sqrt(histogramVariance(h))),
  histogram_quantile: histogramQuantileFn,
  histogram_fraction: histogramFractionFn,
};

function goMax(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  return Math.max(a, b);
}

function goMin(a: number, b: number): number {
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  return Math.min(a, b);
}

function tsOfExtreme(floats: FloatPoint[], better: (cur: number, best: number) => boolean): number {
  let best = floats[0]!;
  for (const p of floats.slice(1)) if (better(p.f, best.f) || Number.isNaN(best.f)) best = p;
  return best.t / 1000;
}

function mergedPoints(s: Series): { t: number; f: number; h?: FloatHistogram }[] {
  return [...s.floats.map((p) => ({ t: p.t, f: p.f })), ...s.histograms.map((p) => ({ t: p.t, f: 0, h: p.h }))].sort((a, b) => a.t - b.t);
}

function sortByValue(samples: Sample[], desc: boolean): Sample[] {
  return samples.filter((s) => !s.h).sort((a, b) => {
    if (Number.isNaN(a.f)) return Number.isNaN(b.f) ? 0 : 1;
    if (Number.isNaN(b.f)) return -1;
    return desc ? b.f - a.f : a.f - b.f;
  });
}

export function callFunction(node: CallNode, args: Value[], ctx: CallContext): Value {
  const fn = FUNCTIONS[node.call];
  if (!fn) throw new PromqlEvaluationError(`unknown function with name ${JSON.stringify(node.call)}`);
  return fn(args, ctx, node);
}

export const IMPLEMENTED_FUNCTIONS: ReadonlySet<string> = new Set([...Object.keys(FUNCTIONS), "info"]);
