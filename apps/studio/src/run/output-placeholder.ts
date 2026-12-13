import { isRunLive, type RunRecord } from "./context";

/** What the output area says while a run has no terminal. A run this page did
 *  not start holds no output from before the page loaded; saying it printed
 *  nothing would be untrue. */
export function outputPlaceholder(run: Pick<RunRecord, "status" | "adopted">): string {
  if (isRunLive(run.status)) return "The run's output appears here once it starts.";
  return run.adopted
    ? "Output from before this page loaded is not shown here."
    : "This run produced no output here.";
}
