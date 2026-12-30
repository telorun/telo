import type { InvokeContext, UrlValue } from "@telorun/sdk";
import type { Extraction } from "@telorun/codec";
import type { HttpClient } from "@telorun/http-client";
import type { CrawlScope } from "./crawl-scope.js";
import type { PageCost } from "./page-cost.js";
import type { RequestContent } from "./request-body.js";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** How a site's requests go out: the client it picked and the credential it carries. */
export interface SiteRoute {
  /** The client the site picked; undefined when it picks none and takes the crawler's. */
  readonly client: HttpClient | undefined;
  /** The picked client as a failure names it: its resource name, or its key for a saved site. */
  readonly clientName: string | undefined;
  /** The route a saved site's client is: `client:<key>`; undefined for a declared site's own client, whose route is the site. */
  readonly key: string | undefined;
  /** The site's credential, sent in place of the client's own; undefined when it names none. */
  readonly credential: Dispatch | undefined;
}

/** A site's link filter as a run calls it. */
export interface PreparedLinkFilter {
  /** What decisions are saved under: `key:<key>` for a saved site, `ref:<kind>/<name>` for a declared one. */
  readonly id: string;
  /** The site's `links.inputs`, plain. */
  readonly inputs: Readonly<Record<string, unknown>>;
  /** `links.maxFilterCalls`; undefined when the site sets no budget. */
  readonly maxCalls: number | undefined;
  readonly call: Dispatch;
}

/** A site's renderer, and the pages it renders. */
export interface PreparedRender {
  /** Whether one of `render.urls` is found in the URL's text; true when none is declared. */
  matchesUrl(url: string): boolean;
  readonly call: Dispatch;
}

/** A request with a body a run starts from: what is sent, and the body as the site writes it. */
export interface SeedRequest {
  readonly url: UrlValue;
  readonly content: RequestContent;
  readonly written: unknown;
}

/** A page type as a run works it. */
export interface PreparedPageType {
  readonly name: string;
  /** Whether one of `match.urls` matches the page's URL; true when none is declared. */
  matchesUrl(url: string): boolean;
  /** Whether `match.urls` is written, so the page type also asks for its types. */
  readonly asksForTypes: boolean;
  /** The media types or ranges it reads: `match.mediaTypes`, else its extraction's, else HTML's. */
  readonly mediaTypes: readonly string[];
  /** `match.selector`: an element of the page must match it. */
  readonly selector: string | undefined;
  /** The `match.when` condition over `page`; true when none is declared. */
  when(page: Record<string, unknown>, cost: PageCost): boolean;
  /** What reads a matching page's fields, when the page type extracts. */
  readonly extraction: Extraction | undefined;
  /** The page type's `links` over `page` and `record`, as evaluated; undefined when it writes none. */
  readonly links:
    | ((page: Record<string, unknown>, record: Readonly<Record<string, unknown>> | undefined, cost: PageCost) => unknown)
    | undefined;
  /** The handler as a failure names it: the resource's name for a declared site, its key for a saved one. */
  readonly handlerName: string | undefined;
  /** Hands a matching page to the handler, when the page type has one. */
  readonly handle: Dispatch | undefined;
}

/** One site's configuration as a run works it: a `Crawl.Site` declared in a manifest, or a saved revision prepared. */
export interface PreparedSite {
  readonly name: string;
  readonly seeds: readonly UrlValue[];
  /** `seeds.requests`: the requests with a body a run starts from too. */
  readonly requests: readonly SeedRequest[];
  readonly sitemaps: readonly UrlValue[];
  readonly sitemapsFromRobots: boolean;
  readonly scope: CrawlScope;
  readonly maxDepth: number | undefined;
  readonly maxPages: number | undefined;
  readonly politeness: { readonly delayMs: number | undefined; readonly concurrency: number | undefined };
  /** `schedule.every` in milliseconds; undefined when runs start only on request. */
  readonly everyMs: number | undefined;
  readonly linkSelector: string;
  /** The digest of what decides a page's result; a page record is used only under an equal one. */
  readonly digest: string;
  readonly pageTypes: readonly PreparedPageType[];
  /** `review.maxExtractionFailureRatio`; undefined when the site sets none. */
  readonly maxExtractionFailureRatio: number | undefined;
  readonly route: SiteRoute;
  /** The site's renderer, when it names one. */
  readonly render: PreparedRender | undefined;
  /** The site's link filter, when it names one. */
  readonly filter: PreparedLinkFilter | undefined;
  /** Whether `links` may send a body to `url`: a saved site only to an address a seed request names, the query aside. */
  mayPost(url: UrlValue, normalize: (url: UrlValue) => UrlValue): boolean;
  /** The `links.follow` condition; true when none is declared. */
  follow(link: UrlValue, page: Record<string, unknown>, pageType: string | null, cost: PageCost): boolean;
}
