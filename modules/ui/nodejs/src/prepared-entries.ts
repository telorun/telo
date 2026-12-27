import { RuntimeError, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { mergeAssets, type AssetFile } from "./composite.js";
import { deferredBy, DeliveryDeferred, ERR_UI_DELIVERY_DEFERRED, firstCallFailure, NO_REASON, placedAt, together } from "./delivery-deferred.js";
import type { ElementRequest } from "./element.js";
import { ListedAssets } from "./listed-assets.js";
import {
  isEntry,
  type EntryBindings,
  type EntryInstance,
  type NavigationOffer,
  type OfferBody,
  type PreparedEntry,
} from "./navigation-entry.js";
import { takes } from "./prepared-elements.js";
import { unionReads, type HeaderReads } from "./request-header-reads.js";
import { sourceKeys } from "./source-keys.js";

const NO_READS: HeaderReads = new Set();

/** The slot entries are written in. */
export interface EntrySlot {
  /** The slot's JSON Pointer in the holder's own declaration (`/navigation/items`). */
  at: string;
  /** Names the slot in what is logged and refused. */
  where: string;
}

/** An entry of a slot: its source text where known, what delivers it, and the name a refusal gives it. */
interface Held {
  text: unknown;
  subject: string;
  entry?: PreparedEntry;
  standing?: OfferBody;
}

/** What an entry delivers, a deferral named by the entry that cannot be drawn yet. */
async function delivered(entry: PreparedEntry, subject: string, bindings: EntryBindings, context?: InvokeContext): Promise<OfferBody | undefined> {
  try {
    return await entry.deliver(bindings, context);
  } catch (error) {
    throw deferredBy(error, subject);
  }
}

/** Every key of an offer's entries below it prefixed, so a group's entries are keyed by its own key and `/`. */
const withKeyPrefix = (entries: NavigationOffer[], prefix: string): NavigationOffer[] =>
  entries.map((entry) => ({
    ...entry,
    key: `${prefix}${entry.key}`,
    ...(entry.type === "group" ? { items: withKeyPrefix(entry.items, prefix) } : {}),
  }));

const keyed = (body: OfferBody, key: string): NavigationOffer =>
  body.type === "group" ? { ...body, key, items: withKeyPrefix(body.items, `${key}/`) } : { ...body, key };

/**
 * The entries of one slot, prepared: what a holder delivers its tree with. An
 * entry that is the same on every delivery was delivered, once, when it was
 * prepared. Each delivered entry is keyed by the slug of its source text among
 * its siblings, whichever of them is left out — unless one of them answers only
 * for a request: its text is then unknown, and the keys are made among the
 * entries delivered.
 */
export class PreparedEntries {
  /** Whether a delivery may differ from another. */
  readonly perRequest: boolean;
  /** The request headers the entries are built from; `*` for any. */
  readonly headerReads: HeaderReads;
  /** Every file any entry of the slot can name, each once. */
  readonly assets: AssetFile[];
  private readonly fixedKeys: string[] | undefined;

  constructor(
    private readonly held: readonly Held[],
    entries: readonly PreparedEntry[],
  ) {
    this.perRequest = held.some((each) => each.entry !== undefined);
    this.headerReads = entries.length === 0 ? NO_READS : unionReads(...entries.map((entry) => entry.headerReads));
    this.assets = mergeAssets(...entries.map((entry) => entry.assets));
    this.fixedKeys = held.every((each) => each.text !== undefined) ? sourceKeys(held.map((each) => each.text), "entry") : undefined;
  }

  /** The entries of one delivery in the order written, one left out not delivered. */
  async deliver(bindings: EntryBindings, context?: InvokeContext): Promise<NavigationOffer[]> {
    const bodies = await together(this.held.map((each) => (each.entry === undefined ? each.standing : delivered(each.entry, each.subject, bindings, context))));
    const keys = this.fixedKeys ?? sourceKeys(bodies.map((body, index) => this.held[index]!.text ?? body?.text), "entry");
    return bodies.flatMap((body, index) => (body === undefined ? [] : [keyed(body, keys[index]!)]));
  }
}

/**
 * An entry that implements `invoke` alone, called with the members its contract
 * declares and no other. The first call carries no request: its files are the
 * ones served, and its entry is what is drawn where the tree is resolved once.
 * Unless its answer is `static`, it is called again for each request, also
 * where its contract takes none.
 */
async function invoked(entry: EntryInstance, pointer: string, where: string, subject: string, ctx: ResourceContext): Promise<PreparedEntry> {
  if (!ctx.resolveContract) {
    throw new RuntimeError("ERR_CONTROLLER_HOST_INCOMPATIBLE", `${where}: this host cannot read an entry's contract, which placing one that implements 'invoke' alone needs.`);
  }
  const takesRequest = takes(ctx.resolveContract(pointer).inputType, "request", ctx, where);
  const first = await entry.invoke({}).catch((error: unknown) => {
    throw firstCallFailure(error, subject);
  });
  const files = new ListedAssets(`${where}: the entry`, "its entries", first.assets);
  if (first.delivery === "static") return { text: first.entry?.text, deliver: () => first.entry, perRequest: false, headerReads: NO_READS, assets: files.assets };
  const forRequest = async (request: ElementRequest, context?: InvokeContext): Promise<OfferBody | undefined> => {
    const { entry: body, assets, delivery, reason = NO_REASON } = await entry.invoke(takesRequest ? { request } : {}, context);
    files.check(assets);
    if (delivery !== "deferred") return body;
    ctx.log.error("A navigation entry called for a request answers that it cannot be drawn yet, and is left out", { code: ERR_UI_DELIVERY_DEFERRED, where: subject, reason });
    return undefined;
  };
  return {
    text: undefined,
    deliver: ({ request }, context) => {
      if (request !== null) return forRequest(request, context);
      if (first.delivery === "deferred") throw new DeliveryDeferred(first.reason ?? NO_REASON);
      return first.entry;
    },
    perRequest: true,
    headerReads: takesRequest ? "*" : NO_READS,
    assets: files.assets,
  };
}

/**
 * The entries a slot holds, prepared for delivery: through `prepareEntry`
 * where an entry implements it, else through `invoke`. Called from `init()` on,
 * never from `create()`: an entry's contract is read off the holder's declaration.
 */
export async function prepareEntries(value: unknown, { at, where }: EntrySlot, ctx: ResourceContext): Promise<PreparedEntries> {
  const written = value == null ? [] : (value as unknown[]);
  const entries: PreparedEntry[] = [];
  const held: Held[] = [];
  for (const [index, each] of written.entries()) {
    const placed = `${where}[${index}]`;
    const instance = ctx.resolveRef(each, isEntry, () => `the entry at ${placed}`, "Ui.NavigationEntry");
    const subject = placedAt(instance, "entry", placed);
    const entry = await (instance.prepareEntry ? instance.prepareEntry({ where: placed }) : invoked(instance, `${at}/${index}`, placed, subject, ctx));
    entries.push(entry);
    held.push({ text: entry.text, subject, ...(entry.perRequest ? { entry } : { standing: await entry.deliver({ request: null }) }) });
  }
  return new PreparedEntries(held, entries);
}
