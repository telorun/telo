/**
 * PromQL text ⇄ a `Metrics.Expression` value, for a query front end (an HTTP
 * API, a UI's text mode). The evaluator's tree, durations in milliseconds, stays
 * inside this module; what crosses it holds every duration as a CEL duration.
 */

import { parsePromql as parseTree } from "./promql/parser.js";
import { printPromql as printTree } from "./promql/printer.js";
import { expressionValue, readExpression, type ExpressionValue } from "./query-engine.js";

/** The `Metrics.Expression` value PromQL text spells; a syntax error is a `PromqlSyntaxError`. */
export function parsePromql(text: string): ExpressionValue {
  return expressionValue(parseTree(text));
}

/** The canonical PromQL text of a `Metrics.Expression` value whose metrics are names; a malformed value is `ERR_METRICS_EXPRESSION_INVALID` naming the node. */
export function printPromql(value: unknown): string {
  return printTree(readExpression(value));
}
