import {
  isCancellationError,
  resolveInvocableDispatcher,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { runPrefix } from "./crawl-identity.js";
import { isCrawler, type Crawler } from "./crawler-controller.js";
import { inTransaction } from "./site-store-guard.js";
import { cancelEarlierDead, claimDeclared, DECLARED_RENEW_BELOW_MS, finishRun, markSeeded, refusalError, reportedCounts } from "./site-runs.js";
import { startOrResume } from "./start-run-controller.js";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

interface SiteRunManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
  visit: unknown;
  drain: unknown;
  list: unknown;
  cancel: unknown;
}

/**
 * One site crawl in the calling process: starts or resumes the site's run, seeds
 * it when no one has, drains only the run's prefix of the shared frontier —
 * renewing this application's declared claims meanwhile — then completes the run
 * and answers its counts.
 */
class SiteRun implements ResourceInstance<{ name: string }, Record<string, unknown>> {
  private bound?: { visit: Dispatch; drain: Dispatch; list: Dispatch; cancel: Dispatch };

  constructor(
    private readonly describe: string,
    private readonly resource: SiteRunManifest,
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  private wired() {
    const slot = (name: string) => () => `${this.describe}: '${name}'`;
    this.bound ??= {
      visit: resolveInvocableDispatcher(this.resource.visit, this.ctx, slot("visit")),
      drain: resolveInvocableDispatcher(this.resource.drain, this.ctx, slot("drain")),
      list: resolveInvocableDispatcher(this.resource.list, this.ctx, slot("list")),
      cancel: resolveInvocableDispatcher(this.resource.cancel, this.ctx, slot("cancel")),
    };
    return this.bound;
  }

  async invoke(inputs: { name: string }, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.crawler;
    const name = inputs.name;
    const { visit, drain, list, cancel } = this.wired();
    await registry.publishCatalog(invokeCtx);
    const runId = await startOrResume(registry, name, invokeCtx);
    const row = await inTransaction(registry.sites, (tx) => tx.site({ crawler: registry.registryName, name }), invokeCtx);
    if (!row || row.run?.id !== runId) return this.finished(name, runId, invokeCtx);
    if (row.run.revision === null && !registry.declaredSite(name)) {
      throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_ACTIVE", data: { name, reason: "declaredElsewhere" } });
    }
    if (!row.run.seeded) {
      await cancelEarlierDead(row.id, runId, list, cancel, invokeCtx);
      const seeded = (await visit({ op: "seed", site: row.id, run: runId }, invokeCtx)) as { outcome?: string };
      if (seeded.outcome === "parked") {
        // This application is the one crawling, so a run it cannot prepare is abandoned rather than waited on.
        const stamped = await inTransaction(registry.sites, (tx) => tx.site({ crawler: registry.registryName, id: row.id }), invokeCtx);
        if (stamped?.run?.id === runId) await finishRun(registry, stamped, "abandoned", "unprepared", registry.settings.runHistoryLimit, invokeCtx);
        return this.finished(name, runId, invokeCtx, row.id);
      }
      await markSeeded(registry, row, undefined, invokeCtx);
    }

    const stopRenewing = this.renewDeclared(invokeCtx);
    try {
      await drain({ idPrefix: runPrefix(row.id, runId) }, invokeCtx);
    } finally {
      stopRenewing();
    }

    const current = await inTransaction(registry.sites, (tx) => tx.site({ crawler: registry.registryName, id: row.id }), invokeCtx);
    if (current?.run?.id === runId) {
      await finishRun(registry, current, "completed", null, registry.settings.runHistoryLimit, invokeCtx);
    }
    return this.finished(name, runId, invokeCtx, row.id);
  }

  /** Renews this application's declared claims and this build's catalog while a drain runs, so its sites stay its own. */
  private renewDeclared(invokeCtx?: InvokeContext): () => void {
    let disarm: (() => void) | undefined;
    let stopped = false;
    const arm = () => {
      disarm = this.ctx.clock.schedule(DECLARED_RENEW_BELOW_MS / 2, () => {
        Promise.all([claimDeclared(this.crawler, invokeCtx), this.crawler.publishCatalog(invokeCtx)])
          .catch((error) => {
            if (!isCancellationError(error)) {
              this.ctx.log.warn(`${this.describe}: renewing the declared sites' claims or the catalog failed; the next renewal tries again`, {}, { error });
            }
          })
          .finally(() => {
            if (!stopped) arm();
          });
      }, { background: true });
    };
    arm();
    return () => {
      stopped = true;
      disarm?.();
    };
  }

  /** The finished run's counts, or the refusal its end is. */
  private async finished(name: string, runId: string, invokeCtx?: InvokeContext, siteId?: string): Promise<Record<string, unknown>> {
    const registry = this.crawler;
    const record = await inTransaction(
      registry.sites,
      async (tx) => {
        const id = siteId ?? (await tx.site({ crawler: registry.registryName, name }))?.id;
        return id === undefined ? undefined : tx.run({ crawler: registry.registryName, site: id, run: runId });
      },
      invokeCtx,
    );
    if (!record) throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } });
    if (record.outcome === "abandoned") {
      throw refusalError(registry, { code: "ERR_CRAWL_RUN_ABANDONED", data: { name, run: runId, reason: record.reason ?? "abandoned" } });
    }
    if (record.counts === null) throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } });
    return reportedCounts(runId, record.counts);
  }
}

/** Crawl.SiteRun. */
export async function create(resource: SiteRunManifest, ctx: ResourceContext): Promise<SiteRun> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const crawler = ctx.resolveRef(resource.crawler, isCrawler, () => `${describe}: 'crawler'`, "Crawl.Crawler");
  return new SiteRun(describe, resource, ctx, crawler);
}
