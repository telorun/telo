import { setImmediate as nextTurn } from "node:timers/promises";
import { HOST_CLOCK, type InvokeContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { QuestionLine } from "../src/question-line.js";

// Internal: which questions ran beside each other, and in what order they ended, shows in no answer.

/** Questions that end in another order than they are asked in, the later of any four first. */
function askings() {
  const running = new Set<string>();
  const cancelled: string[] = [];
  let most = 0;
  const asked: string[] = [];
  const question = (name: string, rows: number) => async ({ cancellation }: InvokeContext) => {
    running.add(name);
    most = Math.max(most, running.size);
    for (let turns = 8 - 2 * ((asked.push(name) - 1) % 4); turns > 0; turns--) await nextTurn();
    running.delete(name);
    if (cancellation.isCancelled) cancelled.push(name);
    cancellation.throwIfCancelled();
    return { rows: Array.from({ length: rows }) };
  };
  return { question, asked, running, cancelled, most: () => most };
}

const outcome = (answer: Promise<{ rows: readonly unknown[] }[]>) => answer.then((answers) => answers.map(({ rows }) => rows.length), (error: { code: string; data: unknown }) => [error.code, error.data]);

describe("the questions of one answer", () => {
  it("are counted in reading order, four at once, and a panel past the rows leaves them to the next", async () => {
    const { question, asked, running, cancelled, most } = askings();
    const line = new QuestionLine(HOST_CLOCK, undefined);
    const answers = await Promise.all([
      outcome(line.ask([question("a", 30_000), question("a+", 30_000)])),
      outcome(line.ask([question("b", 40_001), question("b+", 1), question("b++", 1), question("b+++", 1), question("b++++", 1)])),
      outcome(line.ask([question("c", 40_000)])),
      outcome(line.ask([question("d", 1)])),
    ]);
    const refused = ["ERR_DASHBOARD_LIMIT_EXCEEDED", { limit: "rows", maximum: 100_000 }];
    expect(answers).toEqual([[30_000, 30_000], refused, [40_000], refused]);
    expect({ most: most(), running: [...running] }).toEqual({ most: 4, running: [] });
    // Of the panel refused, what ran was ended and what waited never began.
    expect({ asked, cancelled }).toEqual({ asked: ["a", "a+", "b", "b+", "b++", "b+++", "c", "d"], cancelled: ["b+++", "b++"] });
  });
});
