import type { InvokeContext } from "@telorun/sdk";
import { runView } from "./run-view.js";
import type { Catalog } from "./site-catalog.js";
import { storedDefinition, type Issue } from "./site-definition.js";
import type { SiteRegistry } from "./site-registry.js";
import type { RunCounts, SiteStoreTransaction, StoredRevision, StoredSite } from "./site-store-contract.js";

export type ReviewReason = "draft" | "invalid" | "extractionFailing";

/** What a site's review is derived from, read in one transaction. */
export interface ReviewReading {
  row: StoredSite;
  /** The saved revisions the site runs or is to run: the active one and the one its run is pinned to. */
  running: StoredRevision[];
  /** The newest run that completed. */
  lastCompleted: RunCounts | undefined;
}

/** Reads, inside `tx`, what `row`'s review is derived from. */
export async function readReview(tx: SiteStoreTransaction, registry: SiteRegistry, row: StoredSite): Promise<ReviewReading> {
  const wanted = new Set<number>();
  if (row.activeRevision !== null) wanted.add(row.activeRevision);
  if (row.run?.revision !== null && row.run?.revision !== undefined) wanted.add(row.run.revision);
  const running = wanted.size > 0 ? await tx.revisions({ crawler: registry.registryName, site: row.id, revisions: [...wanted] }) : [];
  const last = await tx.lastCompletedRun({ crawler: registry.registryName, site: row.id, outcomes: ["completed"] });
  return { row, running, lastCompleted: last?.counts ?? undefined };
}

/** Whether more than `ratio` of a run's worked pages failed extraction. */
function extractionFailing(counts: RunCounts | undefined, ratio: number | undefined): boolean {
  if (!counts || ratio === undefined) return false;
  const pages = counts.handled + counts.extractionFailed;
  return pages > 0 && counts.extractionFailed / pages > ratio;
}

/**
 * Why a site needs review, and the issues of each saved revision it runs or is
 * to run that a live build of its crawler cannot prepare. `catalogs` undefined —
 * no crawler ever published one — judges no revision. `refused` holds the revisions
 * a build cannot prepare.
 */
export async function deriveReview(
  registry: SiteRegistry,
  reading: ReviewReading,
  catalogs: readonly Catalog[] | undefined,
): Promise<{ review: ReviewReason[]; issues: Issue[]; refused: ReadonlySet<number> }> {
  const { row, running, lastCompleted } = reading;
  const review: ReviewReason[] = [];
  const active = row.activeRevision ?? 0;
  if (row.latestRevision > active || (!row.declared && row.activeRevision === null)) review.push("draft");
  const issues: Issue[] = [];
  const refused = new Set<number>();
  if (catalogs) {
    for (const revision of running) {
      const verdict = await registry.judge.verdict(storedDefinition(revision.document), catalogs);
      if (verdict.length > 0) refused.add(revision.revision);
      for (const issue of verdict) {
        if (!issues.some((known) => known.pointer === issue.pointer && known.code === issue.code)) issues.push(issue);
      }
    }
  }
  if (issues.length > 0) review.push("invalid");
  const activeRevision = running.find((revision) => revision.revision === row.activeRevision);
  const activeDefinition = activeRevision && storedDefinition(activeRevision.document);
  const ratio = row.declared
    ? registry.declaredSite(row.name)?.maxExtractionFailureRatio
    : ((activeDefinition?.review as { maxExtractionFailureRatio?: number } | undefined)?.maxExtractionFailureRatio ?? undefined);
  if (extractionFailing(lastCompleted, ratio)) review.push("extractionFailing");
  return { review, issues, refused };
}

/** The run in progress on `row` as a summary names it. */
export function currentRunSummary(row: StoredSite): Record<string, unknown> | null {
  return row.run ? { run: row.run.id, revision: row.run.revision, startedAt: row.run.startedAt } : null;
}

/** The newest finished run of `row`, as `Crawl.Run`; examples left out when `examples` is false. */
export async function lastRunView(
  tx: SiteStoreTransaction,
  registry: SiteRegistry,
  row: StoredSite,
  examples: boolean,
): Promise<Record<string, unknown> | null> {
  const last = await tx.lastCompletedRun({ crawler: registry.registryName, site: row.id });
  return last ? runView(tx, registry, last, examples) : null;
}

/** The catalogs a review judges against, read once for a whole answer. */
export function reviewCatalogs(registry: SiteRegistry, invokeCtx?: InvokeContext): Promise<Catalog[] | undefined> {
  return registry.judge.catalogs(invokeCtx);
}
