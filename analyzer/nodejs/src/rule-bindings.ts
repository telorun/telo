/**
 * The names a rule's `condition:`, `groupBy:` and `message:` read, as an editor lists them:
 * the ones each family binds (`resourceRuleBindings`, `referrerRuleBindings`),
 * each with what it holds.
 *
 * Browser-safe: no Node built-ins.
 */

import { referrerRuleBindings } from "./referrer-rule.js";
import { valueAtKeys } from "./region-part.js";
import { groupByBindings, resourceRuleBindings } from "./resource-rule.js";
import { parseKeys } from "./template-expansion.js";

/** One name in a rule's scope. */
export interface RuleBinding {
  readonly name: string;
  readonly description: string;
}

const DESCRIPTIONS: Readonly<Record<string, string>> = {
  self: "The resource the rule judges.",
  this: "What the rule judges: an element of the collection `in:` names, a declaration `reachable:` finds, else the resource.",
  key: "The element's key where the collection is a map, null where it is a list.",
  ancestors: "Every object around `this`, the resource first and the nearest last, lists left out.",
  group: "Every element sharing at least one `groupBy:` key with `this`, itself included, in written order.",
  walked: "Whether the `reachable:` walk enters `this`.",
  coReferrers: "The other resources naming the same target through the same slot.",
  coDeclared: "The other resources this rule judges that the module declares.",
  kinds: "The named lists of kinds the rule declares, for `satisfies(…)`.",
  referrer: "The resource referring to `self`.",
  inputs: "What the slot reaching `self` passes it.",
  peers: "The other entries of the referrer's collection.",
  entry: "The referrer's entry reaching `self`.",
};

const RULE_EXPRESSION_PATH = /x-telo-(resource|referrer)-rules\[\d+\]\.(condition|groupBy|message)$/;

/** Whether `path` of a kind document is a rule's `condition:`, `groupBy:` or `message:`. */
export const isRuleExpression = (path: string): boolean => RULE_EXPRESSION_PATH.test(path);

/** What the rule expression at `path` of a kind document reads. */
export function ruleBindingsAt(document: unknown, path: string): readonly RuleBinding[] {
  const [, family, field] = RULE_EXPRESSION_PATH.exec(path) ?? [];
  const rule = family && valueAtKeys(document, parseKeys(path).slice(0, -1));
  if (!rule || typeof rule !== "object") return [];
  const names = family === "resource" ? resourceRuleBindings(rule) : referrerRuleBindings(rule);
  return (field === "groupBy" ? groupByBindings(names) : names).map((name) => ({ name, description: DESCRIPTIONS[name]! }));
}
