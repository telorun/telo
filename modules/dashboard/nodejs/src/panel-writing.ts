import type { CelCostBudget } from "@telorun/sdk";
import { DASHBOARD_LIMITS, limitExceeded } from "./dashboard-limits.js";
import { AnswerBudget, type PanelBudget } from "./evaluation-budget.js";

type Outcome = { readonly value: unknown } | { readonly error: unknown };

/** What one panel writes into an answer, each part of it once however often it is read. */
export class PanelWriting {
  private readonly evaluations = new Map<string, Outcome>();
  private readonly counted = new Set<string>();
  private bytes = 0;
  private refused?: Error;

  constructor(
    private readonly budget: PanelBudget,
    private readonly answer: { bytes: number },
  ) {}

  /** Evaluates a part of the declaration, within what the panel may cost. */
  evaluated<T>(part: string, evaluate: (budget: CelCostBudget) => T): T {
    let outcome = this.evaluations.get(part);
    if (!outcome) {
      try {
        outcome = { value: this.budget.within(evaluate) };
      } catch (error) {
        outcome = { error };
      }
      this.evaluations.set(part, outcome);
    }
    if ("error" in outcome) throw outcome.error;
    return outcome.value as T;
  }

  /** Counts a part as it is sent. A panel that does not fit is refused whole, and leaves its room to those after it. */
  sent(part: string, bytesOf: () => number): void {
    if (this.refused) throw this.refused;
    if (this.counted.has(part)) return;
    const bytes = bytesOf();
    const maximum = DASHBOARD_LIMITS.answerBytes;
    if (this.answer.bytes + bytes > maximum) {
      this.answer.bytes -= this.bytes;
      this.refused = limitExceeded("bytes", maximum, `What one drawing writes holds at most ${maximum / 2 ** 20} MiB, and this panel does not fit beside those before it. Shorten its text.`);
      throw this.refused;
    }
    this.answer.bytes += bytes;
    this.bytes += bytes;
    this.counted.add(part);
  }
}

/** What the panels of one answer write, and what that may cost and hold together. */
export class AnswerWriting {
  private readonly budget = new AnswerBudget();
  private readonly panels = new Map<string, PanelWriting>();
  private readonly held = { bytes: 0 };

  /** Of the panel at a pointer, as it is drawn for the values of the repeats around it. */
  of(pointer: string, repeated: readonly unknown[]): PanelWriting {
    const panel = JSON.stringify([pointer, ...repeated.map((value) => [typeof value, String(value)])]);
    let writing = this.panels.get(panel);
    if (!writing) this.panels.set(panel, (writing = new PanelWriting(this.budget.ofPanel(pointer), this.held)));
    return writing;
  }
}
