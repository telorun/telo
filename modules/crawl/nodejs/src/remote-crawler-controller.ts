import type { ResourceContext, ResourceInstance, TextRecord } from "@telorun/sdk";
import type { PreparedSite } from "./declared-site.js";
import type { Catalog } from "./site-catalog.js";
import { SiteJudge } from "./site-judge.js";
import { claimRegistryName, declaredDisplayMessage, SITE_REGISTRY, type SiteRegistry } from "./site-registry.js";
import { isCrawlSiteStore, type CrawlSiteStore } from "./site-store-contract.js";

interface RemoteCrawlerManifest {
  kind: string;
  metadata: { name: string };
  name: string;
  sites: unknown;
}

/**
 * A crawler another application runs, reached through the site store both
 * share. It declares no site and runs nothing; a saved site is judged against
 * the catalogs the crawler's builds publish.
 */
class RemoteCrawler implements ResourceInstance, SiteRegistry {
  readonly [SITE_REGISTRY] = true as const;
  readonly judge: SiteJudge;
  private readonly identity = Symbol("remote crawler");

  constructor(
    readonly describe: string,
    private readonly ctx: ResourceContext,
    readonly registryName: string,
    readonly sites: CrawlSiteStore,
  ) {
    this.judge = new SiteJudge(ctx, describe, registryName, sites, () => undefined);
  }

  init() {
    return this.ctx.effect("crawler name claim", async () => ({
      result: undefined,
      inverse: claimRegistryName(this.sites, this.registryName, this.identity, this.describe),
    }));
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  declaredSite(): PreparedSite | undefined {
    return undefined;
  }

  declaredNames(): string[] {
    return [];
  }

  ownCatalog(): Catalog | undefined {
    return undefined;
  }

  displayMessage(code: string, data: unknown): TextRecord {
    return declaredDisplayMessage(this.ctx, this.describe, code, data);
  }
}

/** Crawl.RemoteCrawler. */
export async function create(resource: RemoteCrawlerManifest, ctx: ResourceContext): Promise<RemoteCrawler> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const sites = ctx.resolveRef(resource.sites, isCrawlSiteStore, () => `${describe}: 'sites'`, "Crawl.SiteStore");
  return new RemoteCrawler(describe, ctx, resource.name, sites);
}
