import { InvokeError, isCancellationError, isSuspension, type InvokeContext } from "@telorun/sdk";
import { isSiteStoreTableMissing, type CrawlSiteStore, type SiteStoreTransaction } from "./site-store-contract.js";

export const ERR_CRAWL_STORE_UNAVAILABLE = "ERR_CRAWL_STORE_UNAVAILABLE";

/** Why the store could not be used: it failed, or its table does not exist yet. */
export type StoreUnavailableReason = "unreachable" | "tableMissing";

/** `ERR_CRAWL_STORE_UNAVAILABLE` with its `reason`. */
export function storeUnavailable(message: string, reason: StoreUnavailableReason, cause?: unknown): InvokeError {
  return new InvokeError(ERR_CRAWL_STORE_UNAVAILABLE, message, { reason }, cause === undefined ? undefined : { cause });
}

/** Thrown inside a transaction body to roll it back without it reading as a store failure. */
export class RolledBack<T> {
  constructor(readonly value: T) {}
}

/**
 * Runs `body` in one transaction of `store`. A throw from the store itself is
 * `ERR_CRAWL_STORE_UNAVAILABLE` — `reason: tableMissing` when the store reports
 * its table does not exist, `unreachable` otherwise; a cancellation and a
 * suspension pass through, and a `RolledBack` the body threw is answered as its
 * value. A body never throws a refusal of its own: it rolls back with the
 * outcome and the caller raises it.
 */
export async function inTransaction<T>(
  store: CrawlSiteStore,
  body: (tx: SiteStoreTransaction) => Promise<T>,
  ctx?: InvokeContext,
): Promise<T> {
  try {
    return await store.transaction(body, ctx);
  } catch (err) {
    if (err instanceof RolledBack) return err.value as T;
    if (isCancellationError(err) || isSuspension(err)) throw err;
    const reason: StoreUnavailableReason = isSiteStoreTableMissing(err) ? "tableMissing" : "unreachable";
    throw storeUnavailable(`The crawl's site store failed: ${err instanceof Error ? err.message : String(err)}`, reason, err);
  }
}
