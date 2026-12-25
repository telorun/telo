import { getRefIdentity, RuntimeError, type InvokeContext, type ResourceContext, type ResourceInstance, type RuntimeResource, type TextRecord } from "@telorun/sdk";
import { declaredPage } from "./address-spec.js";
import type { AssetRef } from "./browser-entry-assets.js";
import { mergeAssets, type AssetFile } from "./composite.js";
import { destinationAt, type DestinationSpec } from "./destination.js";
import { iconAsset, isIcon } from "./icon.js";
import { pagePathVariables } from "./page-path.js";
import type { PaneRequest } from "./pane.js";
import { sourceKeys } from "./source-keys.js";
import { declaredText } from "./spec-texts.js";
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

/** A navigation entry as written: icons live, pages and routers named. A member holding nothing is one left out. */
export type NavigationEntryConfig =
  | { type: "page"; page: unknown; text?: TextRecord | null; icon?: unknown; when?: unknown }
  | { type: "link"; text: TextRecord; to: unknown; icon?: unknown; when?: unknown }
  | { type: "group"; text: TextRecord; items: NavigationEntryConfig[]; icon?: unknown; when?: unknown }
  | { type: "menu"; text: TextRecord; router: unknown; icon?: unknown; when?: unknown };

/** The `Ui.Navigation` record as written. */
export interface NavigationConfig {
  items: NavigationEntryConfig[];
}

/** An entry as a renderer receives it: a page by its path, a link by its destination, every text a record,
 *  its icon, when it has one, as the address of the glyph's file, and its key —
 *  the slug of the source text it was written with, under its group's key and
 *  `/` (see {@link sourceKeys}) — which names it in a stored or addressed state.
 *  A page named by reference holds its declaration until the application
 *  delivers the document, which replaces it with the page's path. */
export type NavigationEntrySpec =
  | { type: "page"; key: string; path: string; text: TextRecord; icon?: AssetRef }
  | { type: "page"; key: string; declaration: string; name?: string; text: TextRecord; icon?: AssetRef }
  | { type: "link"; key: string; to: DestinationSpec; text: TextRecord; icon?: AssetRef }
  | { type: "group"; key: string; text: TextRecord; items: NavigationEntrySpec[]; icon?: AssetRef };

/** What a router is invoked with and answers of its menu; the rest of its answer is the application's to read. */
export interface RouterInstance extends ResourceInstance {
  invoke(inputs: { request?: PaneRequest }, context?: InvokeContext): Promise<{ navigation?: { items: NavigationOffer[] } }>;
}

export const isRouter = (candidate: unknown): candidate is RouterInstance =>
  typeof (candidate as RouterInstance | null)?.invoke === "function";

/** A menu entry as a router offers it: the router it draws, still to be asked. */
export interface MenuOffer {
  type: "menu";
  key: string;
  text: TextRecord;
  router: RouterInstance;
  icon?: AssetRef;
}

/** An entry a router offers for a request: the delivered entries, and a menu naming another router, still to be drawn. */
export type NavigationOffer = NavigationEntrySpec | MenuOffer;

/** An entry prepared once, its `when` still to evaluate per request. A menu names its router by index into the navigation's routers. */
type PreparedEntry =
  | { type: "page"; key: string; path: string; text: TextRecord; icon?: AssetRef; when?: unknown }
  | { type: "page"; key: string; declaration: string; name: string; text: TextRecord; icon?: AssetRef; when?: unknown }
  | { type: "link"; key: string; to: DestinationSpec; text: TextRecord; icon?: AssetRef; when?: unknown }
  | { type: "group"; key: string; text: TextRecord; items: PreparedEntry[]; icon?: AssetRef; when?: unknown }
  | { type: "menu"; key: string; text: TextRecord; router: number; icon?: AssetRef; when?: unknown };

/** An entry prepared but not yet keyed. */
type Unkeyed = DistributiveOmit<PreparedEntry, "key" | "items"> & { items?: Unkeyed[] };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Every entry keyed from its siblings' source texts, whatever their `when`. */
function keyed(entries: Unkeyed[], prefix: string): PreparedEntry[] {
  const keys = sourceKeys(entries.map((entry) => entry.text), "entry", prefix);
  return entries.map((entry, index) =>
    entry.items === undefined
      ? ({ ...entry, key: keys[index] } as PreparedEntry)
      : ({ ...entry, key: keys[index], items: keyed(entry.items, `${keys[index]}/`) } as PreparedEntry),
  );
}

/** A router a menu names, held as written: it is resolved when a request first draws the menu, since a router a menu names need not exist when the navigation is created. */
interface NamedRouter {
  written: unknown;
  where: string;
  instance?: RouterInstance;
}

/** A navigation prepared once: its entries, which a request delivers, the
 *  files of their glyphs and the routers its menus name. */
export interface PreparedNavigation {
  /** Literal but for each `when`, which is evaluated per request. */
  items: unknown;
  assets: AssetFile[];
  routers: NamedRouter[];
}

/**
 * A navigation tree as a navigation pane draws it, every default filled: a
 * page entry names its page's declaration and takes its title unless it says
 * otherwise — both read off the declaration, so a page is named and never
 * held; a page with no title needs the entry's own text, and a page with a
 * variable in its path cannot be an entry. An entry naming an icon carries the
 * address of its file, which joins `assets`.
 */
export async function preparedNavigation(declared: NavigationConfig, ctx: ResourceContext, owner: string): Promise<PreparedNavigation> {
  const assets: AssetFile[] = [];
  const routers: NamedRouter[] = [];
  const pageEntry = (written: unknown, where: string, text?: TextRecord | null): Unkeyed => {
    const page = declaredPage(written, ctx, `'${where}.page' of ${owner}`);
    if (text == null && page.title === undefined) {
      throw new RuntimeError(
        "ERR_UI_NAVIGATION_PAGE_UNTITLED",
        `${owner}: '${where}' names a page with no title ('${page.path}') and gives no text of its own, so it has no label. Write the entry's text, or give the page a title.`,
      );
    }
    if (pagePathVariables(page.path).length > 0) {
      throw new RuntimeError(
        "ERR_UI_NAVIGATION_PAGE_HAS_PARAMETERS",
        `${owner}: '${where}' names a page with a variable in its path ('${page.path}'), which a navigation entry cannot fill. Reach the page with a link whose pathParams fill it, or remove the entry.`,
      );
    }
    return { type: "page", declaration: page.handle, name: page.name, text: text ?? declaredText(page.title) };
  };
  const prepare = async (entry: NavigationEntryConfig, where: string): Promise<Unkeyed> => {
    let icon: AssetRef | undefined;
    if (entry.icon != null) {
      const file = await ctx.resolveRef(entry.icon, isIcon, () => `'${where}.icon' of ${owner}`, "Ui.Icon").provide();
      const served = await iconAsset(file, owner, `${where}.icon`);
      assets.push(served.asset);
      icon = served.ref;
    }
    const extra = { ...(icon === undefined ? {} : { icon }), ...(entry.when == null ? {} : { when: entry.when }) };
    if (entry.type === "page") return { ...pageEntry(entry.page, where, entry.text), ...extra };
    if (entry.type === "link") {
      const to = await destinationAt(entry.to, ctx, () => `'${where}.to' of ${owner}`);
      return { type: "link", to, text: entry.text, ...extra };
    }
    if (entry.type === "menu") {
      return { type: "menu", router: routers.push({ written: entry.router, where: `'${where}.router' of ${owner}` }) - 1, text: entry.text, ...extra };
    }
    const items: Unkeyed[] = [];
    for (const [index, item] of entry.items.entries()) items.push(await prepare(item, `${where}.items[${index}]`));
    return { type: "group", text: entry.text, items, ...extra };
  };
  const items: Unkeyed[] = [];
  for (const [index, entry] of declared.items.entries()) items.push(await prepare(entry, `navigation.items[${index}]`));
  return { items: keyed(items, ""), assets: mergeAssets(assets), routers };
}

/**
 * The entries one request is delivered: an entry whose `when` is false left
 * out, and a group none of whose entries is delivered left out with it. A menu
 * stays as the router it names, which `drawnNavigation` asks; `routerAt` reads
 * the router of a menu's index.
 */
export function deliveredNavigation(evaluated: unknown, routerAt: (index: number) => RouterInstance): NavigationOffer[] {
  const delivered = (entries: PreparedEntry[]): NavigationOffer[] =>
    entries.flatMap((entry): NavigationOffer[] => {
      if (entry.when === false) return [];
      const icon = entry.icon === undefined ? {} : { icon: entry.icon };
      if (entry.type === "page") {
        return [
          "declaration" in entry
            ? { type: "page", key: entry.key, declaration: entry.declaration, name: entry.name, text: entry.text, ...icon }
            : { type: "page", key: entry.key, path: entry.path, text: entry.text, ...icon },
        ];
      }
      if (entry.type === "link") return [{ type: "link", key: entry.key, to: entry.to, text: entry.text, ...icon }];
      if (entry.type === "menu") {
        return [{ type: "menu", key: entry.key, text: entry.text, router: routerAt(entry.router), ...icon }];
      }
      const items = delivered(entry.items);
      return items.length === 0 ? [] : [{ type: "group", key: entry.key, text: entry.text, items: items as NavigationEntrySpec[], ...icon }];
    });
  return delivered(evaluated as PreparedEntry[]);
}

/** The entries `prepared` offers `request`: `when` evaluated, each menu naming its router still to be drawn. */
export function offeredNavigation(prepared: PreparedNavigation, request: PaneRequest | null, ctx: ResourceContext): NavigationOffer[] {
  const routerAt = (index: number): RouterInstance => {
    const named = prepared.routers[index]!;
    return (named.instance ??= ctx.resolveRef(named.written, isRouter, () => named.where, "Ui.Router"));
  };
  return deliveredNavigation(ctx.expandValue(prepared.items, { request }), routerAt);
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
  request: PaneRequest | null,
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
export async function navigationFor(prepared: PreparedNavigation, request: PaneRequest | null, ctx: ResourceContext, owner: string, invokeContext?: InvokeContext): Promise<{ items: NavigationEntrySpec[] }> {
  return { items: await drawnNavigation(offeredNavigation(prepared, request, ctx), request, ctx, owner, invokeContext) };
}
