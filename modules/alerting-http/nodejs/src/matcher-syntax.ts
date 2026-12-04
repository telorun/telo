import type { Matcher } from "@telorun/alerting";

/** Alertmanager's matcher as its API writes it. */
export interface WireMatcher {
  name: string;
  value: string;
  isRegex: boolean;
  isEqual?: boolean;
}

export class MatcherSyntaxError extends Error {}

const OPERATOR = /^("(?:[^"\\]|\\.)*"|[^\s=!~",{}]+)\s*(=~|!~|!=|=)\s*([\s\S]*)$/;

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

function unquote(text: string): string {
  return text.slice(1, -1).replace(/\\(.)/gs, (_, char: string) => ESCAPES[char] ?? char);
}

/** Splits at commas outside quotes. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted && char === "\\") {
      current += char + (text[++i] ?? "");
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (char === "," && !quoted) {
      out.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (quoted) throw new MatcherSyntaxError(`unterminated quote in matcher "${text}"`);
  out.push(current);
  return out;
}

/**
 * Parses Alertmanager's matcher text — `name="value"`, `name=~value`, or several
 * in braces, `{a="b", c!="d"}` — as `amtool` and Grafana write a `filter`.
 */
export function parseMatchers(text: string): Matcher[] {
  let body = text.trim();
  if (body.startsWith("{") && body.endsWith("}")) body = body.slice(1, -1);
  if (body.trim() === "") return [];
  return pieces(body)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== "")
    .map((piece) => {
      const parsed = OPERATOR.exec(piece);
      if (!parsed) throw new MatcherSyntaxError(`bad matcher "${piece}": expected name, an operator (=, !=, =~, !~) and a value`);
      const [, rawName, op, rawValue] = parsed as unknown as [string, string, Matcher["op"], string];
      const value = rawValue.trim();
      if (value.startsWith('"')) {
        if (value.length < 2 || !value.endsWith('"') || /(?<!\\)(?:\\\\)*\\"$/.test(value)) {
          throw new MatcherSyntaxError(`bad matcher "${piece}": unterminated quote in the value`);
        }
      }
      return { label: rawName.startsWith('"') ? unquote(rawName) : rawName, op, value: value.startsWith('"') ? unquote(value) : value };
    });
}

/** A matcher as `filter` carries it. */
export function formatMatcher(matcher: Matcher): string {
  return `${matcher.label}${matcher.op}${JSON.stringify(matcher.value)}`;
}

export function toWireMatcher(matcher: Matcher): WireMatcher {
  return {
    name: matcher.label,
    value: matcher.value,
    isRegex: matcher.op === "=~" || matcher.op === "!~",
    isEqual: matcher.op === "=" || matcher.op === "=~",
  };
}

/** A wire matcher as a matcher; `isEqual` absent is true, as in Alertmanager. */
export function fromWireMatcher(wire: unknown): Matcher {
  if (wire === null || typeof wire !== "object") throw new MatcherSyntaxError("a matcher is not an object");
  const { name, value, isRegex, isEqual } = wire as Record<string, unknown>;
  if (typeof name !== "string" || name === "") throw new MatcherSyntaxError("a matcher has no name");
  if (typeof value !== "string") throw new MatcherSyntaxError(`the matcher on '${name}' has no value`);
  if (typeof isRegex !== "boolean") throw new MatcherSyntaxError(`the matcher on '${name}' does not say whether it is a regex`);
  if (isEqual !== undefined && typeof isEqual !== "boolean") throw new MatcherSyntaxError(`the matcher on '${name}' has an isEqual that is not a boolean`);
  const equal = isEqual ?? true;
  return { label: name, op: isRegex ? (equal ? "=~" : "!~") : equal ? "=" : "!=", value };
}
