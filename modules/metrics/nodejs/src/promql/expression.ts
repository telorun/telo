/**
 * The `Metrics.Expression` tree: PromQL's syntax tree as data. Every node is
 * one shape, told apart by its distinguishing key; a manifest, the store and
 * the evaluator hold only this form, and PromQL text is a projection of it.
 */

export type MatchOp = "=" | "!=" | "=~" | "!~";

export interface Matcher {
  label: string;
  op: MatchOp;
  value: string;
}

/** An instrument a manifest named by `!ref`, resolved to the series it records. */
export interface MetricRef {
  name: string;
  scope?: { name: string; version?: string };
}

export type Component = "bucket" | "count" | "sum";
export type AtModifier = number | "start" | "end";

/** Durations are integer milliseconds in the evaluated tree. */
export interface SelectorNode {
  metric?: string | MetricRef;
  matchers?: Matcher[];
  component?: Component;
  offset?: number;
  at?: AtModifier;
}

/** The window of whoever evaluates the query, in place of a written range. */
export const WINDOW_RANGE = "window";
export type Range = number | typeof WINDOW_RANGE;

export interface RangeNode {
  range: Range;
  selector: SelectorNode;
}

export interface CallNode {
  call: string;
  args: ExpressionNode[];
}

export type AggregateOp =
  | "sum" | "avg" | "count" | "min" | "max" | "group" | "stddev" | "stdvar"
  | "topk" | "bottomk" | "count_values" | "quantile" | "limitk" | "limit_ratio";

export interface AggregateNode {
  aggregate: AggregateOp;
  by?: string[];
  without?: string[];
  param?: ExpressionNode;
  expr: ExpressionNode;
}

export type BinaryOp =
  | "+" | "-" | "*" | "/" | "%" | "^" | "atan2"
  | "==" | "!=" | ">" | "<" | ">=" | "<="
  | "and" | "or" | "unless";

export interface BinaryNode {
  binary: BinaryOp;
  left: ExpressionNode;
  right: ExpressionNode;
  bool?: boolean;
  on?: string[];
  ignoring?: string[];
  group?: { side: "left" | "right"; labels: string[] };
}

export interface NegateNode {
  negate: ExpressionNode;
}

export interface SubqueryNode {
  subquery: ExpressionNode;
  range: Range;
  step?: number;
  offset?: number;
  at?: AtModifier;
}

export interface StringNode {
  string: string;
}

/** A label NAME passed as an argument: `label_replace`'s source, `label_join`'s sources, `sort_by_label`'s labels. */
export interface LabelNode {
  label: string;
}

/** A number JSON cannot hold. */
export interface SpecialNumberNode {
  number: "Inf" | "-Inf" | "NaN";
}

export type ExpressionNode =
  | number
  | SpecialNumberNode
  | StringNode
  | LabelNode
  | SelectorNode
  | RangeNode
  | CallNode
  | AggregateNode
  | BinaryNode
  | NegateNode
  | SubqueryNode;

export type NodeKind =
  | "number" | "string" | "label" | "selector" | "range" | "call"
  | "aggregate" | "binary" | "negate" | "subquery";

export function nodeKind(node: ExpressionNode): NodeKind {
  if (typeof node === "number") return "number";
  if ("number" in node) return "number";
  if ("string" in node) return "string";
  if ("label" in node) return "label";
  if ("binary" in node) return "binary";
  if ("aggregate" in node) return "aggregate";
  if ("call" in node) return "call";
  if ("negate" in node) return "negate";
  if ("subquery" in node) return "subquery";
  if ("selector" in node) return "range";
  return "selector";
}

export function numberValue(node: number | SpecialNumberNode): number {
  if (typeof node === "number") return node;
  return node.number === "NaN" ? NaN : node.number === "Inf" ? Infinity : -Infinity;
}

export function numberNode(value: number): number | SpecialNumberNode {
  if (Number.isNaN(value)) return { number: "NaN" };
  if (value === Infinity) return { number: "Inf" };
  if (value === -Infinity) return { number: "-Inf" };
  return Object.is(value, -0) ? 0 : value;
}

export const AGGREGATE_OPS: ReadonlySet<string> = new Set<AggregateOp>([
  "sum", "avg", "count", "min", "max", "group", "stddev", "stdvar",
  "topk", "bottomk", "count_values", "quantile", "limitk", "limit_ratio",
]);

export const AGGREGATES_WITH_PARAM: ReadonlySet<string> = new Set([
  "topk", "bottomk", "count_values", "quantile", "limitk", "limit_ratio",
]);

export const COMPARISON_OPS: ReadonlySet<string> = new Set(["==", "!=", ">", "<", ">=", "<="]);
export const SET_OPS: ReadonlySet<string> = new Set(["and", "or", "unless"]);

/** Binding strength of each binary operator, higher binds tighter. */
export const BINARY_PRECEDENCE: Readonly<Record<BinaryOp, number>> = {
  or: 1,
  and: 2, unless: 2,
  "==": 3, "!=": 3, ">": 3, "<": 3, ">=": 3, "<=": 3,
  "+": 4, "-": 4,
  "*": 5, "/": 5, "%": 5, atan2: 5,
  "^": 6,
};

/** The argument positions holding a label name, by function: the first such index; every later one is one too where `rest`. */
export const LABEL_ARGUMENTS: Readonly<Record<string, { from: number; rest: boolean }>> = {
  label_replace: { from: 3, rest: false },
  label_join: { from: 3, rest: true },
  sort_by_label: { from: 1, rest: true },
  sort_by_label_desc: { from: 1, rest: true },
};

export function isLabelArgument(fn: string, index: number): boolean {
  const spec = LABEL_ARGUMENTS[fn];
  return spec !== undefined && (index === spec.from || (spec.rest && index > spec.from));
}
