import { CelEvaluationError } from "@telorun/cel";
import { CelCostBudget, InvokeError, isInvokeError } from "@telorun/sdk";
import { DASHBOARD_LIMITS, limitExceeded } from "./dashboard-limits.js";

/** What the texts and queries of one panel may cost, each unit counted against the whole answer too. */
export class PanelBudget extends CelCostBudget {
  constructor(
    private readonly answer: CelCostBudget,
    private readonly pointer: string,
  ) {
    super(DASHBOARD_LIMITS.panelEvaluation);
  }

  override charge(units: number): void {
    this.answer.charge(units);
    super.charge(units);
  }

  /** Evaluates something of the panel; past a bound, or where an expression fails, the panel is what fails. */
  within<T>(evaluate: (budget: CelCostBudget) => T): T {
    try {
      return evaluate(this);
    } catch (error) {
      if (!isPastBudget(error)) throw isMistake(error) ? this.mistaken(error) : error;
      const [whose, { limit }] = this.answer.remaining === 0 ? ["The panels of this dashboard cost", this.answer] : ["The expressions of this panel cost", this];
      throw limitExceeded("evaluation", limit, `${whose} more than ${limit.toLocaleString("en-US")} units to evaluate. Compute less in the dashboard, and more in its datasets.`);
    }
  }

  /** Whoever writes the dashboard reads what is wrong with it, as with any other mistake. */
  private mistaken({ message }: Error): InvokeError {
    return new InvokeError("ERR_DASHBOARD_INVALID", message, { issues: [{ pointer: this.pointer, code: "ERR_EVALUATION_FAILED", message }] });
  }
}

/** An expression that fails throws no code; one of a function it calls is that function's own. */
const isMistake = (error: unknown): error is Error => error instanceof Error && (error as { code?: unknown }).code === undefined;

/** The runtime's word for a spent budget, or the engine's own. */
const isPastBudget = (error: unknown): boolean =>
  (isInvokeError(error) && error.code === "ERR_EVALUATION_LIMIT_EXCEEDED") || (error instanceof CelEvaluationError && error.code === "cost_budget_exhausted");

/** What the texts and queries of an answer's panels may cost together. */
export class AnswerBudget {
  private readonly answer = new CelCostBudget(DASHBOARD_LIMITS.answerEvaluation);

  /** The budget of one panel, by its place in the dashboard. */
  ofPanel(pointer: string): PanelBudget {
    return new PanelBudget(this.answer, pointer);
  }
}
