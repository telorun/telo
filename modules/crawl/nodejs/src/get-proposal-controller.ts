import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { proposalDetail, readRequest } from "./site-requests.js";

/** One proposal request: its state, the draft it saved with the site's review now and the pages it was verified on, or its failure. */
class GetProposal implements ResourceInstance<{ proposal: string }, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: { proposal: string }, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    return proposalDetail(this.registry, await readRequest(this.registry, "proposal", inputs.proposal, invokeCtx), invokeCtx);
  }
}

/** Crawl.GetProposal. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<GetProposal> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new GetProposal(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
