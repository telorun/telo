import { InvokeError, valueIssue, type ValueIssue } from "@telorun/sdk";

/** One refused input: the finding a caller reads, and the words a log reads. */
export interface RefusedInput {
  readonly issue: ValueIssue;
  readonly says: string;
}

export function refusedInput(
  pointer: string,
  keyword: string,
  params: Readonly<Record<string, unknown>>,
  says: string,
): RefusedInput {
  return { issue: valueIssue(pointer, keyword, params), says: `${pointer} ${says}` };
}

/** Raises the runtime's own invalid-input failure when anything was refused; called before anything is read, counted, written or redeemed. */
export function assertInputs(describe: string, refused: readonly (RefusedInput | null)[]): void {
  const found = refused.filter((entry) => entry !== null);
  if (found.length === 0) return;
  throw new InvokeError("ERR_INPUT_INVALID", `${describe}: ${found.map((entry) => entry.says).join("; ")}.`, {
    issues: found.map((entry) => entry.issue),
  });
}
