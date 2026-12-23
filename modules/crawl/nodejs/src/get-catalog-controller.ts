import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { catalogKeys, handlerRecord } from "./site-catalog.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";

/**
 * What every build of a crawler the store holds live offers saved sites — plus
 * this process's own — or the latest one published when none is live: the keys
 * all of them hold, each handler with the record it takes.
 */
class GetCatalog implements ResourceInstance<Record<string, never>, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: Record<string, never>, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const catalogs = await this.registry.judge.catalogs(invokeCtx);
    if (!catalogs) throw this.registry.judge.unavailable();
    const [first, ...rest] = catalogs;
    const common = (map: "handlers" | "linkFilters" | "credentials" | "clients" | "renderers" | "proposers") =>
      catalogKeys(first!, map).filter((key) => rest.every((catalog) => catalogKeys(catalog, map).includes(key)));
    return {
      handlers: Object.fromEntries(common("handlers").map((key) => [key, { record: handlerRecord(first!.document.handlers[key]) }])),
      linkFilters: common("linkFilters"),
      credentials: common("credentials"),
      clients: common("clients"),
      renderers: common("renderers"),
      proposers: common("proposers"),
    };
  }
}

/** Crawl.GetCatalog. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<GetCatalog> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new GetCatalog(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
