import { RE2JS } from "re2js";
import {
  isCompiledValue,
  isUrlValue,
  predicateResult,
  readUrlText,
  RuntimeError,
  toPlainJson,
  writeUrlText,
  type InvokeContext,
  type UrlValue,
} from "@telorun/sdk";
import type { Extraction } from "@telorun/codec";
import { CrawlScope } from "./crawl-scope.js";
import { msOf } from "./manifest-durations.js";
import { HTML_TYPES } from "./media-types.js";
import type { PageCost } from "./page-cost.js";
import { requestContent } from "./request-body.js";
import type { PreparedLinkFilter, PreparedPageType, PreparedRender, PreparedSite, SeedRequest, SiteRoute } from "./declared-site.js";

const DEFAULT_LINK_SELECTOR = "a[href], area[href]";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** Evaluates a compiled part of the site's manifest with the bindings given; a saved site's spends of `cost`. */
export type Expand = (value: unknown, bindings: Record<string, unknown>, cost: PageCost) => unknown;

export interface PageTypeManifest {
  name: unknown;
  match?: { urls?: unknown; mediaTypes?: unknown; selector?: unknown; when?: unknown };
  extract?: unknown;
  links?: unknown;
  handler?: unknown;
}

/** A `Crawl.Site` as its controller, or a prepared saved site, receives it. */
export interface SiteManifest {
  name: string;
  seeds?: {
    urls?: unknown[];
    requests?: Array<{ url: unknown; body: unknown; contentType?: unknown }>;
    sitemaps?: unknown[];
    sitemapsFromRobots?: boolean;
  };
  scope?: { hosts?: string[]; include?: string[]; exclude?: string[] };
  maxDepth?: number | bigint;
  maxPages?: number | bigint;
  politeness?: { delay?: unknown; concurrency?: number | bigint };
  links?: { selector?: unknown; follow?: unknown; filter?: unknown; inputs?: unknown; maxFilterCalls?: unknown };
  credential?: unknown;
  client?: unknown;
  render?: { renderer: unknown; urls?: string[] };
  schedule?: { every?: unknown };
  pageTypes?: PageTypeManifest[];
  review?: { maxExtractionFailureRatio?: number };
}

/** What a page type's `extract` and `handler` resolve to. */
export interface PageTypeTarget {
  readonly extraction?: Extraction;
  /** The extraction's fields as an expression reads them: an integer field as an int64. */
  readonly typedFields?: (fields: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
  /** The handler as a failure names it. */
  readonly handlerName?: string;
  readonly handle?: Dispatch;
  /** Whether the handler's input contract declares `record`; one that does not is given none. */
  readonly takesRecord?: boolean;
}

function urlOf(value: unknown, owner: string): UrlValue {
  if (isUrlValue(value)) return value;
  const reading = readUrlText(String(value));
  if ("value" in reading) return reading.value;
  throw new RuntimeError("ERR_INVALID_VALUE", `${owner}: a seed is not a URL: ${reading.refusal}.`);
}

/** A runtime expression as a digest reads it: the source it was written as, wherever in the value it stands. */
export function expressionText(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (isCompiledValue(value)) return value.source ?? null;
  if (Array.isArray(value)) return value.map((item) => expressionText(item) ?? null);
  if (Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, expressionText(member)]));
  }
  return toPlainJson(value);
}

/** A URL without its query and fragment. */
function addressOf(url: UrlValue): string {
  return writeUrlText(url).split(/[?#]/, 1)[0]!;
}

/** A written list, or undefined when it is absent or empty: both restrict nothing. */
function writtenList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length > 0 ? (value as string[]) : undefined;
}

/**
 * One site's configuration as a run works it, read from a `Crawl.Site` manifest:
 * a declared site's or a prepared saved revision's. Every field arrives
 * evaluated but `links.follow`, `match.when` and a page type's `links`, which are
 * evaluated here per occasion.
 */
export class SiteConfiguration implements PreparedSite {
  readonly name: string;
  readonly seeds: UrlValue[];
  readonly requests: SeedRequest[];
  readonly sitemaps: UrlValue[];
  readonly sitemapsFromRobots: boolean;
  readonly scope: CrawlScope;
  readonly maxDepth: number | undefined;
  readonly maxPages: number | undefined;
  readonly politeness: { delayMs: number | undefined; concurrency: number | undefined };
  readonly everyMs: number | undefined;
  readonly linkSelector: string;
  readonly maxExtractionFailureRatio: number | undefined;
  /** `links.inputs`, plain; `{}` when none is written. */
  readonly filterInputs: Readonly<Record<string, unknown>>;
  readonly maxFilterCalls: number | undefined;
  digest = "";
  pageTypes: PreparedPageType[] = [];
  route: SiteRoute = { client: undefined, clientName: undefined, key: undefined, credential: undefined };
  filter: PreparedLinkFilter | undefined;
  render: PreparedRender | undefined;
  /** A saved site sends a body only to the addresses its seed requests name. */
  private postsToSeedsOnly = false;

  constructor(
    private readonly describe: string,
    private readonly manifest: SiteManifest,
    private readonly expand: Expand,
  ) {
    this.name = String(manifest.name);
    const seeds = manifest.seeds ?? {};
    this.seeds = (seeds.urls ?? []).map((url) => urlOf(url, describe));
    this.sitemaps = (seeds.sitemaps ?? []).map((url) => urlOf(url, describe));
    this.requests = (seeds.requests ?? []).map(({ url, body, contentType }) => {
      const content = requestContent(body, contentType);
      if ("refusal" in content) {
        throw new RuntimeError("ERR_INVALID_VALUE", `${describe}: a seed request cannot be sent: ${content.refusal}.`);
      }
      return { url: urlOf(url, describe), content, written: toPlainJson(body) };
    });
    if (this.seeds.length + this.requests.length + this.sitemaps.length === 0) {
      throw new RuntimeError("ERR_CRAWL_SEEDS_EMPTY", `${describe}: 'seeds' names no URL, request or sitemap, so a run has nowhere to start.`);
    }
    this.sitemapsFromRobots = seeds.sitemapsFromRobots ?? false;
    this.scope = CrawlScope.of(manifest.scope, [...this.seeds, ...this.requests.map((request) => request.url), ...this.sitemaps]);
    const count = (value: unknown) => (value === undefined || value === null ? undefined : Number(value));
    this.maxDepth = count(manifest.maxDepth);
    this.maxPages = count(manifest.maxPages);
    const politeness = manifest.politeness ?? {};
    this.politeness = { delayMs: msOf(politeness.delay), concurrency: count(politeness.concurrency) };
    this.everyMs = msOf(manifest.schedule?.every);
    this.linkSelector = String(manifest.links?.selector ?? DEFAULT_LINK_SELECTOR);
    const ratio = manifest.review?.maxExtractionFailureRatio;
    this.maxExtractionFailureRatio = ratio === undefined ? undefined : Number(ratio);
    this.filterInputs = (toPlainJson(manifest.links?.inputs) ?? {}) as Record<string, unknown>;
    this.maxFilterCalls = count(manifest.links?.maxFilterCalls);
  }

  /** The client and credential the site's requests go out with, and its link filter. */
  withRouting(route: SiteRoute, filter: { id: string; call: PreparedLinkFilter["call"] } | undefined): this {
    this.route = route;
    this.filter = filter && { ...filter, inputs: this.filterInputs, maxCalls: this.maxFilterCalls };
    return this;
  }

  /** Holds the bodies `links` sends to the addresses of the seed requests, as a saved site is held. */
  withPostsToSeedsOnly(): this {
    this.postsToSeedsOnly = true;
    return this;
  }

  mayPost(url: UrlValue, normalize: (url: UrlValue) => UrlValue): boolean {
    if (!this.postsToSeedsOnly) return true;
    const address = addressOf(url);
    return this.requests.some((request) => addressOf(normalize(request.url)) === address);
  }

  /** The renderer the site's `render` names, and the pages it renders. */
  withRendering(call: PreparedRender["call"] | undefined): this {
    const patterns = (this.manifest.render?.urls ?? []).map((pattern) => RE2JS.compile(pattern));
    this.render = call && {
      matchesUrl: (url: string) => patterns.length === 0 || patterns.some((pattern) => pattern.matcher(url).find()),
      call,
    };
    return this;
  }

  /** The page types, each with what its `extract` and `handler` resolve to, and the site's result digest over them. */
  withPageTypes(
    targetOf: (index: number, written: PageTypeManifest) => PageTypeTarget,
    digestOf: (pageTypes: readonly PreparedPageType[]) => string,
  ): this {
    this.pageTypes = (this.manifest.pageTypes ?? []).map((written, index) => {
      const urls = (writtenList(written.match?.urls) ?? []).map((pattern) => RE2JS.compile(pattern));
      const when = written.match?.when;
      const { links } = written;
      const target = targetOf(index, written);
      const { handle, takesRecord } = target;
      return {
        name: String(written.name),
        matchesUrl: (url: string) => urls.length === 0 || urls.some((pattern) => pattern.matcher(url).find()),
        asksForTypes: urls.length > 0,
        mediaTypes: writtenList(written.match?.mediaTypes) ?? target.extraction?.mediaTypes() ?? HTML_TYPES,
        selector: written.match?.selector as string | undefined,
        when: (page: Record<string, unknown>, cost: PageCost) =>
          when === undefined || when === null ? true : predicateResult(this.expand(when, { page }, cost), "match.when"),
        extraction: target.extraction,
        links:
          links === undefined || links === null
            ? undefined
            : (page, record, cost) => this.expand(links, record ? { page, record: target.typedFields?.(record) ?? record } : { page }, cost),
        handlerName: target.handlerName,
        handle: handle && !takesRecord ? (inputs, invokeCtx) => handle({ page: inputs.page }, invokeCtx) : handle,
      };
    });
    this.digest = digestOf(this.pageTypes);
    return this;
  }

  /** The page type's written parts as the result digest reads them. */
  pageTypeDigestParts(written: PageTypeManifest): Record<string, unknown> {
    const { match } = written;
    return {
      name: String(written.name),
      match: {
        urls: writtenList(match?.urls),
        mediaTypes: writtenList(match?.mediaTypes),
        selector: match?.selector,
        when: expressionText(match?.when),
      },
      links: expressionText(written.links),
    };
  }

  follow(link: UrlValue, page: Record<string, unknown>, pageType: string | null, cost: PageCost): boolean {
    const condition = this.manifest.links?.follow;
    if (condition === undefined || condition === null) return true;
    return predicateResult(this.expand(condition, { link, page, pageType }, cost), "links.follow");
  }

  /** The written `links.follow`, for the result digest. */
  followText(): unknown {
    return expressionText(this.manifest.links?.follow);
  }
}

export { DEFAULT_LINK_SELECTOR };
