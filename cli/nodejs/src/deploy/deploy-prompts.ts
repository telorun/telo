import { processInterrupts, readAnswerLine, type PromptInput } from "../application-input-prompt.js";
import { output } from "../output.js";
import { personIsAtTerminal } from "../person-at-terminal.js";

/** What `telo deploy` and `telo auth login` ask the person at the terminal, on stderr. */
export interface DeployPrompts {
  /** Anything but yes, and the end of input, is no; an empty answer is yes with `defaultYes`. */
  confirm(question: string, defaultYes: boolean): Promise<boolean>;
  /** One answer; `null` when the input ended. `hidden` echoes nothing, and says so unless `unmarked`. */
  ask(label: string, hidden: boolean, options?: { readonly unmarked?: boolean }): Promise<string | null>;
  /** The index of one of `options`, by its number; `null` when the input ended. */
  choose(question: string, options: readonly string[]): Promise<number | null>;
}

/** The terminal's prompts, or `null` where nobody is at one. */
export function terminalPrompts(input: PromptInput = process.stdin, stderr: { isTTY?: boolean } = process.stderr): DeployPrompts | null {
  if (!personIsAtTerminal({ stdin: input, stderr })) return null;
  return {
    async confirm(question, defaultYes) {
      output().errPrompt(`${question} ${defaultYes ? "[Y/n]" : "[y/N]"} `);
      const answer = await readAnswerLine(input, false, processInterrupts);
      if (answer === null) {
        output().errLine();
        return false;
      }
      return /^\s*y(es)?\s*$/i.test(answer) || (defaultYes && answer.trim() === "");
    },
    async ask(label, hidden, options) {
      output().errPrompt(`${label}${hidden && !options?.unmarked ? " (hidden)" : ""}: `);
      const answer = await readAnswerLine(input, hidden, processInterrupts);
      if (hidden || answer === null) output().errLine();
      return answer;
    },
    async choose(question, options) {
      output().errLine(question);
      options.forEach((option, index) => output().errLine(`  ${index + 1}) ${option}`));
      for (;;) {
        output().errPrompt(`Choose 1–${options.length}: `);
        const answer = await readAnswerLine(input, false, processInterrupts);
        if (answer === null) {
          output().errLine();
          return null;
        }
        const chosen = Number(answer.trim());
        if (Number.isInteger(chosen) && chosen >= 1 && chosen <= options.length) return chosen - 1;
      }
    },
  };
}
