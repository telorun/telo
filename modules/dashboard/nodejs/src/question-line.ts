import { createCancellationSource, deriveContext, type CancellationSource, type Clock, type InvokeContext } from "@telorun/sdk";
import { DASHBOARD_LIMITS, limitExceeded } from "./dashboard-limits.js";

/** How many questions of one answer run at once. */
const AT_ONCE = 4;

interface Rows {
  readonly rows: readonly unknown[];
  readonly previous?: readonly unknown[];
}

/**
 * The questions the panels of one answer ask their datasets, in reading order.
 * Their rows are counted in that order whatever order they arrive in, and a
 * question starts once the one `AT_ONCE` places before it is counted: beyond
 * the rows counted, that many answers are held at most.
 */
export class QuestionLine {
  /** One for each question, settled once its rows are counted or its panel failed. It never rejects. */
  private readonly counted: Promise<void>[] = [];
  private readonly asking = new Set<CancellationSource>();
  private rows = 0;

  constructor(
    private readonly clock: Clock,
    private readonly invokeCtx: InvokeContext | undefined,
  ) {}

  /** Appends one panel's questions, and answers them all. The first to fail, or to pass the bound, fails the panel: what it still asks is cancelled, and its rows count no longer. */
  async ask<T extends Rows>(questions: readonly ((invokeCtx: InvokeContext) => Promise<T>)[]): Promise<T[]> {
    const source = createCancellationSource(this.clock);
    const unsubscribe = this.invokeCtx?.cancellation.onCancelled((reason) => source.cancel(reason));
    const context = this.invokeCtx ? deriveContext(this.invokeCtx, { cancellation: source.token }) : source.context;
    this.asking.add(source);
    const answers: T[] = [];
    let own = 0;
    let failure: { readonly error: unknown } | undefined;
    const count = (answer: T): void => {
      const rows = answer.rows.length + (answer.previous?.length ?? 0);
      if (this.rows + rows > DASHBOARD_LIMITS.rows) throw tooManyRows(this.rows > own);
      this.rows += rows;
      own += rows;
      answers.push(answer);
    };
    for (const question of questions) {
      const place = this.counted.length;
      const answer = this.after(place - AT_ONCE, async () => {
        source.token.throwIfCancelled();
        return question(context);
      });
      // Read in its turn below; until then a rejection is nobody's.
      answer.catch(() => {});
      this.counted.push(
        this.after(place - 1, async () => {
          try {
            const answered = await answer;
            if (!failure) count(answered);
          } catch (error) {
            if (failure) return;
            failure = { error };
            this.rows -= own;
            answers.length = 0;
            source.cancel("A question of the same panel failed.");
          }
        }),
      );
    }
    await this.counted.at(-1);
    unsubscribe?.();
    source.dispose();
    this.asking.delete(source);
    if (failure) throw failure.error;
    return answers;
  }

  /** Ends every question still asked, and waits for them. */
  async close(): Promise<void> {
    for (const source of this.asking) source.cancel("The answer they were asked for ended.");
    await this.counted.at(-1);
  }

  private async after<T>(place: number, then: () => Promise<T>): Promise<T> {
    await this.counted[place];
    return then();
  }
}

function tooManyRows(besideOthers: boolean) {
  const maximum = DASHBOARD_LIMITS.rows;
  const most = maximum.toLocaleString("en-US");
  return limitExceeded(
    "rows",
    maximum,
    besideOthers
      ? `What is drawn together holds at most ${most} rows, and this panel's do not fit beside those before it. Ask for fewer.`
      : `A panel holds at most ${most} rows, those of its overlays included, and this one asks for more. Ask for fewer.`,
  );
}
