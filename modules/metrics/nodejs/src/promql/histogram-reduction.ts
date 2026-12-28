/**
 * Which selectors of a tree a histogram may stand at: an expression answers numbers, so a
 * histogram read whole must be reduced above its selector. The runtime twin of the
 * `METRICS_HISTOGRAM_NOT_REDUCED` rules, which must read a tree as this does.
 */

import type { ExpressionNode, SelectorNode } from "./expression.js";

const REDUCING_CALLS = new Set([
  "histogram_count", "histogram_sum", "histogram_avg", "histogram_quantile", "histogram_fraction",
  "histogram_stddev", "histogram_stdvar", "count_over_time", "present_over_time", "changes", "resets",
  "absent", "absent_over_time", "timestamp", "ts_of_last_over_time",
]);
const REDUCING_AGGREGATIONS = new Set(["count", "group", "count_values"]);
/** Operators that answer their left operand's samples, so the right one's values are never read. */
const FILTERING_OPERATORS = new Set(["and", "unless"]);

/** The selectors with no `component` and nothing above them that turns a histogram into a number. */
export function unreducedSelectors(tree: ExpressionNode): ReadonlySet<SelectorNode> {
  const found = new Set<SelectorNode>();
  const walk = (node: ExpressionNode): void => {
    if (typeof node !== "object") return;
    if ("metric" in node || "matchers" in node) {
      const selector = node as SelectorNode;
      if (selector.component === undefined) found.add(selector);
      return;
    }
    if ("call" in node) {
      if (!REDUCING_CALLS.has(node.call)) node.args.forEach(walk);
    } else if ("aggregate" in node) {
      if (REDUCING_AGGREGATIONS.has(node.aggregate)) return;
      if (node.param !== undefined) walk(node.param);
      walk(node.expr);
    } else if ("binary" in node) {
      walk(node.left);
      if (!FILTERING_OPERATORS.has(node.binary)) walk(node.right);
    } else if ("negate" in node) {
      walk(node.negate);
    } else if ("selector" in node) {
      walk(node.selector);
    } else if ("subquery" in node) {
      walk(node.subquery);
    }
  };
  walk(tree);
  return found;
}
