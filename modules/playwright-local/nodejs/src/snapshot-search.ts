import { schemaPattern } from "@telorun/sdk";

/** Lines shown around a match. */
const CONTEXT_LINES = 3;

/** A text or a regular expression a line is searched for. */
export type LineMatcher = (line: string) => boolean;

/** Any line holding `text`, ignoring case. */
export function textMatcher(text: string): LineMatcher {
  const needle = text.toLowerCase();
  return (line) => line.toLowerCase().includes(needle);
}

/**
 * `pattern` or `/pattern/flags` as RE2, which reads a text in linear time: the pattern may
 * come from a remote caller and must not hold this process. Throws when RE2 refuses it.
 */
export function patternMatcher(source: string): LineMatcher {
  const literal = /^\/(.*)\/([a-z]*)$/s.exec(source);
  const flags = (literal?.[2] ?? "").replace(/[gu]/g, "");
  const pattern = literal ? literal[1]! : source;
  const compiled = schemaPattern(flags ? `(?${flags})${pattern}` : pattern);
  return (line) => compiled.test(line);
}

/**
 * The nodes of an accessibility snapshot that match, each under its ancestors and with
 * the lines around it; stretches left out are `...`.
 */
export function searchSnapshot(
  snapshot: string,
  matches: LineMatcher,
  maxResults = Number.POSITIVE_INFINITY,
): { total: number; excerpt: string } {
  const lines = snapshot === "" ? [] : snapshot.split("\n");
  const found = lines.flatMap((line, at) => (matches(line) ? [at] : []));
  const shown = new Set<number>();
  for (const at of found.slice(0, maxResults)) {
    for (let line = Math.max(0, at - CONTEXT_LINES); line <= Math.min(lines.length - 1, at + CONTEXT_LINES); line++) {
      shown.add(line);
      for (const ancestor of ancestorsOf(lines, line)) shown.add(ancestor);
    }
  }
  const excerpt: string[] = [];
  let previous = -1;
  for (const at of [...shown].sort((a, b) => a - b)) {
    if (at > previous + 1) excerpt.push(`${" ".repeat(indentOf(lines[at]!))}...`);
    excerpt.push(lines[at]!);
    previous = at;
  }
  if (previous !== -1 && previous < lines.length - 1) excerpt.push("...");
  return { total: found.length, excerpt: excerpt.join("\n") };
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function ancestorsOf(lines: readonly string[], at: number): number[] {
  const ancestors: number[] = [];
  let indent = indentOf(lines[at]!);
  for (let line = at - 1; line >= 0 && indent > 0; line--) {
    if (indentOf(lines[line]!) >= indent) continue;
    ancestors.push(line);
    indent = indentOf(lines[line]!);
  }
  return ancestors;
}
