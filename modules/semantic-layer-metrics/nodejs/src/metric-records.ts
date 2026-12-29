/**
 * The points one question reads, once, and the samples of them each of its groups and windows is
 * evaluated over.
 */

import {
  matcherMatches,
  sourceReader,
  SourceLimitExceeded,
  type EvaluationWindow,
  type Matcher,
  type MetricsBoundedReadSource,
  type RawSeries,
  type SampleReader,
  type SelectorSpan,
} from "@telorun/metrics";
import type { InvokeContext } from "@telorun/sdk";

export const matchersKey = (matchers: Matcher[]): string => JSON.stringify(matchers);

/** A read stopped at a bound, in the dataset contract's terms. */
export class Exceeded {
  constructor(
    readonly bound: "duration" | "source",
    readonly cause?: unknown,
  ) {}
}

/** The first index of a sample after `instant`. */
export function after(samples: RawSeries["samples"], instant: number): number {
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (samples[middle].t <= instant) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** What the filters on the time dimension leave: where counted instants lie, and which count. */
export interface Period {
  from?: number;
  until: number;
  /** Whether instants between two that count may not, as beside a list of days. */
  gaps: boolean;
  counts(instant: number): boolean;
}

/**
 * How far after its own instant a sample stands in the question: a selector's `offset`, which has a
 * day answer with the samples of an earlier one. An `@` reads one instant whatever is asked, so
 * there it differs from window to window.
 */
const shiftIn = (span: SelectorSpan, window: EvaluationWindow): number => window.until - span.counted(window).until;

/** {@link shiftIn} for any window; 0 where an `@` gives every window its own. */
function shiftOf(span: SelectorSpan): number {
  const shift = shiftIn(span, { from: 0, until: 1 });
  return shift === shiftIn(span, { from: 1, until: 2 }) ? shift : 0;
}

/** The distinct shifts each selection is read with, by its key. */
export function shiftsBySelection(spans: readonly SelectorSpan[]): Map<string, number[]> {
  const shifts = new Map<string, number[]>();
  for (const span of spans) {
    const key = matchersKey(span.matchers);
    shifts.set(key, [...new Set([...(shifts.get(key) ?? []), shiftOf(span)])]);
  }
  return shifts;
}

/** The instants of the period the samples of a series count at, under one shift, ascending. */
export function* countedInstants({ samples }: RawSeries, shift: number, period: Period): Generator<number> {
  for (let at = period.from === undefined ? 0 : after(samples, period.from - shift - 1); at < samples.length; at++) {
    const instant = samples[at].t + shift;
    if (instant >= period.until) return;
    if (period.counts(instant)) yield instant;
  }
}

/** Whether a window holds a sample one selector counts. */
export function hasSampleIn({ samples }: RawSeries, span: SelectorSpan, window: EvaluationWindow, period: Period): boolean {
  const { from, until } = span.counted(window);
  const shift = window.until - until;
  for (let at = after(samples, until - 1) - 1; at >= 0 && samples[at].t >= from; at--) {
    if (period.counts(samples[at].t + shift)) return true;
  }
  return false;
}

/**
 * Reads every distinct selector of `spans` once, under the source's limits counted over all of
 * them and the time the question has left.
 */
export async function readSelections(
  source: MetricsBoundedReadSource,
  spans: readonly SelectorSpan[],
  remainingMs: () => number,
  ctx?: InvokeContext,
): Promise<Map<string, RawSeries[]>> {
  const wanted = new Map<string, { matchers: Matcher[]; start: number; end: number }>();
  for (const { matchers, start, end } of spans) {
    const key = matchersKey(matchers);
    const held = wanted.get(key);
    wanted.set(key, { matchers, start: Math.min(start, held?.start ?? start), end: Math.max(end, held?.end ?? end) });
  }
  const limits = source.limits();
  const beyond = (limit: string, maximum: number) =>
    new Exceeded("source", new Error(`the query reads more than the source's ${limit} (${maximum})`));
  const found = new Map<string, RawSeries[]>();
  let series = 0;
  let samples = 0;
  for (const [key, { matchers, start, end }] of wanted) {
    const left = remainingMs();
    if (left <= 0) throw new Exceeded("duration");
    let loaded: RawSeries[];
    try {
      // No sample lies before the epoch, and a source takes no instant before it.
      loaded = await sourceReader(source, ctx, left).select(matchers, Math.max(start, 1), Math.max(end, 1));
    } catch (error) {
      if (!(error instanceof SourceLimitExceeded)) throw error;
      throw error.limit === "duration" ? new Exceeded("duration") : new Exceeded("source", error);
    }
    const kept = loaded.filter((one) => matchers.every((m) => matcherMatches(m, one.labels[m.label] ?? "")));
    series += kept.length;
    for (const one of kept) samples += one.samples.length;
    if (series > limits.maxSeries) throw beyond("maxSeries", limits.maxSeries);
    if (samples > limits.maxSamples) throw beyond("maxSamples", limits.maxSamples);
    found.set(key, kept);
  }
  return found;
}

/** The shifts kept marked at once: an `@` beside a list of days has one for every window. */
const MOST_MARKED = 16;

/**
 * The series of one group, for the evaluator. Each is answered whole, never a copy of the part
 * asked for: a question reads it once per window, and the evaluator searches it.
 */
export class GroupSeries {
  readonly bySelection = new Map<string, RawSeries[]>();
  readonly #marked = new Map<string, RawSeries[]>();

  constructor(private readonly period: Period) {}

  add(key: string, series: RawSeries): void {
    const held = this.bySelection.get(key);
    if (held) held.push(series);
    else this.bySelection.set(key, [series]);
  }

  /** The reader for one window. How far before the window's end a selector reads is its shift. */
  reader(window: EvaluationWindow): SampleReader {
    return {
      select: (matchers, _, end) => {
        const key = matchersKey(matchers);
        return this.period.gaps ? this.#counted(key, window.until - 1 - end) : (this.bySelection.get(key) ?? []);
      },
    };
  }

  /** What the time filter leaves out is not counted, and still stands before the next sample. */
  #counted(key: string, shift: number): RawSeries[] {
    const at = `${shift} ${key}`;
    let marked = this.#marked.get(at);
    if (!marked) {
      const { from, counts } = this.period;
      const isKept = (instant: number) => (from !== undefined && instant < from) || counts(instant);
      marked = (this.bySelection.get(key) ?? []).map((one) => ({
        ...one,
        samples: one.samples.map((sample) => (isKept(sample.t + shift) ? sample : { ...sample, skipped: true })),
      }));
      if (this.#marked.size >= MOST_MARKED) this.#marked.clear();
      this.#marked.set(at, marked);
    }
    return marked;
  }
}
