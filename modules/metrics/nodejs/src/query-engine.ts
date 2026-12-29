/**
 * What the query invocables share: reading a `Metrics.Expression` value (every
 * duration a CEL duration; `metric` a wire name or a resolved instrument) into
 * the evaluator's tree and back, evaluating it against a source, and the errors
 * a query raises.
 */

import { celDurationFromNanos, durationNanos, InvokeError, isCelDuration, type InvokeContext } from "@telorun/sdk";
import { evaluateInstant, evaluateRange, QueryTooLargeError, type EvaluationOptions } from "./promql/evaluator.js";
import {
  nodeKind, WINDOW_RANGE,
  type AggregateNode, type BinaryNode, type CallNode, type ExpressionNode, type MetricRef, type Range, type RangeNode,
  type SelectorNode, type SubqueryNode,
} from "./promql/expression.js";
import { formatFloat } from "./promql/aggregation.js";
import { PromqlSyntaxError } from "./promql/lexer.js";
import { NAME_LABEL, PromqlEvaluationError, withoutLabels, type Sample, type Series, type Value } from "./promql/values.js";
import { SourceLimitExceeded, sourceReader } from "./stored-series.js";
import { ERR_METRICS_EXPRESSION_INVALID, ERR_METRICS_QUERY_TOO_LARGE, type MetricsSource } from "./store-contract.js";

/** A duration value in milliseconds; anything else — text, a number — is refused naming `where`. */
export function durationMillis(value: unknown, where: string): number {
  if (!isCelDuration(value)) throw expressionInvalid(`${where} is not a duration value`);
  return Number(durationNanos(value) / 1_000_000n);
}

/** A `Metrics.Expression` value: the evaluator's tree with every duration a CEL duration. */
export type ExpressionValue = number | { readonly [key: string]: unknown };

const durationValue = (ms: number) => celDurationFromNanos(BigInt(ms) * 1_000_000n);
const rangeValue = (range: Range) => (range === WINDOW_RANGE ? range : durationValue(range));

/** The `Metrics.Expression` value of an evaluator tree — {@link readExpression}'s inverse for a tree whose metrics are names. */
export function expressionValue(node: ExpressionNode): ExpressionValue {
  if (typeof node === "number") return node;
  const withModifiers = (out: Record<string, unknown>, from: { offset?: number }) => {
    if (from.offset !== undefined) out.offset = durationValue(from.offset);
    return out;
  };
  switch (nodeKind(node)) {
    case "number": case "string": case "label":
      return node as ExpressionValue;
    case "selector": {
      const { offset, ...rest } = node as SelectorNode;
      return withModifiers({ ...rest }, { offset });
    }
    case "range": {
      const r = node as RangeNode;
      return { range: rangeValue(r.range), selector: expressionValue(r.selector) };
    }
    case "subquery": {
      const q = node as SubqueryNode;
      const out: Record<string, unknown> = { subquery: expressionValue(q.subquery), range: rangeValue(q.range) };
      if (q.step !== undefined) out.step = durationValue(q.step);
      if (q.at !== undefined) out.at = q.at;
      return withModifiers(out, q);
    }
    case "call":
      return { call: (node as CallNode).call, args: (node as CallNode).args.map(expressionValue) };
    case "negate":
      return { negate: expressionValue((node as { negate: ExpressionNode }).negate) };
    case "aggregate": {
      const a = node as AggregateNode;
      const out: Record<string, unknown> = { ...a, expr: expressionValue(a.expr) };
      if (a.param !== undefined) out.param = expressionValue(a.param);
      return out;
    }
    case "binary": {
      const b = node as BinaryNode;
      return { ...b, left: expressionValue(b.left), right: expressionValue(b.right) };
    }
  }
}

export function expressionInvalid(message: string, cause?: unknown): InvokeError {
  return new InvokeError(ERR_METRICS_EXPRESSION_INVALID, message, undefined, cause === undefined ? undefined : { cause });
}

export function queryTooLarge(message: string, cause?: unknown): InvokeError {
  return new InvokeError(ERR_METRICS_QUERY_TOO_LARGE, message, undefined, cause === undefined ? undefined : { cause });
}

/** Resolves what a selector's `metric` names; a wire name passes through. */
export type MetricResolver = (metric: unknown, where: string) => string | MetricRef;

const passThrough: MetricResolver = (metric, where) => {
  if (typeof metric === "string") return metric;
  throw expressionInvalid(`${where}: 'metric' must name a metric here`);
};

export interface ReadExpressionOptions {
  /** Takes `range: window`, for a caller that evaluates over a window of its own. */
  window?: boolean;
}

/** The evaluator's tree of a `Metrics.Expression` value: every duration in milliseconds and every `metric` resolved, checked node by node. */
export function readExpression(
  raw: unknown,
  resolve: MetricResolver = passThrough,
  where = "expr",
  options: ReadExpressionOptions = {},
): ExpressionNode {
  if (typeof raw === "number") return raw;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw expressionInvalid(`${where} is not an expression node`);
  const node = raw as Record<string, unknown>;
  const kind = nodeKind(node as ExpressionNode);
  const durationOf = (key: string) => (node[key] === undefined ? undefined : durationMillis(node[key], `${where}.${key}`));
  const read = (child: unknown, at: string, within = options) => readExpression(child, resolve, `${where}.${at}`, within);
  const rangeOf = (): Range => {
    if (node.range !== WINDOW_RANGE) return durationMillis(node.range, `${where}.range`);
    if (options.window) return WINDOW_RANGE;
    throw expressionInvalid(`${where}.range is 'window', and nothing here gives a window. Write a duration.`);
  };
  const withModifiers = <T extends { offset?: number; at?: SelectorNode["at"] }>(out: T): T => {
    const offset = durationOf("offset");
    if (offset !== undefined) out.offset = offset;
    if (node.at !== undefined) out.at = node.at as SelectorNode["at"];
    return out;
  };
  switch (kind) {
    case "number": case "string": case "label":
      return node as unknown as ExpressionNode;
    case "selector": {
      const out: SelectorNode = {};
      if (node.metric !== undefined) out.metric = resolve(node.metric, `${where}.metric`);
      if (node.matchers !== undefined) out.matchers = node.matchers as SelectorNode["matchers"];
      if (node.component !== undefined) out.component = node.component as SelectorNode["component"];
      if (out.metric === undefined && !out.matchers?.length) throw expressionInvalid(`${where}: a selector names a metric or matchers`);
      return withModifiers(out);
    }
    case "range":
      return { range: rangeOf(), selector: read(node.selector, "selector") as SelectorNode } satisfies RangeNode;
    case "subquery": {
      // What a subquery holds is evaluated at its own steps, where a range is a written duration.
      const out: SubqueryNode = { subquery: read(node.subquery, "subquery", { window: false }), range: rangeOf() };
      const step = durationOf("step");
      if (step !== undefined) out.step = step;
      return withModifiers(out);
    }
    case "call":
      return { call: node.call as string, args: (node.args as unknown[]).map((arg, i) => read(arg, `args[${i}]`)) } satisfies CallNode;
    case "negate":
      return { negate: read(node.negate, "negate") };
    case "aggregate": {
      const a = node as unknown as AggregateNode;
      const out: AggregateNode = { aggregate: a.aggregate, expr: read(a.expr, "expr") };
      if (a.by) out.by = a.by;
      if (a.without) out.without = a.without;
      if (a.param !== undefined) out.param = read(a.param, "param");
      return out;
    }
    case "binary": {
      const b = node as unknown as BinaryNode;
      const out: BinaryNode = { binary: b.binary, left: read(b.left, "left"), right: read(b.right, "right") };
      if (b.bool) out.bool = true;
      if (b.on) out.on = b.on;
      if (b.ignoring) out.ignoring = b.ignoring;
      if (b.group) out.group = b.group;
      return out;
    }
  }
}

/** Every selector of a tree, ranges' and subqueries' included. */
export function selectorsOf(node: ExpressionNode): SelectorNode[] {
  switch (nodeKind(node)) {
    case "selector": return [node as SelectorNode];
    case "range": return [(node as RangeNode).selector];
    case "subquery": return selectorsOf((node as SubqueryNode).subquery);
    case "call": return (node as CallNode).args.flatMap(selectorsOf);
    case "negate": return selectorsOf((node as { negate: ExpressionNode }).negate);
    case "aggregate": {
      const a = node as AggregateNode;
      return [...(a.param === undefined ? [] : selectorsOf(a.param)), ...selectorsOf(a.expr)];
    }
    case "binary": return [...selectorsOf((node as BinaryNode).left), ...selectorsOf((node as BinaryNode).right)];
    default: return [];
  }
}

function translate(error: unknown): never {
  if (error instanceof PromqlEvaluationError || error instanceof PromqlSyntaxError) throw expressionInvalid(error.message, error);
  if (error instanceof QueryTooLargeError || error instanceof SourceLimitExceeded) throw queryTooLarge(error.message, error);
  throw error;
}

export interface FloatResult {
  labels: Record<string, string>;
  value: number;
}

function floatsOf(samples: Sample[]): FloatResult[] {
  return samples.map((s) => {
    if (s.h) {
      throw expressionInvalid(
        "the expression yields a native histogram; wrap it in histogram_count, histogram_sum or histogram_quantile to read a number",
      );
    }
    return { labels: withoutLabels(s.labels, [NAME_LABEL]), value: s.f };
  });
}

function sourceOptions(source: MetricsSource): EvaluationOptions {
  const limits = source.limits();
  return { maxSeries: limits.maxSeries, maxSamples: limits.maxSamples };
}

/** An instant query's numbers; a scalar is one result with no labels. */
export async function instantFloats(source: MetricsSource, tree: ExpressionNode, timeMs: number, ctx?: InvokeContext): Promise<FloatResult[]> {
  let value: Value;
  try {
    value = await evaluateInstant(tree, sourceReader(source, ctx), timeMs, sourceOptions(source));
  } catch (error) {
    translate(error);
  }
  if (value.type === "scalar") return [{ labels: {}, value: value.value }];
  if (value.type === "vector") return floatsOf(value.samples);
  throw expressionInvalid(`the expression yields a ${value.type === "matrix" ? "range vector" : "string"}; an instant query reads an instant vector or a scalar`);
}

export interface RangeResult {
  labels: Record<string, string>;
  points: { time: number; value: number }[];
}

/** A range query's series; each point's `time` is in milliseconds. */
export async function rangeFloats(source: MetricsSource, tree: ExpressionNode, startMs: number, endMs: number, stepMs: number, ctx?: InvokeContext): Promise<RangeResult[]> {
  let series: Series[];
  try {
    series = await evaluateRange(tree, sourceReader(source, ctx), startMs, endMs, stepMs, sourceOptions(source));
  } catch (error) {
    translate(error);
  }
  return series.map((s) => {
    if (s.histograms.length > 0) {
      throw expressionInvalid(
        "the expression yields a native histogram; wrap it in histogram_count, histogram_sum or histogram_quantile to read a number",
      );
    }
    const labels = withoutLabels(s.labels, [NAME_LABEL]);
    return { labels, points: s.floats.map((p) => ({ time: p.t, value: p.f })) };
  });
}

/** A number as JSON can carry it: a non-finite value becomes its PromQL text. */
export function jsonNumber(value: number): number | string {
  return Number.isFinite(value) ? value : formatFloat(value);
}
