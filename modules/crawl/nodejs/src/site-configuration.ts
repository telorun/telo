import { RE2JS } from "re2js";
import {
  isCompiledValue,
  isUrlValue,
  predicateResult,
  readUrlText,
  RuntimeError,
  toPlainJson,
  type InvokeContext,
  type UrlValue,
} from "@telorun/sdk";
import type { Field } from "@telorun/html";
import { CrawlScope } from "./crawl-scope.js";
import { msOf } from "./manifest-durations.js";
import type { PageCost } from "./page-cost.js";
import type { PreparedLinkFilter, PreparedPageType, PreparedRender, PreparedSite, SiteRoute } from "./declared-site.js";

const DEFAULT_LINK_SELECTOR = "a[href], area[href]";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

/** Evaluates a compiled part of the site's manifest with the bindings given; a saved site's spends of `cost`. */
export type Expand = (value: unknown, bindings: Record<string, unknown>, cost: PageCost) => unknown;

export interface PageTypeManifest {
  name: unknown;
  match?: { urls?: unknown; selector?: unknown; when?: unknown };
  extract?: unknown;
  handler?: unknown;
}

/** A `Crawl.Site` as its controller, or a prepared saved site, receives it. */
export interface SiteManifest {
  name: string;
  seeds?: { urls?: unknown[]; sitemaps?: unknown[]; sitemapsFromRobots?: boolean };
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
  readonly fields?: Readonly<Record<string, Field>>;
  /** The handler as a failure names it. */
  readonly handlerName?: string;
  readonly handle?: Dispatch;
}

function urlOf(value: unknown, owner: string): UrlValue {
  if (isUrlValue(value)) return value;
  const reading = readUrlText(String(value));
  if ("value" in reading) return reading.value;
  throw new RuntimeError("ERR_INVALID_VALUE", `${owner}: a seed is not a URL: ${reading.refusal}.`);
}

/** A runtime condition as a digest reads it: the source it was written as. */
export function conditionText(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  return isCompiledValue(value) ? (value.source ?? null) : toPlainJson(value);
}

/**
 * One site's configuration as a run works it, read from a `Crawl.Site` manifest:
 * a declared site's or a prepared saved revision's. Every field arrives
 * evaluated but `links.follow` and `match.when`, which are evaluated here per
 * occasion.
 */
export class SiteConfiguration implements PreparedSite {
  readonly name: string;
  readonly seeds: UrlValue[];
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

  constructor(
    private readonly describe: string,
    private readonly manifest: SiteManifest,
    private readonly expand: Expand,
  ) {
    this.name = String(manifest.name);
    const seeds = manifest.seeds ?? {};
    this.seeds = (seeds.urls ?? []).map((url) => urlOf(url, describe));
    this.sitemaps = (seeds.sitemaps ?? []).map((url) => urlOf(url, describe));
    if (this.seeds.length + this.sitemaps.length === 0) {
      throw new RuntimeError("ERR_CRAWL_SEEDS_EMPTY", `${describe}: 'seeds' names no URL or sitemap, so a run has nowhere to start.`);
    }
    this.sitemapsFromRobots = seeds.sitemapsFromRobots ?? false;
    this.scope = CrawlScope.of(manifest.scope, [...this.seeds, ...this.sitemaps]);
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

  /** The renderer the site's `render` names, and the pages it renders. */
  withRendering(call: PreparedRender["call"] | undefined): this {
    const patterns = (this.manifest.render?.urls ?? []).map((pattern) => RE2JS.compile(pattern));
    this.render = call && {
      matchesUrl: (url: string) => patterns.length === 0 || patterns.some((pattern) => pattern.matcher(url).find()),
      call,
    };
    return this;
  }

  /** The page types, each with what its `extract` and `handler` resolve to, and the site's result digest. */
  withPageTypes(targetOf: (index: number, written: PageTypeManifest) => PageTypeTarget, digest: string): this {
    this.pageTypes = (this.manifest.pageTypes ?? []).map((written, index) => {
      const urls = ((written.match?.urls as string[] | undefined) ?? []).map((pattern) => RE2JS.compile(pattern));
      const when = written.match?.when;
      const target = targetOf(index, written);
      return {
        name: String(written.name),
        matchesUrl: (url: string) => urls.length === 0 || urls.some((pattern) => pattern.matcher(url).find()),
        selector: written.match?.selector as string | undefined,
        when: (page: Record<string, unknown>, cost: PageCost) =>
          when === undefined || when === null ? true : predicateResult(this.expand(when, { page }, cost), "match.when"),
        fields: target.fields,
        handlerName: target.handlerName,
        handle: target.handle,
      };
    });
    this.digest = digest;
    return this;
  }

  /** The page type's written parts as the result digest reads them. */
  pageTypeDigestParts(written: PageTypeManifest): Record<string, unknown> {
    const urls = written.match?.urls as string[] | undefined;
    return {
      name: String(written.name),
      match: { urls: urls?.length ? urls : undefined, selector: written.match?.selector, when: conditionText(written.match?.when) },
    };
  }

  follow(link: UrlValue, page: Record<string, unknown>, pageType: string | null, cost: PageCost): boolean {
    const condition = this.manifest.links?.follow;
    if (condition === undefined || condition === null) return true;
    return predicateResult(this.expand(condition, { link, page, pageType }, cost), "links.follow");
  }

  /** The written `links.follow`, for the result digest. */
  followText(): unknown {
    return conditionText(this.manifest.links?.follow);
  }
}

export { DEFAULT_LINK_SELECTOR };
