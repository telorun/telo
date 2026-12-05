/**
 * The cost of an evaluation, metered in abstract units — cel-go's `CostLimit`.
 *
 * One unit per charged operation: a name read from the activation, a member read, a call
 * dispatched (a namespaced one included), an element entering a comprehension body. A function
 * whose work grows with its arguments declares so as DATA (`FunctionCost`, on its signature) and
 * is charged their size beside its unit. Literals, aggregates and the operators that only route
 * control (`&&`, `||`, `?:`) are free. Every charge is made in the runtime both backends call, so
 * the two spend identically by construction; with no budget a charge is one absent-check.
 *
 * The charge is made BEFORE the work, so an expression whose values grow (`xs + xs`, repeated)
 * is stopped before it builds what it could not afford.
 */

import type { CelValue } from "./cel-value.js";
import { isCelBytes, isCelMap, isCelRecord } from "./cel-value.js";
import { CelEvaluationError } from "./evaluation-error.js";

/**
 * A mutable meter: the units an evaluation may still spend. One meter may serve several
 * evaluations, which then share its limit.
 */
export class CelCostBudget {
  private left: number;

  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError(`a cost budget is a whole number of units, at least 0; it was given ${limit}`);
    }
    this.left = limit;
  }

  /** The units not yet spent. */
  get remaining(): number {
    return this.left;
  }

  /** The units spent so far; the limit itself once the budget is exhausted. */
  get spent(): number {
    return this.limit - this.left;
  }

  /** Spends `units`, or throws `cost_budget_exhausted` and spends everything that was left. */
  charge(units: number): void {
    if (units > this.left) {
      this.left = 0;
      throw new CelEvaluationError(
        "cost_budget_exhausted",
        `the evaluation cost more than its budget of ${this.limit} units and was stopped`,
      );
    }
    this.left -= units;
  }
}

/** One unit, where the evaluation carries a budget. */
export function chargeOne(budget: CelCostBudget | undefined): void {
  if (budget !== undefined) budget.charge(1);
}

/**
 * What a function's work grows with, as its signature declares it. Positions are the values
 * the implementation is handed, a receiver first.
 */
export interface FunctionCost {
  /** The argument whose size is charged beside the call's unit, or `"all"` for every argument. */
  readonly size?: number | "all";
  /** The argument whose integer value is charged: the count of elements the call builds. */
  readonly count?: number;
}

/**
 * The size an argument is charged by: a string's length in UTF-16 code units, a bytes value's
 * length, a list's or a map's element count; nothing for any other value.
 */
export function valueCostSize(value: CelValue | undefined): number {
  if (typeof value === "string") return value.length;
  if (typeof value !== "object" || value === null) return 0;
  if (Array.isArray(value)) return value.length;
  if (isCelBytes(value)) return value.length;
  if (isCelMap(value)) return value.entries.size;
  if (isCelRecord(value)) return Object.keys(value).length;
  return 0;
}

/** What one call costs: its unit, and what its declared cost reads of its arguments. */
export function callCost(
  cost: FunctionCost | undefined,
  a?: CelValue,
  b?: CelValue,
  c?: CelValue,
  d?: CelValue,
): number {
  if (cost === undefined) return 1;
  let units = 1;
  const at = (position: number): CelValue | undefined =>
    position === 0 ? a : position === 1 ? b : position === 2 ? c : position === 3 ? d : undefined;
  if (cost.size === "all") units += valueCostSize(a) + valueCostSize(b) + valueCostSize(c) + valueCostSize(d);
  else if (cost.size !== undefined) units += valueCostSize(at(cost.size));
  if (cost.count !== undefined) {
    const held = at(cost.count);
    if (typeof held === "bigint" && held > 0n) {
      units += held > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(held);
    }
  }
  return units;
}

/** Why a declared cost cannot be read for a call of `arity` values, or nothing. */
export function functionCostProblem(cost: unknown, arity: number): string | undefined {
  if (cost === null || typeof cost !== "object" || Array.isArray(cost)) return "a cost is an object";
  const { size, count, ...rest } = cost as Record<string, unknown>;
  const extra = Object.keys(rest);
  if (extra.length > 0) return `a cost holds only size and count, not ${extra.join(", ")}`;
  if (size === undefined && count === undefined) return "a cost declares size, count or both";
  const position = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < arity;
  if (size !== undefined && size !== "all" && !position(size)) {
    return `cost.size names argument ${JSON.stringify(size)}, and the call takes ${arity} values`;
  }
  if (count !== undefined && !position(count)) {
    return `cost.count names argument ${JSON.stringify(count)}, and the call takes ${arity} values`;
  }
  return undefined;
}
