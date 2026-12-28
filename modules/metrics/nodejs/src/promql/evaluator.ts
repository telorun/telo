/**
 * PromQL evaluation over a `Metrics.Expression` tree, following Prometheus 3's
 * engine: left-open windows, a lookback for instant selectors, step-aligned
 * subqueries, `@` / `offset`, delayed metric-name removal and native histograms.
 */

import { aggregate } from "./aggregation.js";
import {
  COMPARISON_OPS, SET_OPS, WINDOW_RANGE, nodeKind, numberValue,
  type AggregateNode, type BinaryNode, type CallNode, type ExpressionNode, type Matcher,
  type MetricRef, type RangeNode, type SelectorNode, type SubqueryNode,
} from "./expression.js";
import { callFunction, type MatrixArgument } from "./functions.js";
import { periodReach, readsPreviousSample, shiftedWindow, windowCall, windowSteps, type EvaluationWindow, type WindowSeries } from "./window.js";
import { histogramsEqualForChanges } from "./histogram-equality.js";
import { IncompatibleHistogramsError, type FloatHistogram } from "./native-histogram.js";
import { checkTypes, matcherMatches } from "./parser.js";
import { selectorName } from "./printer.js";
import {
  NAME_LABEL, PromqlEvaluationError, compareLabels, labelsKey, onlyLabels, withoutLabels,
  type Labels, type RawSeries, type Sample, type Series, type Value,
} from "./values.js";

export interface SampleReader {
  /**
   * Every series matching all `matchers` with its samples in `[start, end]` (ms, inclusive). It may
   * answer more of a series than asked: the evaluator finds its own by search.
   */
  select(matchers: Matcher[], start: number, end: number): Promise<RawSeries[]> | RawSeries[];
}

export interface EvaluationOptions {
  /** How far back an instant selector looks for a sample, ms. */
  lookbackDelta?: number;
  /** The step of a subquery that names none, ms. */
  defaultSubqueryStep?: number;
  /** The most samples the query may load. */
  maxSamples?: number;
  /** The most series the query may load. */
  maxSeries?: number;
  /**
   * The caller's own window, which `range: window` spans and in which a bare selector answers
   * the level at its last sample. It applies outside subqueries only.
   */
  window?: EvaluationWindow;
}

export class QueryTooLargeError extends Error {
  constructor(message: string, readonly limit: "series" | "samples" | "steps") {
    super(message);
  }
}

/** A range query evaluates at most this many steps past its start, as in Prometheus. */
export const MAX_RANGE_STEPS = 11_000;

const DEFAULT_LOOKBACK = 5 * 60_000;
const DEFAULT_SUBQUERY_STEP = 60_000;

interface Context {
  start: number;
  end: number;
  lookback: number;
  subqueryStep: number;
  data: Map<SelectorNode, RawSeries[]>;
  window?: EvaluationWindow;
  /** Under a window, each bare selector's instant: the last sample of those sharing its shift. */
  levels: Map<SelectorNode, number>;
}

export function selectorMatchers(selector: SelectorNode): Matcher[] {
  const out: Matcher[] = [];
  const name = selectorName(selector);
  if (name !== undefined) out.push({ label: NAME_LABEL, op: "=", value: name });
  if (selector.metric !== undefined && typeof selector.metric === "object") {
    const scope = (selector.metric as MetricRef).scope;
    if (scope) {
      out.push({ label: "otel_scope_name", op: "=", value: scope.name });
      if (scope.version !== undefined) out.push({ label: "otel_scope_version", op: "=", value: scope.version });
    }
  }
  out.push(...(selector.matchers ?? []));
  return out;
}

type WindowContext = Pick<Context, "lookback" | "start" | "end" | "window">;

const atTime = (at: SelectorNode["at"], ctx: Pick<Context, "start" | "end">): number | undefined => {
  if (at === undefined) return undefined;
  if (at === "start") return ctx.start;
  if (at === "end") return ctx.end;
  return Math.round(at * 1000);
};

/** The window a modified read of the caller's covers; `@ start()` and `@ end()` are its own end. */
const windowOf = (window: EvaluationWindow, at: SelectorNode["at"], offset: number | undefined) =>
  shiftedWindow(window, typeof at === "number" ? at : undefined, offset);

const writtenRange = (range: number | typeof WINDOW_RANGE, where: string): number => {
  if (range !== WINDOW_RANGE) return range;
  throw new PromqlEvaluationError(`a ${where} of 'window' is evaluated where no window is given`);
};

type Shift = (window: EvaluationWindow) => EvaluationWindow;

/** What walking a tree under a window finds beside the windows read. */
interface Walked {
  /** The bare selectors under the window itself, which answer a level. */
  levelled: Set<SelectorNode>;
  /** The span of a given window each selector's samples are taken from. */
  counted: Map<SelectorNode, Shift>;
}

const walked = (): Walked => ({ levelled: new Set(), counted: new Map() });

/** The time window each selector reads over a query from `start` to `end`. */
function selectorWindows(
  node: ExpressionNode,
  start: number,
  end: number,
  ctx: WindowContext,
  out: Map<SelectorNode, [number, number]>,
  found: Walked,
  outer: Shift = (window) => window,
): void {
  const add = (selector: SelectorNode, from: number, to: number) => {
    const prev = out.get(selector);
    out.set(selector, prev ? [Math.min(prev[0], from), Math.max(prev[1], to)] : [from, to]);
  };
  const read = (selector: SelectorNode, range: number) => {
    const at = atTime(selector.at, ctx);
    add(selector, (at ?? start) - (selector.offset ?? 0) - range, (at ?? end) - (selector.offset ?? 0));
  };
  const count = (selector: SelectorNode) =>
    found.counted.set(selector, ctx.window ? (window) => windowOf(window, selector.at, selector.offset) : outer);
  const instant = (selector: SelectorNode) => {
    count(selector);
    if (!ctx.window) return read(selector, ctx.lookback);
    const window = windowOf(ctx.window, selector.at, selector.offset);
    found.levelled.add(selector);
    add(selector, window.from - ctx.lookback, window.until - 1);
  };
  const within = (child: ExpressionNode) => selectorWindows(child, start, end, ctx, out, found, outer);
  switch (nodeKind(node)) {
    case "selector": instant(node as SelectorNode); return;
    case "range": {
      const { selector, range } = node as RangeNode;
      count(selector);
      if (range !== WINDOW_RANGE || !ctx.window) return read(selector, writtenRange(range, "range"));
      const window = windowOf(ctx.window, selector.at, selector.offset);
      // The samples before the window, as far back as its period reads.
      add(selector, Math.min(window.from, Math.max(periodReach(window, ctx.lookback), 0)), window.until - 1);
      return;
    }
    case "subquery": {
      const s = node as SubqueryNode;
      const inner = { ...ctx, window: undefined };
      if (s.range === WINDOW_RANGE && ctx.window) {
        const window = windowOf(ctx.window, s.at, s.offset);
        selectorWindows(s.subquery, window.from, window.until - 1, inner, out, found, (w) => windowOf(w, s.at, s.offset));
        return;
      }
      const at = atTime(s.at, ctx);
      const range = writtenRange(s.range, "subquery's range");
      selectorWindows(s.subquery, (at ?? start) - (s.offset ?? 0) - range, (at ?? end) - (s.offset ?? 0), inner, out, found, outer);
      return;
    }
    case "call": {
      const c = node as CallNode;
      for (const arg of c.args) within(arg);
      if (c.call === "info") instant(infoSelector(c));
      return;
    }
    case "aggregate": {
      const a = node as AggregateNode;
      if (a.param !== undefined) within(a.param);
      within(a.expr);
      return;
    }
    case "binary":
      within((node as BinaryNode).left);
      within((node as BinaryNode).right);
      return;
    case "negate": within((node as { negate: ExpressionNode }).negate); return;
    default: return;
  }
}

/** What one selector reads: the series its matchers admit, with their samples in `[start, end]` (ms). */
export interface SelectorSpan {
  matchers: Matcher[];
  start: number;
  end: number;
  /** Which instants of a window inside the given one are the selector's own samples of it. */
  counted(window: EvaluationWindow): EvaluationWindow;
}

/**
 * What every selector of `expr` reads when evaluated over `window`, or over any window inside it,
 * so a caller evaluating many windows can read once.
 */
export function windowSelections(expr: ExpressionNode, window: EvaluationWindow, options: EvaluationOptions = {}): SelectorSpan[] {
  const lookback = options.lookbackDelta ?? DEFAULT_LOOKBACK;
  const end = window.until - 1;
  const windows = new Map<SelectorNode, [number, number]>();
  const found = walked();
  selectorWindows(expr, end, end, { lookback, start: end, end, window }, windows, found);
  return [...windows].map(([selector, [from, to]]) => ({
    matchers: selectorMatchers(selector),
    start: from,
    end: to,
    counted: found.counted.get(selector)!,
  }));
}

async function load(expr: ExpressionNode, reader: SampleReader, start: number, end: number, options: EvaluationOptions): Promise<Context> {
  const lookback = options.lookbackDelta ?? DEFAULT_LOOKBACK;
  const base = { start, end, lookback, window: options.window };
  const windows = new Map<SelectorNode, [number, number]>();
  const found = walked();
  selectorWindows(expr, start, end, base, windows, found);
  const data = new Map<SelectorNode, RawSeries[]>();
  let series = 0;
  let samples = 0;
  for (const [selector, [s, e]] of windows) {
    const loaded = await reader.select(selectorMatchers(selector), s, e);
    const matchers = selectorMatchers(selector);
    const kept = loaded.filter((one) => matchers.every((m) => matcherMatches(m, one.labels[m.label] ?? "")));
    series += kept.length;
    for (const one of kept) samples += one.samples.length;
    if (options.maxSeries !== undefined && series > options.maxSeries) {
      throw new QueryTooLargeError(`the query reads more than ${options.maxSeries} series`, "series");
    }
    if (options.maxSamples !== undefined && samples > options.maxSamples) {
      throw new QueryTooLargeError(`the query reads more than ${options.maxSamples} samples`, "samples");
    }
    data.set(selector, kept);
  }
  return { ...base, subqueryStep: options.defaultSubqueryStep ?? DEFAULT_SUBQUERY_STEP, data, levels: levelsOf(options.window, found.levelled, data) };
}

function levelsOf(
  window: EvaluationWindow | undefined,
  selectors: ReadonlySet<SelectorNode>,
  data: ReadonlyMap<SelectorNode, RawSeries[]>,
): Map<SelectorNode, number> {
  const levels = new Map<SelectorNode, number>();
  if (!window) return levels;
  const shifts = new Map<string, { selectors: SelectorNode[]; last?: number }>();
  for (const selector of selectors) {
    const key = JSON.stringify([selector.at ?? null, selector.offset ?? 0]);
    const shift = shifts.get(key) ?? { selectors: [] };
    shifts.set(key, shift);
    shift.selectors.push(selector);
    const { from, until } = windowOf(window, selector.at, selector.offset);
    for (const { samples } of data.get(selector) ?? []) {
      let at = upperIndex(samples, until - 1) - 1;
      while (at >= 0 && samples[at]!.skipped && samples[at]!.t >= from) at--;
      const sample = samples[at];
      if (sample && !sample.skipped && sample.t >= from && (shift.last === undefined || sample.t > shift.last)) shift.last = sample.t;
    }
  }
  for (const { selectors: sharing, last } of shifts.values()) {
    if (last !== undefined) for (const selector of sharing) levels.set(selector, last);
  }
  return levels;
}

/** Evaluates `expr` at one instant `time` (ms). */
export async function evaluateInstant(expr: ExpressionNode, reader: SampleReader, time: number, options: EvaluationOptions = {}): Promise<Value> {
  checkTypesOrThrow(expr);
  const ctx = await load(expr, reader, time, time, options);
  const value = evaluate(expr, time, ctx);
  return finish(value);
}

/** Evaluates `expr` at every step from `start` to `end` (ms); the result is one series per labelset. */
export async function evaluateRange(expr: ExpressionNode, reader: SampleReader, start: number, end: number, step: number, options: EvaluationOptions = {}): Promise<Series[]> {
  const type = checkTypesOrThrow(expr);
  if (type !== "scalar" && type !== "vector") {
    throw new PromqlEvaluationError(`invalid expression type "${type === "matrix" ? "range vector" : type}" for range query, must be Scalar or instant Vector`);
  }
  if (step <= 0) throw new PromqlEvaluationError("zero or negative query resolution step widths are not accepted");
  if (end < start) throw new PromqlEvaluationError("end timestamp must not be before start time");
  if ((end - start) / step > MAX_RANGE_STEPS) {
    throw new QueryTooLargeError(`the query evaluates more than ${MAX_RANGE_STEPS + 1} steps; widen the step or narrow the range`, "steps");
  }
  const ctx = await load(expr, reader, start, end, options);
  const bySeries = new Map<string, Series>();
  for (let t = start; t <= end; t += step) {
    const value = evaluate(expr, t, ctx);
    const samples: Sample[] = value.type === "scalar" ? [{ labels: {}, f: value.value, t }] : value.type === "vector" ? value.samples : [];
    const cleaned = dropNames(samples);
    for (const s of cleaned) {
      const key = labelsKey(s.labels);
      let series = bySeries.get(key);
      if (!series) bySeries.set(key, series = { labels: s.labels, floats: [], histograms: [] });
      if (s.h) series.histograms.push({ t, h: s.h });
      else series.floats.push({ t, f: s.f });
    }
  }
  return [...bySeries.values()].sort((a, b) => compareLabels(a.labels, b.labels));
}

function checkTypesOrThrow(expr: ExpressionNode) {
  try {
    return checkTypes(expr);
  } catch (error) {
    throw new PromqlEvaluationError((error as Error).message);
  }
}

function finish(value: Value): Value {
  if (value.type === "vector") return { type: "vector", samples: dropNames(value.samples) };
  if (value.type === "matrix") {
    const series = value.series.map((s) => (s.dropName ? { ...s, labels: withoutLabels(s.labels, [NAME_LABEL]), dropName: false } : s));
    assertUnique(series.map((s) => s.labels));
    return { type: "matrix", series: series.sort((a, b) => compareLabels(a.labels, b.labels)) };
  }
  return value;
}

function dropNames(samples: Sample[]): Sample[] {
  const out = samples.map((s) => (s.dropName ? { ...s, labels: withoutLabels(s.labels, [NAME_LABEL]), dropName: false } : s));
  assertUnique(out.map((s) => s.labels));
  return out;
}

function assertUnique(labelsets: Labels[]): void {
  const seen = new Set<string>();
  for (const labels of labelsets) {
    const key = labelsKey(labels);
    if (seen.has(key)) throw new PromqlEvaluationError("vector cannot contain metrics with the same labelset");
    seen.add(key);
  }
}

export function evaluate(node: ExpressionNode, t: number, ctx: Context): Value {
  switch (nodeKind(node)) {
    case "number": return { type: "scalar", value: numberValue(node as number) };
    case "string": return { type: "string", value: (node as { string: string }).string };
    case "label": return { type: "string", value: (node as { label: string }).label };
    case "selector": return { type: "vector", samples: instantSelect(node as SelectorNode, t, ctx) };
    case "range": return { type: "matrix", series: rangeSelect(node as RangeNode, t, ctx) };
    case "subquery": return { type: "matrix", series: subquery(node as SubqueryNode, t, ctx) };
    case "negate": {
      const v = evaluate((node as { negate: ExpressionNode }).negate, t, ctx);
      if (v.type === "scalar") return { type: "scalar", value: -v.value };
      if (v.type !== "vector") throw new PromqlEvaluationError("unary minus applies to a scalar or an instant vector");
      return {
        type: "vector",
        samples: v.samples.map((s) => ({ ...s, f: -s.f, h: s.h?.mul(-1), dropName: true })),
      };
    }
    case "call": return call(node as CallNode, t, ctx);
    case "aggregate": {
      const a = node as AggregateNode;
      const param = a.param === undefined ? undefined : evaluate(a.param, t, ctx);
      const input = evaluate(a.expr, t, ctx);
      if (input.type !== "vector") throw new PromqlEvaluationError("aggregation expects an instant vector");
      return { type: "vector", samples: aggregate(a, param, input.samples) };
    }
    case "binary": return binary(node as BinaryNode, t, ctx);
  }
}

function instantSelect(selector: SelectorNode, t: number, ctx: Context): Sample[] {
  const ref = ctx.window ? ctx.levels.get(selector) : (atTime(selector.at, ctx) ?? t) - (selector.offset ?? 0);
  if (ref === undefined) return [];
  const out: Sample[] = [];
  for (const series of ctx.data.get(selector) ?? []) {
    const samples = series.samples;
    const i = upperIndex(samples, ref) - 1;
    if (i < 0) continue;
    const s = samples[i]!;
    if (s.t <= ref - ctx.lookback || s.stale) continue;
    out.push({ labels: series.labels, f: s.f ?? 0, h: s.h, t: s.t });
  }
  return out;
}

/** The index of the first sample after `t`. */
function upperIndex(samples: { t: number }[], t: number): number {
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function rangeSelect(node: RangeNode, t: number, ctx: Context): Series[] {
  const window =
    node.range === WINDOW_RANGE && ctx.window ? windowOf(ctx.window, node.selector.at, node.selector.offset) : undefined;
  const ref = window ? window.until - 1 : (atTime(node.selector.at, ctx) ?? t) - (node.selector.offset ?? 0);
  const range = window ? window.until - window.from : writtenRange(node.range, "range");
  const out: WindowSeries[] = [];
  for (const series of ctx.data.get(node.selector) ?? []) {
    const end = upperIndex(series.samples, ref);
    const begin = upperIndex(series.samples, ref - range);
    const floats: Series["floats"] = [];
    const histograms: Series["histograms"] = [];
    for (let i = begin; i < end; i++) {
      const s = series.samples[i]!;
      if (s.stale || (window && s.skipped)) continue;
      if (s.h) histograms.push({ t: s.t, h: s.h });
      else floats.push({ t: s.t, f: s.f ?? 0 });
    }
    if (floats.length + histograms.length === 0) continue;
    const found: WindowSeries = { labels: series.labels, floats, histograms };
    if (window) found.steps = windowSteps(series.samples, begin, end, window, ctx.lookback);
    out.push(found);
  }
  return out;
}

function subquery(node: SubqueryNode, t: number, ctx: Context): Series[] {
  const step = node.step ?? ctx.subqueryStep;
  const window = node.range === WINDOW_RANGE && ctx.window ? windowOf(ctx.window, node.at, node.offset) : undefined;
  const ref = window ? window.until - 1 : (atTime(node.at, ctx) ?? t) - (node.offset ?? 0);
  const from = window ? window.from - 1 : ref - writtenRange(node.range, "subquery's range");
  const inner = window ? { ...ctx, window: undefined } : ctx;
  let first = step * Math.trunc(from / step);
  if (first <= from) first += step;
  const bySeries = new Map<string, Series>();
  const lastRaw = new Map<string, number>();
  for (let ts = first; ts <= ref; ts += step) {
    const value = evaluate(node.subquery, ts, inner);
    if (value.type !== "vector") throw new PromqlEvaluationError("subquery is only allowed on instant vector");
    for (const s of value.samples) {
      const key = labelsKey(s.labels) + (s.dropName ? "#drop" : "");
      let series = bySeries.get(key);
      if (!series) bySeries.set(key, series = { labels: s.labels, floats: [], histograms: [], dropName: s.dropName });
      // A raw sample read again by a later step carries no second counter reset.
      const repeated = lastRaw.get(key) === s.t;
      lastRaw.set(key, s.t);
      if (s.h && repeated && s.h.counterResetHint === "reset") {
        const h = s.h.copy();
        h.counterResetHint = "not_reset";
        series.histograms.push({ t: ts, h });
      } else if (s.h) series.histograms.push({ t: ts, h: s.h });
      else series.floats.push({ t: ts, f: s.f });
    }
  }
  return [...bySeries.values()];
}

const INFO_SELECTORS = new WeakMap<CallNode, SelectorNode>();
const IDENTIFYING_LABELS = ["instance", "job"];

/** The info series `info()` joins: `target_info`, or the metric its data-label selector names. */
function infoSelector(node: CallNode): SelectorNode {
  let selector = INFO_SELECTORS.get(node);
  if (!selector) {
    const given = node.args[1] as SelectorNode | undefined;
    const matchers = given?.matchers ?? [];
    const names = matchers.filter((m) => m.label === NAME_LABEL);
    selector = { matchers: names.length > 0 ? names : [{ label: NAME_LABEL, op: "=", value: "target_info" }] };
    INFO_SELECTORS.set(node, selector);
  }
  return selector;
}

/** `info(v, {…})`: each series gains the data labels of the info series sharing its identifying labels. */
function info(node: CallNode, t: number, ctx: Context): Value {
  const input = evaluate(node.args[0]!, t, ctx);
  if (input.type !== "vector") throw new PromqlEvaluationError("info expects an instant vector");
  const dataMatchers = ((node.args[1] as SelectorNode | undefined)?.matchers ?? []).filter((m) => m.label !== NAME_LABEL);
  const infoSeries = instantSelect(infoSelector(node), t, ctx).filter((s) =>
    dataMatchers.every((m) => s.labels[m.label] === undefined || matcherMatches(m, s.labels[m.label]!)));
  const out: Sample[] = [];
  for (const sample of input.samples) {
    const added: Record<string, string> = {};
    for (const series of infoSeries) {
      if (!IDENTIFYING_LABELS.every((l) => (series.labels[l] ?? "") === (sample.labels[l] ?? ""))) continue;
      for (const [label, value] of Object.entries(series.labels)) {
        if (label === NAME_LABEL || IDENTIFYING_LABELS.includes(label)) continue;
        if (dataMatchers.length > 0 && !dataMatchers.some((m) => m.label === label)) continue;
        if (added[label] !== undefined && added[label] !== value) {
          throw new PromqlEvaluationError(`found duplicate series for info metric: label ${JSON.stringify(label)} has values ${JSON.stringify(added[label])} and ${JSON.stringify(value)}`);
        }
        added[label] = value;
      }
    }
    const labels: Record<string, string> = { ...added, ...sample.labels };
    if (!dataMatchers.every((m) => matcherMatches(m, labels[m.label] ?? ""))) continue;
    out.push({ ...sample, labels });
  }
  return { type: "vector", samples: out };
}

function call(node: CallNode, t: number, ctx: Context): Value {
  if (node.call === "info") return info(node, t, ctx);
  let matrix: MatrixArgument | undefined;
  let windowed = false;
  const args: Value[] = node.args.map((arg) => {
    const value = evaluate(arg, t, ctx);
    if (value.type === "matrix") {
      const kind = nodeKind(arg);
      const written = kind === "range" ? (arg as RangeNode).range : (arg as SubqueryNode).range;
      const at = kind === "range" ? (arg as RangeNode).selector.at : (arg as SubqueryNode).at;
      const offset = kind === "range" ? (arg as RangeNode).selector.offset : (arg as SubqueryNode).offset;
      const window = written === WINDOW_RANGE && ctx.window ? windowOf(ctx.window, at, offset) : undefined;
      windowed = window !== undefined;
      const range = window ? window.until - window.from : writtenRange(written, "range");
      const end = window ? window.until - 1 : (atTime(at, ctx) ?? t) - (offset ?? 0);
      matrix = { range, start: end - range, end, selector: kind === "range" ? (arg as RangeNode).selector : undefined };
    }
    return value;
  });
  const invoke = windowed && readsPreviousSample(node.call) ? windowCall : callFunction;
  return invoke(node, args, {
    time: t,
    matrix,
    argumentSelector: nodeKind(node.args[0] ?? 0) === "selector" ? (node.args[0] as SelectorNode) : undefined,
  });
}

const ARITHMETIC = new Set(["+", "-", "*", "/", "%", "^", "atan2"]);

function scalarOp(op: string, l: number, r: number): number {
  switch (op) {
    case "+": return l + r;
    case "-": return l - r;
    case "*": return l * r;
    case "/": return l / r;
    case "%": return goMod(l, r);
    case "^": return goPow(l, r);
    case "atan2": return Math.atan2(l, r);
    case "==": return l === r ? 1 : 0;
    case "!=": return l !== r ? 1 : 0;
    case ">": return l > r ? 1 : 0;
    case "<": return l < r ? 1 : 0;
    case ">=": return l >= r ? 1 : 0;
    case "<=": return l <= r ? 1 : 0;
  }
  throw new PromqlEvaluationError(`operator ${op} is not defined between scalars`);
}

function goMod(l: number, r: number): number {
  return l % r;
}

function goPow(l: number, r: number): number {
  if (l === 1 || r === 0) return 1;
  return l ** r;
}

interface ElementResult { f: number; h?: FloatHistogram; keep: boolean }

/** Prometheus' `vectorElemBinop`; `undefined` drops the pair. */
function elementOp(op: string, lf: number, rf: number, lh?: FloatHistogram, rh?: FloatHistogram): ElementResult | undefined {
  try {
    if (!lh && !rh) {
      if (COMPARISON_OPS.has(op)) return { f: lf, keep: scalarOp(op, lf, rf) === 1 };
      return { f: scalarOp(op, lf, rf), keep: true };
    }
    if (!lh && rh) return op === "*" ? { f: 0, h: rh.mul(lf), keep: true } : undefined;
    if (lh && !rh) {
      if (op === "*") return { f: 0, h: lh.mul(rf), keep: true };
      if (op === "/") return { f: 0, h: lh.div(rf), keep: true };
      return undefined;
    }
    if (op === "+") return { f: 0, h: lh!.add(rh!), keep: true };
    if (op === "-") return { f: 0, h: lh!.sub(rh!), keep: true };
    if (op === "==" || op === "!=") {
      const equal = histogramsEqualForChanges(lh!, rh!);
      return { f: 0, h: lh, keep: op === "==" ? equal : !equal };
    }
    return undefined;
  } catch (error) {
    if (error instanceof IncompatibleHistogramsError) return undefined;
    throw error;
  }
}

function binary(node: BinaryNode, t: number, ctx: Context): Value {
  const left = evaluate(node.left, t, ctx);
  const right = evaluate(node.right, t, ctx);
  const op = node.binary;
  if (left.type === "scalar" && right.type === "scalar") return { type: "scalar", value: scalarOp(op, left.value, right.value) };
  if (left.type === "vector" && right.type === "scalar") return { type: "vector", samples: vectorScalar(op, left.samples, right.value, false, !!node.bool) };
  if (left.type === "scalar" && right.type === "vector") return { type: "vector", samples: vectorScalar(op, right.samples, left.value, true, !!node.bool) };
  if (left.type !== "vector" || right.type !== "vector") throw new PromqlEvaluationError("binary expression must contain only scalar and instant vector types");
  if (SET_OPS.has(op)) return { type: "vector", samples: setOp(node, left.samples, right.samples) };
  return { type: "vector", samples: vectorVector(node, left.samples, right.samples) };
}

function vectorScalar(op: string, samples: Sample[], scalar: number, swap: boolean, returnBool: boolean): Sample[] {
  const out: Sample[] = [];
  for (const s of samples) {
    const [lf, rf] = swap ? [scalar, s.f] : [s.f, scalar];
    const [lh, rh] = swap ? [undefined, s.h] : [s.h, undefined];
    const r = elementOp(op, lf, rf, lh, rh);
    if (!r) continue;
    let { f, h, keep } = r;
    if (COMPARISON_OPS.has(op) && swap) { f = rf; h = rh; }
    if (returnBool) { f = keep ? 1 : 0; h = undefined; keep = true; }
    if (!keep) continue;
    out.push({ ...s, f, h, dropName: s.dropName || ARITHMETIC.has(op) || returnBool });
  }
  return out;
}

function signature(node: BinaryNode): (labels: Labels) => string {
  if (node.on) {
    const on = node.on;
    return (labels) => labelsKey(onlyLabels(labels, on));
  }
  const omit = new Set([NAME_LABEL, ...(node.ignoring ?? [])]);
  return (labels) => labelsKey(labels, omit);
}

function setOp(node: BinaryNode, left: Sample[], right: Sample[]): Sample[] {
  const sig = signature(node);
  const rightSigs = new Set(right.map((s) => sig(s.labels)));
  switch (node.binary) {
    case "and": return left.filter((s) => rightSigs.has(sig(s.labels)));
    case "unless": return left.filter((s) => !rightSigs.has(sig(s.labels)));
    default: {
      const leftSigs = new Set(left.map((s) => sig(s.labels)));
      return [...left, ...right.filter((s) => !leftSigs.has(sig(s.labels)))];
    }
  }
}

function vectorVector(node: BinaryNode, left: Sample[], right: Sample[]): Sample[] {
  if (left.length === 0 || right.length === 0) return [];
  const op = node.binary;
  const oneToMany = node.group?.side === "right";
  const oneToOne = !node.group;
  const [many, one] = oneToMany ? [right, left] : [left, right];
  const sig = signature(node);
  const oneBySig = new Map<string, Sample>();
  for (const s of one) {
    const key = sig(s.labels);
    if (oneBySig.has(key)) {
      throw new PromqlEvaluationError(
        `found duplicate series for the match group on the ${oneToMany ? "left" : "right"} hand-side of the operation; many-to-many matching not allowed: matching labels must be unique on one side`,
      );
    }
    oneBySig.set(key, s);
  }
  const matched = new Map<string, Set<string> | null>();
  const out: Sample[] = [];
  for (const ls of many) {
    const key = sig(ls.labels);
    const rs = oneBySig.get(key);
    if (!rs) continue;
    const [fl, fr, hl, hr] = oneToMany ? [rs.f, ls.f, rs.h, ls.h] : [ls.f, rs.f, ls.h, rs.h];
    const r = elementOp(op, fl, fr, hl, hr);
    if (!r) continue;
    let { f, h } = r;
    if (node.bool) { f = r.keep ? 1 : 0; h = undefined; } else if (!r.keep) continue;
    const labels = resultLabels(ls.labels, rs.labels, node);
    if (oneToOne) {
      if (matched.has(key)) throw new PromqlEvaluationError("multiple matches for labels: many-to-one matching must be explicit (group_left/group_right)");
      matched.set(key, null);
    } else {
      let inserted = matched.get(key);
      if (!inserted) matched.set(key, inserted = new Set());
      const metricKey = labelsKey(labels);
      if (inserted.has(metricKey)) throw new PromqlEvaluationError("multiple matches for labels: grouping labels must ensure unique matches");
      inserted.add(metricKey);
    }
    out.push({ labels, f, h, t: ls.t, dropName: !!node.bool });
  }
  return out;
}

/** Prometheus' `resultMetric`: the labels of a matched pair's result. */
function resultLabels(many: Labels, one: Labels, node: BinaryNode): Labels {
  let labels: Record<string, string> = { ...many };
  if (ARITHMETIC.has(node.binary)) delete labels[NAME_LABEL];
  if (!node.group) {
    if (node.on) labels = onlyLabels(labels, node.on);
    else if (node.ignoring) labels = withoutLabels(labels, node.ignoring);
  }
  for (const name of node.group?.labels ?? []) {
    const v = one[name];
    if (v !== undefined && v !== "") labels[name] = v;
    else delete labels[name];
  }
  return labels;
}
