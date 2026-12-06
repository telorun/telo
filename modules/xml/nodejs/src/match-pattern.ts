import { XML_NS } from "./sax-session.js";
import { xmlError, ERR_XML_PREFIX_UNDECLARED, ERR_XML_SELECTOR_INVALID } from "./xml-error.js";

/** The element a streaming reader has open: what a pattern can decide on reaching it. */
export interface OpenElement {
  readonly local: string;
  readonly uri: string;
  readonly attributes: readonly { readonly local: string; readonly uri: string; readonly value: string }[];
}

interface NameTest {
  /** `undefined` matches any local name. */
  local?: string;
  /** `undefined` matches any namespace; otherwise the exact one ("" for none). */
  uri?: string;
}

type Operand =
  | { kind: "attribute"; test: NameTest }
  | { kind: "string"; value: string }
  | { kind: "number"; value: number };

type Predicate =
  | { op: "and" | "or"; left: Predicate; right: Predicate }
  | { op: "exists"; test: NameTest }
  | { op: "=" | "!=" | "<" | "<=" | ">" | ">="; left: Operand; right: Operand };

interface Step {
  /** The step is reached through any number of elements, not only a child. */
  descendant: boolean;
  name: NameTest;
  predicates: Predicate[];
}

interface Alternative {
  /** Starts at the document element (`/a`). */
  rooted: boolean;
  steps: Step[];
}

type Token = { t: "name"; prefix?: string; local: string } | { t: "star" | "literal" | "number" | "end"; text: string } | { t: "punct"; v: string };

const NAME = /^[A-Za-z_À-￿][\w.·À-￿-]*/;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const fail = (): never => {
    throw xmlError(ERR_XML_SELECTOR_INVALID, `The match pattern ${JSON.stringify(text)} is not a streamable XSLT pattern (unexpected text at offset ${i}).`);
  };
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (c === "/" || c === ":") {
      const two = text.slice(i, i + 2);
      if (two === "//" || two === "::") {
        tokens.push({ t: "punct", v: two });
        i += 2;
      } else if (c === "/") {
        tokens.push({ t: "punct", v: "/" });
        i++;
      } else fail();
    } else if ("[]()@|=".includes(c)) {
      tokens.push({ t: "punct", v: c });
      i++;
    } else if (c === "!" && text[i + 1] === "=") {
      tokens.push({ t: "punct", v: "!=" });
      i += 2;
    } else if (c === "<" || c === ">") {
      const v = text[i + 1] === "=" ? `${c}=` : c;
      tokens.push({ t: "punct", v });
      i += v.length;
    } else if (c === "*") {
      tokens.push({ t: "star", text: "*" });
      i++;
    } else if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1);
      if (close < 0) fail();
      tokens.push({ t: "literal", text: text.slice(i + 1, close) });
      i = close + 1;
    } else if (/[\d.-]/.test(c)) {
      const m = /^-?(\d+(\.\d*)?|\.\d+)/.exec(text.slice(i));
      if (!m) fail();
      tokens.push({ t: "number", text: m![0] });
      i += m![0].length;
    } else {
      const first = NAME.exec(text.slice(i));
      if (!first) fail();
      i += first![0].length;
      if (text[i] === ":" && text[i + 1] !== ":") {
        if (text[i + 1] === "*") {
          tokens.push({ t: "name", prefix: first![0], local: "*" });
          i += 2;
        } else {
          const local = NAME.exec(text.slice(i + 1));
          if (!local) fail();
          tokens.push({ t: "name", prefix: first![0], local: local![0] });
          i += 1 + local![0].length;
        }
      } else tokens.push({ t: "name", local: first![0] });
    }
  }
  tokens.push({ t: "end", text: "" });
  return tokens;
}

class Reader {
  private i = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly source: string,
    private readonly namespaces: Readonly<Record<string, string>>,
  ) {}

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.i + ahead, this.tokens.length - 1)]!;
  }

  private fail(why: string): never {
    throw xmlError(ERR_XML_SELECTOR_INVALID, `The match pattern ${JSON.stringify(this.source)} is not a streamable XSLT pattern: ${why}.`);
  }

  private isPunct(v: string, ahead = 0): boolean {
    const t = this.peek(ahead);
    return t.t === "punct" && t.v === v;
  }

  private isWord(word: string): boolean {
    const t = this.peek();
    return t.t === "name" && t.prefix === undefined && t.local === word;
  }

  private resolve(prefix: string): string {
    if (prefix === "xml") return XML_NS;
    const uri = Object.hasOwn(this.namespaces, prefix) ? this.namespaces[prefix] : undefined;
    if (uri === undefined) {
      throw xmlError(ERR_XML_PREFIX_UNDECLARED, `The match pattern ${JSON.stringify(this.source)} uses the prefix '${prefix}', which 'namespaces' does not declare.`, { prefix });
    }
    return uri;
  }

  private nameTest(): NameTest {
    const t = this.peek();
    if (t.t === "star") {
      this.i++;
      return {};
    }
    if (t.t !== "name") return this.fail("expected a name test");
    this.i++;
    if (t.prefix !== undefined) {
      return { ...(t.local === "*" ? {} : { local: t.local }), uri: this.resolve(t.prefix) };
    }
    return { local: t.local, uri: "" };
  }

  pattern(): Alternative[] {
    const alternatives = [this.alternative()];
    while (this.isPunct("|")) {
      this.i++;
      alternatives.push(this.alternative());
    }
    if (this.peek().t !== "end") this.fail("unexpected text after the pattern");
    return alternatives;
  }

  private alternative(): Alternative {
    let rooted = false;
    let descendant = false;
    if (this.isPunct("/")) {
      this.i++;
      rooted = true;
    } else if (this.isPunct("//")) {
      this.i++;
      descendant = true;
    }
    const steps = [this.step(descendant)];
    while (this.isPunct("/") || this.isPunct("//")) {
      const sep = this.peek();
      this.i++;
      steps.push(this.step(sep.t === "punct" && sep.v === "//"));
    }
    return { rooted, steps };
  }

  private step(descendant: boolean): Step {
    if (this.peek().t === "name" && this.isPunct("::", 1)) {
      if (!this.isWord("child")) this.fail("only the child axis is streamable");
      this.i += 2;
    }
    const name = this.nameTest();
    const predicates: Predicate[] = [];
    while (this.isPunct("[")) {
      this.i++;
      predicates.push(this.or());
      if (!this.isPunct("]")) this.fail("expected ']'");
      this.i++;
    }
    return { descendant, name, predicates };
  }

  private or(): Predicate {
    let left = this.and();
    while (this.isWord("or")) {
      this.i++;
      left = { op: "or", left, right: this.and() };
    }
    return left;
  }

  private and(): Predicate {
    let left = this.comparison();
    while (this.isWord("and")) {
      this.i++;
      left = { op: "and", left, right: this.comparison() };
    }
    return left;
  }

  private comparison(): Predicate {
    if (this.isPunct("(")) {
      this.i++;
      const inner = this.or();
      if (!this.isPunct(")")) this.fail("expected ')'");
      this.i++;
      return inner;
    }
    const left = this.operand();
    const t = this.peek();
    if (t.t === "punct" && ["=", "!=", "<", "<=", ">", ">="].includes(t.v)) {
      this.i++;
      const right = this.operand();
      if (left.kind !== "attribute" && right.kind !== "attribute") this.fail("a comparison must read an attribute");
      return { op: t.v as "=", left, right };
    }
    if (left.kind !== "attribute") this.fail("a predicate must test an attribute");
    return { op: "exists", test: left.test };
  }

  private operand(): Operand {
    const t = this.peek();
    if (this.isPunct("@")) {
      this.i++;
      return { kind: "attribute", test: this.nameTest() };
    }
    if (t.t === "name" && this.isPunct("::", 1)) {
      if (!this.isWord("attribute")) this.fail("a predicate reads only the element's attributes");
      this.i += 2;
      return { kind: "attribute", test: this.nameTest() };
    }
    if (t.t === "literal") {
      this.i++;
      return { kind: "string", value: t.text };
    }
    if (t.t === "number") {
      this.i++;
      return { kind: "number", value: Number(t.text) };
    }
    return this.fail("a predicate reads only the element's attributes, literals and numbers");
  }
}

function nameMatches(test: NameTest, local: string, uri: string): boolean {
  return (test.local === undefined || test.local === local) && (test.uri === undefined || test.uri === uri);
}

const asNumber = (text: string): number => (text.trim() === "" ? NaN : Number(text));

function compare(op: string, a: string | number, b: string | number): boolean {
  if (op === "=" || op === "!=") {
    const equal =
      typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) : (a as string) === (b as string);
    return op === "=" ? equal : !equal;
  }
  const x = Number(a);
  const y = Number(b);
  return op === "<" ? x < y : op === "<=" ? x <= y : op === ">" ? x > y : x >= y;
}

function operandValues(operand: Operand, element: OpenElement): (string | number)[] {
  if (operand.kind === "string") return [operand.value];
  if (operand.kind === "number") return [operand.value];
  return element.attributes.filter((a) => nameMatches(operand.test, a.local, a.uri)).map((a) => a.value);
}

function holds(predicate: Predicate, element: OpenElement): boolean {
  switch (predicate.op) {
    case "and":
      return holds(predicate.left, element) && holds(predicate.right, element);
    case "or":
      return holds(predicate.left, element) || holds(predicate.right, element);
    case "exists":
      return element.attributes.some((a) => nameMatches(predicate.test, a.local, a.uri));
    default: {
      const lefts = operandValues(predicate.left, element);
      const rights = operandValues(predicate.right, element);
      return lefts.some((l) =>
        rights.some((r) => {
          // An attribute read against a number is a number (XPath 1.0 §3.4).
          const a = typeof r === "number" && typeof l === "string" ? asNumber(l) : l;
          const b = typeof l === "number" && typeof r === "string" ? asNumber(r) : r;
          return compare(predicate.op, a, b);
        }),
      );
    }
  }
}

export interface MatchPattern {
  /** Whether `stack`, the open elements from the document element to the one just opened, ends in a match. */
  matches(stack: readonly OpenElement[]): boolean;
}

export function compileMatchPattern(text: string, namespaces: Readonly<Record<string, string>>): MatchPattern {
  const alternatives = new Reader(tokenize(text), text, namespaces).pattern();

  const stepHolds = (step: Step, element: OpenElement) =>
    nameMatches(step.name, element.local, element.uri) && step.predicates.every((p) => holds(p, element));

  const reaches = (alt: Alternative, index: number, depth: number, stack: readonly OpenElement[]): boolean => {
    if (!stepHolds(alt.steps[index]!, stack[depth]!)) return false;
    if (index === 0) return alt.rooted ? depth === 0 : true;
    if (!alt.steps[index]!.descendant) return depth > 0 && reaches(alt, index - 1, depth - 1, stack);
    for (let d = depth - 1; d >= 0; d--) if (reaches(alt, index - 1, d, stack)) return true;
    return false;
  };

  return {
    matches: (stack) => alternatives.some((alt) => reaches(alt, alt.steps.length - 1, stack.length - 1, stack)),
  };
}

/** The prefixes an XPath expression's name tests write, string literals left out. */
export function prefixesOf(expression: string): Set<string> {
  const bare = expression.replace(/"[^"]*"|'[^']*'/g, "''");
  const found = new Set<string>();
  for (const m of bare.matchAll(/([A-Za-z_][\w.-]*):(?=[A-Za-z_*])/g)) found.add(m[1]!);
  return found;
}
