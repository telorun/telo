/**
 * PromQL text → `Metrics.Expression` tree, with Prometheus' precedence and its
 * semantic checks (argument types, modifier placement, vector matching).
 */

import { RE2JS } from "re2js";
import { parsePromDuration } from "./duration.js";
import {
  AGGREGATE_OPS, AGGREGATES_WITH_PARAM, BINARY_PRECEDENCE, COMPARISON_OPS, SET_OPS,
  isLabelArgument, nodeKind, numberNode, numberValue,
  type AggregateNode, type AggregateOp, type BinaryNode, type BinaryOp, type ExpressionNode,
  type MatchOp, type Matcher, type SelectorNode,
} from "./expression.js";
import { FUNCTION_SIGNATURES, type ValueType } from "./function-signatures.js";
import { lex, parseNumberText, PromqlSyntaxError, type Token } from "./lexer.js";

export { PromqlSyntaxError } from "./lexer.js";

const MAX_DURATION_SECONDS = 2 ** 63 / 1e9;

export function parsePromql(text: string): ExpressionNode {
  const parser = new Parser(lex(text));
  if (parser.peek().type === "eof") throw new PromqlSyntaxError("no expression found in input", 0);
  const node = parser.parseExpr(0);
  const rest = parser.peek();
  if (rest.type !== "eof") throw new PromqlSyntaxError(`unexpected ${describe(rest)}`, rest.pos);
  checkTypes(node);
  return node;
}

function describe(token: Token): string {
  if (token.type === "eof") return "end of input";
  return `${token.type} ${JSON.stringify(token.value)}`;
}

class Parser {
  private index = 0;
  /** Nodes written in parentheses: they take no range, offset or `@`. */
  readonly parenthesized = new WeakSet<object>();

  constructor(private readonly tokens: Token[]) {}

  peek(offset = 0): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)]!;
  }

  private next(): Token {
    const token = this.peek();
    if (this.index < this.tokens.length - 1) this.index++;
    return token;
  }

  private expect(type: Token["type"], value?: string): Token {
    const token = this.next();
    if (token.type !== type || (value !== undefined && token.value !== value)) {
      throw new PromqlSyntaxError(`unexpected ${describe(token)}, expected ${value ?? type}`, token.pos);
    }
    return token;
  }

  private binaryOp(): BinaryOp | undefined {
    const t = this.peek();
    if (t.type === "op") return t.value as BinaryOp;
    if (t.type === "keyword" && (t.value === "and" || t.value === "or" || t.value === "unless" || t.value === "atan2")) {
      return t.value as BinaryOp;
    }
    return undefined;
  }

  parseExpr(minPrec: number): ExpressionNode {
    let left = this.parseUnary();
    for (;;) {
      const op = this.binaryOp();
      if (!op) return left;
      const prec = BINARY_PRECEDENCE[op];
      if (prec < minPrec) return left;
      this.next();
      const modifiers = this.parseBinaryModifiers();
      const right = this.parseExpr(op === "^" ? prec : prec + 1);
      left = { binary: op, left, right, ...modifiers };
    }
  }

  private parseBinaryModifiers(): Partial<BinaryNode> {
    const out: Partial<BinaryNode> = {};
    if (this.isKeyword("bool")) { this.next(); out.bool = true; }
    if (this.isKeyword("on") || this.isKeyword("ignoring")) {
      const which = this.next().value as "on" | "ignoring";
      out[which] = this.parseLabelList();
      if (this.isKeyword("group_left") || this.isKeyword("group_right")) {
        const side = this.next().value === "group_left" ? "left" : "right";
        const labels = this.peek().type === "(" ? this.parseLabelList() : [];
        out.group = { side, labels };
      }
      if (out.ignoring?.length === 0 && !out.group) delete out.ignoring;
    }
    return out;
  }

  private isKeyword(word: string): boolean {
    const t = this.peek();
    return t.type === "keyword" && t.value === word;
  }

  private parseLabelList(): string[] {
    this.expect("(");
    const labels: string[] = [];
    while (this.peek().type !== ")") {
      const t = this.next();
      let name: string;
      if (t.type === "identifier" || t.type === "keyword") name = t.text;
      else if (t.type === "string") name = t.value;
      else throw new PromqlSyntaxError(`unexpected ${describe(t)} in grouping opts, expected label`, t.pos);
      if (t.type !== "string" && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
        throw new PromqlSyntaxError(`invalid label name for grouping: ${JSON.stringify(name)}`, t.pos);
      }
      if (t.type === "string" && !isValidUtf8Name(name)) {
        throw new PromqlSyntaxError(`invalid label name for grouping: ${JSON.stringify(name)}`, t.pos);
      }
      labels.push(name);
      if (this.peek().type === ",") { this.next(); continue; }
      if (this.peek().type !== ")") {
        const bad = this.peek();
        throw new PromqlSyntaxError(`unexpected ${describe(bad)} in grouping opts, expected "," or ")"`, bad.pos);
      }
    }
    this.expect(")");
    return labels;
  }

  private parseUnary(): ExpressionNode {
    const t = this.peek();
    if (t.type === "op" && (t.value === "-" || t.value === "+")) {
      this.next();
      const operand = this.parseExpr(BINARY_PRECEDENCE["^"]);
      if (isNumberLiteral(operand)) return t.value === "-" ? numberNode(-numberValue(operand)) : operand;
      return t.value === "-" ? { negate: operand } : operand;
    }
    return this.parsePostfix(this.parsePrimary());
  }

  private parsePostfix(node: ExpressionNode): ExpressionNode {
    for (;;) {
      const t = this.peek();
      if (t.type === "[") {
        this.next();
        const range = this.parseDurationExpr(true);
        if (this.peek().type === ":") {
          this.next();
          const step = this.peek().type === "]" ? undefined : this.parseDurationExpr(true);
          this.expect("]");
          node = step === undefined ? { subquery: node, range } : { subquery: node, range, step };
          continue;
        }
        this.expect("]");
        if (nodeKind(node) !== "selector" || this.parenthesized.has(node as object)) {
          throw new PromqlSyntaxError("ranges only allowed for vector selectors", t.pos);
        }
        const selector = node as SelectorNode;
        if (selector.offset !== undefined) throw new PromqlSyntaxError("no offset modifiers allowed before range", t.pos);
        if (selector.at !== undefined) throw new PromqlSyntaxError("no @ modifiers allowed before range", t.pos);
        node = { range, selector };
        continue;
      }
      if (t.type === "keyword" && t.value === "offset") {
        this.next();
        node = this.withModifier(node, "offset", this.parseOffset(), t);
        continue;
      }
      if (t.type === "@") {
        this.next();
        const at = this.parseAt();
        node = this.withModifier(node, "at", at, t);
        continue;
      }
      return node;
    }
  }

  private parseAt(): number | "start" | "end" {
    const t = this.next();
    if (t.type === "keyword" && (t.value === "start" || t.value === "end")) {
      this.expect("(");
      this.expect(")");
      return t.value;
    }
    let sign = 1;
    let token = t;
    if (t.type === "op" && (t.value === "-" || t.value === "+")) {
      sign = t.value === "-" ? -1 : 1;
      token = this.next();
    }
    if (token.type === "number") return sign * parseNumberText(token.value);
    if (token.type === "duration") return (sign * parsePromDuration(token.value)!) / 1000;
    throw new PromqlSyntaxError(`unexpected ${describe(token)} in @, expected timestamp`, token.pos);
  }

  private withModifier(node: ExpressionNode, key: "offset" | "at", value: number | "start" | "end", token: Token): ExpressionNode {
    const kind = nodeKind(node);
    const target: { offset?: number; at?: number | "start" | "end" } | undefined =
      this.parenthesized.has(node as object) ? undefined
        : kind === "selector" ? (node as SelectorNode)
        : kind === "range" ? (node as { selector: SelectorNode }).selector
        : kind === "subquery" ? (node as { offset?: number; at?: number | "start" | "end" })
        : undefined;
    if (!target) {
      throw new PromqlSyntaxError(
        key === "offset"
          ? "offset modifier must be preceded by an instant vector selector or range vector selector or a subquery"
          : "@ modifier must be preceded by an instant vector selector or range vector selector or a subquery",
        token.pos,
      );
    }
    if (key === "offset") {
      if (target.offset !== undefined) throw new PromqlSyntaxError("offset may not be set multiple times", token.pos);
      target.offset = value as number;
    } else {
      if (target.at !== undefined) throw new PromqlSyntaxError("@ <timestamp> may not be set multiple times", token.pos);
      if (typeof value === "number") {
        if (!Number.isFinite(value) || Math.abs(value * 1000) > Number.MAX_SAFE_INTEGER) {
          throw new PromqlSyntaxError(`timestamp out of bounds for @ modifier: ${value}`, token.pos);
        }
        target.at = Math.round(value * 1000) / 1000;
      } else target.at = value;
    }
    return node;
  }

  /** `offset`'s operand: a signed literal, or a parenthesized duration expression; `offset 2 ^ 2` is `(… offset 2) ^ 2`. */
  private parseOffset(): number {
    let sign = 1;
    if (this.peek().type === "op" && (this.peek().value === "-" || this.peek().value === "+")) {
      sign = this.next().value === "-" ? -1 : 1;
    }
    if (this.peek().type === "(") {
      this.next();
      const v = this.parseDurationExpr(false);
      this.expect(")");
      return sign * v;
    }
    return sign * this.parseDurationAtom();
  }

  /** A duration atom: a number of seconds or a duration literal, in milliseconds. */
  private parseDurationAtom(): number {
    const t = this.next();
    let seconds: number;
    if (t.type === "number") seconds = parseNumberText(t.value);
    else if (t.type === "duration") seconds = parsePromDuration(t.value)! / 1000;
    else throw new PromqlSyntaxError(`unexpected ${describe(t)}, expected number or duration`, t.pos);
    if (seconds > MAX_DURATION_SECONDS || seconds < -MAX_DURATION_SECONDS) {
      throw new PromqlSyntaxError("duration out of range", t.pos);
    }
    return Math.round(seconds * 1000);
  }

  /** Duration arithmetic over literals, folded to milliseconds. */
  private parseDurationExpr(positive: boolean, minPrec = 0): number {
    const start = this.peek();
    let left = this.parseDurationUnary();
    for (;;) {
      const t = this.peek();
      if (t.type !== "op" || !["+", "-", "*", "/", "%", "^"].includes(t.value)) break;
      const prec = BINARY_PRECEDENCE[t.value as BinaryOp];
      if (prec < minPrec) break;
      this.next();
      const right = this.parseDurationExpr(false, t.value === "^" ? prec : prec + 1);
      left = foldDuration(t.value, left, right, t.pos);
    }
    if (minPrec === 0 && positive && left <= 0) throw new PromqlSyntaxError("duration must be greater than 0", start.pos);
    return left;
  }

  private parseDurationUnary(): number {
    const t = this.peek();
    if (t.type === "op" && (t.value === "-" || t.value === "+")) {
      this.next();
      const v = this.parseDurationExpr(false, BINARY_PRECEDENCE["*"]);
      return t.value === "-" ? -v : v;
    }
    if (t.type === "(") {
      this.next();
      const v = this.parseDurationExpr(false);
      this.expect(")");
      return v;
    }
    return this.parseDurationAtom();
  }

  private parsePrimary(): ExpressionNode {
    const t = this.peek();
    switch (t.type) {
      case "number":
        this.next();
        return numberNode(parseNumberText(t.value));
      case "duration":
        this.next();
        return parsePromDuration(t.value)! / 1000;
      case "string":
        this.next();
        return { string: t.value };
      case "(": {
        this.next();
        const inner = this.parseExpr(0);
        this.expect(")");
        if (typeof inner === "object") this.parenthesized.add(inner);
        return inner;
      }
      case "{":
        return this.parseSelector(undefined);
      case "keyword":
        if (AGGREGATE_OPS.has(t.value)) {
          const after = this.peek(1);
          if (after.type === "(" || (after.type === "keyword" && (after.value === "by" || after.value === "without"))) {
            return this.parseAggregate();
          }
        }
        if (["on", "ignoring", "group_left", "group_right", "bool", "and", "or", "unless", "atan2"].includes(t.value)) {
          throw new PromqlSyntaxError(`unexpected ${describe(t)}`, t.pos);
        }
        this.next();
        return this.parseSelector(t.text);
      case "identifier":
      case "metric_identifier":
        this.next();
        if (t.type === "identifier" && this.peek().type === "(") return this.parseCall(t);
        return this.parseSelector(t.value);
      default:
        throw new PromqlSyntaxError(`unexpected ${describe(t)}`, t.pos);
    }
  }

  private parseCall(name: Token): ExpressionNode {
    if (!FUNCTION_SIGNATURES.has(name.value)) {
      throw new PromqlSyntaxError(`unknown function with name ${JSON.stringify(name.value)}`, name.pos);
    }
    this.expect("(");
    const args: ExpressionNode[] = [];
    while (this.peek().type !== ")") {
      args.push(this.parseExpr(0));
      if (this.peek().type === ",") {
        const comma = this.next();
        if (this.peek().type === ")") throw new PromqlSyntaxError("trailing commas not allowed in function call args", comma.pos);
        continue;
      }
      if (this.peek().type !== ")") {
        const bad = this.peek();
        throw new PromqlSyntaxError(`unexpected ${describe(bad)} in call, expected "," or ")"`, bad.pos);
      }
    }
    this.expect(")");
    return {
      call: name.value,
      args: args.map((arg, i) =>
        isLabelArgument(name.value, i) && nodeKind(arg) === "string" ? { label: (arg as { string: string }).string } : arg),
    };
  }

  private parseAggregate(): ExpressionNode {
    const op = this.next();
    let grouping: { by?: string[]; without?: string[] } = {};
    const readGrouping = () => {
      const which = this.next().value as "by" | "without";
      const labels = this.parseLabelList();
      grouping = which === "by" ? (labels.length ? { by: labels } : {}) : { without: labels };
    };
    if (this.isKeyword("by") || this.isKeyword("without")) readGrouping();
    this.expect("(");
    const args: ExpressionNode[] = [];
    while (this.peek().type !== ")") {
      args.push(this.parseExpr(0));
      if (this.peek().type === ",") { this.next(); continue; }
      if (this.peek().type !== ")") {
        const bad = this.peek();
        throw new PromqlSyntaxError(`unexpected ${describe(bad)} in aggregation, expected "," or ")"`, bad.pos);
      }
    }
    const close = this.expect(")");
    if (this.isKeyword("by") || this.isKeyword("without")) {
      if (grouping.by || grouping.without) throw new PromqlSyntaxError("unexpected grouping after aggregation", this.peek().pos);
      readGrouping();
    }
    if (args.length === 0) throw new PromqlSyntaxError("no arguments for aggregate expression provided", close.pos);
    const withParam = AGGREGATES_WITH_PARAM.has(op.value);
    const want = withParam ? 2 : 1;
    if (args.length !== want) {
      throw new PromqlSyntaxError(`wrong number of arguments for aggregate expression provided, expected ${want}, got ${args.length}`, close.pos);
    }
    const node: AggregateNode = { aggregate: op.value as AggregateOp, ...grouping, expr: args[want - 1]! };
    if (withParam) node.param = args[0];
    return orderAggregate(node);
  }

  private parseSelector(name: string | undefined): ExpressionNode {
    const matchers: Matcher[] = [];
    const quoted: Matcher[] = [];
    if (this.peek().type === "{") {
      this.next();
      while (this.peek().type !== "}") {
        const t = this.next();
        if (t.type !== "identifier" && t.type !== "string") {
          throw new PromqlSyntaxError(`unexpected ${describe(t)} in label matching, expected identifier or "}"`, t.pos);
        }
        if (t.type === "string" && (this.peek().type === "," || this.peek().type === "}")) {
          if (name !== undefined) {
            throw new PromqlSyntaxError(`metric name must not be set twice: ${JSON.stringify(name)} or ${JSON.stringify(t.value)}`, t.pos);
          }
          const matcher: Matcher = { label: "__name__", op: "=", value: t.value };
          quoted.push(matcher);
          matchers.push(matcher);
        } else {
          const op = this.next();
          if (op.type !== "match") throw new PromqlSyntaxError(`unexpected ${describe(op)} in label matching, expected label matching operator`, op.pos);
          const value = this.next();
          if (value.type !== "string") throw new PromqlSyntaxError(`unexpected ${describe(value)} in label matching, expected string`, value.pos);
          const matcher: Matcher = { label: t.value, op: op.value as MatchOp, value: value.value };
          if (matcher.op === "=~" || matcher.op === "!~") compileMatcherRegex(matcher.value, value.pos);
          matchers.push(matcher);
        }
        if (this.peek().type === ",") { this.next(); continue; }
        if (this.peek().type !== "}") {
          const bad = this.peek();
          throw new PromqlSyntaxError(`unexpected ${describe(bad)} in label matching, expected "," or "}"`, bad.pos);
        }
      }
      this.expect("}");
    }
    if (name !== undefined && matchers.some((m) => m.label === "__name__")) {
      const other = matchers.find((m) => m.label === "__name__")!;
      throw new PromqlSyntaxError(`metric name must not be set twice: ${JSON.stringify(name)} or ${JSON.stringify(other.value)}`, this.peek().pos);
    }
    let metric = name;
    // `{"shop.orders"}`: a quoted name that is the selector's only name is its metric.
    if (metric === undefined && quoted.length === 1 && matchers.filter((m) => m.label === "__name__").length === 1) {
      metric = quoted[0]!.value;
      matchers.splice(matchers.indexOf(quoted[0]!), 1);
    }
    const selector: SelectorNode = {};
    if (metric !== undefined) selector.metric = metric;
    if (matchers.length > 0) selector.matchers = matchers;
    if (metric === undefined && !matchers.some((m) => !matcherMatchesEmpty(m))) {
      throw new PromqlSyntaxError("vector selector must contain at least one non-empty matcher", this.peek().pos);
    }
    return selector;
  }
}

/** A tree's keys in one canonical order, so that parsed trees compare structurally. */
function orderAggregate(node: AggregateNode): AggregateNode {
  const out: AggregateNode = { aggregate: node.aggregate } as AggregateNode;
  if (node.by) out.by = node.by;
  if (node.without) out.without = node.without;
  if (node.param !== undefined) out.param = node.param;
  out.expr = node.expr;
  return out;
}

function isNumberLiteral(node: ExpressionNode): node is number | { number: "Inf" | "-Inf" | "NaN" } {
  return nodeKind(node) === "number";
}

function foldDuration(op: string, left: number, right: number, pos: number): number {
  switch (op) {
    case "+": return left + right;
    case "-": return left - right;
    case "*": return Math.round((left / 1000) * (right / 1000) * 1000);
    case "/":
      if (right === 0) throw new PromqlSyntaxError("division by zero", pos);
      return Math.round((left / right) * 1000);
    case "%":
      if (right === 0) throw new PromqlSyntaxError("modulo by zero", pos);
      return Math.round(((left / 1000) % (right / 1000)) * 1000);
    default:
      return Math.round((left / 1000) ** (right / 1000) * 1000);
  }
}

export function isValidUtf8Name(name: string): boolean {
  return name.length > 0 && !/[\uD800-\uDFFF]/.test(name.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""));
}

const regexCache = new Map<string, RE2JS>();

/** A matcher's regex, fully anchored as Prometheus anchors it. */
export function compileMatcherRegex(source: string, pos = 0): RE2JS {
  const cached = regexCache.get(source);
  if (cached) return cached;
  let compiled: RE2JS;
  try {
    compiled = RE2JS.compile(`^(?s:${source})$`);
  } catch (error) {
    throw new PromqlSyntaxError(`invalid regular expression ${JSON.stringify(source)}: ${(error as Error).message}`, pos);
  }
  regexCache.set(source, compiled);
  return compiled;
}

export function matcherMatches(matcher: Matcher, value: string): boolean {
  switch (matcher.op) {
    case "=": return value === matcher.value;
    case "!=": return value !== matcher.value;
    case "=~": return compileMatcherRegex(matcher.value).matches(value);
    case "!~": return !compileMatcherRegex(matcher.value).matches(value);
  }
}

function matcherMatchesEmpty(matcher: Matcher): boolean {
  return matcherMatches(matcher, "");
}

/** The PromQL type of a node, checking every operand on the way (Prometheus' `checkAST`). */
export function checkTypes(node: ExpressionNode): ValueType {
  const fail = (message: string): never => { throw new PromqlSyntaxError(message, 0); };
  const expect = (child: ExpressionNode, want: ValueType, context: string) => {
    const got = checkTypes(child);
    if (got !== want) fail(`expected type ${documented(want)} in ${context}, got ${documented(got)}`);
  };
  switch (nodeKind(node)) {
    case "number": return "scalar";
    case "string": return "string";
    case "label": return "string";
    case "selector": return "vector";
    case "range": return "matrix";
    case "negate": {
      const t = checkTypes((node as { negate: ExpressionNode }).negate);
      if (t !== "scalar" && t !== "vector") fail(`unary expression only allowed on expressions of type scalar or instant vector, got "${documented(t)}"`);
      return t;
    }
    case "subquery": {
      const t = checkTypes((node as { subquery: ExpressionNode }).subquery);
      if (t !== "vector") fail(`subquery is only allowed on instant vector, got ${t} instead`);
      return "matrix";
    }
    case "aggregate": {
      const a = node as AggregateNode;
      if (a.by && a.without) fail("an aggregation takes by or without, not both");
      expect(a.expr, "vector", "aggregation expression");
      if (AGGREGATES_WITH_PARAM.has(a.aggregate)) {
        if (a.param === undefined) fail(`${a.aggregate} needs a parameter`);
        expect(a.param!, a.aggregate === "count_values" ? "string" : "scalar", "aggregation parameter");
      } else if (a.param !== undefined) fail(`${a.aggregate} takes no parameter`);
      return "vector";
    }
    case "call": {
      const c = node as { call: string; args: ExpressionNode[] };
      const fn = FUNCTION_SIGNATURES.get(c.call);
      if (!fn) return fail(`unknown function with name ${JSON.stringify(c.call)}`);
      const n = fn.args.length;
      if (fn.variadic === 0) {
        if (n !== c.args.length) fail(`expected ${n} argument(s) in call to ${JSON.stringify(c.call)}, got ${c.args.length}`);
      } else {
        const min = n - 1;
        if (min > c.args.length) fail(`expected at least ${min} argument(s) in call to ${JSON.stringify(c.call)}, got ${c.args.length}`);
        if (fn.variadic > 0 && min + fn.variadic < c.args.length) {
          fail(`expected at most ${min + fn.variadic} argument(s) in call to ${JSON.stringify(c.call)}, got ${c.args.length}`);
        }
      }
      c.args.forEach((arg, i) => {
        const kind = nodeKind(arg);
        if (kind === "label" && !isLabelArgument(c.call, i)) fail(`argument ${i + 1} of ${JSON.stringify(c.call)} is not a label name`);
        if (kind === "string" && isLabelArgument(c.call, i)) fail(`argument ${i + 1} of ${JSON.stringify(c.call)} is a label name: write it as { label }`);
        const want = fn.args[Math.min(i, n - 1)]!;
        expect(arg, want, `call to function ${JSON.stringify(c.call)}`);
      });
      if (c.call === "info" && c.args.length > 1) {
        const selector = c.args[1]!;
        if (nodeKind(selector) !== "selector" || (selector as SelectorNode).metric !== undefined) {
          fail("expected label selectors only, got vector selector instead");
        }
      }
      return fn.returns;
    }
    case "binary": {
      const b = node as BinaryNode;
      const lt = checkTypes(b.left);
      const rt = checkTypes(b.right);
      const comparison = COMPARISON_OPS.has(b.binary);
      const set = SET_OPS.has(b.binary);
      if (b.bool && !comparison) fail("bool modifier can only be used on comparison operators");
      if (comparison && !b.bool && lt === "scalar" && rt === "scalar") fail("comparisons between scalars must use BOOL modifier");
      if (b.on && b.ignoring) fail("a binary operation takes on or ignoring, not both");
      if (b.group && !b.on && !b.ignoring) fail("group_left / group_right needs on or ignoring");
      if (b.on && b.group) {
        for (const label of b.group.labels) {
          if (b.on.includes(label)) fail(`label ${JSON.stringify(label)} must not occur in ON and GROUP clause at once`);
        }
      }
      if (lt !== "scalar" && lt !== "vector") fail("binary expression must contain only scalar and instant vector types");
      if (rt !== "scalar" && rt !== "vector") fail("binary expression must contain only scalar and instant vector types");
      const matching = (b.on && b.on.length > 0) || (b.ignoring && b.ignoring.length > 0);
      if ((lt !== "vector" || rt !== "vector") && matching) fail("vector matching only allowed between instant vectors");
      if (lt === "vector" && rt === "vector" && set && b.group) fail(`no grouping allowed for "${b.binary}" operation`);
      if ((lt === "scalar" || rt === "scalar") && set) fail(`set operator "${b.binary}" not allowed in binary scalar expression`);
      return lt === "scalar" && rt === "scalar" ? "scalar" : "vector";
    }
  }
}

function documented(t: ValueType): string {
  return t === "vector" ? "instant vector" : t === "matrix" ? "range vector" : t;
}
