/**
 * A violated rule's `message`, as both rule families report it: plain text as
 * written, or an `!interpolate` message with its holes evaluated over the
 * bindings the condition was evaluated with, on the condition's cost meter.
 *
 * A hole never costs the violation: one whose value is not known until the
 * resource is created, or that fails, is shown as written. A failure is a
 * defect in the rule and comes back beside the text, for the family to report
 * once through the rule-failure ledger.
 *
 * Browser-safe: no Node built-ins.
 */
import type { CelCostBudget } from "@telorun/cel";
import { literalFragments, readInterpolationHoles } from "@telorun/templating";
import { findDynamicRead } from "./resource-rule.js";
import {
  compileRuleCondition,
  exhaustedRuleBudget,
  messageRefused,
  ruleEnv,
  RULE_COST_BUDGET,
  type RuleMessage,
} from "./rule-condition.js";
import { isUnanswered } from "./schema-comparison.js";

/** A hole that failed: its text as written, and why. */
export interface RuleMessageFailure {
  readonly hole: string;
  readonly reason: string;
}

export interface RenderedRuleMessage {
  readonly text: string;
  /** The first hole that failed, where one did. */
  readonly failure?: RuleMessageFailure;
}

let conversion: ReturnType<ReturnType<typeof ruleEnv>["compile"]> | undefined;

/** CEL's `string()` — the conversion `!interpolate` renders every hole through. */
function asText(value: unknown): string {
  if (typeof value === "string") return value;
  conversion ??= ruleEnv().compile("string(value)");
  return conversion.evaluate({ value } as never) as string;
}

/**
 * The text of a violated rule's `message`. `scope` is the condition's own
 * activation, the module-call table included; a message the kind's own check
 * refuses is shown as written and never evaluated.
 */
export function renderRuleMessage(
  message: RuleMessage,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  scope: Record<string, unknown>,
  costBudget: CelCostBudget | undefined,
  typed?: Readonly<Record<string, Record<string, any>>>,
): RenderedRuleMessage {
  if (!message.interpolated) return { text: message.source };
  const reading = readInterpolationHoles(message.source);
  if (!reading.ok || messageRefused(message.source, moduleNames, bindings, typed)) return { text: message.source };
  const fragments = literalFragments(message.source, reading.holes);
  let failure: RuleMessageFailure | undefined;
  const holeText = (expr: string, written: string): string => {
    const compiled = compileRuleCondition(expr, moduleNames);
    if ("reason" in compiled) {
      failure ??= { hole: written, reason: compiled.reason };
      return written;
    }
    // A value known only once the resource is created has no text here.
    if (findDynamicRead(compiled.reads, scope, compiled.identityReads, compiled.typeReads) !== undefined) return written;
    try {
      return asText(compiled.parsed(scope, costBudget));
    } catch (err) {
      if (isUnanswered(err)) throw err;
      const reason = exhaustedRuleBudget(err)
        ? `the rule's evaluation cost budget of ${RULE_COST_BUDGET} units ran out`
        : err instanceof Error
          ? err.message
          : String(err);
      failure ??= { hole: written, reason };
      return written;
    }
  };
  let text = fragments[0]!;
  reading.holes.forEach((hole, i) => {
    text += holeText(hole.expr, message.source.slice(hole.start, hole.end)) + fragments[i + 1]!;
  });
  return failure ? { text, failure } : { text };
}

/** The report of a hole that failed, after the rule's name and kind. */
export function messageFailureText(failure: RuleMessageFailure): string {
  return (
    `could not evaluate its message's hole '${failure.hole}': ${failure.reason}. The violation is ` +
    "reported with the hole as written."
  );
}
