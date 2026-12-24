/**
 * Which fields of a schema declare a re-attempt, and the budget each holds.
 *
 * A field declares one when its schema was expanded from a shared retry
 * fragment — the shape its author pointed at, rather than a marker beside it.
 * Which fragment also says WHERE the budget is, so the two spellings a kind may
 * carry (a policy object, or the deprecated bare count) are told apart, and
 * {@link retryBudgetsInForce} says which one holds. Keyed on fragment name, the analyzer's own built-ins, so a kind
 * that adopts a shape is covered without being named here.
 *
 * Read by the live-value check over a call and by the repeat check over a
 * region. Browser-safe: no Node built-ins.
 */
import { isCompiledValue } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { manifestFragmentOf } from "./manifest-schemas.js";
import { siteRefEntry, type ReachSite } from "./reach-sites.js";
import { gatherPropertySchemas } from "./schema-walk.js";

/** A budget no manifest text states: an expression decides it at run time. */
export const COMPUTED_BUDGET = "computed" as const;

export type RetryBudget = number | typeof COMPUTED_BUDGET;

/** Where each fragment keeps its budget, beneath the field. */
const BUDGET_AT: Readonly<Record<string, readonly string[]>> = {
  RetryPolicy: ["attempts"],
  RetryAttempts: [],
};

/** A property whose shape came from a retry fragment. */
export interface RetryField {
  readonly name: string;
  /** Where its budget is, beneath the field. */
  readonly budgetAt: readonly string[];
}

/** Every property of `schema` declaring a re-attempt of the dispatch it is on. */
export function retryFieldsIn(schema: Record<string, any> | undefined): RetryField[] {
  if (!schema) return [];
  const out: RetryField[] = [];
  for (const [name, sub] of gatherPropertySchemas(schema)) {
    const budgetAt = BUDGET_AT[manifestFragmentOf(sub) ?? ""];
    if (budgetAt) out.push({ name, budgetAt });
  }
  return out;
}

/** The fields of a kind's `schema` declaring a re-attempt of its dispatch: what
 *  a call to an instance of it reads of the instance beside its contract. */
export function retryFieldsOf(schema: Record<string, any> | undefined): string[] {
  return retryFieldsIn(schema).map(({ name }) => name);
}

/** What is written at one retry field: its budget, or none for a policy that
 *  states only how it waits. */
export interface RetryStatement {
  readonly field: RetryField;
  readonly budget: RetryBudget | undefined;
}

/** What `value`, written at the field, states; undefined where nothing is
 *  written. A budget an expression decides is {@link COMPUTED_BUDGET}. */
export function retryStatementOf(field: RetryField, value: unknown): RetryStatement | undefined {
  if (value === undefined || value === null) return undefined;
  let at: unknown = value;
  for (const key of field.budgetAt) {
    if (isExpression(at)) break;
    at = at && typeof at === "object" ? (at as Record<string, unknown>)[key] : undefined;
  }
  if (isExpression(at)) return { field, budget: COMPUTED_BUDGET };
  return { field, budget: at === undefined || at === null ? undefined : typeof at === "number" ? at : 0 };
}

/**
 * The budgets in force among what one holder writes, in the one reading order a
 * kind carrying both spellings follows: each policy's own budget; else the
 * deprecated count, a `0` included; else no re-attempt for a policy stating
 * none. Empty where nothing is written, which leaves the budget to whatever the
 * holder sends through.
 */
export function retryBudgetsInForce(
  statements: readonly RetryStatement[],
): readonly { readonly field: RetryField; readonly budget: RetryBudget }[] {
  const stating = (policy: boolean) =>
    statements.flatMap(({ field, budget }) => (budget !== undefined && field.budgetAt.length > 0 === policy ? [{ field, budget }] : []));
  const policies = stating(true);
  if (policies.length > 0) return policies;
  const counts = stating(false);
  if (counts.length > 0) return counts;
  return statements.slice(0, 1).map(({ field }) => ({ field, budget: 0 }));
}

/** The reference sites of a holder naming what it only depends on — what a
 *  holder writing no retry field reads the same fields of. */
export function dependencySitesOf(sites: readonly ReachSite[]): ReachSite[] {
  return sites.filter((site) => {
    const uses = site.refs.length > 0 ? siteRefEntry(site).uses : [];
    return uses.length > 0 && uses.every((use) => use === "dependency");
  });
}

/** A declaration that may hold retry fields, with the schema of its kind. */
export interface RetryHolder {
  readonly value: Record<string, any> | undefined;
  readonly schema: Record<string, any> | undefined;
}

/** A budget in force of a call, and the slot naming the dependency holding it —
 *  none where the holder called writes it itself. */
export interface RetryInForce {
  readonly field: RetryField;
  readonly budget: RetryBudget;
  readonly slot?: string;
}

/**
 * The budgets in force of a call to `holder`: its own, a stated `0` included;
 * where it writes none, those of the same fields of each resource it depends on.
 */
export function retriesInForce(
  holder: RetryHolder,
  dependencies: () => Iterable<RetryHolder & { readonly slot: string }> = () => [],
): RetryInForce[] {
  const inForce = ({ value, schema }: RetryHolder, named?: ReadonlySet<string>) => {
    const fields = retryFieldsIn(schema).filter(({ name }) => named?.has(name) ?? true);
    return retryBudgetsInForce(fields.flatMap((field) => retryStatementOf(field, value?.[field.name]) ?? []));
  };
  const own = inForce(holder);
  const names = new Set(retryFieldsOf(holder.schema));
  if (own.length > 0 || names.size === 0) return [...own];
  return [...dependencies()].flatMap((each) => inForce(each, names).map((found) => ({ ...found, slot: each.slot })));
}

function isExpression(value: unknown): boolean {
  return isTaggedSentinel(value) || isCompiledValue(value);
}
