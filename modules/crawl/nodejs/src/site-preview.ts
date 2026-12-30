import {
  durationMs,
  isCelDuration,
  isInvokeError,
  readUrlText,
  resolveUrl,
  RuntimeError,
  timestampMillis,
  writeUrlText,
  type InvokeContext,
  type ResourceContext,
  type UrlValue,
} from "@telorun/sdk";
import type { Parsed } from "@telorun/html";
import { hostOf } from "./crawl-scope.js";
import type { PacingBase } from "./crawl-state.js";
import { requestKeyOf, type CrawlRequest } from "./crawl-identity.js";
import type { Crawler } from "./crawler-controller.js";
import type { PreparedSite, SeedRequest } from "./declared-site.js";
import {
  cut,
  ERR_CRAWL_EXTRACTION_FAILED,
  ERR_CRAWL_FETCH_FAILED,
  ERR_CRAWL_LINKS_FAILED,
  ERR_CRAWL_PAGE_DISALLOWED,
  ERR_CRAWL_PAGE_MALFORMED,
  ERR_CRAWL_PAGE_TOO_LARGE,
  ERR_CRAWL_RENDER_FAILED,
  ERR_CRAWL_ROBOTS_UNREACHABLE,
  FOREIGN_TEXT_MAX,
  recordedUrl,
  statusFailure,
} from "./failure-records.js";
import { isHtml, isText } from "./media-types.js";
import { PageCost } from "./page-cost.js";
import { excerptOf, shortened } from "./page-excerpt.js";
import {
  builtLinks,
  linkBase,
  LinksFailure,
  noDocument,
  offeredLinks,
  pageTypeOf,
  readRecord,
  type BuiltLinks,
  type Link,
  type OfferedLink,
} from "./page-reading.js";
import { fileNameOf, type ReadBytes } from "./response-body.js";
import { handlerRecord, requestBodyIssues, type Catalog } from "./site-catalog.js";
import { requestContent } from "./request-body.js";
import type { Issue, SiteDefinition } from "./site-definition.js";
import { RobotsReader, routeOf, statusAccepted, type Route } from "./site-fetch.js";
import { clientAnswerOf, isRedirect, requestPage, type PageResponse } from "./site-render.js";
import { inputIssues } from "./save-site-controller.js";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;
interface Callable {
  call(args: Record<string, unknown>): unknown;
}

/** Pages one preview fetches at most. */
export const PREVIEW_SAMPLE_LIMIT = 20;
/** The excerpt a sample answers is cut at this many code points unless asked otherwise. */
export const DEFAULT_EXCERPT_LENGTH = 20_000;

/** What a preview is asked, as plain JSON. */
export interface PreviewInput {
  site: SiteDefinition;
  /** Pages sampled in all, at least every URL of `urls`; 1 when omitted. */
  samples?: number;
  /** Pages sampled first; omitted, the site's seed pages. */
  urls?: string[];
  /** Requests with a body sampled first, after `urls`. */
  requests?: PreviewRequestInput[];
  maxExcerptLength?: number;
}

/** A request with a body as a preview is given one, as `Crawl.SeedRequest`. */
export interface PreviewRequestInput {
  url: string;
  body: unknown;
  contentType?: string;
}

/** One page a preview fetched, as `Crawl.PreviewSample`. */
export interface PreviewSample {
  url: string;
  /** The request with a body the sample answers, as it was written; null for a GET. */
  request: { url: string; body: unknown; contentType: string } | null;
  status: number;
  /** What the page's first bytes prove it to be, else as declared; null for a page that was not read. */
  mediaType: string | null;
  pageType: string | null;
  record?: Record<string, unknown>;
  error?: Issue;
  followed: string[];
  dropped: number;
  excerpt: string | null;
}

export interface PreviewResult {
  /** Why a live build of the crawler would refuse the definition, each pointer under `/site`. */
  findings: Issue[];
  /** Every handler key of this build's crawler with the `record` it takes. */
  handlers: Record<string, { record: Record<string, unknown> | null }>;
  samples: PreviewSample[];
}

/** The collaborators a preview dispatches to. */
export interface PreviewCollaborators {
  detect: Dispatch;
  tree: Dispatch;
  allows: Callable;
  crawlDelay: Callable;
  normalize: Callable;
}

interface Pending {
  request: CrawlRequest;
  /** The request's body as it was written, which its sample shows. */
  written?: unknown;
  depth: number;
  referrer: UrlValue | null;
  link: Link | null;
}

/** The pages one sampled page leads to, and how many of them were fetched. */
interface Source {
  readonly pages: readonly Pending[];
  next: number;
  taken: number;
}

/**
 * The pages still to sample, one of each page before the second of any, so a list
 * of many pages of one kind does not hide what the pages it leads to link to.
 */
class SampleQueue {
  private readonly sources: Source[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly start: Pending[]) {}

  add(pages: readonly Pending[]): void {
    this.sources.push({ pages, next: 0, taken: 0 });
  }

  /** The pages asked for, then the first unseen page of the source that gave the fewest, the earliest of them first. */
  take(): Pending | undefined {
    for (let asked = this.start.shift(); asked; asked = this.start.shift()) {
      if (this.unseen(asked)) return asked;
    }
    for (const source of [...this.sources].sort((a, b) => a.taken - b.taken)) {
      while (source.next < source.pages.length) {
        const pending = source.pages[source.next++]!;
        if (!this.unseen(pending)) continue;
        source.taken++;
        return pending;
      }
    }
    return undefined;
  }

  private unseen({ request }: Pending): boolean {
    const key = requestKeyOf(request);
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
}

/** The request a sample names: the one with a body it answers, else null. */
function sampledRequest({ request, written }: Pending): PreviewSample["request"] {
  return request.body === undefined
    ? null
    : { url: recordedUrl(writeUrlText(request.url)), body: written, contentType: request.contentType! };
}

/** The issues of the bodies a preview's `requests` write, by the first of `catalogs` that lets none through. */
export function requestIssues(requests: readonly PreviewRequestInput[], catalogs: readonly Catalog[]): Issue[] {
  for (const catalog of catalogs) {
    const issues = requestBodyIssues(requests, "/requests", catalog);
    if (issues.length > 0) return issues;
  }
  return [];
}

/** One sampled page and the pages it leads to. */
interface Sampled {
  sample: PreviewSample;
  next: Pending[];
}

/**
 * Tries a site definition on real pages through a crawler, writing nothing: it
 * judges the definition as a save would, then fetches pages as a run would —
 * robots.txt, host pacing, the definition's client and credential — from the
 * URLs asked for or the seeds, then one link of each page before the second of
 * any, classifies and extracts each page,
 * and answers the links the cheap tiers keep. The link filter and handlers are
 * never called.
 */
export class SitePreview {
  private readonly robots: RobotsReader;

  constructor(
    private readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
    private readonly collaborators: PreviewCollaborators,
  ) {
    this.robots = new RobotsReader(describe, crawler, ctx);
  }

  async run(input: PreviewInput, invokeCtx?: InvokeContext): Promise<PreviewResult> {
    const definition = input.site;
    const crawler = this.crawler;
    const catalogs = (await crawler.judge.catalogs(invokeCtx)) ?? [];
    const barred = requestIssues(input.requests ?? [], catalogs);
    const findings = [...inputIssues(await crawler.judge.verdict(definition, catalogs)), ...barred];
    const own = crawler.ownCatalog()!;
    const handlers = Object.fromEntries(
      Object.keys(own.document.handlers).map((key) => [key, { record: handlerRecord(own.document.handlers[key]) }]),
    );
    // A preview naming a body the crawler does not let through sends nothing.
    const prepared = barred.length > 0 ? undefined : await crawler.previewSite(definition);
    if (!prepared) return { findings, handlers, samples: [] };
    try {
      const samples = await this.sample(prepared.site, input, invokeCtx);
      return { findings, handlers, samples };
    } finally {
      await prepared.release();
    }
  }

  private normalized(url: UrlValue): UrlValue {
    return this.collaborators.normalize.call({ url }) as UrlValue;
  }

  /** Fetches the asked pages, then the pages they lead to, up to the sample count. */
  private async sample(site: PreparedSite, input: PreviewInput, invokeCtx?: InvokeContext): Promise<PreviewSample[]> {
    const urlOf = (text: string): UrlValue => {
      const reading = readUrlText(text);
      if (!("value" in reading)) throw new RuntimeError("ERR_INVALID_VALUE", `${this.describe}: '${text}' is not a URL: ${reading.refusal}.`);
      return reading.value;
    };
    const got = (url: UrlValue): Pending => ({ request: { url: this.normalized(url) }, depth: 0, referrer: null, link: null });
    const posted = ({ url, content, written }: SeedRequest): Pending => ({
      request: { url: this.normalized(url), ...content },
      written,
      depth: 0,
      referrer: null,
      link: null,
    });
    const asked = input.urls !== undefined || input.requests !== undefined;
    const start = asked
      ? [
          ...(input.urls ?? []).map((text) => got(urlOf(text))),
          ...(input.requests ?? []).map(({ url, body, contentType }) => {
            const content = requestContent(body, contentType);
            if ("refusal" in content) throw new RuntimeError("ERR_INVALID_VALUE", `${this.describe}: a request cannot be sent: ${content.refusal}.`);
            return posted({ url: urlOf(url), content, written: body });
          }),
        ]
      : [...site.seeds.map(got), ...site.requests.map(posted)];
    const total = Math.min(PREVIEW_SAMPLE_LIMIT, Math.max(input.samples ?? 1, start.length));
    const maxExcerpt = input.maxExcerptLength ?? DEFAULT_EXCERPT_LENGTH;
    const route = routeOf(this.crawler, site, `preview:${site.name}`);
    const queue = new SampleQueue(start);
    const samples: PreviewSample[] = [];
    while (samples.length < total) {
      const pending = queue.take();
      if (!pending) break;
      const { sample, next } = await this.samplePage(site, route, pending, maxExcerpt, invokeCtx);
      samples.push(sample);
      queue.add(next);
    }
    return samples;
  }

  private async samplePage(site: PreparedSite, route: Route, pending: Pending, maxExcerpt: number, invokeCtx?: InvokeContext): Promise<Sampled> {
    const { url } = pending.request;
    const urlText = writeUrlText(url);
    const shown = recordedUrl(urlText);
    const settings = this.crawler.settings;
    const request = sampledRequest(pending);
    const failed = (status: number, code: string, message: string, pointer = ""): Sampled => ({
      sample: { url: shown, request, status, mediaType: null, pageType: null, error: { pointer, code, message }, followed: [], dropped: 0, excerpt: null },
      next: [],
    });

    let rules: unknown;
    try {
      rules = await this.robots.rules(url, route, true, invokeCtx);
    } catch (err) {
      if (isInvokeError(err) && err.code === ERR_CRAWL_ROBOTS_UNREACHABLE) {
        return failed(0, err.code, `the robots.txt of ${String((err.data as { origin?: unknown }).origin)} could not be read through client ${route.name}`);
      }
      if (isInvokeError(err) && err.code === ERR_CRAWL_FETCH_FAILED) {
        return failed(0, err.code, `the robots.txt of ${hostOf(url)} could not be fetched through client ${route.name} (${String((err.data as { reason?: unknown }).reason)})`);
      }
      throw err;
    }
    if (!this.collaborators.allows.call({ rules, userAgent: settings.token, url })) {
      return failed(0, ERR_CRAWL_PAGE_DISALLOWED, `robots.txt refuses ${shown} to the user agent ${settings.token}`);
    }
    const crawlDelay = this.collaborators.crawlDelay.call({ rules, userAgent: settings.token });

    const host = hostOf(url);
    const base: PacingBase = {
      floorDelayMs: settings.floorDelayMs,
      floorConcurrency: settings.floorConcurrency,
      robotsDelayMs: isCelDuration(crawlDelay) ? (durationMs(crawlDelay) ?? 0) : 0,
      leaseMs: settings.leaseMs,
      site: `preview:${site.name}`,
      demand: {
        delayMs: site.politeness.delayMs ?? settings.floorDelayMs,
        concurrency: site.politeness.concurrency ?? settings.floorConcurrency,
      },
    };
    const entry = `preview/${crypto.randomUUID()}/${requestKeyOf(pending.request)}`;
    const holder = `${entry}/${this.now()}`;
    await this.takeLane(host, entry, holder, base, invokeCtx);

    let response!: PageResponse;
    let read: ReadBytes | undefined;
    let kind!: "redirect" | "refused" | "file" | "tooLarge" | "page";
    try {
      try {
        response = await requestPage(
          {
            describe: this.describe,
            detect: this.collaborators.detect,
            crawler: this.crawler,
            ctx: this.ctx,
            site,
            route,
            url,
            ...(pending.request.body === undefined
              ? {}
              : { content: { body: pending.request.body, contentType: pending.request.contentType! } }),
            normalize: (target) => this.normalized(target),
            stored: undefined,
            isPage: true,
            showsText: true,
            knownFile: false,
            deadline: this.ctx.clock.monotonicNow() + settings.leaseMs,
          },
          invokeCtx,
        );
      } catch (err) {
        if (isInvokeError(err) && err.code === ERR_CRAWL_FETCH_FAILED) {
          return failed(0, err.code, `${shown} could not be fetched through client ${route.name} (${String((err.data as { reason?: unknown }).reason)})`);
        }
        if (isInvokeError(err) && err.code === ERR_CRAWL_RENDER_FAILED) {
          const answered = clientAnswerOf(err);
          return failed(
            0,
            err.code,
            `${shown} could not be rendered (${String((err.data as { causeCode?: unknown }).causeCode)})${answered ? `; ${answered}` : ""}`,
          );
        }
        throw err;
      }
      if (response.redirectedTo || isRedirect(response)) kind = "redirect";
      else if (!statusAccepted(response.status, settings.statuses)) kind = "refused";
      else if (response.isRead || isText(response.mediaType)) {
        read = await response.body.upTo(settings.maxBodyBytes);
        kind = !response.isRead ? "file" : read.whole ? "page" : "tooLarge";
      } else kind = "file";
      response.body.abandon();
    } finally {
      await this.crawler.state.releaseLane(host, holder, this.now(), base);
    }

    const status = response.status;
    switch (kind) {
      case "redirect": {
        const target = response.redirectedTo ?? this.normalized(resolveUrl(response.url, response.headers.location!)!);
        const inScope = site.scope.refusal(target) === undefined;
        // A 307 or 308 repeats the request; any other redirect is followed with a GET.
        const repeats = !response.redirectedTo && (status === 307 || status === 308);
        return {
          sample: {
            url: shown,
            request,
            status,
            mediaType: null,
            pageType: null,
            followed: inScope ? [writeUrlText(target)] : [],
            dropped: inScope ? 0 : 1,
            excerpt: null,
          },
          next: inScope
            ? [
                {
                  ...(repeats ? { request: { ...pending.request, url: target }, written: pending.written } : { request: { url: target } }),
                  depth: pending.depth,
                  referrer: url,
                  link: pending.link,
                },
              ]
            : [],
        };
      }
      case "refused": {
        const code = statusFailure({ name: site.name, run: "", url: urlText, referrer: null, linkText: null }, status, settings.token).code;
        return failed(status, code, `${shown} answered ${status}`);
      }
      case "file":
        return this.unread(shown, request, response, read?.bytes, undefined, maxExcerpt);
      case "tooLarge":
        return failed(status, ERR_CRAWL_PAGE_TOO_LARGE, `${shown} is larger than the crawler's maxBodyBytes of ${settings.maxBodyBytes} bytes`);
      case "page":
        return this.readPage(site, pending, response, read!.bytes, maxExcerpt, invokeCtx);
    }
  }

  /** The sample of a response no page type of the site reads. */
  private unread(url: string, request: PreviewSample["request"], response: PageResponse, body: Uint8Array | undefined, document: Parsed | undefined, maxExcerpt: number): Sampled {
    const { status, mediaType } = response;
    const excerpt = body === undefined ? null : excerptOf(response, body, document, maxExcerpt);
    return { sample: { url, request, status, mediaType, pageType: null, followed: [], dropped: 0, excerpt }, next: [] };
  }

  /** Classifies and extracts a fetched page and reads the links the site's rules keep, as a run would. */
  private async readPage(
    site: PreparedSite,
    pending: Pending,
    response: PageResponse,
    body: Uint8Array,
    maxExcerpt: number,
    invokeCtx?: InvokeContext,
  ): Promise<Sampled> {
    const urlText = writeUrlText(pending.request.url);
    const shown = recordedUrl(urlText);
    const { charset, status, mediaType } = response;
    const document = isHtml(mediaType)
      ? ((await this.collaborators.tree(
          { html: { bytes: body, ...(charset ? { charset } : {}) }, baseUrl: response.baseUrl },
          invokeCtx,
        )) as Parsed)
      : noDocument(response.baseUrl);
    // A preview's page belongs to no stored site, run or frontier entry.
    const page: Record<string, unknown> = {
      id: "",
      site: { id: "", name: site.name, revision: null },
      pageType: null,
      run: "",
      url: response.url,
      status: BigInt(status),
      headers: response.headers,
      mediaType,
      fileName: fileNameOf(response.headers["content-disposition"]),
      body,
      document,
      depth: BigInt(pending.depth),
      referrer: pending.referrer,
      link: pending.link,
      requestBody: pending.request.body ?? null,
      fetchedAt: this.ctx.now(),
    };
    const cost = new PageCost();
    const pageType = pageTypeOf(site, urlText, document, page, cost);
    if (!pageType && !isHtml(mediaType)) return this.unread(shown, sampledRequest(pending), response, body, document, maxExcerpt);
    page.pageType = pageType?.name ?? null;
    const at = pageType ? `/site/pageTypes/${site.pageTypes.indexOf(pageType)}` : "";

    let record: Readonly<Record<string, unknown>> | undefined;
    let error: Issue | undefined;
    const read = await readRecord(pageType, response, body, invokeCtx);
    if (read?.outcome === "extracted") record = read.fields;
    else if (read?.outcome === "malformed") {
      error = {
        pointer: `${at}/extract`,
        code: ERR_CRAWL_PAGE_MALFORMED,
        message: `${shown} is not a document page type '${pageType!.name}' can read: ${cut(read.message, FOREIGN_TEXT_MAX)}`,
      };
    } else if (read) {
      error = {
        pointer: `${at}/extract/fields/${read.field.split(".").join("/fields/")}`,
        code: ERR_CRAWL_EXTRACTION_FAILED,
        message: `${shown} has no value for field '${read.field}' of page type '${pageType!.name}' (selector ${read.selector || '""'})`,
      };
    }

    const normalize = (url: UrlValue) => this.normalized(url);
    let built: BuiltLinks | undefined;
    const links = builtLinks(site, error ? undefined : pageType, page, record, linkBase(document, page), normalize, cost);
    if (links instanceof LinksFailure) {
      error = {
        pointer: `${at}/links`,
        code: ERR_CRAWL_LINKS_FAILED,
        message: `the links of page type '${pageType!.name}' failed on ${shown} with ${links.causeCode}: ${links.reason}`,
      };
    } else built = links;

    // A page whose links failed follows none of them, as in a run.
    const { offered, dropped } = built
      ? offeredLinks(site, document, page, built, normalize, this.crawler.settings.maxLinks, cost)
      : { offered: [], dropped: 0 };
    const beyondDepth = site.maxDepth !== undefined && pending.depth + 1 > site.maxDepth;
    const followed: OfferedLink[] = beyondDepth ? [] : offered;
    return {
      sample: {
        url: shown,
        request: sampledRequest(pending),
        status,
        mediaType,
        pageType: pageType?.name ?? null,
        ...(record ? { record: shortened(record) as Record<string, unknown> } : {}),
        ...(error ? { error } : {}),
        followed: followed.map(({ link }) => writeUrlText(link.url)),
        dropped: dropped + (offered.length - followed.length),
        excerpt: excerptOf(response, body, document, maxExcerpt),
      },
      next: followed.map(({ link, request, written }) => ({ request, written, depth: pending.depth + 1, referrer: response.url, link })),
    };
  }

  private now(): number {
    return timestampMillis(this.ctx.now());
  }

  /** Waits for a lane of `host` under the strictest pacing asked of it, as an entry of a run waits for its turn. */
  private async takeLane(host: string, entry: string, holder: string, base: PacingBase, invokeCtx?: InvokeContext): Promise<void> {
    for (;;) {
      const lane = await this.crawler.state.acquireLane(host, entry, holder, this.now(), base);
      if (lane.acquired) return;
      await this.wait(Math.max(0, lane.notBefore - this.now()), invokeCtx);
    }
  }

  private wait(ms: number, invokeCtx?: InvokeContext): Promise<void> {
    return new Promise((resolve, reject) => {
      const token = invokeCtx?.cancellation;
      let stopListening = () => {};
      const disarm = this.ctx.clock.schedule(ms, () => {
        stopListening();
        resolve();
      });
      if (token) {
        stopListening = token.onCancelled(() => {
          disarm();
          try {
            token.throwIfCancelled();
          } catch (err) {
            reject(err);
          }
        });
      }
    });
  }
}
