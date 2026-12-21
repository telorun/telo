import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { runView } from "./run-view.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { inTransaction } from "./site-store-guard.js";
import { refusalError, type Refusal } from "./site-runs.js";

interface GetRunManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

/** One run of one site, finished or in progress, with its counts and failure groups. */
class GetRun implements ResourceInstance<{ name: string; run: string }, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: { name: string; run: string }, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.registry;
    const { name, run } = inputs;
    const answer = await inTransaction(
      registry.sites,
      async (tx): Promise<{ run: Record<string, unknown> } | { refusal: Refusal }> => {
        const row = await tx.site({ crawler: registry.registryName, name });
        if (!row) return { refusal: { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } } };
        const record = await tx.run({ crawler: registry.registryName, site: row.id, run });
        if (!record) return { refusal: { code: "ERR_CRAWL_RUN_NOT_FOUND", data: { name, run } } };
        return { run: await runView(tx, registry, record) };
      },
      invokeCtx,
    );
    if ("refusal" in answer) throw refusalError(registry, answer.refusal);
    return answer.run;
  }
}

/** Crawl.GetRun. */
export async function create(resource: GetRunManifest, ctx: ResourceContext): Promise<GetRun> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new GetRun(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
