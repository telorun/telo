import type { InvokeContext, TextRecord } from "@telorun/sdk";
import type { AssetRef } from "./browser-entry-assets.js";
import type { AssetFile } from "./composite.js";
import type { DestinationSpec } from "./destination.js";
import type { ElementRequest, Delivery } from "./element.js";
import type { RouterInstance } from "./navigation.js";
import type { HeaderReads } from "./request-header-reads.js";

/** What an entry is, before its holder gives it a key: a page by its path, or by the declaration the
 *  application replaces with it, a link by its destination, a group of the offers it delivers, or the
 *  menu of the router it names, still to be asked. */
export type OfferBody =
  | { type: "page"; path: string; text: TextRecord; icon?: AssetRef }
  | { type: "page"; declaration: string; name?: string; text: TextRecord; icon?: AssetRef }
  | { type: "link"; to: DestinationSpec; text: TextRecord; icon?: AssetRef }
  | { type: "group"; text: TextRecord; items: NavigationOffer[]; icon?: AssetRef }
  | { type: "menu"; text: TextRecord; router: RouterInstance; icon?: AssetRef };

/** An entry as its holder offers it: keyed by the slug of its source text, under its group's key and `/`. */
export type NavigationOffer = OfferBody & { key: string };

/** Where an entry is placed, once per placement. */
export interface EntryPlacement {
  /** Names the placement in what is logged and refused. */
  where: string;
}

/** What one delivery is made for: the request, null where the tree is resolved once. */
export interface EntryBindings {
  request: ElementRequest | null;
}

/** An entry prepared for one placement. */
export interface PreparedEntry {
  /** The text the entry's key is made of, as written; undefined where it is known only once the entry answers. */
  text: unknown;
  /** The entry for one delivery; nothing leaves it out. */
  deliver(bindings: EntryBindings, context?: InvokeContext): OfferBody | undefined | Promise<OfferBody | undefined>;
  /** Whether the entry depends on the request. One that does not is delivered once, at preparation. */
  perRequest: boolean;
  /** The request headers the entry is built from; `*` for any. */
  headerReads: HeaderReads;
  /** Every file any entry it delivers can name. */
  assets: AssetFile[];
}

/** What an entry answers. */
export interface EntryAnswer {
  /** Absent when it is left out, or when it cannot be drawn yet. */
  entry?: OfferBody;
  /** Every file any entry it can answer names, whatever the request. */
  assets?: AssetFile[];
  /** Absent, `dynamic`. */
  delivery?: Delivery;
  /** Why a `deferred` one cannot be drawn yet. */
  reason?: string;
}

/**
 * A `Ui.NavigationEntry`, as whoever holds the tree holds it. `invoke` is the
 * whole contract, and calling it has no effect beyond its answer: it is called
 * once per placement with no request, and again for each one unless that
 * answer's `delivery` is `static`. `prepareEntry`, called once per placement
 * instead, is the fast path of one that holds entries or reads the request.
 */
export interface EntryInstance {
  invoke(inputs: { request?: ElementRequest }, context?: InvokeContext): Promise<EntryAnswer>;
  prepareEntry?(placement: EntryPlacement): PreparedEntry | Promise<PreparedEntry>;
}

export const isEntry = (candidate: unknown): candidate is EntryInstance =>
  typeof (candidate as EntryInstance | null)?.invoke === "function";
