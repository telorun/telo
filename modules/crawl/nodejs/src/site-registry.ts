import { RuntimeError, type ResourceContext, type TextRecord } from "@telorun/sdk";
import type { PreparedSite } from "./declared-site.js";
import type { Catalog } from "./site-catalog.js";
import type { SiteJudge } from "./site-judge.js";
import type { CrawlSiteStore } from "./site-store-contract.js";

const REGISTRY = Symbol.for("telo.crawl.siteRegistry");

/** What a site operation acts on: a crawler's durable name, its site store, the sites it declares and how saved sites are judged. */
export interface SiteRegistry {
  readonly [REGISTRY]: true;
  /** `<Kind> "<resource>"`, for messages. */
  readonly describe: string;
  /** The crawler's durable `name`. */
  readonly registryName: string;
  readonly sites: CrawlSiteStore;
  /** The declared site of that name, when this application declares one. */
  declaredSite(name: string): PreparedSite | undefined;
  declaredNames(): string[];
  /** The display message the registry's kind declares for a failure `code`, its `data` held to the code's declared schema. */
  displayMessage(code: string, data: unknown): TextRecord;
  /** Judges saved definitions against the crawler's catalogs. */
  readonly judge: SiteJudge;
  /** The catalog of the crawler this process runs, when it runs one. */
  ownCatalog(): Catalog | undefined;
}

/** The display message `ctx`'s kind declares for `code`; a code it does not declare is a fault of the crawl. */
export function declaredDisplayMessage(ctx: ResourceContext, describe: string, code: string, data: unknown): TextRecord {
  const record = ctx.declaredDisplayMessage(code, data);
  if (!record) {
    throw new RuntimeError("ERR_INVALID_VALUE", `${describe}: the failure '${code}' has no display message its kind declares.`);
  }
  return record;
}

export function isSiteRegistry(value: unknown): value is SiteRegistry {
  return !!value && typeof value === "object" && (value as Record<symbol, unknown>)[REGISTRY] === true;
}

export const SITE_REGISTRY: typeof REGISTRY = REGISTRY;

/** The registries naming each crawler name on each store, so two on one store are refused. */
const names = new WeakMap<object, Map<string, symbol>>();

/**
 * Claims `name` on `store` for the registry `owner`; answers the release. Two
 * registries naming one crawler on one store would run each other's sites, so the
 * second is `ERR_CRAWL_NAME_DUPLICATE` — the twin of `CRAWL_NAME_DUPLICATE`.
 */
export function claimRegistryName(store: object, name: string, owner: symbol, describe: string): () => void {
  let held = names.get(store);
  if (!held) names.set(store, (held = new Map()));
  const holder = held.get(name);
  if (holder !== undefined && holder !== owner) {
    throw new RuntimeError(
      "ERR_CRAWL_NAME_DUPLICATE",
      `${describe}: another crawler on the same site store is named '${name}'; give each a name of its own.`,
    );
  }
  held.set(name, owner);
  return () => {
    if (held.get(name) === owner) held.delete(name);
  };
}
