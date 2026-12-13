/**
 * The reads of `steps.<name>` at a CEL site that no run can satisfy: every step
 * of that name runs after the site, is the reading step itself, or sits in a
 * branch the site's run does not take. A step that only may have been skipped
 * (an earlier `if`, a `when:`, a `try` read from `catch:`) is not reported.
 *
 * Read off the shared step grammar's field names, as `step-guards.ts` is: a
 * kind spelling its own step shape states no execution order.
 *
 * Browser-safe: no Node built-ins.
 */

import { rootMemberReads, type CelNode } from "@telorun/cel";
import { parseConcretePath } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { parseCelSource } from "./cel-environment.js";
import { stepRecordBodies, type StepRecordEntry } from "./cel-scope.js";
import { isSharedStepBody } from "./step-slot.js";

/** Why no run holds the step's result at the site. */
export type UnrunStepReason = "later" | "self" | "loop-condition" | "excluded-branch";

export interface UnrunStepRead {
  readonly name: string;
  readonly reason: UnrunStepReason;
}

type Keys = readonly (string | number)[];

/** The fields of a step holding further steps. */
const BRANCH_FIELDS: ReadonlySet<string | number> = new Set([
  "then", "else", "elseif", "do", "cases", "default", "try", "catch", "finally",
]);
/** A `try` step's lists, in the order they run. */
const TRY_ORDER: readonly (string | number)[] = ["try", "catch", "finally"];
/** The conditions of a step, or of an `elseif:` entry. */
const CONDITION_FIELDS: readonly string[] = ["if", "while", "when"];

/** The reads of `steps` in `expressions`, written at `path` of `manifest`, that
 *  no execution order satisfies. A read under a presence test (`has(steps.x)`,
 *  in the expression or an enclosing condition) or through `?.` is none. */
export function unrunStepReads(
  manifest: Record<string, any>,
  schema: Record<string, any> | undefined,
  path: string,
  expressions: readonly CelNode[],
): UnrunStepRead[] {
  const site = parseConcretePath(path);
  const field = site?.[0];
  if (!site || typeof field !== "string" || !schema || !isSharedStepBody(schema.properties?.[field])) return [];

  const read = new Set<string>();
  const tested = testedByConditions(manifest, site);
  for (const expression of expressions) {
    for (const each of rootMemberReads(expression, "steps")) {
      const [first] = each.steps;
      if (!first || typeof first.key !== "string") continue;
      if (each.presence || first.optional) tested.add(first.key);
      else read.add(first.key);
    }
  }
  if (read.size === 0) return [];

  const body = stepRecordBodies(manifest, schema).find((each) => each.field === field);
  const producers = new Map<string, StepRecordEntry[]>();
  for (const entry of body?.entries ?? []) {
    if (entry.form === "none") continue;
    const named = producers.get(entry.name);
    if (named) named.push(entry);
    else producers.set(entry.name, [entry]);
  }

  const out: UnrunStepRead[] = [];
  for (const name of read) {
    const named = producers.get(name);
    if (!named || tested.has(name)) continue;
    const reasons: UnrunStepReason[] = [];
    for (const producer of named) {
      const reason = unrunReason(parseConcretePath(producer.stepPath)!, site);
      // A named repeat's steps read one another through the repeat's own name.
      if (reason === undefined || (reason === "self" && producer.repeatKey !== undefined)) break;
      reasons.push(reason);
    }
    if (reasons.length < named.length) continue;
    const reason = (["self", "loop-condition", "later"] as const).find((each) => reasons.includes(each));
    out.push({ name, reason: reason ?? "excluded-branch" });
  }
  return out;
}

/** Why the step at `step` has not run when `site` is evaluated, or undefined
 *  where some run has run it. */
function unrunReason(step: Keys, site: Keys): UnrunStepReason | undefined {
  let at = 0;
  while (at < step.length && step[at] === site[at]) at++;
  if (at === step.length) return "self";
  // Inside one loop body an earlier turn may have run any step of it.
  for (let i = 1; i < at; i++) if (step[i] === "do" && typeof step[i - 1] === "number") return undefined;

  const ran = step[at]!;
  const reading = site[at]!;
  const before = site[at - 1];
  if (typeof ran === "number" && typeof reading === "number") {
    if (before === "elseif") return "excluded-branch";
    return ran < reading ? undefined : "later";
  }
  const tryRan = TRY_ORDER.indexOf(ran);
  const tryReading = TRY_ORDER.indexOf(reading);
  if (tryRan >= 0 && tryReading >= 0) return tryRan < tryReading ? undefined : "later";
  // A step's own field is evaluated before the steps it holds.
  if (typeof before === "number" && !BRANCH_FIELDS.has(reading)) {
    return reading === "while" && ran === "do" ? "loop-condition" : "later";
  }
  return "excluded-branch";
}

/** The step names a condition enclosing `site` tests the presence of. */
function testedByConditions(manifest: Record<string, any>, site: Keys): Set<string> {
  const tested = new Set<string>();
  let node: any = manifest;
  for (const key of site) {
    node = node?.[key];
    if (!node || typeof node !== "object") break;
    if (typeof key !== "number") continue;
    for (const field of CONDITION_FIELDS) {
      const condition = node[field];
      if (!isTaggedSentinel(condition) || condition.engine !== "cel") continue;
      const tree = parseCelSource(condition.source)?.root;
      if (!tree) continue;
      for (const each of rootMemberReads(tree, "steps")) {
        const key = each.steps[0]?.key;
        if (each.presence && typeof key === "string") tested.add(key);
      }
    }
  }
  return tested;
}

/** The sentence a diagnostic says of `read`. */
export function unrunStepReadMessage({ name, reason }: UnrunStepRead): string {
  const guard = `guard the read with has(steps.${name})`;
  switch (reason) {
    case "later":
      return `'steps.${name}' has no value here: step '${name}' runs after this point. Move '${name}' above the step that reads it.`;
    case "self":
      return `'steps.${name}' has no value here: step '${name}' has not run while its own fields are evaluated. Add an earlier step named '${name}', or ${guard}.`;
    case "loop-condition":
      return `'steps.${name}' has no value here: the while: condition is tested before the first turn, when step '${name}' has not run. Add an earlier step named '${name}', or ${guard}.`;
    case "excluded-branch":
      return `'steps.${name}' has no value here: step '${name}' is in a branch that never runs before this point.`;
  }
}
