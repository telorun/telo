/**
 * XPath 1.0 expressions and the streamable XSLT pattern profile — the one
 * reader of both grammars: the `xpath` and `xslt-pattern` formats check a value
 * with it, and `x-telo-namespaces-from` reads the namespace prefixes a selector
 * names off it.
 *
 * `xpath` is an XPath 1.0 expression evaluated with the core function library
 * and no variable bindings. `xslt-pattern` is an XSLT 1.0 pattern narrowed to
 * what a reader streaming a document can decide on reaching an element: steps
 * to a child (`/`) or a descendant (`//`), name tests, and predicates reading
 * only the element's attributes.
 *
 * Offsets count code points. Twin `analyzer/rust/src/xpath_reading.rs`; both
 * run `analyzer/xpath-conformance/vectors.json`. Browser-safe.
 */

/** A prefixed name test, at the offset of its prefix. */
export interface XPathPrefixUse {
  readonly prefix: string;
  readonly offset: number;
}

export type XPathReading =
  | { readonly prefixes: readonly XPathPrefixUse[] }
  | { readonly invalid: string; readonly offset: number };

/** The prefix XML binds itself (Namespaces in XML 1.0 §3), declared nowhere. */
export const XML_PREFIX = "xml";

type Token =
  | { readonly t: "name"; readonly prefix?: string; readonly local: string; readonly at: number }
  | { readonly t: "star" | "literal" | "number" | "variable" | "end"; readonly at: number; readonly text: string }
  | { readonly t: "punct"; readonly v: string; readonly at: number }
  | { readonly t: "error"; readonly reason: string; readonly at: number };

class Refusal {
  constructor(
    readonly reason: string,
    readonly offset: number,
  ) {}
}

const AXES = new Set([
  "ancestor",
  "ancestor-or-self",
  "attribute",
  "child",
  "descendant",
  "descendant-or-self",
  "following",
  "following-sibling",
  "namespace",
  "parent",
  "preceding",
  "preceding-sibling",
  "self",
]);

const NODE_TYPES = new Set(["comment", "text", "processing-instruction", "node"]);

/** The core function library: the least and most arguments each takes, -1
 *  for no most. */
const FUNCTIONS: Readonly<Record<string, readonly [number, number]>> = {
  last: [0, 0],
  position: [0, 0],
  count: [1, 1],
  id: [1, 1],
  "local-name": [0, 1],
  "namespace-uri": [0, 1],
  name: [0, 1],
  string: [0, 1],
  concat: [2, -1],
  "starts-with": [2, 2],
  contains: [2, 2],
  "substring-before": [2, 2],
  "substring-after": [2, 2],
  substring: [2, 3],
  "string-length": [0, 1],
  "normalize-space": [0, 1],
  translate: [3, 3],
  boolean: [1, 1],
  not: [1, 1],
  true: [0, 0],
  false: [0, 0],
  lang: [1, 1],
  number: [0, 1],
  sum: [1, 1],
  floor: [1, 1],
  ceiling: [1, 1],
  round: [1, 1],
};

const NAME_TEST = "a name, '*' or 'prefix:*'";
const NO_VARIABLES = "a variable reference names a binding, and no variables are bound where a selector is evaluated";
const ATTRIBUTE_STEP =
  "an attribute step picks an attribute, and a pattern picks an element: test the attribute in a predicate instead ('x[@name]')";
const ATTRIBUTES_ONLY = "a predicate in the streamable profile reads only the element's attributes ('@name')";
const ARITHMETIC = "arithmetic is outside the streamable profile's predicates, which compare an attribute with a literal";

function isNameStart(c: number): boolean {
  return (
    (c >= 0x41 && c <= 0x5a) ||
    c === 0x5f ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0xc0 && c <= 0xd6) ||
    (c >= 0xd8 && c <= 0xf6) ||
    (c >= 0xf8 && c <= 0x2ff) ||
    (c >= 0x370 && c <= 0x37d) ||
    (c >= 0x37f && c <= 0x1fff) ||
    (c >= 0x200c && c <= 0x200d) ||
    (c >= 0x2070 && c <= 0x218f) ||
    (c >= 0x2c00 && c <= 0x2fef) ||
    (c >= 0x3001 && c <= 0xd7ff) ||
    (c >= 0xf900 && c <= 0xfdcf) ||
    (c >= 0xfdf0 && c <= 0xfffd) ||
    (c >= 0x10000 && c <= 0xeffff)
  );
}

function isNameChar(c: number): boolean {
  return (
    isNameStart(c) ||
    c === 0x2d ||
    c === 0x2e ||
    (c >= 0x30 && c <= 0x39) ||
    c === 0xb7 ||
    (c >= 0x300 && c <= 0x36f) ||
    (c >= 0x203f && c <= 0x2040)
  );
}

const isDigit = (c: number | undefined) => c !== undefined && c >= 0x30 && c <= 0x39;
const isSpace = (c: number | undefined) => c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a;

/** Every token of `chars`; a character no token starts with ends the list
 *  with an error token there, which the parser reports when it reaches it. */
function tokenize(chars: readonly number[]): Token[] {
  const tokens: Token[] = [];
  const text = (from: number, to: number) => String.fromCodePoint(...chars.slice(from, to));
  let i = 0;
  const ncname = (): void => {
    while (i < chars.length && isNameChar(chars[i]!)) i++;
  };
  for (;;) {
    while (isSpace(chars[i])) i++;
    const at = i;
    const c = chars[i];
    if (c === undefined) {
      tokens.push({ t: "end", at, text: "" });
      return tokens;
    }
    const next = chars[i + 1];
    const punct = (v: string) => {
      i += [...v].length;
      tokens.push({ t: "punct", v, at });
    };
    const error = (reason: string) => {
      tokens.push({ t: "error", reason, at });
      return tokens;
    };
    const ch = String.fromCodePoint(c);
    if ("()[]@,|+-=".includes(ch)) punct(ch);
    else if (ch === ".") {
      if (next === 0x2e) punct("..");
      else if (isDigit(next)) {
        i++;
        while (isDigit(chars[i])) i++;
        tokens.push({ t: "number", at, text: text(at, i) });
      } else punct(".");
    } else if (ch === ":") {
      if (next === 0x3a) punct("::");
      else return error("a ':' stands only between a prefix and a local name, or in '::' after an axis name");
    } else if (ch === "/") punct(next === 0x2f ? "//" : "/");
    else if (ch === "!") {
      if (next === 0x3d) punct("!=");
      else return error("a '!' stands only in '!='");
    } else if (ch === "<" || ch === ">") punct(next === 0x3d ? `${ch}=` : ch);
    else if (ch === "*") {
      i++;
      tokens.push({ t: "star", at, text: "*" });
    } else if (ch === '"' || ch === "'") {
      const close = chars.indexOf(c, i + 1);
      if (close === -1) return error("a string literal opened here is never closed");
      i = close + 1;
      tokens.push({ t: "literal", at, text: text(at, i) });
    } else if (isDigit(c)) {
      while (isDigit(chars[i])) i++;
      if (chars[i] === 0x2e) {
        i++;
        while (isDigit(chars[i])) i++;
      }
      tokens.push({ t: "number", at, text: text(at, i) });
    } else if (ch === "$") {
      i++;
      if (i >= chars.length || !isNameStart(chars[i]!)) return error("a '$' must be followed by a variable name");
      ncname();
      if (chars[i] === 0x3a && chars[i + 1] !== undefined && isNameStart(chars[i + 1]!)) {
        i++;
        ncname();
      }
      tokens.push({ t: "variable", at, text: text(at, i) });
    } else if (isNameStart(c)) {
      ncname();
      const first = text(at, i);
      if (chars[i] === 0x3a && chars[i + 1] !== 0x3a) {
        const colon = i;
        i++;
        if (chars[i] === 0x2a) {
          i++;
          tokens.push({ t: "name", prefix: first, local: "*", at });
        } else if (i < chars.length && isNameStart(chars[i]!)) {
          const start = i;
          ncname();
          tokens.push({ t: "name", prefix: first, local: text(start, i), at });
        } else {
          tokens.push({ t: "error", reason: `expected a local name or '*' after the prefix '${first}:'`, at: colon + 1 });
          return tokens;
        }
      } else tokens.push({ t: "name", local: first, at });
    } else return error(`unexpected character '${ch}'`);
  }
}

function describe(token: Token): string {
  switch (token.t) {
    case "end":
      return "the end";
    case "name":
      return `'${token.prefix !== undefined ? `${token.prefix}:` : ""}${token.local}'`;
    case "literal":
      return "a string literal";
    case "number":
      return `the number ${token.text}`;
    case "punct":
      return `'${token.v}'`;
    case "error":
      return "an unreadable character";
    default:
      return `'${token.text}'`;
  }
}

class Cursor {
  private index = 0;
  readonly prefixes: XPathPrefixUse[] = [];

  constructor(private readonly tokens: readonly Token[]) {}

  peek(ahead = 0): Token {
    return this.tokens[Math.min(this.index + ahead, this.tokens.length - 1)]!;
  }

  next(): Token {
    const token = this.peek();
    if (this.index < this.tokens.length - 1) this.index++;
    return token;
  }

  is(v: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.t === "punct" && token.v === v;
  }

  /** An unprefixed name token spelled `word`. */
  isWord(word: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.t === "name" && token.prefix === undefined && token.local === word;
  }

  isComparison(): boolean {
    return ["=", "!=", "<", "<=", ">", ">="].some((v) => this.is(v));
  }

  /** A refusal at `token`; an unreadable character there is refused for what it is. */
  fail(reason: string, token: Token = this.peek()): never {
    if (token.t === "error") throw new Refusal(token.reason, token.at);
    throw new Refusal(reason, token.at);
  }

  expect(v: string, purpose: string): Token {
    if (!this.is(v)) this.fail(`expected '${v}' ${purpose}, found ${describe(this.peek())}`);
    return this.next();
  }

  /** Records the prefix of the name test at the cursor, then steps past it. */
  nameTest(): void {
    const token = this.next();
    if (token.t === "name" && token.prefix !== undefined) this.prefixes.push({ prefix: token.prefix, offset: token.at });
  }

  /** An axis name and its '::' at the cursor, the axis returned; a name that
   *  is no axis refused. */
  axis(): string {
    const token = this.peek();
    if (token.t !== "name" || token.prefix !== undefined || !AXES.has(token.local)) {
      this.fail(`${describe(token)} is no axis; the axes are ${[...AXES].join(", ")}`);
    }
    this.next();
    this.next();
    return token.local;
  }

  finish(purpose: string): void {
    if (this.peek().t !== "end") this.fail(`expected ${purpose}, found ${describe(this.peek())}`);
  }
}

function codePoints(text: string): number[] {
  return Array.from(text, (c) => c.codePointAt(0)!);
}

function reading(text: string, parse: (cursor: Cursor) => void): XPathReading {
  const cursor = new Cursor(tokenize(codePoints(text)));
  try {
    parse(cursor);
  } catch (error) {
    if (error instanceof Refusal) return { invalid: error.reason, offset: error.offset };
    throw error;
  }
  return { prefixes: cursor.prefixes };
}

/** An XPath 1.0 expression, read to the prefixes its name tests write. */
export function readXPath(text: string): XPathReading {
  return reading(text, (cursor) => {
    new ExpressionParser(cursor).expression();
    cursor.finish("an operator or the end");
  });
}

/** An XSLT pattern in the streamable profile, read to the prefixes its name
 *  tests write. */
export function readXsltPattern(text: string): XPathReading {
  return reading(text, (cursor) => {
    const parser = new PatternParser(cursor);
    parser.alternative();
    while (cursor.is("|")) {
      cursor.next();
      parser.alternative();
    }
    cursor.finish("'|', '/', '//' or the end");
  });
}

/** The uses in `prefixes` of a prefix `declared` does not hold, the first use
 *  of each; the `xml` prefix is bound by XML itself. */
export function undeclaredPrefixes(
  prefixes: readonly XPathPrefixUse[],
  declared: ReadonlySet<string>,
): XPathPrefixUse[] {
  const out: XPathPrefixUse[] = [];
  for (const use of prefixes) {
    if (use.prefix === XML_PREFIX || declared.has(use.prefix)) continue;
    if (out.some((held) => held.prefix === use.prefix)) continue;
    out.push(use);
  }
  return out;
}

const NODE_TEST = "expected a node test — a name, '*', 'prefix:*' or a node type such as 'text()' —";

class ExpressionParser {
  constructor(private readonly c: Cursor) {}

  expression(): void {
    this.binary(0);
  }

  private static readonly LEVELS: readonly ((c: Cursor) => boolean)[] = [
    (c) => c.isWord("or"),
    (c) => c.isWord("and"),
    (c) => c.is("=") || c.is("!="),
    (c) => c.is("<") || c.is("<=") || c.is(">") || c.is(">="),
    (c) => c.is("+") || c.is("-"),
    (c) => c.peek().t === "star" || c.isWord("div") || c.isWord("mod"),
  ];

  private binary(level: number): void {
    if (level === ExpressionParser.LEVELS.length) {
      this.unary();
      return;
    }
    this.binary(level + 1);
    while (ExpressionParser.LEVELS[level]!(this.c)) {
      this.c.next();
      this.binary(level + 1);
    }
  }

  private unary(): void {
    if (this.c.is("-")) {
      this.c.next();
      this.unary();
      return;
    }
    this.path();
    while (this.c.is("|")) {
      this.c.next();
      this.path();
    }
  }

  private startsStep(): boolean {
    const token = this.c.peek();
    if (token.t === "star") return true;
    if (token.t === "punct") return token.v === "@" || token.v === "." || token.v === "..";
    if (token.t !== "name") return false;
    if (this.c.is("::", 1)) return true;
    if (this.c.is("(", 1)) return token.prefix === undefined && NODE_TYPES.has(token.local);
    return true;
  }

  private path(): void {
    if (this.c.is("/")) {
      this.c.next();
      if (this.startsStep()) this.relativePath();
      return;
    }
    if (this.c.is("//")) {
      this.c.next();
      this.relativePath();
      return;
    }
    if (this.startsStep()) {
      this.relativePath();
      return;
    }
    this.primary();
    while (this.c.is("[")) this.predicate();
    if (this.c.is("/") || this.c.is("//")) {
      this.c.next();
      this.relativePath();
    }
  }

  private relativePath(): void {
    this.step();
    while (this.c.is("/") || this.c.is("//")) {
      this.c.next();
      this.step();
    }
  }

  private step(): void {
    if (this.c.is(".") || this.c.is("..")) {
      this.c.next();
      return;
    }
    if (this.c.peek().t === "name" && this.c.is("::", 1)) this.c.axis();
    else if (this.c.is("@")) this.c.next();
    const token = this.c.peek();
    if (token.t === "star") this.c.next();
    else if (token.t === "name" && this.c.is("(", 1)) {
      if (token.prefix !== undefined || !NODE_TYPES.has(token.local)) {
        this.c.fail(`${NODE_TEST} found the function call ${describe(token)}`);
      }
      this.c.next();
      this.c.next();
      if (token.local === "processing-instruction" && this.c.peek().t === "literal") this.c.next();
      this.c.expect(")", `to close '${token.local}('`);
    } else if (token.t === "name") this.c.nameTest();
    else this.c.fail(`${NODE_TEST} found ${describe(token)}`);
    while (this.c.is("[")) this.predicate();
  }

  private predicate(): void {
    this.c.next();
    this.expression();
    this.c.expect("]", "to close the predicate");
  }

  private primary(): void {
    const token = this.c.peek();
    if (token.t === "variable") this.c.fail(NO_VARIABLES);
    if (this.c.is("(")) {
      this.c.next();
      this.expression();
      this.c.expect(")", "to close the parenthesis");
      return;
    }
    if (token.t === "literal" || token.t === "number") {
      this.c.next();
      return;
    }
    if (token.t === "name" && this.c.is("(", 1)) {
      this.call(token);
      return;
    }
    this.c.fail(`expected an expression, found ${describe(token)}`);
  }

  private call(token: Extract<Token, { t: "name" }>): void {
    if (token.prefix !== undefined) {
      this.c.fail(`${describe(token)} is no function of the XPath 1.0 core library; extension functions are not available`);
    }
    const arity = Object.hasOwn(FUNCTIONS, token.local) ? FUNCTIONS[token.local] : undefined;
    if (!arity) this.c.fail(`${describe(token)} is no function of the XPath 1.0 core library`);
    this.c.next();
    this.c.next();
    let count = 0;
    if (!this.c.is(")")) {
      this.expression();
      count++;
      while (this.c.is(",")) {
        this.c.next();
        this.expression();
        count++;
      }
    }
    this.c.expect(")", `to close '${token.local}('`);
    const [least, most] = arity;
    if (count < least || (most !== -1 && count > most)) {
      const takes =
        least === most
          ? `${least} argument${least === 1 ? "" : "s"}`
          : most === -1
            ? `at least ${least} arguments`
            : `${least} to ${most} arguments`;
      this.c.fail(`'${token.local}()' takes ${takes}, not ${count}`, token);
    }
  }
}

/** What a predicate operand is, and the token it starts at. */
interface Operand {
  readonly kind: "attribute" | "test" | "literal" | "number";
  readonly at: Token;
}

class PatternParser {
  constructor(private readonly c: Cursor) {}

  alternative(): void {
    if (this.c.is("/")) {
      const slash = this.c.next();
      if (this.c.peek().t === "end" || this.c.is("|")) {
        this.c.fail(
          "'/' alone matches the document itself, which is no element: name the element after it ('/feed')",
          slash,
        );
      }
    } else if (this.c.is("//")) this.c.next();
    this.step();
    while (this.c.is("/") || this.c.is("//")) {
      this.c.next();
      this.step();
    }
  }

  private step(): void {
    const token = this.c.peek();
    if (this.c.is(".") || this.c.is("..")) {
      this.c.fail(
        `${describe(token)} is outside the streamable profile, which steps only to a child ('/') or a descendant ('//')`,
      );
    }
    if (this.c.is("@")) this.c.fail(ATTRIBUTE_STEP);
    if (token.t === "name" && this.c.is("::", 1)) {
      if (token.prefix === undefined && token.local === "attribute") this.c.fail(ATTRIBUTE_STEP);
      if (token.prefix === undefined && AXES.has(token.local) && token.local !== "child") {
        this.c.fail(
          `the '${token.local}' axis is outside the streamable profile, which steps only to a child ('/') or a descendant ('//')`,
        );
      }
      this.c.axis();
    }
    const test = this.c.peek();
    if (test.t === "name" && this.c.is("(", 1)) {
      if (test.prefix === undefined && NODE_TYPES.has(test.local)) {
        this.c.fail(`'${test.local}()' matches nodes that are no element; a pattern step is a name test — ${NAME_TEST}`);
      }
      this.c.fail(`a function is outside the streamable profile; a pattern step is a name test — ${NAME_TEST}`);
    }
    if (test.t === "star") this.c.next();
    else if (test.t === "name") this.c.nameTest();
    else this.c.fail(`expected a name test — ${NAME_TEST} — found ${describe(test)}`);
    while (this.c.is("[")) {
      this.c.next();
      this.requireTest(this.or());
      this.c.expect("]", "to close the predicate");
    }
  }

  private requireTest(operand: Operand): void {
    if (operand.kind === "number") {
      this.c.fail(
        "a number in a predicate selects by position, which a stream cannot know on reaching the element; test an attribute instead ('[@name]')",
        operand.at,
      );
    }
    if (operand.kind === "literal") {
      this.c.fail(
        "a string alone tests no attribute; a predicate in the streamable profile tests '@name' or compares it ('[@type = \"x\"]')",
        operand.at,
      );
    }
  }

  private or(): Operand {
    const first = this.and();
    if (!this.c.isWord("or")) return first;
    this.requireTest(first);
    while (this.c.isWord("or")) {
      this.c.next();
      this.requireTest(this.and());
    }
    return { kind: "test", at: first.at };
  }

  private and(): Operand {
    const first = this.comparison();
    if (!this.c.isWord("and")) return first;
    this.requireTest(first);
    while (this.c.isWord("and")) {
      this.c.next();
      this.requireTest(this.comparison());
    }
    return { kind: "test", at: first.at };
  }

  private refuseOperators(): void {
    if (this.c.is("+") || this.c.is("-") || this.c.peek().t === "star" || this.c.isWord("div") || this.c.isWord("mod")) {
      this.c.fail(ARITHMETIC);
    }
    if (this.c.is("|")) this.c.fail("a union is outside the streamable profile's predicates");
  }

  private comparison(): Operand {
    const left = this.operand();
    this.refuseOperators();
    if (!this.c.isComparison()) return left;
    this.c.next();
    const right = this.operand();
    this.refuseOperators();
    if (this.c.isComparison()) this.c.fail("a comparison compares two values; join comparisons with 'and' or 'or'");
    if (left.kind !== "attribute" && right.kind !== "attribute") {
      this.c.fail(
        "this comparison reads no attribute; a predicate in the streamable profile compares an attribute with a literal or another attribute",
        left.at,
      );
    }
    return { kind: "test", at: left.at };
  }

  private operand(): Operand {
    const token = this.c.peek();
    if (this.c.is("(")) {
      this.c.next();
      const inner = this.or();
      this.c.expect(")", "to close the parenthesis");
      return { kind: inner.kind, at: token };
    }
    if (this.c.is("@")) {
      this.c.next();
      this.attributeName();
      return { kind: "attribute", at: token };
    }
    if (token.t === "name" && this.c.is("::", 1)) {
      if (token.prefix === undefined && token.local === "attribute") {
        this.c.axis();
        this.attributeName();
        return { kind: "attribute", at: token };
      }
      if (token.prefix === undefined && AXES.has(token.local)) {
        this.c.fail(`the '${token.local}' axis reads beyond the element's attributes; ${ATTRIBUTES_ONLY}`);
      }
      this.c.axis();
    }
    if (token.t === "literal" || token.t === "number") {
      this.c.next();
      return { kind: token.t, at: token };
    }
    if (this.c.is("-")) {
      this.c.next();
      if (this.c.peek().t !== "number") this.c.fail(ARITHMETIC, token);
      this.c.next();
      return { kind: "number", at: token };
    }
    if (token.t === "variable") this.c.fail(NO_VARIABLES);
    if (token.t === "name" && this.c.is("(", 1)) {
      if (token.prefix === undefined && NODE_TYPES.has(token.local)) {
        this.c.fail(`'${token.local}()' reads beyond the element's attributes; ${ATTRIBUTES_ONLY}`);
      }
      this.c.fail("a function is outside the streamable profile; a predicate compares the element's attributes with literals");
    }
    if (token.t === "name" || token.t === "star") {
      this.c.fail(`${describe(token)} reads child elements; ${ATTRIBUTES_ONLY}`);
    }
    if (this.c.is(".") || this.c.is("..") || this.c.is("/") || this.c.is("//")) {
      this.c.fail(`${describe(token)} reads beyond the element's attributes; ${ATTRIBUTES_ONLY}`);
    }
    this.c.fail(`expected an attribute ('@name'), a string or a number, found ${describe(token)}`);
  }

  private attributeName(): void {
    const token = this.c.peek();
    if (token.t === "star" || (token.t === "name" && !this.c.is("(", 1))) {
      this.c.nameTest();
    } else this.c.fail(`expected an attribute name — ${NAME_TEST} — found ${describe(token)}`);
    if (this.c.is("/") || this.c.is("//") || this.c.is("[")) {
      this.c.fail(`a predicate in the streamable profile reads an attribute's value alone, found ${describe(this.c.peek())}`);
    }
  }
}
