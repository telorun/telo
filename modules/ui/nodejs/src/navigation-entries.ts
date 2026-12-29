import { RuntimeError, type TextRecord, type InvokeContext, type ResourceContext, type ResourceInstance, type RuntimeResource } from "@telorun/sdk";
import { declaredPage } from "./address-spec.js";
import type { AssetRef } from "./browser-entry-assets.js";
import { mergeAssets, type AssetFile } from "./composite.js";
import { isDeliveryDeferred } from "./delivery-deferred.js";
import { destinationAt } from "./destination.js";
import type { ElementRequest } from "./element.js";
import { iconAsset, isIcon } from "./icon.js";
import { isRouter, type RouterInstance } from "./navigation.js";
import type { EntryAnswer, EntryBindings, EntryInstance, EntryPlacement, OfferBody, PreparedEntry } from "./navigation-entry.js";
import { pagePathVariables } from "./page-path.js";
import { prepareEntries, type PreparedEntries } from "./prepared-entries.js";
import { PreparedOnce } from "./prepared-once.js";
import { unionReads, type HeaderReads } from "./request-header-reads.js";
import { RequestValues } from "./request-values.js";
import { declaredText } from "./spec-texts.js";

/** Where an entry is being prepared. */
export interface EntrySite extends EntryPlacement {
  ctx: ResourceContext;
}

/** What an entry draws. */
interface EntryBody {
  /** The entries it holds. */
  holds?: PreparedEntries[];
  /** The files it needs beside the ones its entries do. */
  assets?: AssetFile[];
  /** The request headers `entry` reads beside the ones its text and condition do, where it asks the request itself. */
  reads?: HeaderReads;
  /** The entry of one delivery, over its computed text; nothing leaves it out. */
  entry(text: unknown, bindings: EntryBindings, context?: InvokeContext): OfferBody | undefined | Promise<OfferBody | undefined>;
}

/** An entry delivered while its `when` holds, its `text` computed on each delivery. */
function preparedEntry({ when, text }: { when?: boolean | null; text?: unknown }, ctx: ResourceContext, { holds = [], assets = [], reads, entry }: EntryBody): PreparedEntry {
  const values = new RequestValues({ when, text }, ctx);
  return {
    text,
    perRequest: reads !== undefined || values.perRequest || holds.some((entries) => entries.perRequest),
    headerReads: unionReads(reads ?? new Set(), values.headerReads, ...holds.map((entries) => entries.headerReads)),
    assets: mergeAssets(assets, ...holds.map((entries) => entries.assets)),
    deliver: (bindings, context) => {
      const own = values.for(bindings.request);
      return own.when === false ? undefined : entry(own.text, bindings, context);
    },
  };
}

/** An icon read off its declaration: the address of its file, and the file. */
async function entryIcon(written: unknown, ctx: ResourceContext, where: string): Promise<{ icon: { icon?: AssetRef }; assets: AssetFile[] }> {
  if (written == null) return { icon: {}, assets: [] };
  const file = await ctx.resolveRef(written, isIcon, () => `'icon' of ${where}`, "Ui.Icon").provide();
  const served = await iconAsset(file, where, "icon");
  return { icon: { icon: served.ref }, assets: [served.asset] };
}

/** An entry of this module called through `invoke` alone: prepared once, on its first call. */
class InvokedEntry {
  private readonly prepared = new PreparedOnce<PreparedEntry>();

  constructor(
    private readonly where: string,
    private readonly ctx: ResourceContext,
    private readonly prepare: () => Promise<PreparedEntry>,
  ) {}

  async invoke({ request }: { request?: ElementRequest }, context?: InvokeContext): Promise<EntryAnswer> {
    const { assets, perRequest, deliver } = await this.prepared.get("", this.prepare);
    try {
      const entry = await deliver({ request: request ?? null }, context);
      return { ...(entry === undefined ? {} : { entry }), assets, delivery: perRequest ? "dynamic" : "static" };
    } catch (error) {
      if (request !== undefined || !isDeliveryDeferred(error)) throw error;
      this.ctx.log.debug("A navigation entry cannot be drawn yet and answers its files alone", { code: error.code, where: this.where }, { error });
      return { assets, delivery: "deferred", reason: error.reason ?? error.message };
    }
  }
}

/** The controller of an entry kind of this module, from how one of its resources is prepared at a place. */
function entryController<R extends RuntimeResource>(kind: string, prepare: (resource: R, site: EntrySite) => Promise<PreparedEntry>) {
  return {
    async create(resource: R, ctx: ResourceContext): Promise<ResourceInstance & EntryInstance> {
      const where = `Ui.${kind} '${resource.metadata.name}'`;
      const own = new InvokedEntry(where, ctx, () => prepare(resource, { where, ctx }));
      return {
        invoke: (inputs: { request?: ElementRequest }, context?: InvokeContext) => own.invoke(inputs, context),
        prepareEntry: (placement: EntryPlacement) => prepare(resource, { ...placement, ctx }),
      };
    },
  };
}

type Entry = RuntimeResource & { when?: boolean | null; icon?: unknown; text?: unknown };

export const NavigationPageController = entryController<Entry & { page: unknown }>("NavigationPage", async (resource, { ctx, where }) => {
  const page = declaredPage(resource.page, ctx, `'page' of ${where}`);
  if (resource.text == null && page.title === undefined) {
    throw new RuntimeError(
      "ERR_UI_NAVIGATION_PAGE_UNTITLED",
      `${where}: names a page with no title ('${page.path}') and gives no text of its own, so it has no label. Write the entry's text, or give the page a title.`,
    );
  }
  if (pagePathVariables(page.path).length > 0) {
    throw new RuntimeError(
      "ERR_UI_NAVIGATION_PAGE_HAS_PARAMETERS",
      `${where}: names a page with a variable in its path ('${page.path}'), which a navigation entry cannot fill. Reach the page with a link whose pathParams fill it, or remove the entry.`,
    );
  }
  const { icon, assets } = await entryIcon(resource.icon, ctx, where);
  const text = resource.text ?? declaredText(page.title);
  return preparedEntry({ when: resource.when, text }, ctx, {
    assets,
    entry: (own) => ({ type: "page", declaration: page.handle, name: page.name, ...(page.page === undefined ? {} : { page: page.page }), text: own as TextRecord, ...icon }),
  });
});

export const NavigationLinkController = entryController<Entry & { to: unknown }>("NavigationLink", async (resource, { ctx, where }) => {
  const to = await destinationAt(resource.to, ctx, () => `'to' of ${where}`);
  const { icon, assets } = await entryIcon(resource.icon, ctx, where);
  return preparedEntry(resource, ctx, { assets, entry: (own) => ({ type: "link", to, text: own as TextRecord, ...icon }) });
});

export const NavigationGroupController = entryController<Entry & { items: unknown[] }>("NavigationGroup", async (resource, { ctx, where }) => {
  const { icon, assets } = await entryIcon(resource.icon, ctx, where);
  const items = await prepareEntries(resource.items, { at: "/items", where: `${where} items` }, ctx);
  return preparedEntry(resource, ctx, {
    assets,
    holds: [items],
    entry: async (own, bindings, context) => {
      const offers = await items.deliver(bindings, context);
      return offers.length === 0 ? undefined : { type: "group", text: own as TextRecord, items: offers, ...icon };
    },
  });
});

export const NavigationMenuController = entryController<Entry & { router: unknown }>("NavigationMenu", async (resource, { ctx, where }) => {
  const { icon, assets } = await entryIcon(resource.icon, ctx, where);
  // The router a menu names need not exist when the entry is prepared: it may be the one holding the tree.
  let router: RouterInstance | undefined;
  return preparedEntry(resource, ctx, {
    assets,
    // The menu asks its router with the request, so it is delivered on each.
    reads: "*",
    entry: (own) => ({ type: "menu", text: own as TextRecord, router: (router ??= ctx.resolveRef(resource.router, isRouter, () => `'router' of ${where}`, "Ui.Router")), ...icon }),
  });
});
