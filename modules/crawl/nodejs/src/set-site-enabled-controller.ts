import { type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { inTransaction, RolledBack, storeUnavailable } from "./site-store-guard.js";
import type { Actor } from "./site-store-contract.js";
import { claimDeclared, recordFinishedRun, refusalError, span, sweep } from "./site-runs.js";

/** Attempts at the write when another writer changed the row in between. */
const WRITE_ATTEMPTS = 5;

interface SetSiteEnabledManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface SetSiteEnabledInputs {
  actor: Actor;
  name: string;
  enabled: boolean;
}

interface SetSiteEnabledResult {
  site: string;
  enabled: boolean;
  changed: boolean;
}

/**
 * Enables or disables a site, declared or stored, from any application on its
 * store. Disabling is one transaction: the run in progress is recorded
 * `abandoned` (`disabled`) with its counts so far and cleared from the site with
 * its due instant, so every later delivery of it settles `skipped`. Enabling
 * makes the site due at once. A declared claim never changes `enabled`.
 */
class SetSiteEnabled implements ResourceInstance<SetSiteEnabledInputs, SetSiteEnabledResult> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: SetSiteEnabledInputs, invokeCtx?: InvokeContext): Promise<SetSiteEnabledResult> {
    const registry = this.registry;
    const { actor, name, enabled } = inputs;
    // A site this application declares has its row once it is claimed.
    if (registry.declaredSite(name)) await claimDeclared(registry, invokeCtx);
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const answer = await inTransaction(
        registry.sites,
        async (tx): Promise<{ result: SetSiteEnabledResult; abandoned: boolean } | "missing" | undefined> => {
          const row = await tx.site({ crawler: registry.registryName, name, lock: true });
          if (!row) return "missing";
          if (row.enabled === enabled) return { result: { site: row.id, enabled, changed: false }, abandoned: false };
          const abandoned = !enabled && row.run !== null && (await recordFinishedRun(tx, registry, row, "abandoned", "disabled"));
          const updated = await tx.updateSite({
            crawler: registry.registryName,
            id: row.id,
            expect: { enabled: row.enabled, runId: row.run?.id ?? null },
            set: enabled ? { enabled: true, dueAt: { in: span(0) } } : { enabled: false, dueAt: null, run: null },
            actor,
          });
          if (!updated) throw new RolledBack(undefined);
          return { result: { site: row.id, enabled, changed: true }, abandoned };
        },
        invokeCtx,
      );
      if (answer === "missing") throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } });
      if (answer) {
        if (answer.abandoned) await sweep(registry, invokeCtx);
        return answer.result;
      }
    }
    throw storeUnavailable(
      `${registry.describe}: site '${name}' changed under ${WRITE_ATTEMPTS} attempts in a row to set whether it is enabled.`,
      "unreachable",
    );
  }
}

/** Crawl.SetSiteEnabled. */
export async function create(resource: SetSiteEnabledManifest, ctx: ResourceContext): Promise<SetSiteEnabled> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new SetSiteEnabled(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
