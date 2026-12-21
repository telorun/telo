import { defaultClient, isHttpClient } from "@telorun/http-client";
import type { InvokeContext, ResourceContext, ResourceManifest, UrlValue } from "@telorun/sdk";
import { fetchRules } from "./fetch-rules.js";
import type { Rules } from "./rules.js";

interface FetchResource extends ResourceManifest {
  client?: unknown;
  timeout?: number;
  retry?: Record<string, unknown>;
}

/** `Robots.Fetch`: `fetchRules` through the declared client, or a default one. */
export function create(resource: FetchResource, ctx: ResourceContext) {
  const ownRetryAfter = resource.retry?.retryAfter;
  return {
    async invoke({ url, userAgent }: { url: UrlValue; userAgent: string }, invokeCtx?: InvokeContext): Promise<Rules> {
      const client = resource.client
        ? ctx.resolveRef(resource.client, isHttpClient, () => "Robots.Fetch 'client'", "Http.Client")
        : defaultClient(ctx);
      return fetchRules(
        client,
        { url, userAgent },
        {
          timeout: resource.timeout,
          retry: resource.retry,
          ...(ownRetryAfter === undefined ? {} : { retryAfter: (error) => ctx.expandValue(ownRetryAfter, { error }) }),
        },
        invokeCtx,
      );
    },
  };
}
