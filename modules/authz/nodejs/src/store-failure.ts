import { InvokeError, isCancellationError, isSuspension } from "@telorun/sdk";

export const ERR_AUTHZ_STORE_UNAVAILABLE = "ERR_AUTHZ_STORE_UNAVAILABLE";
/** Terminal: a store answered with something its contract rules out. */
export const ERR_AUTHZ_STORE_INCONSISTENT = "ERR_AUTHZ_STORE_INCONSISTENT";

/**
 * Runs one store call, the single guard every store call of a role or assignment
 * operation goes through. A cancellation and a durable suspension pass through; any
 * other failure is the storage's own, raised as `ERR_AUTHZ_STORE_UNAVAILABLE` with it
 * as the cause.
 */
export async function callStore<T>(describe: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isCancellationError(err) || isSuspension(err)) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    throw new InvokeError(
      ERR_AUTHZ_STORE_UNAVAILABLE,
      `${describe}: the store failed — ${reason}`,
      undefined,
      { cause: err },
    );
  }
}

export function storeInconsistent(describe: string, what: string): InvokeError {
  return new InvokeError(
    ERR_AUTHZ_STORE_INCONSISTENT,
    `${describe}: the store answered ${what}, which its contract rules out; repeating the call cannot help.`,
  );
}
