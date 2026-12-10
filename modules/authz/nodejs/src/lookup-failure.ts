import { InvokeError, isCancellationError, isSuspension } from "@telorun/sdk";

export const ERR_AUTHZ_LOOKUP_UNAVAILABLE = "ERR_AUTHZ_LOOKUP_UNAVAILABLE";

/** Runs one lookup call. A cancellation and a durable suspension pass through; any other
 *  failure is the storage's own, raised as `ERR_AUTHZ_LOOKUP_UNAVAILABLE` with it as the cause. */
export async function callLookup<T>(describe: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isCancellationError(err) || isSuspension(err)) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    throw new InvokeError(
      ERR_AUTHZ_LOOKUP_UNAVAILABLE,
      `${describe}: a lookup could not be read — ${reason}`,
      undefined,
      { cause: err },
    );
  }
}

export function lookupInconsistent(describe: string, answer: unknown): InvokeError {
  return new InvokeError(
    ERR_AUTHZ_LOOKUP_UNAVAILABLE,
    `${describe}: a lookup answered outside its contract: ${JSON.stringify(answer)}.`,
  );
}
