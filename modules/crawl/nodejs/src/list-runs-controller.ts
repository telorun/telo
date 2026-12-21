import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { cursorInvalid, decodeRunCursor, encodeRunCursor, runView } from "./run-view.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { inTransaction } from "./site-store-guard.js";
import { refusalError } from "./site-runs.js";

const DEFAULT_LIMIT = 25;

interface ListRunsManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface ListRunsInputs {
  name: string;
  cursor?: string;
  limit?: unknown;
}

/** A page of one site's runs, newest first, the run in progress included. */
class ListRuns implements ResourceInstance<ListRunsInputs, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ListRunsInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.registry;
    const name = inputs.name;
    const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
    const before = inputs.cursor === undefined ? undefined : decodeRunCursor(registry, name, inputs.cursor);
    if (inputs.cursor !== undefined && !before) throw cursorInvalid(registry, `a listing of site '${name}''s runs`);
    const page = await inTransaction(
      registry.sites,
      async (tx) => {
        const row = await tx.site({ crawler: registry.registryName, name });
        if (!row) return undefined;
        const runs = await tx.runs({ crawler: registry.registryName, site: row.id, ...(before ? { before } : {}), limit: limit + 1 });
        const shown = runs.slice(0, limit);
        const last = shown[shown.length - 1];
        const views: Record<string, unknown>[] = [];
        for (const record of shown) views.push(await runView(tx, registry, record));
        return {
          runs: views,
          total: await tx.countRuns({ crawler: registry.registryName, site: row.id }),
          ...(runs.length > limit && last ? { next: encodeRunCursor(registry, name, { startedAt: last.startedAt, run: last.id }) } : {}),
        };
      },
      invokeCtx,
    );
    if (!page) throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } });
    return page;
  }
}

/** Crawl.ListRuns. */
export async function create(resource: ListRunsManifest, ctx: ResourceContext): Promise<ListRuns> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ListRuns(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
