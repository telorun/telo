import { parse, type Comment, type Token } from "acorn";

/** How a text is parsed: an ES module, or the body Node wraps in a CommonJS function. */
export type ShippedSourceType = "module" | "commonjs";

/** Something {@link shippedJavaScript} leaves in no text it can change. */
export interface ShippedJavaScriptFault {
  /** 1-based, as an editor counts them. */
  readonly line: number;
  readonly column: number;
  readonly fault: "comment" | "non-ascii";
}

/**
 * The text of a JavaScript file as Telo ships it: no comment, and ASCII alone.
 *
 * V8 keeps a source with one character beyond Latin-1 at two bytes per character,
 * so one `—` in a comment doubles what a loaded file costs. Every line keeps its
 * number, so a stack trace names the place it named before.
 *
 * - A comment is cut: its line ends stay, one within a line becomes a space. A
 *   `#!` line is no comment.
 * - A character beyond ASCII is escaped where it stands (string, template, regular
 *   expression, identifier).
 * - The text of a TAGGED template is left as written, since its tag reads the raw
 *   text an escape would change.
 *
 * Only two things a program can read of itself change: a function's own source text
 * and a regular expression's `source`. A text that does not parse throws acorn's
 * `SyntaxError`, naming the line.
 *
 * Erasable TypeScript, because the repository's build scripts import this file as it is.
 */
export function shippedJavaScript(text: string, sourceType: ShippedSourceType = "module"): string {
  const { tokens, comments, taggedTexts } = read(text, sourceType);
  let out = "";
  let at = 0;
  let comment = 0;
  const gap = (end: number): void => {
    const cut: Comment[] = [];
    while (comment < comments.length && comments[comment]!.start < end) cut.push(comments[comment++]!);
    out += shippedGap(text, at, end, cut);
  };
  if (text.startsWith("#!")) {
    at = lineEnd(text);
    out = text.slice(0, at);
  }
  for (const token of tokens) {
    gap(token.start);
    const written = text.slice(token.start, token.end);
    out += isAscii(written) || taggedTexts.has(token.start) ? written : escaped(written, token);
    at = token.end;
  }
  gap(text.length);
  return out;
}

/** The license notices `text` holds: what esbuild calls legal comments, as written. */
export function legalCommentsOf(text: string, sourceType: ShippedSourceType = "module"): string[] {
  const { comments } = read(text, sourceType);
  return comments
    .filter(({ value }) => value.startsWith("!") || /@(license|preserve)\b/.test(value))
    .map(({ start, end }) => text.slice(start, end));
}

/** What `text` holds that a shipped file may not, in reading order. */
export function shippedJavaScriptFaults(
  text: string,
  sourceType: ShippedSourceType = "module",
): ShippedJavaScriptFault[] {
  const { comments } = read(text, sourceType);
  const found: { at: number; fault: ShippedJavaScriptFault["fault"] }[] = [
    ...comments.map(({ start }) => ({ at: start, fault: "comment" as const })),
    ...[...text.matchAll(/[^\0-\x7f]+/g)].map(({ index }) => ({ at: index, fault: "non-ascii" as const })),
  ].sort((a, b) => a.at - b.at);
  const faults: ShippedJavaScriptFault[] = [];
  let line = 1;
  let lineStart = 0;
  for (const { at, fault } of found) {
    for (let next = text.indexOf("\n", lineStart); next !== -1 && next < at; next = text.indexOf("\n", lineStart)) {
      line++;
      lineStart = next + 1;
    }
    faults.push({ line, column: at - lineStart + 1, fault });
  }
  return faults;
}

interface ReadJavaScript {
  readonly tokens: Token[];
  /** Without the `#!` line, which the parser reports as one. */
  readonly comments: Comment[];
  /** Where the text of each tagged template's parts starts. */
  readonly taggedTexts: ReadonlySet<number>;
}

function read(text: string, sourceType: ShippedSourceType): ReadJavaScript {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  const program = parse(text, { ecmaVersion: "latest", sourceType, onToken: tokens, onComment: comments });
  return {
    tokens,
    comments: comments.filter(({ start }) => start > 0 || !text.startsWith("#!")),
    taggedTexts: text.includes("`") && !isAscii(text) ? taggedTexts(program) : new Set(),
  };
}

const isAscii = (text: string): boolean => !/[^\0-\x7f]/.test(text);

function lineEnd(text: string): number {
  const end = text.search(/[\n\r\u2028\u2029]/);
  return end === -1 ? text.length : end;
}

/** What stands between two tokens, which is whitespace and the comments `cut`. */
function shippedGap(text: string, start: number, end: number, cut: readonly Comment[]): string {
  let out = "";
  let at = start;
  for (const comment of cut) {
    out += text.slice(at, comment.start);
    out += text.slice(comment.start, comment.end).match(/\r\n|[\n\r\u2028\u2029]/g)?.join("") ?? " ";
    at = comment.end;
  }
  out += text.slice(at, end);
  if (!isAscii(out)) out = out.replace(/[\u2028\u2029]/g, "\n").replace(/[^\0-\x7f]/g, " ");
  // What stood before a cut comment on its line would only trail.
  if (cut.length > 0) out = end === text.length ? out.replace(/[ \t]+(?=[\r\n]|$)/g, "") : out.replace(/[ \t]+(?=[\r\n])/g, "");
  return out;
}

type AnyNode = { type: string; start: number } & Record<string, unknown>;

function taggedTexts(program: unknown): Set<number> {
  const starts = new Set<number>();
  // A stack, since a long `a + b + …` nests deeper than calls may.
  const left: unknown[] = [program];
  while (left.length > 0) {
    const node = left.pop();
    if (typeof node !== "object" || node === null) continue;
    if (Array.isArray(node)) {
      for (const item of node) left.push(item);
      continue;
    }
    const { type, quasi } = node as AnyNode;
    if (type === "TaggedTemplateExpression") {
      for (const part of (quasi as { quasis: AnyNode[] }).quasis) starts.add(part.start);
    }
    for (const value of Object.values(node)) if (typeof value === "object") left.push(value);
  }
  return starts;
}

function escaped(written: string, token: Token): string {
  switch (token.type.label) {
    case "string":
    case "template":
      return written.replace(/(\\*)([^\0-\x7f])/g, (_, slashes: string, character: string) => {
        const slashed = slashes.length % 2 === 1;
        if (character !== "\u2028" && character !== "\u2029") {
          return (slashed ? slashes.slice(1) : slashes) + unit(character);
        }
        // A line end to whoever counts lines: `\` before one joins two lines in the
        // value, so the count is kept by joining at a line feed.
        return slashed ? `${slashes}\n` : `${slashes}${unit(character)}\\\n`;
      });
    case "regexp": {
      const unicode = /[uv]/.test(written.slice(written.lastIndexOf("/") + 1));
      return written.replace(unicode ? /(\\*)([^\0-\x7f])/gu : /(\\*)([^\0-\x7f])/g, (_, slashes: string, character: string) => {
        // A backslash before the character is a needless one the escape would join.
        const kept = slashes.length % 2 === 1 ? slashes.slice(1) : slashes;
        return kept + (character.length > 1 ? point(character) : unit(character));
      });
    }
    default:
      return written.replace(/[^\0-\x7f]/gu, (character) => (character.length > 1 ? point(character) : unit(character)));
  }
}

const unit = (character: string): string => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;

const point = (character: string): string => `\\u{${character.codePointAt(0)!.toString(16)}}`;
