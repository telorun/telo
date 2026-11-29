import { holds } from "./delegated.js";
import type { EnablementRule } from "./mutation-call.js";
import type { Roots } from "./scope.js";

/**
 * The first rule of an enablement whose condition does not hold over the roots
 * in scope: a rule holds only when its expression evaluates to `true`, so a
 * condition that holds nothing or fails counts as not holding. Nothing when
 * every rule holds, or none is written.
 */
export function failingRule(rules: readonly EnablementRule[] | undefined, roots: Roots): EnablementRule | undefined {
  return rules?.find((rule) => !holds(rule.condition, roots));
}
