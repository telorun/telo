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
 *
 * What a signature cannot tell — how far a comparison descends, how often a separator is found —
 * its implementation charges as it learns it, through the `charge…` functions here. Each does
 * nothing without a budget, so an unmetered evaluation pays one absent-check.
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
  /** `size` reads everything the argument holds, at any depth, not its own elements alone. */
  readonly deep?: true;
  /** What the call itself is charged in place of one unit, for work far above a unit's. */
  readonly units?: number;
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
  let units = cost.units ?? 1;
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

/** The arguments a declared `size` reads. */
export function costedArguments(
  cost: FunctionCost,
  ...values: readonly (CelValue | undefined)[]
): readonly (CelValue | undefined)[] {
  return cost.size === "all" ? values : cost.size === undefined ? [] : [values[cost.size]];
}

/** Charges what a `deep` cost reads beneath the sizes {@link callCost} already counted, as it
 *  descends, so a structure sharing its parts is never walked past the budget. */
export function chargeHeld(budget: CelCostBudget, value: CelValue | undefined): void {
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) for (const held of value) chargeWhole(budget, held as CelValue);
  else if (isCelMap(value)) for (const entry of value.entries.values()) chargeWhole(budget, entry.value);
  else if (isCelRecord(value)) for (const held of Object.values(value)) chargeWhole(budget, held as CelValue);
}

function chargeWhole(budget: CelCostBudget, value: CelValue): void {
  const size = valueCostSize(value);
  if (size === 0) return;
  budget.charge(size);
  chargeHeld(budget, value);
}

/** Listing a container's keys or pairs before a comprehension reads the first: a unit per four. */
export function chargeListing(budget: CelCostBudget | undefined, container: CelValue): void {
  if (budget !== undefined) budget.charge(valueCostSize(container) >>> 2);
}

/** Comparing a text or bytes with another of its length: a unit per 16. */
export function chargeCompared(budget: CelCostBudget | undefined, value: string | Uint8Array): void {
  if (budget !== undefined) budget.charge(value.length >>> 4);
}

/** A text search, whose worst case compares the sought text at every place: a unit per 1,024. */
export function chargeSearch(budget: CelCostBudget | undefined, text: string, sought: string): void {
  if (budget !== undefined) budget.charge(Math.floor((text.length * sought.length) / 1024));
}

/**
 * A pattern scanning `length` characters: a unit per 50 steps of its program, and the program's own
 * size past 1,000 instructions, which a short pattern reaches by its repeats (`a{1000}`).
 */
export function chargePattern(budget: CelCostBudget | undefined, program: number, length: number): void {
  if (budget !== undefined) budget.charge(Math.floor((length * program) / 50) + Math.max(0, program - 1000));
}

/**
 * Searching on for the next match in the `rest` of the text. It mostly stops at the next match and
 * may read to the end each time, so it is charged a quarter of a whole scan.
 */
export function chargeNextMatch(budget: CelCostBudget | undefined, program: number, rest: number): void {
  if (budget !== undefined) budget.charge(1 + Math.floor((rest * program) / 200));
}

/** Why a declared cost cannot be read for a call of `arity` values, or nothing. */
export function functionCostProblem(cost: unknown, arity: number): string | undefined {
  if (cost === null || typeof cost !== "object" || Array.isArray(cost)) return "a cost is an object";
  const { size, count, deep, units, ...rest } = cost as Record<string, unknown>;
  const extra = Object.keys(rest);
  if (extra.length > 0) return `a cost holds only size, count, deep and units, not ${extra.join(", ")}`;
  if (size === undefined && count === undefined && units === undefined) return "a cost declares size, count or units";
  if (deep !== undefined && (deep !== true || size === undefined)) return "cost.deep is true, beside a size";
  if (units !== undefined && !(Number.isInteger(units) && (units as number) > 1)) {
    return `cost.units is a whole number above 1, not ${JSON.stringify(units)}`;
  }
  const position = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < arity;
  if (size !== undefined && size !== "all" && !position(size)) {
    return `cost.size names argument ${JSON.stringify(size)}, and the call takes ${arity} values`;
  }
  if (count !== undefined && !position(count)) {
    return `cost.count names argument ${JSON.stringify(count)}, and the call takes ${arity} values`;
  }
  return undefined;
}
