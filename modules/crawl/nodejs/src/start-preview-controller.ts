import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { previewInputOf } from "./previewer-controller.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { startPreview } from "./site-requests.js";

/** Stores a preview for a crawler's worker to run, once its definition is judged; answers its id. */
class StartPreview implements ResourceInstance<Parameters<typeof previewInputOf>[0], { preview: string }> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: Parameters<typeof previewInputOf>[0], invokeCtx?: InvokeContext): Promise<{ preview: string }> {
    return { preview: await startPreview(this.registry, previewInputOf(inputs), invokeCtx) };
  }
}

/** Crawl.StartPreview. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<StartPreview> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new StartPreview(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
