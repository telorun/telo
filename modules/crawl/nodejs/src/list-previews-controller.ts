import { integerInput, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { listRequests, previewView } from "./site-requests.js";

const DEFAULT_LIMIT = 25;

interface ListPreviewsInputs {
  name: string;
  cursor?: string;
  limit?: unknown;
}

/** A page of one site's preview requests, newest first, without their results. */
class ListPreviews implements ResourceInstance<ListPreviewsInputs, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ListPreviewsInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
    const page = await listRequests(this.registry, "preview", inputs.name, inputs.cursor, limit, (request) => previewView(request, false), invokeCtx);
    return { previews: page.rows, total: page.total, ...(page.next !== undefined ? { next: page.next } : {}) };
  }
}

/** Crawl.ListPreviews. */
export async function create(resource: { kind: string; metadata: { name: string }; crawler: unknown }, ctx: ResourceContext): Promise<ListPreviews> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ListPreviews(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
