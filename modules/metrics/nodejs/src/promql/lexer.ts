/** PromQL's lexer, following Prometheus' token rules (case-insensitive keywords, Go string escapes). */

import { parsePromDuration } from "./duration.js";

export type TokenType =
  | "number" | "duration" | "string" | "identifier" | "metric_identifier" | "keyword"
  | "(" | ")" | "{" | "}" | "[" | "]" | "," | ":" | "@"
  | "op" | "match" | "eof";

export interface Token {
  type: TokenType;
  /** Raw text for numbers / durations / identifiers, lowercased for keywords, unquoted for strings. */
  value: string;
  /** The text as written. */
  text: string;
  pos: number;
}

export class PromqlSyntaxError extends Error {
  constructor(message: string, readonly pos: number) {
    super(message);
  }
}

const KEYWORDS = new Set([
  "and", "or", "unless", "atan2",
  "sum", "avg", "count", "min", "max", "group", "stddev", "stdvar", "topk", "bottomk",
  "count_values", "quantile", "limitk", "limit_ratio",
  "offset", "by", "without", "on", "ignoring", "group_left", "group_right", "bool",
  "start", "end",
]);

const isDigit = (c: string) => c >= "0" && c <= "9";
const isAlpha = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isAlphaNumeric = (c: string) => isAlpha(c) || isDigit(c);
const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";

export function lex(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let braceOpen = false;
  let bracketDepth = 0;
  const peek = (o = 0) => input[i + o] ?? "";
  const push = (type: TokenType, value: string, pos: number) => tokens.push({ type, value, text: input.slice(pos, i), pos });

  while (i < input.length) {
    const c = input[i]!;
    const start = i;
    if (isSpace(c)) { i++; continue; }
    if (c === "#") {
      while (i < input.length && input[i] !== "\n") i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const [text, end] = readString(input, i);
      push("string", text, start);
      i = end;
      continue;
    }
    if (braceOpen) {
      if (isAlpha(c)) {
        while (isAlphaNumeric(peek())) i++;
        push("identifier", input.slice(start, i), start);
        continue;
      }
      if (c === "=" && peek(1) === "~") { push("match", "=~", start); i += 2; continue; }
      if (c === "!" && peek(1) === "~") { push("match", "!~", start); i += 2; continue; }
      if (c === "!" && peek(1) === "=") { push("match", "!=", start); i += 2; continue; }
      if (c === "=") { push("match", "=", start); i++; continue; }
      if (c === ",") { push(",", ",", start); i++; continue; }
      if (c === "}") { push("}", "}", start); i++; braceOpen = false; continue; }
      throw new PromqlSyntaxError(`unexpected character inside braces: ${JSON.stringify(c)}`, start);
    }
    if (isDigit(c) || (c === "." && isDigit(peek(1)))) {
      i = readNumberOrDuration(input, i, push);
      continue;
    }
    if (isAlpha(c) || (c === ":" && bracketDepth === 0)) {
      while (isAlphaNumeric(peek()) || peek() === ":") i++;
      const word = input.slice(start, i);
      const lower = word.toLowerCase();
      if (lower === "inf" || lower === "nan") push("number", word, start);
      else if (KEYWORDS.has(lower)) tokens.push({ type: "keyword", value: lower, text: word, pos: start });
      else push(word.includes(":") ? "metric_identifier" : "identifier", word, start);
      continue;
    }
    switch (c) {
      case "(": case ")": case ",": case "@":
        push(c, c, start); i++; continue;
      case "{": push("{", "{", start); braceOpen = true; i++; continue;
      case "[": push("[", "[", start); bracketDepth++; i++; continue;
      case "]": push("]", "]", start); bracketDepth--; i++; continue;
      case ":": push(":", ":", start); i++; continue;
      case "+": case "-": case "*": case "/": case "%": case "^":
        push("op", c, start); i++; continue;
      case "=":
        if (peek(1) === "=") { push("op", "==", start); i += 2; continue; }
        if (peek(1) === "~") { push("match", "=~", start); i += 2; continue; }
        push("match", "=", start); i++; continue;
      case "!":
        if (peek(1) === "=") { push("op", "!=", start); i += 2; continue; }
        if (peek(1) === "~") { push("match", "!~", start); i += 2; continue; }
        break;
      case "<": case ">":
        if (peek(1) === "=") { push("op", `${c}=`, start); i += 2; continue; }
        push("op", c, start); i++; continue;
    }
    throw new PromqlSyntaxError(`unexpected character: ${JSON.stringify(c)}`, start);
  }
  if (braceOpen) throw new PromqlSyntaxError("unexpected end of input inside braces", input.length);
  push("eof", "", input.length);
  return tokens;
}

function readNumberOrDuration(input: string, start: number, push: (t: TokenType, v: string, p: number) => void): number {
  let i = start;
  const hex = input[i] === "0" && (input[i + 1] === "x" || input[i + 1] === "X");
  if (hex) {
    i += 2;
    if (input[i] === "_") i++;
    while (/[0-9a-fA-F_]/.test(input[i] ?? "")) i++;
  } else {
    while (/[0-9_.]/.test(input[i] ?? "")) i++;
    if ((input[i] === "e" || input[i] === "E") && /[0-9+-]/.test(input[i + 1] ?? "")) {
      i++;
      if (input[i] === "+" || input[i] === "-") i++;
      while (/[0-9_]/.test(input[i] ?? "")) i++;
    }
  }
  const after = input[i] ?? "";
  if (!isAlphaNumeric(after)) {
    const text = input.slice(start, i);
    if (Number.isNaN(parseNumberText(text))) throw new PromqlSyntaxError(`bad number syntax: ${JSON.stringify(text)}`, start);
    push("number", text, start);
    return i;
  }
  let j = start;
  while (/[0-9a-z]/.test(input[j] ?? "")) j++;
  const text = input.slice(start, j);
  if (parsePromDuration(text) === undefined || isAlphaNumeric(input[j] ?? "")) {
    throw new PromqlSyntaxError(`bad number or duration syntax: ${JSON.stringify(text)}`, start);
  }
  push("duration", text, start);
  return j;
}

/** Go's `strconv.ParseInt(s, 0, 64)` then `ParseFloat`, as Prometheus reads a number. */
export function parseNumberText(text: string): number {
  const lower = text.toLowerCase();
  if (lower === "inf" || lower === "+inf") return Infinity;
  if (lower === "-inf") return -Infinity;
  if (lower === "nan") return NaN;
  if (text.includes("_")) {
    if (/(^|[^0-9a-fA-F])_|_($|[^0-9a-fA-F])|__/.test(text.replace(/^0[xX]_/, "0x"))) return NaN;
  }
  const clean = text.replace(/_/g, "");
  if (/^0[xX][0-9a-fA-F]+$/.test(clean)) return Number.parseInt(clean.slice(2), 16);
  if (/^0[0-7]+$/.test(clean)) return Number.parseInt(clean.slice(1), 8);
  if (/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(clean)) {
    const value = Number(clean);
    return Number.isFinite(value) ? value : NaN;
  }
  return NaN;
}

function readString(input: string, start: number): [string, number] {
  const quote = input[start]!;
  let i = start + 1;
  if (quote === "`") {
    const end = input.indexOf("`", i);
    if (end < 0) throw new PromqlSyntaxError("unterminated raw string", start);
    return [input.slice(i, end), end + 1];
  }
  let out = "";
  while (i < input.length) {
    const c = input[i]!;
    if (c === quote) return [out, i + 1];
    if (c === "\n") throw new PromqlSyntaxError("unterminated quoted string", start);
    if (c !== "\\") {
      const cp = input.codePointAt(i)!;
      out += String.fromCodePoint(cp);
      i += cp > 0xffff ? 2 : 1;
      continue;
    }
    const e = input[i + 1] ?? "";
    i += 2;
    const simple: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\" };
    if (e in simple) { out += simple[e]; continue; }
    if (e === quote) { out += e; continue; }
    const hexLen = e === "x" ? 2 : e === "u" ? 4 : e === "U" ? 8 : 0;
    if (hexLen > 0) {
      const digits = input.slice(i, i + hexLen);
      if (!/^[0-9a-fA-F]+$/.test(digits) || digits.length !== hexLen) throw new PromqlSyntaxError("invalid escape sequence", i);
      const code = Number.parseInt(digits, 16);
      if (e !== "x" && (code > 0x10ffff || (code >= 0xd800 && code < 0xe000))) throw new PromqlSyntaxError("invalid Unicode code point in escape sequence", i);
      out += e === "x" ? String.fromCharCode(code) : String.fromCodePoint(code);
      i += hexLen;
      continue;
    }
    if (e >= "0" && e <= "7") {
      const digits = input.slice(i - 1, i + 2);
      if (!/^[0-7]{3}$/.test(digits) || Number.parseInt(digits, 8) > 255) throw new PromqlSyntaxError("invalid escape sequence", i);
      out += String.fromCharCode(Number.parseInt(digits, 8));
      i += 2;
      continue;
    }
    throw new PromqlSyntaxError(`unknown escape sequence: \\${e}`, i - 2);
  }
  throw new PromqlSyntaxError("unterminated quoted string", start);
}
