import { CelCostBudget, CelEvaluationError, type CelProgram, type EvaluateOptions } from "@telorun/cel";
import { InvokeError, RuntimeError } from "@telorun/sdk";
import type { CelProgramSite } from "@telorun/templating";

/**
 * What a document a user stored may cost: each of its expressions is compiled
 * into a program charged to a budget, whoever evaluates it, so none keeps the
 * process busy. A resource's own expressions are never compiled here.
 */

/** The units a document's creation-time expressions may cost together, and each
 *  evaluation given no budget of its own. */
export const PREPARED_EVALUATION_LIMIT = 1_000_000;

export const ERR_EVALUATION_LIMIT_EXCEEDED = "ERR_EVALUATION_LIMIT_EXCEEDED";

/** A creation-time expression that failed, as the document's finding. */
export const ERR_EVALUATION_FAILED = "ERR_EVALUATION_FAILED";

/** Meters the expressions of one prepared document. */
export class EvaluationMeter {
  private budget: CelCostBudget | undefined;

  /** Have the program of each site charged to this meter. */
  meter(sites: readonly CelProgramSite[]): void {
    for (const site of sites) {
      let compiled: CelProgram | undefined;
      const program = () => (compiled ??= site.environment.compile(site.source));
      site.use({
        source: site.source,
        evaluate: (activation, options) => this.charged(options, (metered) => program().evaluate(activation, metered)),
        evaluateToValue: (activation, options) => this.charged(options, (metered) => program().evaluateToValue(activation, metered)),
      });
    }
  }

  /** Charge every evaluation `run` makes to `budget`. Evaluation is synchronous,
   *  so what `run` evaluates is what runs before it returns. */
  within<T>(budget: CelCostBudget, run: () => T): T {
    const outer = this.budget;
    this.budget = budget;
    try {
      return run();
    } finally {
      this.budget = outer;
    }
  }

  private charged<T>(options: EvaluateOptions | undefined, evaluate: (metered: EvaluateOptions) => T): T {
    const costBudget = this.budget ?? new CelCostBudget(PREPARED_EVALUATION_LIMIT);
    try {
      return evaluate({ ...options, costBudget });
    } catch (error) {
      if (!(error instanceof CelEvaluationError) || error.code !== "cost_budget_exhausted") throw error;
      throw new InvokeError(
        ERR_EVALUATION_LIMIT_EXCEEDED,
        `the evaluation costs more than its budget of ${costBudget.limit} units and was stopped`,
        { limit: "evaluation", maximum: costBudget.limit },
        { cause: error },
      );
    }
  }
}

/** The budget a caller handed over, or one of the call's own; anything else refuses the call. */
export function evaluationBudget(label: string, given: unknown): CelCostBudget {
  if (given === undefined) return new CelCostBudget(PREPARED_EVALUATION_LIMIT);
  // Recognised by what the engine asks of it: a caller may hold another copy of the class.
  const budget = given as Partial<CelCostBudget> | null;
  if (typeof budget !== "object" || typeof budget?.charge !== "function" || typeof budget.limit !== "number") {
    throw new RuntimeError("ERR_INVALID_VALUE", `${label}: the budget of an evaluation must be a CelCostBudget.`);
  }
  return budget as CelCostBudget;
}
