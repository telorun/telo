import { RuntimeError, type ResourceContext } from "@telorun/sdk";
import {
  heldName,
  isPageLayout,
  isRouter,
  pageRouteKey,
  type AssetFile,
  type PageInstance,
  type PageLayoutInstance,
  type PageReading,
  type RouterAnswer,
  type RouterInstance,
} from "@telorun/ui";
import { sha256Hex } from "./asset-store.js";

/** How many hex digits of a place's digest name its layout. */
const LAYOUT_ID_LENGTH = 12;

/** Where the application's own router stands, the first place a layout can be drawn. */
const ROOT_PLACE = "/router";

/** A page at its full address, with the layouts drawing it. */
export interface RoutedPage {
  instance: PageInstance;
  reading: PageReading;
  /** The page's path joined with the prefixes of the mounts above it. */
  address: string;
  /** The ids of the layouts drawing it, outermost first. */
  layouts: string[];
}

/** Where a mounted router stands. */
interface MountedRouter {
  /** Its prefix, `/` for the application's own router. */
  mount: string;
  /** The address of its page at `/`, when it has one. */
  front?: string;
}

/** What a declaration handle names in an application's table. */
export type Placed = { page: string } | { router: MountedRouter };

/** Every page an application serves, at its full address, found by calling each router once with no request. */
export class RouteTable {
  readonly pages: RoutedPage[] = [];
  /** The layouts drawing the pages, by id. */
  readonly layouts = new Map<string, PageLayoutInstance>();
  /** The layouts of the application's own router. */
  rootLayouts: string[] = [];
  /** Every file the routers' navigation can name. */
  readonly assets: AssetFile[] = [];
  private readonly layoutIds = new Map<PageLayoutInstance, string>();
  private readonly handles = new Map<string, Placed>();
  private readonly byInstance = new Map<PageInstance, string>();
  private readonly byAddress = new Map<string, { address: string }>();
  /** The address of each page, and of each router with a page at `/`, by the name it is linked by; null for a name several of them have. */
  private readonly named = new Map<string, string | null>();

  private constructor(
    private readonly ctx: ResourceContext,
    private readonly owner: string,
  ) {}

  static async build(root: RouterInstance, ctx: ResourceContext, owner: string): Promise<RouteTable> {
    if (ctx.declarationHandle === undefined) {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${owner}: this host cannot name a declaration, which resolving the links between pages needs.`,
      );
    }
    const table = new RouteTable(ctx, owner);
    await table.walk(root, "", ROOT_PLACE, []);
    return table;
  }

  /** Where each page and router stands by its `<Module>.<name>`, null for a name several declarations have. */
  get pageAddresses(): Record<string, string | null> {
    return Object.fromEntries(this.named);
  }

  private name(instance: object, address: string): void {
    const name = heldName(instance);
    if (name !== undefined) this.named.set(name, this.named.has(name) ? null : address);
  }

  /** What a declaration handle names, when the application serves it. */
  placed(handle: string): Placed | undefined {
    return this.handles.get(handle);
  }

  /** The page standing at `instance`, when a router holds it. */
  routed(instance: PageInstance): RoutedPage | undefined {
    return this.pages.find((page) => page.instance === instance);
  }

  /** The id of the layout `layout` names: a digest of the place of the first router drawing it, so every replica reads the same one. */
  private layoutOf(layout: PageLayoutInstance, place: string): string {
    const known = this.layoutIds.get(layout);
    if (known !== undefined) return known;
    const id = sha256Hex(`${place}/layout`).slice(0, LAYOUT_ID_LENGTH);
    this.layoutIds.set(layout, id);
    this.layouts.set(id, layout);
    return id;
  }

  private async walk(router: RouterInstance, prefix: string, place: string, outer: string[]): Promise<void> {
    const answer = (await router.invoke({})) as RouterAnswer;
    const layouts = answer.layout === undefined ? outer : [...outer, this.layoutOf(this.layoutInstance(answer.layout, place), place)];
    if (place === ROOT_PLACE) this.rootLayouts = layouts;
    this.assets.push(...answer.assets);
    const mounted: MountedRouter = { mount: prefix === "" ? "/" : prefix };
    for (const page of answer.pages) {
      const reading = page.snapshot();
      const address = prefix === "" || reading.path !== "/" ? prefix + reading.path : prefix;
      const placedAt = this.byInstance.get(page);
      if (placedAt !== undefined) {
        throw new RuntimeError(
          "ERR_UI_PAGE_ROUTED_TWICE",
          `${this.owner}: the page at '${placedAt}' also stands at '${address}'. A page has one address: mount the router once, or declare the feature a second time.`,
        );
      }
      const key = pageRouteKey(address);
      const other = this.byAddress.get(key);
      if (other !== undefined) {
        throw new RuntimeError(
          "ERR_UI_PAGE_PATH_DUPLICATE",
          `${this.owner}: two pages answer '${other.address}'${other.address === address ? "" : ` and '${address}', which differ only in the names of their variables`}. Give each page an address of its own.`,
        );
      }
      this.byInstance.set(page, address);
      this.byAddress.set(key, { address });
      this.pages.push({ instance: page, reading, address, layouts });
      this.assets.push(...reading.assets);
      this.handles.set(this.ctx.declarationHandle!(page), { page: address });
      this.name(page, address);
      if (reading.path === "/") mounted.front = address;
    }
    this.handles.set(this.ctx.declarationHandle!(router), { router: mounted });
    if (mounted.front !== undefined) this.name(router, mounted.front);
    for (const [index, mount] of answer.mounts.entries()) {
      if (!isRouter(mount.router)) {
        throw new RuntimeError("ERR_REF_UNRESOLVED", `${this.owner}: 'mounts[${index}].router' of a router is no router.`);
      }
      await this.walk(mount.router, prefix + (mount.path === "/" ? "" : mount.path), `${place}/mounts/${index}/router`, layouts);
    }
  }

  private layoutInstance(layout: unknown, place: string): PageLayoutInstance {
    return this.ctx.resolveRef(layout, isPageLayout, () => `the layout of the router at '${place}' of ${this.owner}`, "Ui.PageLayout");
  }
}
