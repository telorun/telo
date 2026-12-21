import { type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { inTransaction, storeUnavailable } from "./site-store-guard.js";
import { beginRun, claimDeclared, refusalError, startRefusal, type Refusal } from "./site-runs.js";

/** Attempts at starting a run when another writer changed the row in between. */
const START_ATTEMPTS = 5;

interface StartRunManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

/**
 * Starts a run of a site — or answers the one in progress — for the crawler's
 * workers to seed and work. Through the same rules as a site crawl: an unknown,
 * disabled or here unrunnable site is refused.
 */
class StartRun implements ResourceInstance<{ name: string }, { run: string }> {
  constructor(private readonly registry: SiteRegistry) {}

  async invoke(inputs: { name: string }, invokeCtx?: InvokeContext): Promise<{ run: string }> {
    return { run: await startOrResume(this.registry, inputs.name, invokeCtx) };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/**
 * The id of the site's run in progress, a new one recorded unseeded when there is
 * none. A site this application declares is claimed first, so a first run of it
 * finds its row.
 */
export async function startOrResume(registry: SiteRegistry, name: string, invokeCtx?: InvokeContext): Promise<string> {
  if (registry.declaredSite(name)) await claimDeclared(registry, invokeCtx);
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt++) {
    const answer = await inTransaction(
      registry.sites,
      async (tx): Promise<{ run: string } | { refusal: Refusal } | undefined> => {
        const row = await tx.site({ crawler: registry.registryName, name, lock: true });
        const refusal = startRefusal(registry, name, row);
        // A run in progress is answered only to the application that may run the site.
        const elsewhere = refusal?.code === "ERR_CRAWL_SITE_NOT_ACTIVE" && refusal.data.reason === "declaredElsewhere";
        if (row?.run && row.enabled && !elsewhere) return { run: row.run.id };
        if (refusal) return { refusal };
        const started = await beginRun(tx, registry, row!, {});
        return started && { run: started.run!.id };
      },
      invokeCtx,
    );
    if (answer && "refusal" in answer) throw refusalError(registry, answer.refusal);
    if (answer) return answer.run;
  }
  throw storeUnavailable(
    `${registry.describe}: site '${name}' changed under ${START_ATTEMPTS} attempts in a row to start its run.`,
    "unreachable",
  );
}

/** Crawl.StartRun. */
export async function create(resource: StartRunManifest, ctx: ResourceContext): Promise<StartRun> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new StartRun(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
