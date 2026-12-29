import type { Dataset } from "@telorun/semantic-layer";
import { InvokeError, isCancellationError, isInvokeError, isSuspension, type Logger } from "@telorun/sdk";
import { ChartFailure } from "@telorun/visualization";

const CODE = "ERR_DASHBOARD_PART_FAILED";
const MESSAGE = "This part of the dashboard cannot be shown. The application's log says why.";

const partFailed = (cause: unknown) => new InvokeError(CODE, MESSAGE, undefined, { cause });

/** No failure of what was asked: whoever called ended it, or it goes on later. */
const isSignal = (error: unknown): boolean => isCancellationError(error) || isSuspension(error);

/**
 * Asks something the application gave a dashboard. Whatever it throws is its
 * own, and may name what no viewer is to know, whatever code it chose.
 */
export async function askApplication<T>(ask: () => T | Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    throw isSignal(error) ? error : partFailed(error);
  }
}

/** A dataset whose own failures are the application's; what it answers of its limits is not one. */
export const datasetOfApplication = (dataset: Dataset): Dataset => ({
  settings: () => dataset.settings(),
  restriction: (principal) => {
    try {
      return dataset.restriction(principal);
    } catch (error) {
      throw partFailed(error);
    }
  },
  read: (request, ctx) => askApplication(() => dataset.read(request, ctx)),
  range: (request, ctx) => askApplication(() => dataset.range(request, ctx)),
});

/** What a viewer reads of a question beside the dashboard's own codes: each says which limit or field, and nothing of the source. */
const OF_THE_QUESTION: readonly string[] = ["ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED", "ERR_SEMANTIC_LAYER_TIMEOUT", "ERR_INPUT_INVALID"];

/** What failed, as the log names it: `The panel sales of the dashboard north`. */
export interface FailedPart {
  readonly what: string;
  readonly log: Logger;
}

/**
 * What a viewer may be told of why a panel or a control is not shown. What
 * failed in the application itself is told in its log. A cancellation, a
 * suspension and a policy that decided nothing are no failure of the part, and
 * are thrown.
 */
export function partFailure(error: unknown, { what, log }: FailedPart): InvokeError | ChartFailure {
  if (isSignal(error)) throw error;
  if (error instanceof ChartFailure) return error;
  if (isInvokeError(error)) {
    if (error.code === "ERR_DASHBOARD_POLICY_UNAVAILABLE") throw error;
    if (error.code !== CODE && (error.code.startsWith("ERR_DASHBOARD_") || OF_THE_QUESTION.includes(error.code))) return error as InvokeError;
  }
  const failed = isInvokeError(error) && error.code === CODE ? (error as InvokeError) : partFailed(error);
  log.warn(`${what} cannot be shown.`, {}, { error: failed.cause ?? failed });
  return failed;
}
