import { celTimestamp, InvokeError, isCelTimestamp, type CelTimestamp } from "@telorun/sdk";
import { failureView } from "./failure-records.js";
import { decodeCursor, encodeCursor } from "./listing-cursor.js";
import type { SiteRegistry } from "./site-registry.js";
import { reportedCounts } from "./site-runs.js";
import type { RunRecord, SiteStoreTransaction } from "./site-store-contract.js";

export const ERR_CRAWL_CURSOR_INVALID = "ERR_CRAWL_CURSOR_INVALID";

/**
 * A run as `Crawl.Run` answers it: its counts — summed from its entries while it
 * runs — and its failure groups, each display message read from its code.
 */
export async function runView(
  tx: SiteStoreTransaction,
  registry: SiteRegistry,
  record: RunRecord,
  examples = true,
): Promise<Record<string, unknown>> {
  const counts = record.counts ?? (await tx.runTotals({ crawler: registry.registryName, run: record.id }));
  if (!counts) throw new Error(`Run '${record.id}' has no counts the store can read.`);
  const failures = await tx.runFailures({ crawler: registry.registryName, run: record.id, examples });
  return {
    run: record.id,
    revision: record.revision,
    outcome: record.outcome,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    counts: reportedCounts(record.id, counts),
    failures: failures.map((failure) => failureView(failure, (code, data) => registry.displayMessage(code, data))),
  };
}

/** A position in a site's run listing: the last run answered. */
export interface RunPosition {
  startedAt: CelTimestamp;
  run: string;
}

const runSubject = (registry: SiteRegistry, name: string) => ["Crawl.ListRuns", registry.registryName, name];

export function encodeRunCursor(registry: SiteRegistry, name: string, position: RunPosition): string {
  return encodeCursor(runSubject(registry, name), { s: position.startedAt.seconds.toString(), n: position.startedAt.nanos, r: position.run });
}

/** The position a cursor this listing answered holds, or undefined when it is none such. */
export function decodeRunCursor(registry: SiteRegistry, name: string, cursor: string): RunPosition | undefined {
  const tail = decodeCursor(runSubject(registry, name), cursor);
  if (!tail) return undefined;
  const { s, n, r } = tail;
  if (typeof s !== "string" || !/^-?\d+$/.test(s) || typeof n !== "number" || !Number.isInteger(n) || typeof r !== "string") return undefined;
  const startedAt = celTimestamp(BigInt(s), n);
  return isCelTimestamp(startedAt) ? { startedAt, run: r } : undefined;
}

export function cursorInvalid(registry: SiteRegistry, listing: string): InvokeError {
  return new InvokeError(
    ERR_CRAWL_CURSOR_INVALID,
    `${registry.describe}: the cursor is not one ${listing} answered; start again without a cursor.`,
  );
}
