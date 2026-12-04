/**
 * Prometheus' float native histogram: exponential buckets of a schema, or
 * custom buckets (schema -53) holding explicit boundaries. Buckets are kept
 * sparse, by index; spans are a wire concern this module never needs.
 */

export const CUSTOM_BUCKETS_SCHEMA = -53;

export type CounterResetHint = "unknown" | "reset" | "not_reset" | "gauge";

export interface Bucket {
  lower: number;
  upper: number;
  count: number;
}

export class IncompatibleHistogramsError extends Error {}

export class FloatHistogram {
  counterResetHint: CounterResetHint = "unknown";

  constructor(
    public schema: number,
    public zeroThreshold: number,
    public zeroCount: number,
    public count: number,
    public sum: number,
    public positive: Map<number, number> = new Map(),
    public negative: Map<number, number> = new Map(),
    public customValues?: number[],
  ) {}

  usesCustomBuckets(): boolean {
    return this.schema === CUSTOM_BUCKETS_SCHEMA;
  }

  copy(): FloatHistogram {
    const out = new FloatHistogram(
      this.schema, this.zeroThreshold, this.zeroCount, this.count, this.sum,
      new Map(this.positive), new Map(this.negative), this.customValues ? [...this.customValues] : undefined,
    );
    out.counterResetHint = this.counterResetHint;
    return out;
  }

  /** Scales every count and the sum. */
  mul(factor: number): FloatHistogram {
    const out = this.copy();
    out.zeroCount *= factor;
    out.count *= factor;
    out.sum *= factor;
    for (const map of [out.positive, out.negative]) for (const [k, v] of map) map.set(k, v * factor);
    return out;
  }

  div(divisor: number): FloatHistogram {
    const out = this.copy();
    if (divisor === 0) {
      out.zeroCount /= 0;
      out.count /= 0;
      out.sum /= 0;
      out.positive = new Map();
      out.negative = new Map();
      return out;
    }
    out.zeroCount /= divisor;
    out.count /= divisor;
    out.sum /= divisor;
    for (const map of [out.positive, out.negative]) for (const [k, v] of map) map.set(k, v / divisor);
    return out;
  }

  add(other: FloatHistogram): FloatHistogram {
    return combine(this, other, 1);
  }

  sub(other: FloatHistogram): FloatHistogram {
    return combine(this, other, -1);
  }

  /** The same histogram at a lower resolution. */
  reduceResolution(target: number): FloatHistogram {
    if (this.usesCustomBuckets() || target >= this.schema) return this.copy();
    const out = this.copy();
    out.schema = target;
    out.positive = reindex(this.positive, this.schema, target);
    out.negative = reindex(this.negative, this.schema, target);
    return out;
  }

  /** Whether `this` follows `previous` only after a counter reset (Prometheus' `DetectReset`). */
  detectReset(previous: FloatHistogram): boolean {
    if (this.counterResetHint === "reset") return true;
    if (this.counterResetHint === "not_reset") return false;
    if (this.count < previous.count) return true;
    if (this.usesCustomBuckets() !== previous.usesCustomBuckets()) return true;
    if (this.usesCustomBuckets() && !sameBounds(this.customValues!, previous.customValues!)) return true;
    if (this.schema > previous.schema) return true;
    if (this.zeroThreshold < previous.zeroThreshold) return true;
    let prev = previous.schema > this.schema ? previous.reduceResolution(this.schema) : previous;
    let cur: FloatHistogram = this;
    if (cur.zeroThreshold !== prev.zeroThreshold) {
      [cur, prev] = alignZeroBuckets(cur.copy(), prev.copy());
    }
    if (cur.zeroCount < prev.zeroCount) return true;
    for (const [mapCur, mapPrev] of [[cur.positive, prev.positive], [cur.negative, prev.negative]] as const) {
      for (const [k, v] of mapPrev) if ((mapCur.get(k) ?? 0) < v) return true;
    }
    return false;
  }

  /** Every bucket from the lowest bound up: negative, zero (when it counts), positive. */
  buckets(): Bucket[] {
    const out: Bucket[] = [];
    if (this.usesCustomBuckets()) {
      const values = this.customValues ?? [];
      for (const idx of [...this.positive.keys()].sort((a, b) => a - b)) {
        out.push({
          lower: idx === 0 ? -Infinity : values[idx - 1]!,
          upper: idx < values.length ? values[idx]! : Infinity,
          count: this.positive.get(idx)!,
        });
      }
      return out;
    }
    for (const idx of [...this.negative.keys()].sort((a, b) => b - a)) {
      out.push({ lower: -bound(idx, this.schema), upper: -bound(idx - 1, this.schema), count: this.negative.get(idx)! });
    }
    if (this.zeroCount !== 0) out.push({ lower: -this.zeroThreshold, upper: this.zeroThreshold, count: this.zeroCount });
    for (const idx of [...this.positive.keys()].sort((a, b) => a - b)) {
      out.push({ lower: bound(idx - 1, this.schema), upper: bound(idx, this.schema), count: this.positive.get(idx)! });
    }
    return out;
  }

  hasNegativeBuckets(): boolean {
    return [...this.negative.values()].some((v) => v !== 0);
  }

  hasPositiveBuckets(): boolean {
    return [...this.positive.values()].some((v) => v !== 0);
  }

  /** The non-empty buckets by index, as Prometheus' `Compact(0)` leaves them. */
  compacted(): { positive: Map<number, number>; negative: Map<number, number> } {
    const strip = (map: Map<number, number>) => new Map([...map].filter(([, v]) => v !== 0));
    return { positive: strip(this.positive), negative: strip(this.negative) };
  }
}

/** Upper bound of exponential bucket `idx` at `schema`. */
export function bound(idx: number, schema: number): number {
  if (schema <= 0) return 2 ** (idx * 2 ** -schema);
  const size = 2 ** schema;
  const fracIdx = ((idx % size) + size) % size;
  const exp = Math.floor(idx / size) + 1;
  const frac = 2 ** (fracIdx / size) / 2;
  if (frac === 0.5 && exp === 1025) return Infinity;
  return frac * 2 ** exp;
}

function targetIdx(idx: number, origin: number, target: number): number {
  return Math.floor((idx - 1) / 2 ** (origin - target)) + 1;
}

function reindex(map: Map<number, number>, origin: number, target: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const [k, v] of map) {
    const t = targetIdx(k, origin, target);
    out.set(t, (out.get(t) ?? 0) + v);
  }
  return out;
}

function sameBounds(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Moves every bucket below the threshold into the zero bucket, widening the threshold to a straddled bucket's bound. */
function absorbIntoZero(h: FloatHistogram, threshold: number): void {
  for (;;) {
    let widened = false;
    for (const map of [h.positive, h.negative]) {
      for (const [idx, v] of [...map]) {
        const lower = bound(idx - 1, h.schema);
        const upper = bound(idx, h.schema);
        if (lower >= threshold) continue;
        h.zeroCount += v;
        map.delete(idx);
        if (upper > threshold) {
          threshold = upper;
          widened = true;
        }
      }
    }
    if (!widened) break;
  }
  h.zeroThreshold = threshold;
}

function alignZeroBuckets(a: FloatHistogram, b: FloatHistogram): [FloatHistogram, FloatHistogram] {
  while (a.zeroThreshold !== b.zeroThreshold) {
    const target = Math.max(a.zeroThreshold, b.zeroThreshold);
    absorbIntoZero(a, target);
    absorbIntoZero(b, Math.max(target, a.zeroThreshold));
    absorbIntoZero(a, b.zeroThreshold);
  }
  return [a, b];
}

function combine(left: FloatHistogram, right: FloatHistogram, sign: 1 | -1): FloatHistogram {
  if (left.usesCustomBuckets() !== right.usesCustomBuckets()) {
    throw new IncompatibleHistogramsError("histograms with exponential and custom buckets cannot be combined");
  }
  if (left.usesCustomBuckets() && !sameBounds(left.customValues!, right.customValues!)) {
    throw new IncompatibleHistogramsError("histograms with different custom bucket boundaries cannot be combined");
  }
  const schema = Math.min(left.schema, right.schema);
  let a = left.reduceResolution(schema);
  let b = right.reduceResolution(schema);
  if (a.zeroThreshold !== b.zeroThreshold && !a.usesCustomBuckets()) [a, b] = alignZeroBuckets(a, b);
  a.zeroCount += sign * b.zeroCount;
  a.count += sign * b.count;
  a.sum += sign * b.sum;
  for (const [mapA, mapB] of [[a.positive, b.positive], [a.negative, b.negative]] as const) {
    for (const [k, v] of mapB) mapA.set(k, (mapA.get(k) ?? 0) + sign * v);
  }
  a.counterResetHint = left.counterResetHint === "gauge" || right.counterResetHint === "gauge" ? "gauge" : "unknown";
  return a;
}

/** Prometheus' `HistogramQuantile`. */
export function histogramQuantile(q: number, h: FloatHistogram): number {
  if (q < 0) return -Infinity;
  if (q > 1) return Infinity;
  if (h.count === 0 || Number.isNaN(q)) return NaN;
  const all = h.buckets();
  const forward = Number.isNaN(h.sum) || q < 0.5;
  const order = forward ? all : [...all].reverse();
  let rank = forward ? q * h.count : (1 - q) * h.count;
  let count = 0;
  let index = -1;
  let bucket: Bucket = { lower: 0, upper: 0, count: 0 };
  for (let i = 0; i < order.length; i++) {
    const b = order[i]!;
    index = i;
    bucket = { ...b };
    if (b.count === 0) continue;
    count += b.count;
    if (count >= rank) break;
  }
  if (!h.usesCustomBuckets() && bucket.lower < 0 && bucket.upper > 0) {
    if (!h.hasNegativeBuckets() && h.hasPositiveBuckets()) bucket.lower = 0;
    else if (!h.hasPositiveBuckets() && h.hasNegativeBuckets()) bucket.upper = 0;
  } else if (h.usesCustomBuckets()) {
    if (bucket.lower === -Infinity) {
      if (bucket.upper <= 0) return bucket.upper;
      bucket.lower = 0;
    } else if (bucket.upper === Infinity) return bucket.lower;
  }
  if (count > h.count) count = h.count;
  if (count < rank) return Number.isNaN(h.sum) ? NaN : bucket.upper;
  if (forward) rank -= count - bucket.count;
  else rank = count - rank;
  void index;
  const fraction = rank / bucket.count;
  if (h.usesCustomBuckets() || (bucket.lower <= 0 && bucket.upper >= 0)) {
    return bucket.lower + (bucket.upper - bucket.lower) * fraction;
  }
  const logLower = Math.log2(Math.abs(bucket.lower));
  const logUpper = Math.log2(Math.abs(bucket.upper));
  if (bucket.lower > 0) return 2 ** (logLower + (logUpper - logLower) * fraction);
  return -(2 ** (logUpper + (logLower - logUpper) * (1 - fraction)));
}

/** Prometheus' `HistogramFraction`. */
export function histogramFraction(lower: number, upper: number, h: FloatHistogram): number {
  if (h.count === 0 || Number.isNaN(lower) || Number.isNaN(upper)) return NaN;
  if (lower >= upper) return 0;
  let rank = 0;
  let lowerRank = 0;
  let upperRank = 0;
  let lowerSet = false;
  let upperSet = false;
  let count = 0;
  for (const original of h.buckets()) {
    const b = { ...original };
    count += b.count;
    let zeroBucket = false;
    const linear = (v: number) => rank + (b.count * (v - b.lower)) / (b.upper - b.lower);
    const exponential = (v: number) => {
      const logLower = Math.log2(Math.abs(b.lower));
      const logUpper = Math.log2(Math.abs(b.upper));
      const logV = Math.log2(Math.abs(v));
      const fraction = v > 0 ? (logV - logLower) / (logUpper - logLower) : 1 - (logV - logUpper) / (logLower - logUpper);
      return rank + b.count * fraction;
    };
    if (b.lower <= 0 && b.upper >= 0) {
      zeroBucket = true;
      if (!h.hasNegativeBuckets() && h.hasPositiveBuckets()) b.lower = 0;
      else if (!h.hasPositiveBuckets() && h.hasNegativeBuckets()) b.upper = 0;
    }
    if (!lowerSet && b.lower >= lower) { lowerRank = rank; lowerSet = true; }
    if (!upperSet && b.lower >= upper) { upperRank = rank; upperSet = true; }
    if (lowerSet && upperSet) break;
    const interpolate = h.usesCustomBuckets() || zeroBucket ? linear : exponential;
    if (!lowerSet && b.lower < lower && b.upper > lower) { lowerRank = interpolate(lower); lowerSet = true; }
    if (!upperSet && b.lower < upper && b.upper > upper) { upperRank = interpolate(upper); upperSet = true; }
    if (lowerSet && upperSet) break;
    rank += b.count;
  }
  if (!Number.isNaN(h.sum)) count = h.count;
  if (!lowerSet || lowerRank > count) lowerRank = count;
  if (!upperSet || upperRank > count) upperRank = count;
  return (upperRank - lowerRank) / h.count;
}

/** Prometheus' estimated variance of the observations a histogram holds. */
export function histogramVariance(h: FloatHistogram): number {
  const mean = h.sum / h.count;
  let variance = 0;
  let compensation = 0;
  for (const b of h.buckets()) {
    if (b.count === 0) continue;
    let val: number;
    if (h.usesCustomBuckets()) val = (b.upper + b.lower) / 2;
    else if (b.lower <= 0 && b.upper >= 0) val = 0;
    else {
      val = Math.sqrt(b.upper * b.lower);
      if (b.upper < 0) val = -val;
    }
    const delta = val - mean;
    [variance, compensation] = kahanSumInc(b.count * delta * delta, variance, compensation);
  }
  return (variance + compensation) / h.count;
}

export function kahanSumInc(inc: number, sum: number, c: number): [number, number] {
  const t = sum + inc;
  if (!Number.isFinite(t)) return [t, 0];
  if (Math.abs(sum) >= Math.abs(inc)) c += sum - t + inc;
  else c += inc - t + sum;
  return [t, c];
}

/** Go's `%g`. */
export function formatG(f: number): string {
  if (Number.isNaN(f)) return "NaN";
  if (f === Infinity) return "+Inf";
  if (f === -Infinity) return "-Inf";
  if (f === 0) return Object.is(f, -0) ? "-0" : "0";
  const exp = Math.floor(Math.log10(Math.abs(f)));
  if (exp < -4 || exp >= 21) {
    const [mantissa, e] = f.toExponential().split("e");
    const n = Number(e);
    return `${mantissa}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
  }
  return String(f);
}

/** A histogram as Prometheus writes it (`{count:…, sum:…, (0.5,1]:1, …}`). */
export function histogramString(h: FloatHistogram): string {
  let out = `{count:${formatG(h.count)}, sum:${formatG(h.sum)}`;
  for (const b of h.buckets()) {
    if (b.count === 0) continue;
    const zero = b.lower < 0 && b.upper > 0 && !h.usesCustomBuckets();
    const open = zero || b.upper <= 0 ? "[" : "(";
    const close = zero ? "]" : b.upper <= 0 && !h.usesCustomBuckets() ? ")" : "]";
    out += `, ${open}${formatG(b.lower)},${formatG(b.upper)}${close}:${formatG(b.count)}`;
  }
  return `${out}}`;
}
