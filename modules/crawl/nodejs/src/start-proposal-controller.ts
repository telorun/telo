import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { proposalInputOf } from "./site-proposal-controller.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { startProposal } from "./site-requests.js";

/** Stores a proposal for a crawler's worker to run, once its input is judged; answers its id, or the id of an equal one running. */
class StartProposal implements ResourceInstance<Parameters<typeof proposalInputOf>[0], { proposal: string }> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: Parameters<typeof proposalInputOf>[0], invokeCtx?: InvokeContext): Promise<{ proposal: string }> {
    return { proposal: await startProposal(this.registry, proposalInputOf(inputs), invokeCtx) };
  }
}

/** Crawl.StartProposal. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<StartProposal> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new StartProposal(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
