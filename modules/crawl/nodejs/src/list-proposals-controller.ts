import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { listRequests, proposalView } from "./site-requests.js";

const DEFAULT_LIMIT = 25;

interface ListProposalsInputs {
  name?: string;
  cursor?: string;
  limit?: unknown;
}

/** A page of a crawler's proposal requests, or one site's, newest first. */
class ListProposals implements ResourceInstance<ListProposalsInputs, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ListProposalsInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
    const page = await listRequests(this.registry, "proposal", inputs.name, inputs.cursor, limit, proposalView, invokeCtx);
    return { proposals: page.rows, total: page.total, ...(page.next !== undefined ? { next: page.next } : {}) };
  }
}

/** Crawl.ListProposals. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<ListProposals> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ListProposals(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
