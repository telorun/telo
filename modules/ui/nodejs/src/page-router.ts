import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import type { AssetFile } from "./composite.js";
import { nameHeld } from "./declared-names.js";
import type { ElementRequest } from "./element.js";
import { isPage, type PageInstance } from "./page-controller.js";
import { isPageLayout, type PageLayoutInstance } from "./page-layout.js";
import { isRouter, offeredNavigation, preparedNavigation, type NavigationConfig, type NavigationOffer, type PreparedNavigation, type RouterInstance } from "./navigation.js";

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
  /** Set by `init()`, which every use follows. */
  private navigation: PreparedNavigation | undefined;

  constructor(
    private readonly resource: PageRouterResource,
    private readonly owner: string,
    private readonly pages: PageInstance[],
    private readonly mounts: { path: string; router: RouterInstance }[],
    private readonly layout: PageLayoutInstance | undefined,
    private readonly ctx: ResourceContext,
  ) {}

  async init(): Promise<void> {
    if (this.resource.navigation != null) this.navigation = await preparedNavigation(this.resource.navigation, this.ctx, this.owner);
  }

  async invoke({ request }: { request?: ElementRequest }, context?: InvokeContext): Promise<RouterAnswer> {
    return {
      pages: this.pages,
      mounts: this.mounts,
      assets: this.navigation?.assets ?? [],
      ...(this.layout === undefined ? {} : { layout: this.layout }),
      ...(request === undefined || this.navigation === undefined ? {} : { navigation: { items: await offeredNavigation(this.navigation, request, context) } }),
    };
  }
}

export async function create(resource: PageRouterResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `Ui.PageRouter '${resource.metadata.name}'`;
  const pages = (resource.pages ?? []).map((entry, index) => nameHeld(ctx.resolveRef(entry, isPage, () => `'pages[${index}]' of ${owner}`, "Ui.Page"), entry, ctx));
  const mounts = (resource.mounts ?? []).map(({ path, router }, index) => ({
    path,
    router: nameHeld(ctx.resolveRef(router, isRouter, () => `'mounts[${index}].router' of ${owner}`, "Ui.Router"), router, ctx),
  }));
  const layout = resource.layout == null ? undefined : ctx.resolveRef(resource.layout, isPageLayout, () => `'layout' of ${owner}`, "Ui.PageLayout");
  return new PageRouter(resource, owner, pages, mounts, layout, ctx);
}
