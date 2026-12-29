/** `Metrics.Expression` tree → PromQL text, in Prometheus' canonical spelling. */

import { formatPromDuration } from "./duration.js";
import {
  BINARY_PRECEDENCE, nodeKind, numberValue, WINDOW_RANGE, type Range,
  type AggregateNode, type BinaryNode, type CallNode, type ExpressionNode, type Matcher,
  type MetricRef, type NegateNode, type RangeNode, type SelectorNode, type SubqueryNode,
} from "./expression.js";

const LEGACY_NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LEGACY_LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function printPromql(node: ExpressionNode): string {
  return print(node);
}

/** The series name a selector reads: its metric with the component's suffix. */
export function selectorName(selector: SelectorNode): string | undefined {
  if (selector.metric === undefined) return undefined;
  const base = typeof selector.metric === "string" ? selector.metric : (selector.metric as MetricRef).name;
  return selector.component ? `${base}_${selector.component}` : base;
}

function print(node: ExpressionNode): string {
  switch (nodeKind(node)) {
    case "number": return formatNumber(numberValue(node as number));
    case "string": return quote((node as { string: string }).string);
    case "label": return quote((node as { label: string }).label);
    case "selector": return printSelector(node as SelectorNode, "");
    case "range": {
      const r = node as RangeNode;
      return printSelector(r.selector, `[${writtenRange(r.range)}]`);
    }
    case "call": {
      const c = node as CallNode;
      return `${c.call}(${c.args.map(print).join(", ")})`;
    }
    case "aggregate": {
      const a = node as AggregateNode;
      let head: string = a.aggregate;
      if (a.without) head += ` without (${joinLabels(a.without)}) `;
      else if (a.by && a.by.length > 0) head += ` by (${joinLabels(a.by)}) `;
      const args = a.param !== undefined ? `${print(a.param)}, ${print(a.expr)}` : print(a.expr);
      return `${head}(${args})`;
    }
    case "negate": {
      const n = node as NegateNode;
      return `-${operand(n.negate, BINARY_PRECEDENCE["^"], true)}`;
    }
    case "subquery": {
      const s = node as SubqueryNode;
      const inner = needsParensForPostfix(s.subquery) ? `(${print(s.subquery)})` : print(s.subquery);
      const step = s.step !== undefined ? formatPromDuration(s.step) : "";
      return `${inner}[${writtenRange(s.range)}:${step}]${modifiers(s.at, s.offset)}`;
    }
    case "binary": {
      const b = node as BinaryNode;
      const prec = BINARY_PRECEDENCE[b.binary];
      const rightAssoc = b.binary === "^";
      const left = operand(b.left, rightAssoc ? prec + 1 : prec, false);
      const right = operand(b.right, rightAssoc ? prec : prec + 1, false);
      let op: string = b.binary;
      if (b.bool) op += " bool";
      const matching = b.on ?? b.ignoring;
      if (b.on || (b.ignoring && b.ignoring.length > 0)) {
        op += ` ${b.on ? "on" : "ignoring"} (${joinLabels(matching!)})`;
        if (b.group) op += ` group_${b.group.side} (${joinLabels(b.group.labels)})`;
      }
      return `${left} ${op} ${right}`;
    }
  }
}

/** An operand of an operator binding at `minPrec`, parenthesized when it binds looser. */
function operand(node: ExpressionNode, minPrec: number, unary: boolean): string {
  const kind = nodeKind(node);
  if (kind === "binary" && BINARY_PRECEDENCE[(node as BinaryNode).binary] < minPrec) return `(${print(node)})`;
  if (kind === "negate" && !unary && minPrec > BINARY_PRECEDENCE["*"]) return `(${print(node)})`;
  if (kind === "number" && numberValue(node as number) < 0 && (unary || minPrec > BINARY_PRECEDENCE["+"])) return `(${print(node)})`;
  return print(node);
}

function needsParensForPostfix(node: ExpressionNode): boolean {
  const kind = nodeKind(node);
  return kind === "binary" || kind === "negate" || kind === "selector" && hasModifiers(node as SelectorNode)
    || kind === "subquery" || kind === "range" || (kind === "number" && numberValue(node as number) < 0);
}

function hasModifiers(selector: SelectorNode): boolean {
  return selector.offset !== undefined || selector.at !== undefined;
}

const writtenRange = (range: Range) => (range === WINDOW_RANGE ? range : formatPromDuration(range));

function printSelector(selector: SelectorNode, range: string): string {
  const name = selectorName(selector);
  const labels = (selector.matchers ?? []).map(printMatcher);
  let head = "";
  if (name !== undefined && LEGACY_NAME.test(name)) head = name;
  else if (name !== undefined) labels.unshift(quote(name));
  const body = labels.length > 0 || head === "" ? `{${labels.join(",")}}` : "";
  return `${head}${body}${range}${modifiers(selector.at, selector.offset)}`;
}

function printMatcher(matcher: Matcher): string {
  const label = LEGACY_LABEL.test(matcher.label) ? matcher.label : quote(matcher.label);
  return `${label}${matcher.op}${quote(matcher.value)}`;
}

function modifiers(at: SelectorNode["at"], offset: number | undefined): string {
  let out = "";
  if (at === "start" || at === "end") out += ` @ ${at}()`;
  else if (at !== undefined) out += ` @ ${at.toFixed(3)}`;
  if (offset !== undefined && offset !== 0) out += ` offset ${formatPromDuration(offset)}`;
  return out;
}

function joinLabels(labels: string[]): string {
  return labels.map((label) => (LEGACY_NAME.test(label) ? label : quote(label))).join(", ");
}

function formatNumber(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Inf";
  if (value === -Infinity) return "-Inf";
  const text = String(value);
  if (!/e/i.test(text)) return text;
  return value.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
}

/** Go's `%q`: a double-quoted string with Go escapes. */
export function quote(value: string): string {
  let out = '"';
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\r") out += "\\r";
    else if (cp < 0x20 || cp === 0x7f) out += `\\x${cp.toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}
