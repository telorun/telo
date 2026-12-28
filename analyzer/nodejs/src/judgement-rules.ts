/**
 * How a declaration judgement holds a stored document to the rules of its kind:
 * a rule that could not be checked to its end is an error at the document,
 * where a file's is a defect of the rule — a stored document meets no
 * controller of its own, so the judgement is its only guard.
 *
 * Browser-safe: no Node built-ins.
 */
import { CelCostBudget } from "@telorun/cel";
import { concretePathOf } from "@telorun/sdk";
import { parseRulePointer } from "./resource-rule.js";
import { RULE_COST_BUDGET } from "./rule-condition.js";

/** What every rule of one judged declaration, and of what it declares inline,
 *  may spend together. */
export const JUDGEMENT_RULE_COST_BUDGET = 10_000_000;

/**
 * What the rules of one judged document spend: each rule its own budget, all of
 * them {@link JUDGEMENT_RULE_COST_BUDGET} together, past which no further rule
 * runs. One serves the judgement of the document and the one of its evaluated
 * values.
 */
export class JudgementRuleCost {
  private left = JUDGEMENT_RULE_COST_BUDGET;
  private stopped = false;

  /** The meter of one more rule, or undefined once all were spent. */
  meter(): CelCostBudget | undefined {
    return this.stopped ? undefined : new CelCostBudget(Math.min(RULE_COST_BUDGET, this.left));
  }

  /** Takes what a rule spent; answers the budget it ran out of, where it did. */
  charge(meter: CelCostBudget, ranOut: boolean): number | undefined {
    this.left -= meter.spent;
    if (!ranOut) return undefined;
    if (meter.limit === RULE_COST_BUDGET) return RULE_COST_BUDGET;
    this.stopped = true;
    return JUDGEMENT_RULE_COST_BUDGET;
  }
}

/** The path of the list a rule's `in:` goes through, up to its first `*` or
 *  repeated group; `""`, the declaration, for a rule with no `in:`. */
export function ruleListPath(rule: { readonly in?: string }): string {
  const keys: (string | number)[] = [];
  for (const step of (rule.in === undefined ? undefined : parseRulePointer(rule.in)) ?? []) {
    if (step.kind !== "key") break;
    keys.push(/^\d+$/.test(step.key) ? Number(step.key) : step.key);
  }
  return concretePathOf(keys);
}

/** What a judged document is told of a rule that spent its budget. */
export const unfinishedRuleText = (rule: string): string =>
  `The rule '${rule}' was not checked to its end, because this holds too much for it. Shorten the list, or split the document.`;

/** What a judged document is told of a rule that failed. */
export const uncheckedRuleText = (rule: string, reason: string): string =>
  `The rule '${rule}' could not be checked here: ${withoutFinalStop(reason)}. The mistake is in the rule, not in the document.`;

function withoutFinalStop(text: string): string {
  let kept = text.trimEnd();
  while (kept.endsWith(".")) kept = kept.slice(0, -1).trimEnd();
  return kept;
}
