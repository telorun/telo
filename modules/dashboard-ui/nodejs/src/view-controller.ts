import { isDashboardCatalog } from "@telorun/dashboard";
import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import type { AssetFile, Binding, ElementInstance } from "@telorun/ui";
import type { SpecNode } from "./answer-nodes.js";

interface ViewResource {
  kind: string;
  metadata: { name: string };
  catalog: unknown;
  basePath: string;
  dashboard: Binding;
}

/** Places a dashboard: its nodes are read from the API, and the files they draw with are the page's from the start. */
export const View = {
  create: async ({ kind, metadata, catalog: named, basePath, dashboard }: ViewResource, ctx: ResourceContext): Promise<ResourceInstance & ElementInstance> => {
    const catalog = ctx.resolveRef(named, isDashboardCatalog, () => `${kind} "${metadata.name}": 'catalog'`, "Dashboards.Catalog");
    const fixed = "value" in dashboard;
    const node: SpecNode = {
      type: "fragment",
      url: {
        path: { value: fixed ? `${basePath}/dashboards/${encodeURIComponent(String(dashboard.value))}/view` : `${basePath}/dashboards/{dashboard}/view` },
        pathParams: fixed ? {} : { dashboard },
        queryParams: {},
      },
      fill: false,
    };
    const answer = async (): Promise<{ node: SpecNode; assets: AssetFile[]; delivery: "static" }> => ({ node, assets: await catalog.assets(), delivery: "static" });
    return { invoke: answer };
  },
};
