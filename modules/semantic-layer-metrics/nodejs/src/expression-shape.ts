/**
 * What a measure's expression is, judged on the tree alone. Each judgement is the runtime twin of
 * a rule on `ExpressionMeasure` and must read the tree as that rule does.
 */

import type { AggregateNode, BinaryNode, CallNode, ExpressionNode, RangeNode, SubqueryNode } from "@telorun/metrics";

const SERIES_KEEPING = new Set(["topk", "bottomk", "limitk", "limit_ratio", "count_values"]);
const HISTOGRAM_CALLS = new Set(["histogram_quantile", "histogram_fraction"]);
const AMOUNT_CALLS = new Set(["increase", "count_over_time", "sum_over_time", "changes", "resets"]);
const HISTOGRAM_AMOUNTS = new Set(["histogram_count", "histogram_sum"]);

type Node = Record<string, unknown>;

const isObject = (node: ExpressionNode): node is Exclude<ExpressionNode, number> => typeof node === "object";
const has = (node: unknown, key: string): boolean => typeof node === "object" && node !== null && key in node;
const isNumber = (node: ExpressionNode): boolean => !isObject(node) || "number" in node;

/** The nodes directly beneath one, an aggregation's own `expr` apart. */
function childrenOf(node: Node): ExpressionNode[] {
  return [
    ...(has(node, "args") ? (node as unknown as CallNode).args : []),
    ...(["left", "right", "negate", "subquery", "param"].flatMap((key) => (has(node, key) ? [node[key]] : [])) as ExpressionNode[]),
  ];
}

/** Whether a range is written as a duration anywhere outside what a subquery holds. */
export function writesDuration(node: ExpressionNode): boolean {
  if (!isObject(node)) return false;
  const shape = node as unknown as Node;
  if (has(shape, "range") && shape.range !== "window") return true;
  if (has(shape, "subquery")) return false;
  const children = [...childrenOf(shape), ...(has(shape, "aggregate") ? [shape.expr as ExpressionNode] : [])];
  return children.some(writesDuration);
}

const aggregates = (node: AggregateNode) => !SERIES_KEEPING.has(node.aggregate) && !node.by && !node.without;

/** Whether the expression ends in one series whatever it reads: nothing reaches the top without
 *  passing an aggregation that keeps no labels, `by: [le]` under a histogram function apart. */
export function endsInOneSeries(root: ExpressionNode): boolean {
  const byLe = (node: ExpressionNode) => has(node, "by") && (node as AggregateNode).by!.join() === "le";
  const walk = (node: ExpressionNode, underHistogram: boolean): boolean => {
    if (!isObject(node)) return true;
    if (has(node, "metric") || has(node, "matchers") || has(node, "selector")) return false;
    if (has(node, "aggregate")) {
      const aggregate = node as AggregateNode;
      if (aggregate.param !== undefined && !walk(aggregate.param, false)) return false;
      if (aggregates(aggregate)) return true;
      if (underHistogram && byLe(node) && !SERIES_KEEPING.has(aggregate.aggregate)) return true;
      return SERIES_KEEPING.has(aggregate.aggregate) && has(aggregate.expr, "aggregate") && aggregates(aggregate.expr as AggregateNode);
    }
    const histogram = has(node, "call") && HISTOGRAM_CALLS.has((node as CallNode).call);
    return childrenOf(node as unknown as Node).every((child) => walk(child, histogram));
  };
  return walk(root, false);
}

/** Whether the values of touching windows add up: the expression answers an amount for each. */
export function addsUp(root: ExpressionNode): boolean {
  if (isNumber(root)) return false;
  const walk = (node: ExpressionNode): boolean => {
    if (has(node, "range")) return true;
    if (has(node, "aggregate")) return (node as AggregateNode).aggregate === "sum" && walk((node as AggregateNode).expr);
    if (has(node, "negate")) return walk((node as { negate: ExpressionNode }).negate);
    if (has(node, "call")) {
      const { call, args } = node as CallNode;
      if (AMOUNT_CALLS.has(call)) return true;
      return HISTOGRAM_AMOUNTS.has(call) && args.every(walk);
    }
    if (has(node, "binary")) {
      const { binary, left, right } = node as BinaryNode;
      if (binary === "+" || binary === "-") return !isNumber(left) && !isNumber(right) && walk(left) && walk(right);
      if (binary === "*") {
        if (isNumber(left)) return walk(right);
        return isNumber(right) && walk(left);
      }
      return binary === "/" && isNumber(right) && walk(left);
    }
    return false;
  };
  return walk(root);
}

/** Every range or subquery and every selector of a tree, with where each was written. */
export function selectorPaths(node: ExpressionNode, path = "expr"): { path: string; node: Node }[] {
  if (!isObject(node)) return [];
  const shape = node as unknown as Node;
  if (has(shape, "metric") || has(shape, "matchers")) return [{ path, node: shape }];
  if (has(shape, "selector")) return selectorPaths((shape as unknown as RangeNode).selector, `${path}/selector`);
  if (has(shape, "subquery")) return selectorPaths((shape as unknown as SubqueryNode).subquery, `${path}/subquery`);
  return [
    ...(has(shape, "args") ? (shape.args as ExpressionNode[]).flatMap((arg, index) => selectorPaths(arg, `${path}/args/${index}`)) : []),
    ...["left", "right", "negate", "param", "expr"].flatMap((key) =>
      has(shape, key) ? selectorPaths(shape[key] as ExpressionNode, `${path}/${key}`) : [],
    ),
  ];
}
