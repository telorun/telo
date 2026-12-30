import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { DefinitionReader } from "./definition-reading.js";
import { runView } from "./run-view.js";
import { storedDefinition, type SiteDefinition } from "./site-definition.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { refusalError, type Refusal } from "./site-runs.js";
import { inTransaction } from "./site-store-guard.js";
import { deriveReview, lastRunView, readReview, reviewCatalogs, type ReviewReading } from "./site-views.js";

interface GetSiteManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface GetSiteInputs {
  name: string;
  revision?: unknown;
}

/**
 * One site with a revision's definition — the asked one, else the latest saved;
 * none for a site never saved, such as one only declared in a manifest — its run
 * in progress and last finished run, and its review: a draft waiting, a running
 * or active revision a live build cannot prepare (with each issue), too many
 * pages failing extraction.
 */
class GetSite implements ResourceInstance<GetSiteInputs, Record<string, unknown>> {
  private readonly reader: DefinitionReader;

  constructor(
    private readonly registry: SiteRegistry,
    ctx: ResourceContext,
  ) {
    this.reader = new DefinitionReader(ctx);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: GetSiteInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.registry;
    const { name } = inputs;
    const asked = integerInput(inputs.revision);
    const answer = await inTransaction(
      registry.sites,
      async (tx): Promise<{ view: Record<string, unknown>; stored: SiteDefinition | undefined; reading: ReviewReading } | { refusal: Refusal }> => {
        const row = await tx.site({ crawler: registry.registryName, name });
        if (!row) return { refusal: { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } } };
        const revision = asked ?? (row.latestRevision > 0 ? row.latestRevision : undefined);
        const [stored] =
          revision === undefined ? [] : await tx.revisions({ crawler: registry.registryName, site: row.id, revisions: [revision], limit: 1 });
        if (revision !== undefined && !stored) return { refusal: { code: "ERR_CRAWL_REVISION_NOT_FOUND", data: { name, revision } } };
        const running = row.run ? await tx.run({ crawler: registry.registryName, site: row.id, run: row.run.id }) : undefined;
        return {
          view: {
            site: row.id,
            name: row.name,
            enabled: row.enabled,
            declared: row.declared,
            activeRevision: row.activeRevision,
            latestRevision: row.latestRevision,
            revision: stored ? stored.revision : null,
            currentRun: running ? await runView(tx, registry, running) : null,
            lastRun: await lastRunView(tx, registry, row, true),
          },
          stored: stored && storedDefinition(stored.document),
          reading: await readReview(tx, registry, row),
        };
      },
      invokeCtx,
    );
    if ("refusal" in answer) throw refusalError(registry, answer.refusal);
    const { review, issues, refused } = await deriveReview(registry, answer.reading, await reviewCatalogs(registry, invokeCtx));
    // Read outside the transaction, so that only the store's own failures are the store's. Stored as
    // plain JSON; answered as the shape types it, durations and URLs as values.
    const { definition, unreadableDefinition, mismatches } = answer.stored
      ? this.reader.read(answer.stored)
      : { definition: null, unreadableDefinition: null, mismatches: [] };
    // A verdict on the answered revision already names what keeps it from being read.
    if (!refused.has(answer.view.revision as number)) {
      for (const issue of mismatches) {
        if (!issues.some((known) => known.pointer === issue.pointer && known.code === issue.code)) issues.push(issue);
      }
    }
    return { ...answer.view, definition, unreadableDefinition, review, issues };
  }
}

/** Crawl.GetSite. */
export async function create(resource: GetSiteManifest, ctx: ResourceContext): Promise<GetSite> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new GetSite(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"), ctx);
}
