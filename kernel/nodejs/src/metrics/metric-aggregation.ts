import type {
  ExponentialHistogramDataPoint,
  HistogramDataPoint,
  MetricExemplar,
  NumberDataPoint,
} from "@telorun/sdk";

/**
 * The in-process aggregations of `kernel/specs/metrics.md` §3: what one series
 * of one stream accumulates between exports. Every aggregation the
 * `MetricAggregation` fragment names is implemented here, so the set is closed.
 */

export type AggregationConfig =
  | { kind: "drop" }
  | { kind: "sum" }
  | { kind: "lastValue" }
  | { kind: "explicitBucketHistogram"; boundaries: readonly number[] }
  | { kind: "base2ExponentialBucketHistogram"; maxSize: number; maxScale: number };

export const DEFAULT_EXPONENTIAL_MAX_SIZE = 160;
export const DEFAULT_EXPONENTIAL_MAX_SCALE = 20;

/** OpenTelemetry's default explicit bucket boundaries. */
export const DEFAULT_HISTOGRAM_BOUNDARIES: readonly number[] = [
  0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000,
];

interface PointFrame {
  attributes: NumberDataPoint["attributes"];
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
}

/** What one series holds for one temporality. */
export interface Accumulation {
  /** True once anything was recorded since the accumulation was made. */
  readonly touched: boolean;
  record(value: number, exemplar: MetricExemplar | undefined): void;
}

export class SumAccumulation implements Accumulation {
  touched = false;
  sum = 0;
  exemplar: MetricExemplar | undefined;

  record(value: number, exemplar: MetricExemplar | undefined): void {
    this.touched = true;
    this.sum += value;
    if (exemplar) this.exemplar = exemplar;
  }

  point(frame: PointFrame): NumberDataPoint {
    return { ...frame, value: this.sum, exemplars: this.exemplar ? [this.exemplar] : [] };
  }
}

export class LastValueAccumulation implements Accumulation {
  touched = false;
  value = 0;
  exemplar: MetricExemplar | undefined;

  record(value: number, exemplar: MetricExemplar | undefined): void {
    this.touched = true;
    this.value = value;
    this.exemplar = exemplar;
  }

  point(frame: PointFrame): NumberDataPoint {
    return { ...frame, value: this.value, exemplars: this.exemplar ? [this.exemplar] : [] };
  }
}

export class ExplicitHistogramAccumulation implements Accumulation {
  touched = false;
  count = 0;
  sum = 0;
  min = Infinity;
  max = -Infinity;
  readonly counts: number[];
  /** The latest exemplar per bucket. */
  readonly exemplars: (MetricExemplar | undefined)[];

  constructor(readonly boundaries: readonly number[]) {
    this.counts = new Array(boundaries.length + 1).fill(0);
    this.exemplars = new Array(boundaries.length + 1).fill(undefined);
  }

  record(value: number, exemplar: MetricExemplar | undefined): void {
    this.touched = true;
    this.count += 1;
    this.sum += value;
    if (value < this.min) this.min = value;
    if (value > this.max) this.max = value;
    // Buckets are upper-inclusive: (bound[i-1], bound[i]].
    let index = 0;
    while (index < this.boundaries.length && value > this.boundaries[index]!) index += 1;
    this.counts[index]! += 1;
    if (exemplar) this.exemplars[index] = exemplar;
  }

  point(frame: PointFrame): HistogramDataPoint {
    return {
      ...frame,
      count: this.count,
      sum: this.sum,
      ...(this.count > 0 ? { min: this.min, max: this.max } : {}),
      bucketCounts: [...this.counts],
      explicitBounds: [...this.boundaries],
      exemplars: this.exemplars.filter((e): e is MetricExemplar => e !== undefined),
    };
  }
}

/** One sign's buckets of an exponential histogram: counts from `offset` upward. */
class ExponentialBuckets {
  offset = 0;
  counts: number[] = [];

  get empty(): boolean {
    return this.counts.length === 0;
  }

  /** The index range the buckets would span with `index` added. */
  spanWith(index: number): [number, number] {
    if (this.empty) return [index, index];
    return [Math.min(this.offset, index), Math.max(this.offset + this.counts.length - 1, index)];
  }

  increment(index: number): void {
    if (this.empty) {
      this.offset = index;
      this.counts = [1];
      return;
    }
    if (index < this.offset) {
      this.counts = [...new Array(this.offset - index).fill(0), ...this.counts];
      this.offset = index;
    } else if (index >= this.offset + this.counts.length) {
      this.counts.push(...new Array(index - (this.offset + this.counts.length) + 1).fill(0));
    }
    this.counts[index - this.offset]! += 1;
  }

  /** Merge buckets so each new bucket covers 2^by old ones. */
  downscale(by: number): void {
    if (by <= 0 || this.empty) return;
    const merged = new Map<number, number>();
    this.counts.forEach((count, i) => {
      const index = (this.offset + i) >> by;
      merged.set(index, (merged.get(index) ?? 0) + count);
    });
    const indexes = [...merged.keys()];
    const low = Math.min(...indexes);
    const high = Math.max(...indexes);
    this.offset = low;
    this.counts = new Array(high - low + 1).fill(0);
    for (const [index, count] of merged) this.counts[index - low] = count;
  }
}

/** The bucket index of a positive `value` at `scale`: bucket i holds (2^(i/2^scale), 2^((i+1)/2^scale)]. */
export function exponentialIndex(value: number, scale: number): number {
  let exponent = Math.floor(Math.log2(value));
  if (2 ** exponent > value) exponent -= 1;
  else if (2 ** (exponent + 1) <= value) exponent += 1;
  const exactPower = 2 ** exponent === value;
  if (scale <= 0) return (exactPower ? exponent - 1 : exponent) >> -scale;
  if (exactPower) return (exponent << scale) - 1;
  const index = Math.ceil(Math.log2(value) * 2 ** scale) - 1;
  // Log rounding may land one bucket off at a power-of-two boundary: clamp to the exponent's range.
  return Math.min(Math.max(index, exponent << scale), ((exponent + 1) << scale) - 1);
}

export class ExponentialHistogramAccumulation implements Accumulation {
  touched = false;
  count = 0;
  sum = 0;
  min = Infinity;
  max = -Infinity;
  zeroCount = 0;
  scale: number;
  readonly positive = new ExponentialBuckets();
  readonly negative = new ExponentialBuckets();
  exemplar: MetricExemplar | undefined;

  constructor(
    private readonly maxSize: number,
    maxScale: number,
  ) {
    this.scale = maxScale;
  }

  record(value: number, exemplar: MetricExemplar | undefined): void {
    this.touched = true;
    this.count += 1;
    this.sum += value;
    if (value < this.min) this.min = value;
    if (value > this.max) this.max = value;
    if (exemplar) this.exemplar = exemplar;
    if (value === 0) {
      this.zeroCount += 1;
      return;
    }
    const buckets = value > 0 ? this.positive : this.negative;
    let index = exponentialIndex(Math.abs(value), this.scale);
    let [low, high] = buckets.spanWith(index);
    let change = 0;
    while (high - low + 1 > this.maxSize) {
      low >>= 1;
      high >>= 1;
      change += 1;
    }
    if (change > 0) {
      this.positive.downscale(change);
      this.negative.downscale(change);
      this.scale -= change;
      index = exponentialIndex(Math.abs(value), this.scale);
    }
    buckets.increment(index);
  }

  point(frame: PointFrame): ExponentialHistogramDataPoint {
    return {
      ...frame,
      count: this.count,
      sum: this.sum,
      ...(this.count > 0 ? { min: this.min, max: this.max } : {}),
      scale: this.scale,
      zeroCount: this.zeroCount,
      positive: { offset: this.positive.offset, bucketCounts: [...this.positive.counts] },
      negative: { offset: this.negative.offset, bucketCounts: [...this.negative.counts] },
      exemplars: this.exemplar ? [this.exemplar] : [],
    };
  }
}

export type AnyAccumulation =
  | SumAccumulation
  | LastValueAccumulation
  | ExplicitHistogramAccumulation
  | ExponentialHistogramAccumulation;

/** A fresh accumulation for an aggregation that exports something. */
export function newAccumulation(config: Exclude<AggregationConfig, { kind: "drop" }>): AnyAccumulation {
  switch (config.kind) {
    case "sum":
      return new SumAccumulation();
    case "lastValue":
      return new LastValueAccumulation();
    case "explicitBucketHistogram":
      return new ExplicitHistogramAccumulation(config.boundaries);
    case "base2ExponentialBucketHistogram":
      return new ExponentialHistogramAccumulation(config.maxSize, config.maxScale);
  }
}
