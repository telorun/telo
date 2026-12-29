/** The values a PromQL evaluation passes between nodes. */

import type { FloatHistogram } from "./native-histogram.js";

export type Labels = Readonly<Record<string, string>>;

export const NAME_LABEL = "__name__";

export interface Sample {
  labels: Labels;
  f: number;
  h?: FloatHistogram;
  /** The sample's own timestamp (ms), read by `timestamp()`. */
  t: number;
  /** The metric name goes when the evaluation ends (Prometheus' delayed name removal). */
  dropName?: boolean;
}

export interface FloatPoint { t: number; f: number }
export interface HistogramPoint { t: number; h: FloatHistogram }

export interface Series {
  labels: Labels;
  floats: FloatPoint[];
  histograms: HistogramPoint[];
  dropName?: boolean;
}

export type Value =
  | { type: "scalar"; value: number }
  | { type: "string"; value: string }
  | { type: "vector"; samples: Sample[] }
  | { type: "matrix"; series: Series[] };

/** A raw sample as a source holds it; `stale` marks the end of a series. */
export interface RawSample {
  t: number;
  f?: number;
  h?: FloatHistogram;
  stale?: boolean;
  /** When the counter this sample totals started (ms), where the source says it. */
  start?: number;
  /** On a delta series, the point's own value: what it added to the running total `f` or `h`. */
  added?: number | FloatHistogram;
  /** A sample an evaluation over a window does not count, though it stands before the next. */
  skipped?: boolean;
}

export interface RawSeries {
  labels: Labels;
  /** Ascending by `t`. */
  samples: RawSample[];
}

export class PromqlEvaluationError extends Error {}

/** One string per labelset: the identity series are compared by. */
export function labelsKey(labels: Labels, omit?: ReadonlySet<string>): string {
  const keys = Object.keys(labels).filter((k) => !omit?.has(k)).sort();
  return JSON.stringify(keys.map((k) => [k, labels[k]]));
}

export function onlyLabels(labels: Labels, keep: Iterable<string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keep) if (labels[k] !== undefined && labels[k] !== "") out[k] = labels[k]!;
  return out;
}

export function withoutLabels(labels: Labels, drop: Iterable<string>): Record<string, string> {
  const out: Record<string, string> = { ...labels };
  for (const k of drop) delete out[k];
  return out;
}

export function compareLabels(a: Labels, b: Labels): number {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
    if (ka[i] !== kb[i]) return ka[i]! < kb[i]! ? -1 : 1;
    const va = a[ka[i]!]!;
    const vb = b[kb[i]!]!;
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return ka.length - kb.length;
}
