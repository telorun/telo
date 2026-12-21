import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { decodeCursor, encodeCursor } from "./listing-cursor.js";
import { cursorInvalid } from "./run-view.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { inTransaction } from "./site-store-guard.js";
import { currentRunSummary, deriveReview, lastRunView, readReview, reviewCatalogs, type ReviewReading } from "./site-views.js";

const DEFAULT_LIMIT = 25;

interface ListSitesManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface ListSitesInputs {
  names?: string[];
  cursor?: string;
  limit?: unknown;
}

/** A page of a crawler's sites by name, each summarized with its review. */
class ListSites implements ResourceInstance<ListSitesInputs, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ListSitesInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.registry;
    const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
    const names = inputs.names === undefined ? undefined : [...new Set(inputs.names)].sort();
    const subject = ["Crawl.ListSites", registry.registryName, names ?? null];
    let after: string | undefined;
    if (inputs.cursor !== undefined) {
      const tail = decodeCursor(subject, inputs.cursor);
      if (typeof tail?.n !== "string") throw cursorInvalid(registry, "this listing of sites");
      after = tail.n;
    }
    const page = await inTransaction(
      registry.sites,
      async (tx) => {
        const rows = await tx.sites({ crawler: registry.registryName, ...(names ? { names } : {}), ...(after !== undefined ? { after } : {}), limit: limit + 1 });
        const shown = rows.slice(0, limit);
        const entries: { summary: Record<string, unknown>; reading: ReviewReading }[] = [];
        for (const row of shown) {
          entries.push({
            summary: {
              site: row.id,
              name: row.name,
              enabled: row.enabled,
              declared: row.declared,
              activeRevision: row.activeRevision,
              latestRevision: row.latestRevision,
              currentRun: currentRunSummary(row),
              lastRun: await lastRunView(tx, registry, row, false),
            },
            reading: await readReview(tx, registry, row),
          });
        }
        const last = shown[shown.length - 1];
        return {
          entries,
          total: await tx.countSites({ crawler: registry.registryName, ...(names ? { names } : {}) }),
          next: rows.length > limit && last ? encodeCursor(subject, { n: last.name }) : undefined,
        };
      },
      invokeCtx,
    );
    const catalogs = page.entries.length > 0 ? await reviewCatalogs(registry, invokeCtx) : undefined;
    const sites: Record<string, unknown>[] = [];
    for (const entry of page.entries) {
      sites.push({ ...entry.summary, review: (await deriveReview(registry, entry.reading, catalogs)).review });
    }
    return { sites, total: page.total, ...(page.next ? { next: page.next } : {}) };
  }
}

/** Crawl.ListSites. */
export async function create(resource: ListSitesManifest, ctx: ResourceContext): Promise<ListSites> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ListSites(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
