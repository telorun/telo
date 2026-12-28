/**
 * Evaluation over a window of the caller's own (`range: window`), where a sample is a record at
 * its instant and a counter's sample stands for the growth since the sample before it. What comes
 * before a sample is decided once, for the caller's whole period and never per window, so windows
 * of any width add up alike, and delta and cumulative series read alike.
 */

import type { AtModifier, CallNode } from "./expression.js";
import { callFunction, type CallContext } from "./functions.js";
import { IncompatibleHistogramsError, type FloatHistogram } from "./native-histogram.js";
import type { RawSample, Sample, Series, Value } from "./values.js";

/** Half-open, in milliseconds: `from` is inside, `until` is not. */
export interface EvaluationWindow {
  from: number;
  until: number;
  /**
   * The period the window is a part of, which decides what is read before it; the window itself
   * when left out. Without a `from` the period has no start.
   */
  period?: { from?: number };
}

/**
 * The window a selector or subquery reads: moved back by its `offset`, or ending at the instant
 * its `@` names, as an instant query at the window's end does, and then a period of its own.
 */
export function shiftedWindow({ from, until, period }: EvaluationWindow, at: AtModifier | undefined, offset = 0): EvaluationWindow {
  const end = typeof at === "number" ? Math.round(at * 1000) + 1 : until;
  const window = { from: end - offset - (until - from), until: end - offset };
  if (period === undefined || typeof at === "number") return window;
  return { ...window, period: period.from === undefined ? {} : { from: period.from - offset } };
}

/** The earliest instant a window's period reads: `lookback` before its start, or anything. */
export function periodReach({ from, period }: EvaluationWindow, lookback: number): number {
  const start = period === undefined ? from : period.from;
  return start === undefined ? -Infinity : start - lookback;
}

/** A sample of a window beside the sample read before it. */
export interface Step {
  now: RawSample;
  before?: RawSample;
  /** With nothing before it, whether the whole of a counter's sample is growth. */
  whole: boolean;
}

/**
 * The steps of a window whose samples are `[begin, end)` of a series: each counted sample beside
 * the last one before it that is no staleness marker, one the caller leaves out included.
 */
export function windowSteps(
  samples: readonly RawSample[],
  begin: number,
  end: number,
  window: EvaluationWindow,
  lookback: number,
): Step[] {
  const reach = periodReach(window, lookback);
  let before: RawSample | undefined;
  for (let i = begin - 1; i >= 0 && samples[i]!.t >= reach; i--) {
    if (samples[i]!.stale) continue;
    before = samples[i];
    break;
  }
  const steps: Step[] = [];
  for (let i = begin; i < end; i++) {
    const now = samples[i]!;
    if (now.stale) continue;
    if (!now.skipped) {
      // A counter that started after the earliest instant read has no sample that was missed.
      const floor = reach === -Infinity ? now.t - lookback : reach;
      const whole = !before && now.start !== undefined && now.start < now.t && now.start >= floor;
      steps.push({ now, before, whole });
    }
    before = now;
  }
  return steps;
}

/** A series of one window, with the steps a function reading the previous sample takes. */
export interface WindowSeries extends Series {
  steps?: Step[];
}

/** The steps of a matrix a subquery answered: nothing is known before its first point. */
function stepsOf(series: WindowSeries): Step[] {
  if (series.steps) return series.steps;
  const points: RawSample[] = [...series.floats, ...series.histograms].sort((a, b) => a.t - b.t);
  return points.map((now, i) => ({ now, ...(i === 0 ? {} : { before: points[i - 1] }), whole: false }));
}

const resets = (before: FloatHistogram, now: FloatHistogram) =>
  before.usesCustomBuckets() !== now.usesCustomBuckets() ||
  (now.usesCustomBuckets() && JSON.stringify(now.customValues) !== JSON.stringify(before.customValues)) ||
  now.detectReset(before);

/** Whether the series began anew after the sample before, however high its value has climbed
 *  since: the zero Prometheus puts at a created timestamp newer than the last sample. */
const restarted = ({ now, before }: Step) => !!before && now.start !== undefined && now.start > before.t;

/** What one step adds, and how long it covers; nothing where its sample is only a baseline. */
function stepGrowth(step: Step): { value: number | FloatHistogram; covers: number } | undefined {
  const { now, before, whole } = step;
  const anew = restarted(step);
  const covers = now.t - (anew ? now.start! : (before?.t ?? now.start ?? now.t));
  // A delta point states its own growth, whatever stands before it.
  if (now.added !== undefined) return { value: typeof now.added === "number" ? now.added : now.added.copy(), covers };
  if (!before) return whole ? { value: now.h ? now.h.copy() : now.f!, covers } : undefined;
  if (!!before.h !== !!now.h) return undefined;
  if (!now.h) return { value: anew || now.f! < before.f! ? now.f! : now.f! - before.f!, covers };
  return { value: anew || resets(before.h!, now.h) ? now.h.copy() : now.h.copy().sub(before.h!), covers };
}

/** The growth of a window's samples, and how long the samples counted cover. */
function growth(steps: readonly Step[]): { value: number | FloatHistogram; covers: number } | undefined {
  let value: number | FloatHistogram | undefined;
  let covers = 0;
  for (const step of steps) {
    const grown = stepGrowth(step);
    if (!grown) continue;
    covers += grown.covers;
    if (value === undefined) value = grown.value;
    else if (typeof value === "number" && typeof grown.value === "number") value += grown.value;
    else if (typeof value !== "number" && typeof grown.value !== "number") value = value.add(grown.value);
    else return undefined;
  }
  if (value === undefined) return undefined;
  if (typeof value !== "number") value.counterResetHint = "gauge";
  return { value, covers };
}

/** The change from the sample before the window, or the window's first, to its last. */
function change(steps: readonly Step[]): number | FloatHistogram | undefined {
  const last = steps[steps.length - 1]?.now;
  const first = steps[0]?.before ?? (steps.length > 1 ? steps[0]!.now : undefined);
  if (!last || !first || !!first.h !== !!last.h) return undefined;
  if (!last.h) return last.f! - first.f!;
  const value = last.h.copy().sub(first.h!);
  value.counterResetHint = "gauge";
  return value;
}

/** The two samples of a step as a series, for a function comparing neighbours. */
function neighbours(series: Series, { now, before }: Step): Series {
  const both = before ? [before, now] : [now];
  return {
    labels: series.labels,
    floats: both.flatMap((p) => (p.h ? [] : [{ t: p.t, f: p.f! }])),
    histograms: both.flatMap((p) => (p.h ? [{ t: p.t, h: p.h }] : [])),
  };
}

const PREVIOUS_SAMPLE_FUNCTIONS = new Set(["increase", "rate", "delta", "irate", "idelta", "changes", "resets"]);

/** Whether a function reads the sample before a window. */
export const readsPreviousSample = (fn: string): boolean => PREVIOUS_SAMPLE_FUNCTIONS.has(fn);

/** A function reading the sample before the window, over the matrix of one. */
export function windowCall(node: CallNode, args: Value[], ctx: CallContext): Value {
  const matrix = args[0] as { type: "matrix"; series: WindowSeries[] };
  const { call } = node;
  const compare = (series: Series[]) =>
    callFunction(node, [{ type: "matrix", series }, ...args.slice(1)], ctx) as { type: "vector"; samples: Sample[] };
  const samples: Sample[] = [];
  const answer = (series: Series, value: number | FloatHistogram) =>
    samples.push(
      typeof value === "number"
        ? { labels: series.labels, f: value, t: ctx.time, dropName: true }
        : { labels: series.labels, f: 0, h: value, t: ctx.time, dropName: true },
    );
  for (const series of matrix.series) {
    const steps = stepsOf(series);
    try {
      if (call === "irate" || call === "idelta") {
        const last = steps[steps.length - 1]!;
        // A counter's last rate is over what it grew from nothing since it began anew.
        const from = call === "irate" && restarted(last) && !last.now.h ? { ...last, before: { t: last.now.start!, f: 0 } } : last;
        samples.push(...compare([neighbours(series, from)]).samples);
      } else if (call === "changes" || call === "resets") {
        const each = steps.map((step) =>
          call === "resets" && restarted(step) ? 1 : (compare([neighbours(series, step)]).samples[0]?.f ?? 0),
        );
        answer(series, each.reduce((total, one) => total + one, 0));
      } else if (call === "delta") {
        const value = change(steps);
        if (value !== undefined) answer(series, value);
      } else {
        const grown = growth(steps);
        if (!grown) continue;
        const seconds = Math.max(ctx.matrix!.range, grown.covers) / 1000;
        if (call === "increase") answer(series, grown.value);
        else answer(series, typeof grown.value === "number" ? grown.value / seconds : grown.value.div(seconds));
      }
    } catch (error) {
      // Layouts that do not add up give a series no value, as a range function gives none.
      if (!(error instanceof IncompatibleHistogramsError)) throw error;
    }
  }
  return { type: "vector", samples };
}
