import {
  celDurationFromNanos,
  celTimestampFromMillis,
  durationNanosFromText,
  InvokeError,
  isCelDuration,
  isCelTimestamp,
  timestampMillis,
  type CelDuration,
  type CelTimestamp,
  type InvokeContext,
} from "@telorun/sdk";
import { newPublicId, runPrefix } from "./crawl-identity.js";
import type { SiteRegistry } from "./site-registry.js";
import { inTransaction, RolledBack } from "./site-store-guard.js";
import { ERR_CRAWL_RUN_ABANDONED, ERR_CRAWL_RUN_EMPTY } from "./failure-records.js";
import {
  RUN_COUNT_NAMES,
  type Actor,
  type RunCounts,
  type RunOwnFailure,
  type SiteStoreTransaction,
  type StoredSite,
} from "./site-store-contract.js";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** Who the crawl's own writes are recorded as. */
export const CRAWL_ACTOR: Actor = { kind: "system", id: "crawl" };
/** A declared claim lasts this long after its last renewal… */
export const DECLARED_LEASE_MS = 30_000;
/** …and is renewed once less than this is left. */
export const DECLARED_RENEW_BELOW_MS = 15_000;
/** How long a due claim holds a site while its run is started and seeded. */
export const DUE_LEASE_MS = 60_000;
/** How often one replica probes a run for completion. */
export const PROBE_INTERVAL_MS = 5_000;
/** A run whose configuration no replica could prepare for this long is abandoned. */
export const UNPREPARED_LIMIT_MS = 10 * 60_000;
/** Whether the run `row` holds has gone unprepared longer than `UNPREPARED_LIMIT_MS`, on the store's clock. */
export function unpreparedTooLong(row: StoredSite): boolean {
  const since = row.run?.unpreparedAt;
  return since !== null && since !== undefined && timestampMillis(row.observedAt) - timestampMillis(since) > UNPREPARED_LIMIT_MS;
}

/** Finished runs' entries swept per batch. */
const SWEEP_BATCH = 500;
/** Dead entries listed per page while cancelling an earlier run's. */
const LIST_PAGE = 500;

export function span(ms: number): CelDuration {
  const duration = celDurationFromNanos(BigInt(Math.round(ms)) * 1_000_000n);
  if (!isCelDuration(duration)) throw new RangeError(`${ms}ms is no duration.`);
  return duration;
}

function instant(ms: number): CelTimestamp {
  const value = celTimestampFromMillis(ms);
  if (!isCelTimestamp(value)) throw new RangeError(`${ms} is no instant.`);
  return value;
}

/** Why a site cannot have a run started here, or undefined when it can. */
export type Refusal =
  | { code: "ERR_CRAWL_SITE_NOT_FOUND"; data: { name: string } }
  | { code: "ERR_CRAWL_SITE_DISABLED"; data: { name: string } }
  | { code: "ERR_CRAWL_SITE_NOT_ACTIVE"; data: { name: string; reason: "draft" | "declaredElsewhere" } }
  | { code: "ERR_CRAWL_RUN_ABANDONED"; data: { name: string; run: string; reason: string } }
  | { code: "ERR_CRAWL_RUN_NOT_FOUND"; data: { name: string; run: string } }
  | { code: "ERR_CRAWL_SITE_READ_ONLY"; data: { name: string } }
  | { code: "ERR_CRAWL_REVISION_NOT_FOUND"; data: { name: string; revision: number } }
  | { code: "ERR_CRAWL_REVISION_CONFLICT"; data: { name: string; expected: number | null; latest: number } };

export function refusalError(registry: SiteRegistry, refusal: Refusal): InvokeError {
  const name = refusal.data.name;
  const message = (() => {
    switch (refusal.code) {
      case "ERR_CRAWL_SITE_NOT_FOUND":
        return `no site named '${name}' on crawler '${registry.registryName}'`;
      case "ERR_CRAWL_SITE_DISABLED":
        return `site '${name}' is disabled`;
      case "ERR_CRAWL_SITE_NOT_ACTIVE":
        return refusal.data.reason === "draft"
          ? `site '${name}' has no active revision`
          : `site '${name}' is declared by another application; run it there`;
      case "ERR_CRAWL_RUN_ABANDONED":
        return `run ${refusal.data.run} of site '${name}' was abandoned (${refusal.data.reason})`;
      case "ERR_CRAWL_RUN_NOT_FOUND":
        return `site '${name}' has no run ${refusal.data.run}; it may have been pruned past the crawler's runHistoryLimit`;
      case "ERR_CRAWL_SITE_READ_ONLY":
        return registry.declaredSite(name)
          ? `site '${name}' is declared in this application's manifest and cannot be changed through the store; change the manifest`
          : `site '${name}' is declared by a running application; change its manifest, or stop it and retry 30 s after it stopped`;
      case "ERR_CRAWL_REVISION_NOT_FOUND":
        return `site '${name}' has no revision ${refusal.data.revision}`;
      case "ERR_CRAWL_REVISION_CONFLICT":
        return refusal.data.expected === null
          ? `a site named '${name}' exists, at revision ${refusal.data.latest}; save with expectedRevision to replace its latest`
          : `site '${name}''s latest revision is ${refusal.data.latest}, not ${refusal.data.expected}; read it again and apply the change to it`;
    }
  })();
  return new InvokeError(refusal.code, `${registry.describe}: ${message}.`, refusal.data);
}

/** Why a new run of `row` cannot start through `registry`, which declares the names it declares. */
export function startRefusal(registry: SiteRegistry, name: string, row: StoredSite | undefined): Refusal | undefined {
  if (!row) return { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } };
  if (!row.enabled) return { code: "ERR_CRAWL_SITE_DISABLED", data: { name } };
  if (row.declared) {
    return registry.declaredSite(name) ? undefined : { code: "ERR_CRAWL_SITE_NOT_ACTIVE", data: { name, reason: "declaredElsewhere" } };
  }
  return row.activeRevision === null ? { code: "ERR_CRAWL_SITE_NOT_ACTIVE", data: { name, reason: "draft" } } : undefined;
}

/** Claims or renews the declared claim of every site `registry` declares. */
export async function claimDeclared(registry: SiteRegistry, invokeCtx?: InvokeContext): Promise<void> {
  const names = registry.declaredNames();
  if (names.length === 0) return;
  await inTransaction(
    registry.sites,
    (tx) =>
      tx.claimDeclared({
        crawler: registry.registryName,
        sites: names.map((name) => ({ name, id: newPublicId("sit_") })),
        lease: span(DECLARED_LEASE_MS),
        renewBelow: span(DECLARED_RENEW_BELOW_MS),
        actor: CRAWL_ACTOR,
      }),
    invokeCtx,
  );
}

/**
 * Records a new run on `row`, unseeded, and clears its due instant — one
 * conditional write beside the insert, holding only where `expect` does. Answers
 * the row as it now is, or undefined when the write did not hold.
 */
export async function beginRun(
  tx: SiteStoreTransaction,
  registry: SiteRegistry,
  row: StoredSite,
  expect: { claimToken?: number },
): Promise<StoredSite | undefined> {
  const run = await tx.insertRun({
    crawler: registry.registryName,
    site: row.id,
    id: newPublicId("run_"),
    revision: row.declared ? null : row.activeRevision,
  });
  const started = await tx.updateSite({
    crawler: registry.registryName,
    id: row.id,
    expect: { ...expect, runId: null, enabled: true },
    set: { run: { id: run.id, revision: run.revision, startedAt: run.startedAt }, dueAt: null },
    actor: CRAWL_ACTOR,
  });
  if (!started) throw new RolledBack(undefined);
  return started;
}

/** Cancels the site's dead frontier entries of every run but `run`, so a failing page holds one run's dead entries at most. */
export async function cancelEarlierDead(site: string, run: string, list: Dispatch, cancel: Dispatch, invokeCtx?: InvokeContext): Promise<void> {
  const current = runPrefix(site, run);
  let cursor: string | undefined;
  do {
    const page = (await list({ state: "dead", idPrefix: `${site}/`, limit: LIST_PAGE, ...(cursor ? { cursor } : {}) }, invokeCtx)) as {
      messages: Array<{ id: string }>;
      next?: string;
    };
    for (const message of page.messages) {
      if (!message.id.startsWith(current)) await cancel({ id: message.id, reason: "superseded" }, invokeCtx);
    }
    cursor = page.next;
  } while (cursor);
}

/** Marks a seeded run, releasing a due claim held under `claimToken`. */
export async function markSeeded(registry: SiteRegistry, row: StoredSite, claimToken: number | undefined, invokeCtx?: InvokeContext): Promise<boolean> {
  const marked = await inTransaction(
    registry.sites,
    (tx) =>
      tx.updateSite({
        crawler: registry.registryName,
        id: row.id,
        expect: { runId: row.run!.id, ...(claimToken === undefined ? {} : { claimToken }) },
        set: { runSeeded: true, ...(claimToken === undefined ? {} : { claim: null }) },
        actor: CRAWL_ACTOR,
      }),
    invokeCtx,
  );
  return marked !== undefined;
}

/** When the site is due after a run that started at `startedAt`: `every` later, or never without a schedule. */
async function nextDueAt(
  tx: SiteStoreTransaction,
  registry: SiteRegistry,
  row: StoredSite,
): Promise<{ at: CelTimestamp } | null> {
  const run = row.run!;
  let everyMs: number | undefined;
  if (run.revision === null) {
    everyMs = registry.declaredSite(row.name)?.everyMs;
  } else {
    const [revision] = await tx.revisions({ crawler: registry.registryName, site: row.id, revisions: [run.revision], limit: 1 });
    const every = (revision?.document as { schedule?: { every?: unknown } } | null)?.schedule?.every;
    const nanos = typeof every === "string" ? durationNanosFromText(every) : undefined;
    everyMs = typeof nanos === "bigint" ? Number(nanos / 1_000_000n) : undefined;
  }
  return everyMs === undefined ? null : { at: instant(timestampMillis(run.startedAt) + everyMs) };
}

/**
 * Records the run `row` holds as finished inside `tx`: its counts and failure
 * groups as its entries hold them, plus the run's own failure — abandoned, or
 * empty when it crawled nothing. Answers false, writing nothing, when the run is
 * no longer running. The caller clears the run from the site row in the same
 * transaction.
 */
export async function recordFinishedRun(
  tx: SiteStoreTransaction,
  registry: SiteRegistry,
  row: StoredSite,
  outcome: "completed" | "abandoned",
  reason: string | null,
): Promise<boolean> {
  const run = row.run!;
  const totals = await tx.runTotals({ crawler: registry.registryName, run: run.id });
  const failures: RunOwnFailure[] =
    outcome === "abandoned"
      ? [{ code: ERR_CRAWL_RUN_ABANDONED, subject: { reason }, data: { name: row.name, run: run.id, reason: reason ?? "abandoned" } }]
      : totals && crawledOf(totals) === 0
        ? [{ code: ERR_CRAWL_RUN_EMPTY, data: { name: row.name, run: run.id } }]
        : [];
  const record = await tx.finishRun({ crawler: registry.registryName, site: row.id, run: run.id, outcome, reason, failures });
  return record !== undefined;
}

/**
 * Finishes the run `row` holds, in one transaction: records it with its counts,
 * clears it from the site row and sets the next due instant, and prunes the
 * site's runs past `runHistoryLimit`. Answers false when the row no longer held
 * the run. Afterwards the finished runs' entries are swept.
 */
export async function finishRun(
  registry: SiteRegistry,
  row: StoredSite,
  outcome: "completed" | "abandoned",
  reason: string | null,
  runHistoryLimit: number,
  invokeCtx?: InvokeContext,
): Promise<boolean> {
  const run = row.run!;
  const finished = await inTransaction(
    registry.sites,
    async (tx) => {
      if (!(await recordFinishedRun(tx, registry, row, outcome, reason))) throw new RolledBack(false);
      const cleared = await tx.updateSite({
        crawler: registry.registryName,
        id: row.id,
        expect: { runId: run.id },
        set: { run: null, dueAt: await nextDueAt(tx, registry, row) },
        actor: CRAWL_ACTOR,
      });
      if (!cleared) throw new RolledBack(false);
      await tx.pruneRuns({ crawler: registry.registryName, site: row.id, keep: runHistoryLimit });
      return true;
    },
    invokeCtx,
  );
  if (finished) await sweep(registry, invokeCtx);
  return finished;
}

/** Deletes finished runs' entries in bounded batches. */
export async function sweep(registry: SiteRegistry, invokeCtx?: InvokeContext): Promise<void> {
  for (let batch = 0; batch < 20; batch++) {
    const swept = await inTransaction(
      registry.sites,
      (tx) => tx.sweepEntries({ crawler: registry.registryName, limit: SWEEP_BATCH }),
      invokeCtx,
    );
    if (!swept.more) return;
  }
}

/** Entries that were fetched or decided by a fetch. */
export function crawledOf(counts: RunCounts): number {
  let crawled = 0;
  for (const name of ["handled", "unchanged", "extractionFailed", "identified", "redirected", "httpError", "failed"] as const) {
    crawled += counts[name];
  }
  return crawled;
}

/** A run's counts as `Crawl.RunCounts` reports them. */
export function reportedCounts(run: string, counts: RunCounts): Record<string, unknown> {
  const reported: Record<string, unknown> = { run };
  for (const name of RUN_COUNT_NAMES) reported[name] = counts[name];
  reported.crawled = crawledOf(counts);
  return reported;
}

export { instant };
