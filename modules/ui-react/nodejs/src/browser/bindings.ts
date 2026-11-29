import { evaluate, type Binding } from "./delegated.js";
import type { Say } from "./texts.js";
import type { Roots } from "./scope.js";

export type { Binding, PathBinding } from "./delegated.js";
export type Style = string | string[];

export interface StyleRule {
  by: Binding;
  cases: Record<string, Style>;
  default?: Style;
}

/** The style a rule gives a row: the case keyed by the value's plain text,
 *  else the default. Nothing and a failure have no text, so they take the default. */
export function ruleStyle(rule: StyleRule | undefined, roots: Roots): Style | undefined {
  if (!rule) return undefined;
  const outcome = evaluate(rule.by, roots);
  if (outcome.kind !== "value") return rule.default;
  return rule.cases[String(outcome.value)] ?? rule.default;
}

/** `data-fill`: `true` on a node that fills the room it is in; absent otherwise. */
export const fillAttribute = (node: { fill?: unknown }): "true" | undefined => (node.fill === true ? "true" : undefined);

/** `data-style`: the names, space-separated; absent when there are none. */
export function styleAttribute(...styles: (Style | undefined)[]): string | undefined {
  const names = [...new Set(styles.flat().filter((name): name is string => typeof name === "string"))];
  return names.length > 0 ? names.join(" ") : undefined;
}

const DATE = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const DATE_TIME = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

/** How a cell shows a value, from what the model says the value is. */
export function presentValue(value: unknown, present: { type?: unknown; format?: unknown } | undefined, say: Say): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return say(value ? "yes" : "no");
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "string" && (present?.format === "date" || present?.format === "date-time")) {
    const date = new Date(present.format === "date" ? `${value}T00:00:00Z` : value);
    if (!Number.isNaN(date.getTime())) return (present.format === "date" ? DATE : DATE_TIME).format(date);
  }
  return String(value);
}
