/**
 * The dotted chain the cursor is in the middle of typing.
 *
 * Deliberately TEXTUAL, and only for completion. `chainAt` (over the parsed
 * CEL AST) is what hover and go-to-declaration use, because there the
 * expression is complete and the cursor sits on a specific identifier whose
 * span matters. Completion fires on text that frequently does not parse —
 * `req.` is not an expression — so a parse-first approach would go silent
 * exactly while the user is asking for help. An open segment recovers to its
 * longest parseable PREFIX, which by definition drops the token being typed.
 */
import type { CelSegment } from "@telorun/analyzer";

export interface CelCursorChain {
  /** Identifiers resolved before the token under the cursor (`req.query.` → `["req","query"]`). */
  prefix: string[];
  /** The partial identifier being typed, possibly empty. */
  token: string;
  /** True when the cursor follows a `.` — a member position, where only the
   *  prefix's members are offered and functions are not. */
  member: boolean;
}

/** Where `segment.source` starts in document offsets. The segment range spans
 *  the delimiters (`${{ … }}`) and any trimmed whitespace, so the body has to be
 *  located inside it rather than assumed to start at `range[0]`. */
export function bodyStart(text: string, segment: CelSegment): number {
  const span = text.slice(segment.range[0], segment.range[1]);
  const at = span.indexOf(segment.source);
  return at < 0 ? segment.range[0] : segment.range[0] + at;
}

const TRAILING_CHAIN = /[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\.?$/;

/**
 * Split the text before the cursor into a resolved prefix and a partial token.
 *
 * Returns undefined when the cursor does not follow an identifier-shaped run —
 * after an operator, inside a string literal's content, at the start of an
 * empty body — where the caller offers the root scope instead of a member list.
 */
export function celCursorChain(
  text: string,
  segment: CelSegment,
  offset: number,
): CelCursorChain | undefined {
  const start = bodyStart(text, segment);
  const index = Math.max(0, Math.min(offset - start, segment.source.length));
  const before = segment.source.slice(0, index);
  const match = TRAILING_CHAIN.exec(before);
  if (!match) return undefined;
  const run = match[0];
  if (run.endsWith(".")) {
    return { prefix: run.slice(0, -1).split("."), token: "", member: true };
  }
  const parts = run.split(".");
  return { prefix: parts.slice(0, -1), token: parts[parts.length - 1], member: parts.length > 1 };
}

/**
 * The postfix expression `source` ends with — a name, a literal or a bracketed
 * group, with the member reads, calls and indexes after it. Undefined where it
 * ends in an operator or inside a string literal. Textual for the same reason as
 * the chain: the expression around it is unfinished.
 */
export function celTrailingOperand(source: string): string | undefined {
  type Frame = { start?: number };
  const outer: Frame[] = [];
  let start: number | undefined;
  let last: "operand" | "access" | "other" = "other";
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (/\s/.test(c)) continue;
    if (/[A-Za-z0-9_"']/.test(c)) {
      // A new operand, unless it names a member of the one before it.
      if (last !== "access") start = i;
      if (c === '"' || c === "'") {
        for (i++; i < source.length && source[i] !== c; i++) {
          if (source[i] === "\\") i++;
        }
        if (i >= source.length) return undefined;
      } else {
        while (i + 1 < source.length && /[A-Za-z0-9_]/.test(source[i + 1]!)) i++;
      }
      last = "operand";
    } else if (c === "." && last === "operand") {
      last = "access";
    } else if (c === "?" && last === "access") {
      continue;
    } else if (c === "(" || c === "[" || c === "{") {
      // After an operand this is its call or index; otherwise it opens one.
      outer.push({ start: last === "operand" ? start : i });
      start = undefined;
      last = "other";
    } else if (c === ")" || c === "]" || c === "}") {
      start = outer.pop()?.start;
      last = start === undefined ? "other" : "operand";
    } else {
      start = undefined;
      last = "other";
    }
  }
  return last === "operand" && start !== undefined ? source.slice(start).trim() : undefined;
}

/** The expression whose member is being typed at the end of `before`: what
 *  stands before the last `.`, ahead of the partial name. */
export function celMemberReceiver(before: string): string | undefined {
  const head = before.replace(/[A-Za-z_][A-Za-z0-9_]*$/, "").trimEnd();
  return head.endsWith(".") ? celTrailingOperand(head.slice(0, -1)) : undefined;
}
