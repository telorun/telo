import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import type { AssetFile } from "./composite.js";
import { isPage, type PageInstance } from "./page-controller.js";
import { isPageLayout, type PageLayoutInstance } from "./page-layout.js";
import { isRouter, offeredNavigation, preparedNavigation, type NavigationConfig, type NavigationOffer, type PreparedNavigation, type RouterInstance } from "./navigation.js";
import type { PaneRequest } from "./pane.js";

type PageRouterResource = RuntimeResource & {
  pages?: unknown[] | null;
  mounts?: { path: string; router: unknown }[] | null;
  layout?: unknown;
  navigation?: NavigationConfig | null;
};

/** What a router answers: one level of the tree. */
export interface RouterAnswer {
  pages: PageInstance[];
  mounts: { path: string; router: RouterInstance }[];
  assets: AssetFile[];
  layout?: PageLayoutInstance;
  /** Present only for a call carrying a request, and only where the router offers a menu. */
  navigation?: { items: NavigationOffer[] };
}

/** A router holding its pages and mounts, answering them each call; its menu only for a request. */
class PageRouter implements ResourceInstance {
  constructor(
    private readonly pages: PageInstance[],
    private readonly mounts: { path: string; router: RouterInstance }[],
    private readonly layout: PageLayoutInstance | undefined,
    private readonly navigation: PreparedNavigation | undefined,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke({ request }: { request?: PaneRequest }, _context?: InvokeContext): Promise<RouterAnswer> {
    return {
      pages: this.pages,
      mounts: this.mounts,
      assets: this.navigation?.assets ?? [],
      ...(this.layout === undefined ? {} : { layout: this.layout }),
      ...(request === undefined || this.navigation === undefined ? {} : { navigation: { items: offeredNavigation(this.navigation, request, this.ctx) } }),
    };
  }
}

export async function create(resource: PageRouterResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `Ui.PageRouter '${resource.metadata.name}'`;
  const pages = (resource.pages ?? []).map((entry, index) => ctx.resolveRef(entry, isPage, () => `'pages[${index}]' of ${owner}`, "Ui.Page"));
  const mounts = (resource.mounts ?? []).map(({ path, router }, index) => ({
    path,
    router: ctx.resolveRef(router, isRouter, () => `'mounts[${index}].router' of ${owner}`, "Ui.Router"),
  }));
  const layout = resource.layout == null ? undefined : ctx.resolveRef(resource.layout, isPageLayout, () => `'layout' of ${owner}`, "Ui.PageLayout");
  const navigation = resource.navigation == null ? undefined : await preparedNavigation(resource.navigation, ctx, owner);
  return new PageRouter(pages, mounts, layout, navigation, ctx);
}
