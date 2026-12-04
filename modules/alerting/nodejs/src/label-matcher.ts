import { RE2JS } from "re2js";
import type { Matcher } from "./store-contract.js";

const compiled = new Map<string, RE2JS>();

/** A matcher's pattern, anchored at both ends as alert managers anchor it. Throws on an invalid RE2 pattern. */
export function matcherPattern(source: string): RE2JS {
  let regex = compiled.get(source);
  if (!regex) {
    regex = RE2JS.compile(`^(?s:${source})$`);
    if (compiled.size > 1000) compiled.clear();
    compiled.set(source, regex);
  }
  return regex;
}

/** Whether `value` (an absent label is the empty string) satisfies the matcher. */
export function matcherMatches(matcher: Matcher, value: string): boolean {
  switch (matcher.op) {
    case "=": return value === matcher.value;
    case "!=": return value !== matcher.value;
    case "=~": return matcherPattern(matcher.value).matches(value);
    case "!~": return !matcherPattern(matcher.value).matches(value);
  }
}

/** Whether every matcher holds for the label set. */
export function labelsMatch(matchers: readonly Matcher[], labels: Record<string, string>): boolean {
  return matchers.every((m) => matcherMatches(m, labels[m.label] ?? ""));
}

/** Why a matcher list cannot be a silence's, or undefined when it can. */
export function silenceMatchersProblem(matchers: readonly Matcher[]): string | undefined {
  if (matchers.length === 0) return "a silence needs at least one matcher";
  for (const m of matchers) {
    if (m.label === "") return "a matcher names no label";
    if (m.op === "=~" || m.op === "!~") {
      try {
        matcherPattern(m.value);
      } catch (error) {
        return `the pattern of the matcher on '${m.label}' is not valid RE2: ${(error as Error).message}`;
      }
    }
  }
  if (matchers.every((m) => matcherMatches(m, ""))) return "every matcher matches an absent label, so the silence would mute every alert";
  return undefined;
}
