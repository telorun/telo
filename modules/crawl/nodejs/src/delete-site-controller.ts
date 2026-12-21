import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { refusalError, type Refusal } from "./site-runs.js";
import { inTransaction, RolledBack, storeUnavailable } from "./site-store-guard.js";

/** Attempts at the delete when another writer changed the row in between. */
const WRITE_ATTEMPTS = 5;

interface DeleteSiteManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface DeleteSiteInputs {
  name: string;
  expectedRevision?: unknown;
}

/**
 * Deletes a site with its revisions, runs, failures, entries and files in one
 * transaction; its pending frontier entries then settle `skipped`. A site a
 * running application declares is read-only.
 */
class DeleteSite implements ResourceInstance<DeleteSiteInputs, { site: string }> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: DeleteSiteInputs, invokeCtx?: InvokeContext): Promise<{ site: string }> {
    const registry = this.registry;
    const { name } = inputs;
    const expected = integerInput(inputs.expectedRevision);
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const answer = await inTransaction(
        registry.sites,
        async (tx): Promise<{ site: string } | { refusal: Refusal } | undefined> => {
          const row = await tx.site({ crawler: registry.registryName, name, lock: true });
          if (!row) return { refusal: { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } } };
          if (row.declared) return { refusal: { code: "ERR_CRAWL_SITE_READ_ONLY", data: { name } } };
          if (expected !== undefined && row.latestRevision !== expected) {
            return { refusal: { code: "ERR_CRAWL_REVISION_CONFLICT", data: { name, expected, latest: row.latestRevision } } };
          }
          const deleted = await tx.deleteSite({
            crawler: registry.registryName,
            id: row.id,
            expect: { latestRevision: row.latestRevision, declared: false },
          });
          if (!deleted) throw new RolledBack(undefined);
          return { site: row.id };
        },
        invokeCtx,
      );
      if (answer && "refusal" in answer) throw refusalError(registry, answer.refusal);
      if (answer) return answer;
    }
    throw storeUnavailable(
      `${registry.describe}: site '${name}' changed under ${WRITE_ATTEMPTS} attempts in a row to delete it.`,
      "unreachable",
    );
  }
}

/** Crawl.DeleteSite. */
export async function create(resource: DeleteSiteManifest, ctx: ResourceContext): Promise<DeleteSite> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new DeleteSite(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
