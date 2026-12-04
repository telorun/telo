import type { MetricExemplar } from "@telorun/sdk";
import type { SeriesDescriptor } from "@telorun/metrics";
import type { StoredPointBody } from "./point-codec.js";

/** Exemplars one rolled point keeps. */
const MAX_EXEMPLARS = 20;

interface Buckets {
  offset: number;
  bucketCounts: number[];
}

type Body = StoredPointBody & Record<string, any>;

/**
 * Folds the points of one bucket into the one the coarser tier keeps. A point whose
 * meaning does not add — a gauge, a summary, any cumulative series — keeps the
 * latest point of the bucket; a delta sum and a delta histogram add, so the rolled
 * point still counts everything the bucket saw. The latest point is decided by the
 * raw instants (`lastTimeUnixNano` carries the newest one folded so far), so a late
 * arrival never replaces a newer value.
 */
export function foldPoint(
  descriptor: Pick<SeriesDescriptor, "type" | "temporality">,
  into: StoredPointBody | undefined,
  point: StoredPointBody,
): StoredPointBody {
  const next = point as Body;
  if (!into) return { ...next, lastTimeUnixNano: next.lastTimeUnixNano ?? next.timeUnixNano };
  const acc = into as Body;
  const accLast = acc.lastTimeUnixNano ?? acc.timeUnixNano;
  const nextLast = next.lastTimeUnixNano ?? next.timeUnixNano;
  const later = nextLast >= accLast ? next : acc;
  const lastTimeUnixNano = nextLast >= accLast ? nextLast : accLast;
  const start = acc.startTimeUnixNano < next.startTimeUnixNano ? acc.startTimeUnixNano : next.startTimeUnixNano;
  if (descriptor.temporality === "delta") {
    if (descriptor.type === "sum") {
      return { ...later, startTimeUnixNano: start, value: acc.value + next.value, exemplars: exemplars(acc, next), lastTimeUnixNano } as StoredPointBody;
    }
    if (descriptor.type === "histogram" && sameBounds(acc.explicitBounds, next.explicitBounds)) {
      return {
        ...later,
        startTimeUnixNano: start,
        count: acc.count + next.count,
        sum: acc.sum + next.sum,
        ...extremes(acc, next),
        bucketCounts: acc.bucketCounts.map((count: number, index: number) => count + next.bucketCounts[index]),
        exemplars: exemplars(acc, next),
        lastTimeUnixNano,
      } as StoredPointBody;
    }
    if (descriptor.type === "exponentialHistogram") {
      return { ...mergeExponential(acc, next), startTimeUnixNano: start, exemplars: exemplars(acc, next), lastTimeUnixNano };
    }
  }
  return { ...later, lastTimeUnixNano };
}

function exemplars(a: Body, b: Body): MetricExemplar[] {
  return [...(a.exemplars ?? []), ...(b.exemplars ?? [])].slice(-MAX_EXEMPLARS);
}

function sameBounds(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((bound, index) => bound === b[index]);
}

function extremes(a: Body, b: Body): { min?: number; max?: number } {
  const out: { min?: number; max?: number } = {};
  if (a.min !== undefined || b.min !== undefined) out.min = Math.min(a.min ?? Infinity, b.min ?? Infinity);
  if (a.max !== undefined || b.max !== undefined) out.max = Math.max(a.max ?? -Infinity, b.max ?? -Infinity);
  return out;
}

/** Delta exponential histograms: both brought to the coarser scale, bucket counts added. */
function mergeExponential(a: Body, b: Body): Body {
  const scale = Math.min(a.scale, b.scale);
  return {
    ...(b.timeUnixNano >= a.timeUnixNano ? b : a),
    scale,
    count: a.count + b.count,
    sum: a.sum + b.sum,
    ...extremes(a, b),
    zeroCount: a.zeroCount + b.zeroCount,
    positive: addBuckets(rescale(a.positive, a.scale - scale), rescale(b.positive, b.scale - scale)),
    negative: addBuckets(rescale(a.negative, a.scale - scale), rescale(b.negative, b.scale - scale)),
  };
}

/** Each lower scale halves the index range: index i moves to i >> 1. */
function rescale(buckets: Buckets, shift: number): Map<number, number> {
  const out = new Map<number, number>();
  buckets.bucketCounts.forEach((count, position) => {
    const index = (buckets.offset + position) >> shift;
    out.set(index, (out.get(index) ?? 0) + count);
  });
  return out;
}

function addBuckets(a: Map<number, number>, b: Map<number, number>): Buckets {
  const counts = new Map(a);
  for (const [index, count] of b) counts.set(index, (counts.get(index) ?? 0) + count);
  if (counts.size === 0) return { offset: 0, bucketCounts: [] };
  const indexes = [...counts.keys()];
  const offset = Math.min(...indexes);
  const last = Math.max(...indexes);
  const bucketCounts = new Array<number>(last - offset + 1).fill(0);
  for (const [index, count] of counts) bucketCounts[index - offset] = count;
  return { offset, bucketCounts };
}
