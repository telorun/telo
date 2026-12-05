/**
 * The cost meter: what an evaluation is charged, where it stops, and that the stop is terminal.
 * That the two backends charge the same is `backend-identity.test.ts`'s.
 */
import { describe, expect, it } from "vitest";
import { CelCostBudget, CelEnvironment, CelEvaluationError, type CelValue } from "../src/index.js";

const environment = new CelEnvironment({ unlistedVariablesAreDyn: true, enableOptionalTypes: true });

/** The code an evaluation threw, or its value. */
function outcome(source: string, costBudget?: CelCostBudget, activation: Record<string, unknown> = {}): unknown {
  try {
    return environment.compile(source).evaluate(activation, costBudget ? { costBudget } : {});
  } catch (cause) {
    if (cause instanceof CelEvaluationError) return cause.code;
    throw cause;
  }
}

describe("the evaluation cost budget", () => {
  it("charges a unit per read, call and element, and a declared size beside a call's unit", () => {
    // `xs` 1, then per element its iteration 1 and `e + 1` 1; the bound `e` and literals are free.
    const comprehension = new CelCostBudget(100);
    expect(outcome("xs.map(e, e + 1)", comprehension, { xs: [1n, 2n, 3n] })).toEqual([2n, 3n, 4n]);
    expect(comprehension.spent).toBe(7);
    // String concatenation declares its arguments' size: one unit plus 3 + 2.
    const concatenation = new CelCostBudget(100);
    expect(outcome("'abc' + 'de'", concatenation)).toBe("abcde");
    expect(concatenation.spent).toBe(6);
  });

  it("stops at the exact unit past the budget, and stays spent", () => {
    const activation = { xs: [1n, 2n, 3n] };
    expect(outcome("xs.map(e, e + 1)", new CelCostBudget(7), activation)).toEqual([2n, 3n, 4n]);
    const short = new CelCostBudget(6);
    expect(outcome("xs.map(e, e + 1)", short, activation)).toBe("cost_budget_exhausted");
    expect(short.spent).toBe(6);
    expect(outcome("1 + 1", short)).toBe("cost_budget_exhausted");
  });

  it("is not absorbed by a decided answer, as an error value would be", () => {
    // Unbudgeted, both answer true; budgeted, the second element's unit is past the budget.
    expect(outcome("[1, 2].exists(e, e == 2)")).toBe(true);
    expect(outcome("[1, 2].exists(e, e == 2)", new CelCostBudget(2))).toBe("cost_budget_exhausted");
    expect(outcome("[1, 2].exists(e, e > 5) || true")).toBe(true);
    expect(outcome("[1, 2].exists(e, e > 5) || true", new CelCostBudget(3))).toBe("cost_budget_exhausted");
  });

  it("stops an expression that doubles a list before it builds what it cannot afford", () => {
    // Forty doublings of eight elements: 2^43 elements unmetered.
    let source = "x40";
    for (let at = 40; at >= 1; at -= 1) source = `cel.bind(x${at}, x${at - 1} + x${at - 1}, ${source})`;
    source = `cel.bind(x0, [1, 2, 3, 4, 5, 6, 7, 8], ${source})`;
    const budget = new CelCostBudget(1_000_000);
    expect(outcome(source, budget)).toBe("cost_budget_exhausted");
    expect(budget.spent).toBe(1_000_000);
  });

  it("rides a namespaced call's context, so what the host evaluates there is charged too", () => {
    const hosting = new CelEnvironment({ unlistedVariablesAreDyn: true }).registerNamespace("Inner", ["run(): list"]);
    const inner = hosting.compile("[1, 2, 3].map(e, e)");
    const budget = new CelCostBudget(100);
    const answered = hosting.compile("Inner.run()").evaluate(
      {},
      {
        costBudget: budget,
        namespaceFunction: () => (args, ctx) => inner.evaluate({}, { costBudget: ctx.costBudget }) as CelValue,
      },
    );
    expect(answered).toEqual([1n, 2n, 3n]);
    // The namespaced call 1, then the inner comprehension's three elements.
    expect(budget.spent).toBe(4);
  });

  it("refuses a host's declared cost naming an argument the call does not have", () => {
    expect(() =>
      new CelEnvironment().registerFunction("pad(string): string", { cost: { size: 1 }, implementation: (ctx, a) => a! }),
    ).toThrow(/cost\.size names argument 1, and the call takes 1 values/);
  });
});
