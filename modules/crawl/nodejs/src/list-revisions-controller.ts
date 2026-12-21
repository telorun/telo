import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { decodeCursor, encodeCursor } from "./listing-cursor.js";
import { cursorInvalid } from "./run-view.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { refusalError } from "./site-runs.js";
import { inTransaction } from "./site-store-guard.js";

const DEFAULT_LIMIT = 25;

interface ListRevisionsManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface ListRevisionsInputs {
  name: string;
  revisions?: unknown[];
  cursor?: string;
  limit?: unknown;
}

/** A page of one site's saved revisions, newest first. */
class ListRevisions implements ResourceInstance<ListRevisionsInputs, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ListRevisionsInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.registry;
    const { name } = inputs;
    const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
    const asked =
      inputs.revisions === undefined ? undefined : [...new Set(inputs.revisions.map((revision) => integerInput(revision) as number))].sort((a, b) => a - b);
    const subject = ["Crawl.ListRevisions", registry.registryName, name, asked ?? null];
    let before: number | undefined;
    if (inputs.cursor !== undefined) {
      const tail = decodeCursor(subject, inputs.cursor);
      if (typeof tail?.r !== "number" || !Number.isInteger(tail.r)) throw cursorInvalid(registry, `a listing of site '${name}''s revisions`);
      before = tail.r;
    }
    const page = await inTransaction(
      registry.sites,
      async (tx) => {
        const row = await tx.site({ crawler: registry.registryName, name });
        if (!row) return undefined;
        const revisions = await tx.revisions({
          crawler: registry.registryName,
          site: row.id,
          ...(asked ? { revisions: asked } : {}),
          ...(before !== undefined ? { before } : {}),
          limit: limit + 1,
        });
        const shown = revisions.slice(0, limit);
        const last = shown[shown.length - 1];
        return {
          revisions: shown.map((revision) => ({ revision: revision.revision, savedAt: revision.savedAt, savedBy: revision.savedBy })),
          // Revisions are numbered from 1 and never removed while the site lives.
          total: asked ? asked.filter((revision) => revision <= row.latestRevision).length : row.latestRevision,
          ...(revisions.length > limit && last ? { next: encodeCursor(subject, { r: last.revision }) } : {}),
        };
      },
      invokeCtx,
    );
    if (!page) throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } });
    return page;
  }
}

/** Crawl.ListRevisions. */
export async function create(resource: ListRevisionsManifest, ctx: ResourceContext): Promise<ListRevisions> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ListRevisions(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
