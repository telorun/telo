import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { recordFinishedRun, refusalError, span, sweep, type Refusal } from "./site-runs.js";
import { inTransaction, RolledBack, storeUnavailable } from "./site-store-guard.js";
import type { Actor } from "./site-store-contract.js";

/** Attempts at the write when another writer changed the row in between. */
const WRITE_ATTEMPTS = 5;

interface ActivateSiteManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface ActivateSiteInputs {
  actor: Actor;
  name: string;
  revision: unknown;
}

interface ActivateSiteResult {
  site: string;
  revision: number;
  changed: boolean;
}

/**
 * Makes one saved revision the one a site's runs use, in one transaction: a run
 * of another configuration in progress is recorded `abandoned` (`replaced`) and
 * cleared, and an enabled site with no run left is due at once. A site a running
 * application declares is read-only.
 */
class ActivateSite implements ResourceInstance<ActivateSiteInputs, ActivateSiteResult> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ActivateSiteInputs, invokeCtx?: InvokeContext): Promise<ActivateSiteResult> {
    const registry = this.registry;
    const { actor, name } = inputs;
    const revision = integerInput(inputs.revision)!;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const answer = await inTransaction(
        registry.sites,
        async (tx): Promise<{ result: ActivateSiteResult; abandoned: boolean } | { refusal: Refusal } | undefined> => {
          const row = await tx.site({ crawler: registry.registryName, name, lock: true });
          if (!row) return { refusal: { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } } };
          if (row.declared) return { refusal: { code: "ERR_CRAWL_SITE_READ_ONLY", data: { name } } };
          if (revision > row.latestRevision) return { refusal: { code: "ERR_CRAWL_REVISION_NOT_FOUND", data: { name, revision } } };
          if (row.activeRevision === revision) return { result: { site: row.id, revision, changed: false }, abandoned: false };
          const replaced = row.run !== null && row.run.revision !== revision;
          const abandoned = replaced && (await recordFinishedRun(tx, registry, row, "abandoned", "replaced"));
          const idle = row.run === null || replaced;
          const updated = await tx.updateSite({
            crawler: registry.registryName,
            id: row.id,
            expect: { activeRevision: row.activeRevision, runId: row.run?.id ?? null, declared: false },
            set: {
              activeRevision: revision,
              ...(replaced ? { run: null } : {}),
              ...(idle && row.enabled ? { dueAt: { in: span(0) } } : {}),
            },
            actor,
          });
          if (!updated) throw new RolledBack(undefined);
          return { result: { site: row.id, revision, changed: true }, abandoned };
        },
        invokeCtx,
      );
      if (answer && "refusal" in answer) throw refusalError(registry, answer.refusal);
      if (answer) {
        if (answer.abandoned) await sweep(registry, invokeCtx);
        return answer.result;
      }
    }
    throw storeUnavailable(
      `${registry.describe}: site '${name}' changed under ${WRITE_ATTEMPTS} attempts in a row to activate revision ${revision}.`,
      "unreachable",
    );
  }
}

/** Crawl.ActivateSite. */
export async function create(resource: ActivateSiteManifest, ctx: ResourceContext): Promise<ActivateSite> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ActivateSite(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
