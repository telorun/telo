import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { previewView, readRequest } from "./site-requests.js";

/** One preview request: its state, its result once completed, its failure once failed. */
class GetPreview implements ResourceInstance<{ preview: string }, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: { preview: string }, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    return previewView(await readRequest(this.registry, "preview", inputs.preview, invokeCtx), true);
  }
}

/** Crawl.GetPreview. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<GetPreview> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new GetPreview(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
