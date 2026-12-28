import { getRefIdentity, type InvokeContext, type ResourceContext, type ResourceInstance, type RuntimeResource, type TextRecord } from "@telorun/sdk";
import type { AssetRef } from "./browser-entry-assets.js";
import type { AssetFile } from "./composite.js";
import type { DestinationSpec } from "./destination.js";
import type { ElementRequest } from "./element.js";
import type { NavigationOffer } from "./navigation-entry.js";

export type { NavigationOffer };
import { prepareEntries, type PreparedEntries } from "./prepared-entries.js";
import { drawerSpec, isSurface, type SurfaceSpec } from "./surface-spec.js";

/** How a navigation tree is drawn, as a renderer receives it. */
export type NavigationPlacementSpec = { type: string } & Record<string, unknown>;

interface NavigationPlacementInstance {
  provide(): Promise<NavigationPlacementSpec>;
}

export const isNavigationPlacement = (candidate: unknown): candidate is NavigationPlacementInstance =>
  typeof (candidate as NavigationPlacementInstance | null)?.provide === "function";

/** What a placement kind may be declared with. A member holding nothing is one left out. */
type PlacementResource = RuntimeResource & {
  compact?: unknown;
  surface?: unknown;
  visible?: number | bigint | null;
};

/** The overlay a placement names, else `fallback`. */
const overlayOf = async (surface: unknown, fallback: SurfaceSpec, ctx: ResourceContext, owner: string): Promise<SurfaceSpec> =>
  surface == null ? fallback : await ctx.resolveRef(surface, isSurface, () => `'surface' of ${owner}`, "Ui.Overlay").provide();

/** The whole tree behind a menu button, in the surface the button opens: a
 *  drawer from the start edge when none is named. */
export const overlayNavigation = async (surface: unknown, ctx: ResourceContext, owner: string): Promise<NavigationPlacementSpec> => ({
  type: "overlay",
  surface: await overlayOf(surface, drawerSpec({ side: "start" }), ctx, owner),
});

/** The placement a narrow viewport uses instead: the one named, else the menu
 *  button opening a drawer from the start edge. */
const compactNavigation = async (compact: unknown, ctx: ResourceContext, owner: string) =>
  compact == null
    ? await overlayNavigation(undefined, ctx, owner)
    : await ctx
        .resolveRef(compact, isNavigationPlacement, () => `'compact' of ${owner}`, "Ui.CompactNavigationPlacement")
        .provide();

/** The tree in the header, and what replaces it on a narrow viewport. */
export const headerNavigation = async (
  compact: unknown,
  ctx: ResourceContext,
  owner: string,
): Promise<NavigationPlacementSpec> => ({ type: "header", compact: await compactNavigation(compact, ctx, owner) });

/** The top-level entries as tabs along the bottom edge, at most `visible` of
 *  them; a group, or More, opens in a bottom sheet unless another surface is named. */
export const tabBarNavigation = async (resource: PlacementResource, ctx: ResourceContext, owner: string): Promise<NavigationPlacementSpec> => ({
  type: "tab-bar",
  visible: resource.visible == null ? 5 : Number(resource.visible),
  surface: await overlayOf(resource.surface, drawerSpec({ side: "bottom" }), ctx, owner),
});

const placementController = (kind: string, provide: (resource: PlacementResource, ctx: ResourceContext, owner: string) => Promise<NavigationPlacementSpec>) => ({
  async create(resource: PlacementResource, ctx: ResourceContext): Promise<ResourceInstance> {
    const owner = `${kind} '${resource.metadata.name}'`;
    return { provide: () => provide(resource, ctx, owner) };
  },
});

export const HeaderNavigationController = placementController("Ui.HeaderNavigation", (resource, ctx, owner) =>
  headerNavigation(resource.compact, ctx, owner),
);
export const OverlayNavigationController = placementController("Ui.OverlayNavigation", (resource, ctx, owner) =>
  overlayNavigation(resource.surface, ctx, owner),
);
export const TabBarNavigationController = placementController("Ui.TabBarNavigation", tabBarNavigation);

/** The `Ui.Navigation` record as written: its entries, each a reference to a `Ui.NavigationEntry` or one declared in place. */
export interface NavigationConfig {
  items: unknown[];
}

/** An entry as a renderer receives it: a page by its path, a link by its destination, every text a record,
 *  its icon, when it has one, as the address of the glyph's file, and its key —
 *  the slug of the source text it was written with, under its group's key and
 *  `/` — which names it in a stored or addressed state.
 *  A page named by reference holds its declaration until the application
 *  delivers the document, which replaces it with the page's path. */
export type NavigationEntrySpec =
  | { type: "page"; key: string; path: string; text: TextRecord; icon?: AssetRef }
  | { type: "page"; key: string; declaration: string; name?: string; page?: string; text: TextRecord; icon?: AssetRef }
  | { type: "link"; key: string; to: DestinationSpec; text: TextRecord; icon?: AssetRef }
  | { type: "group"; key: string; text: TextRecord; items: NavigationEntrySpec[]; icon?: AssetRef };

/** What a router is invoked with and answers of its menu; the rest of its answer is the application's to read. */
export interface RouterInstance extends ResourceInstance {
  invoke(inputs: { request?: ElementRequest }, context?: InvokeContext): Promise<{ navigation?: { items: NavigationOffer[] } }>;
}

export const isRouter = (candidate: unknown): candidate is RouterInstance =>
  typeof (candidate as RouterInstance | null)?.invoke === "function";

/** A menu entry as a router offers it: the router it draws, still to be asked. */
export type MenuOffer = Extract<NavigationOffer, { type: "menu" }>;

/** A navigation prepared once: its entries, which a request delivers, and the files of their glyphs. */
export interface PreparedNavigation {
  entries: PreparedEntries;
  assets: AssetFile[];
}

/**
 * A navigation tree as a navigation pane draws it, every default filled: each
 * entry prepared where it is placed — a page entry names its page's
 * declaration and takes its title unless it says otherwise, both read off the
 * declaration, so a page is named and never held. An entry naming an icon
 * carries the address of its file, which joins `assets`. Called from `init()`
 * on, never from `create()`.
 */
export async function preparedNavigation(declared: NavigationConfig, ctx: ResourceContext, owner: string, at = "/navigation/items"): Promise<PreparedNavigation> {
  const entries = await prepareEntries(declared.items, { at, where: `${owner} ${at.slice(1).replace(/\//g, ".")}` }, ctx);
  return { entries, assets: entries.assets };
}

/** The entries `prepared` offers `request`: each entry whose `when` is false left out, and a group none of whose entries is delivered left out with it, each menu naming its router still to be drawn. */
export function offeredNavigation(prepared: PreparedNavigation, request: ElementRequest | null, context?: InvokeContext): Promise<NavigationOffer[]> {
  return prepared.entries.deliver({ request }, context);
}

/** What each router answered the document being drawn, by request: a router is asked once per document. */
const asked = new WeakMap<object, Map<RouterInstance, ReturnType<RouterInstance["invoke"]>>>();

/** The name a refusal gives a router. */
const routerName = (router: RouterInstance): string => {
  const identity = getRefIdentity(router);
  return identity ? `${identity.kind}/${identity.name}` : "a router";
};

const withKeyPrefix = (entries: NavigationEntrySpec[], prefix: string): NavigationEntrySpec[] =>
  entries.map((entry) =>
    entry.type === "group"
      ? { ...entry, key: `${prefix}${entry.key}`, items: withKeyPrefix(entry.items, prefix) }
      : { ...entry, key: `${prefix}${entry.key}` },
  );

/**
 * The entries one request is drawn, every menu replaced by an ordinary group
 * of the named router's own navigation: keyed by the menu's key, `/` and the
 * entry's key within the router, whichever entries are withheld. A router is
 * asked once per request however many menus name it; one met again while its
 * own menu is being drawn, a router with no navigation, an empty menu and a
 * group left with nothing are left out. Where there is no request a menu has
 * nothing to ask with and is left out.
 */
export async function drawnNavigation(
  offered: NavigationOffer[],
  request: ElementRequest | null,
  ctx: ResourceContext,
  owner: string,
  invokeContext?: InvokeContext,
  within: RouterInstance[] = [],
): Promise<NavigationEntrySpec[]> {
  const drawn: NavigationEntrySpec[] = [];
  for (const entry of offered) {
    if (entry.type === "group") {
      const items = await drawnNavigation(entry.items, request, ctx, owner, invokeContext, within);
      if (items.length > 0) drawn.push({ ...entry, items });
    } else if (entry.type === "menu") {
      if (request === null || within.includes(entry.router)) continue;
      let answers = asked.get(request);
      if (answers === undefined) asked.set(request, (answers = new Map()));
      let answer = answers.get(entry.router);
      if (answer === undefined) answers.set(entry.router, (answer = entry.router.invoke({ request }, invokeContext)));
      const navigation = (await answer).navigation;
      if (navigation === undefined) {
        ctx.log.error("A menu entry names a router that offers no navigation and is left out", {
          code: "ERR_UI_ROUTER_NAVIGATION_MISSING",
          message: `${owner}: the menu entry '${entry.text.text}' names ${routerName(entry.router)}, which offers no navigation.`,
        });
        continue;
      }
      const items = await drawnNavigation(navigation.items, request, ctx, owner, invokeContext, [...within, entry.router]);
      if (items.length > 0) drawn.push({ type: "group", key: entry.key, text: entry.text, items: withKeyPrefix(items, `${entry.key}/`), ...(entry.icon === undefined ? {} : { icon: entry.icon }) });
    } else drawn.push(entry);
  }
  return drawn;
}

/** The navigation a pane draws for `request`, null where the pane is resolved once, at creation. */
export async function navigationFor(prepared: PreparedNavigation, request: ElementRequest | null, ctx: ResourceContext, owner: string, invokeContext?: InvokeContext): Promise<{ items: NavigationEntrySpec[] }> {
  return { items: await drawnNavigation(await offeredNavigation(prepared, request, invokeContext), request, ctx, owner, invokeContext) };
}
