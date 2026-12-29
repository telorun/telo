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
import { extractFields, type Parsed } from "@telorun/html";
import { hostOf } from "./crawl-scope.js";
import type { PacingBase } from "./crawl-state.js";
import { urlKeyOf } from "./crawl-identity.js";
import type { Crawler } from "./crawler-controller.js";
import type { PreparedSite } from "./declared-site.js";
import { ERR_CRAWL_EXTRACTION_FAILED, ERR_CRAWL_FETCH_FAILED, ERR_CRAWL_PAGE_DISALLOWED, ERR_CRAWL_PAGE_TOO_LARGE, ERR_CRAWL_RENDER_FAILED, ERR_CRAWL_ROBOTS_UNREACHABLE, recordedUrl, selectorOf, statusFailure } from "./failure-records.js";
import { PageCost } from "./page-cost.js";
import { offeredLinks, pageTypeOf } from "./page-reading.js";
import { reducedMarkup } from "./preview-markup.js";
import { abandonBody, readBody } from "./response-body.js";
import { handlerRecord } from "./site-catalog.js";
import type { Issue, SiteDefinition } from "./site-definition.js";
import { HTML_TYPES, REDIRECTS, RobotsReader, routeOf, statusAccepted, type Route } from "./site-fetch.js";
import { clientAnswerOf, requestPage, type PageResponse } from "./site-render.js";
import { inputIssues } from "./save-site-controller.js";

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;
interface Callable {
  call(args: Record<string, unknown>): unknown;
}

/** Pages one preview fetches at most. */
export const PREVIEW_SAMPLE_LIMIT = 20;
/** The markup a sample answers is cut at this many code points unless asked otherwise. */
export const DEFAULT_MARKUP_LENGTH = 20_000;
const EXTRACTION_FAILURES = new Set(["ERR_HTML_FIELD_MISSING", "ERR_HTML_FIELD_CONVERSION", "ERR_HTML_NOT_SERIALIZABLE"]);

/** What a preview is asked, as plain JSON. */
export interface PreviewInput {
  site: SiteDefinition;
  /** Pages sampled in all, at least every URL of `urls`; 1 when omitted. */
  samples?: number;
  /** Pages sampled first; omitted, the site's seed pages. */
  urls?: string[];
  maxMarkupLength?: number;
}

/** One page a preview fetched, as `Crawl.PreviewSample`. */
export interface PreviewSample {
  url: string;
  status: number;
  pageType: string | null;
  record?: Record<string, unknown>;
  error?: Issue;
  followed: string[];
  dropped: number;
  markup: string | null;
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
  tree: Dispatch;
  allows: Callable;
  crawlDelay: Callable;
  normalize: Callable;
}

interface Pending {
  url: UrlValue;
  depth: number;
  referrer: UrlValue | null;
}

/** One sampled page and the pages it leads to. */
interface Sampled {
  sample: PreviewSample;
  next: Pending[];
}

/**
 * Tries a site definition on real pages through a crawler, writing nothing: it
 * judges the definition as a save would, then fetches pages as a run would —
 * robots.txt, host pacing, the definition's client and credential — breadth
 * first from the URLs asked for or the seeds, classifies and extracts each page,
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
    const findings = inputIssues(await crawler.judge.verdict(definition, catalogs));
    const own = crawler.ownCatalog()!;
    const handlers = Object.fromEntries(
      Object.keys(own.document.handlers).map((key) => [key, { record: handlerRecord(own.document.handlers[key]) }]),
    );
    const prepared = await crawler.previewSite(definition);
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

  /** Fetches the asked pages, then the pages they follow, breadth first, up to the sample count. */
  private async sample(site: PreparedSite, input: PreviewInput, invokeCtx?: InvokeContext): Promise<PreviewSample[]> {
    const start = (input.urls ?? null)?.map((text) => {
      const reading = readUrlText(text);
      if (!("value" in reading)) throw new RuntimeError("ERR_INVALID_VALUE", `${this.describe}: '${text}' is not a URL: ${reading.refusal}.`);
      return reading.value;
    }) ?? [...site.seeds];
    const total = Math.min(PREVIEW_SAMPLE_LIMIT, Math.max(input.samples ?? 1, start.length));
    const maxMarkup = input.maxMarkupLength ?? DEFAULT_MARKUP_LENGTH;
    const route = routeOf(this.crawler, site, `preview:${site.name}`);
    const queue: Pending[] = start.map((url) => ({ url: this.normalized(url), depth: 0, referrer: null }));
    const seen = new Set<string>();
    const samples: PreviewSample[] = [];
    while (queue.length > 0 && samples.length < total) {
      const pending = queue.shift()!;
      const text = writeUrlText(pending.url);
      if (seen.has(text)) continue;
      seen.add(text);
      const { sample, next } = await this.samplePage(site, route, pending, maxMarkup, invokeCtx);
      samples.push(sample);
      queue.push(...next);
    }
    return samples;
  }

  private async samplePage(site: PreparedSite, route: Route, pending: Pending, maxMarkup: number, invokeCtx?: InvokeContext): Promise<Sampled> {
    const { url } = pending;
    const urlText = writeUrlText(url);
    const shown = recordedUrl(urlText);
    const settings = this.crawler.settings;
    const failed = (status: number, code: string, message: string, pointer = ""): Sampled => ({
      sample: { url: shown, status, pageType: null, error: { pointer, code, message }, followed: [], dropped: 0, markup: null },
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
    const entry = `preview/${crypto.randomUUID()}/${urlKeyOf(urlText)}`;
    const holder = `${entry}/${this.now()}`;
    await this.takeLane(host, entry, holder, base, invokeCtx);

    let response!: PageResponse;
    let body: Uint8Array | undefined;
    let kind!: "redirect" | "refused" | "file" | "tooLarge" | "page";
    try {
      try {
        response = await requestPage(
          {
            describe: this.describe,
            crawler: this.crawler,
            ctx: this.ctx,
            site,
            route,
            url,
            normalize: (target) => this.normalized(target),
            stored: undefined,
            isPage: true,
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
      const status = response.status;
      const location = response.headers.location;
      if (response.redirectedTo || (REDIRECTS.has(status) && location !== undefined && resolveUrl(response.url, location))) kind = "redirect";
      else if (!statusAccepted(status, settings.statuses)) kind = "refused";
      else if (!HTML_TYPES.has(response.mediaType)) kind = "file";
      else {
        body = await readBody(response.body, settings.maxBodyBytes);
        kind = body ? "page" : "tooLarge";
      }
      if (kind !== "page" && kind !== "tooLarge") abandonBody(response.body);
    } finally {
      await this.crawler.state.releaseLane(host, holder, this.now(), base);
    }

    const status = response.status;
    switch (kind) {
      case "redirect": {
        const target = response.redirectedTo ?? this.normalized(resolveUrl(response.url, response.headers.location!)!);
        const inScope = site.scope.refusal(target) === undefined;
        return {
          sample: { url: shown, status, pageType: null, followed: inScope ? [writeUrlText(target)] : [], dropped: inScope ? 0 : 1, markup: null },
          next: inScope ? [{ url: target, depth: pending.depth, referrer: url }] : [],
        };
      }
      case "refused": {
        const code = statusFailure({ name: site.name, run: "", url: urlText, referrer: null, linkText: null }, status, settings.token).code;
        return failed(status, code, `${shown} answered ${status}`);
      }
      case "file":
        return { sample: { url: shown, status, pageType: null, followed: [], dropped: 0, markup: null }, next: [] };
      case "tooLarge":
        return failed(status, ERR_CRAWL_PAGE_TOO_LARGE, `${shown} is larger than the crawler's maxBodyBytes of ${settings.maxBodyBytes} bytes`);
      case "page":
        return this.readPage(site, pending, response, body!, maxMarkup, invokeCtx);
    }
  }

  /** Classifies and extracts a fetched HTML page and reads the links the site's rules keep, as a run would. */
  private async readPage(
    site: PreparedSite,
    pending: Pending,
    response: PageResponse,
    body: Uint8Array,
    maxMarkup: number,
    invokeCtx?: InvokeContext,
  ): Promise<Sampled> {
    const urlText = writeUrlText(pending.url);
    const shown = recordedUrl(urlText);
    const { charset } = response;
    const document = (await this.collaborators.tree(
      { html: { bytes: body, ...(charset ? { charset } : {}) }, baseUrl: response.baseUrl },
      invokeCtx,
    )) as Parsed;
    // A preview's page belongs to no stored site, run or frontier entry.
    const page: Record<string, unknown> = {
      id: "",
      site: { id: "", name: site.name, revision: null },
      pageType: null,
      run: "",
      url: response.url,
      status: BigInt(response.status),
      headers: response.headers,
      mediaType: response.mediaType,
      body,
      document,
      depth: BigInt(pending.depth),
      referrer: pending.referrer,
      fetchedAt: this.ctx.now(),
    };
    const cost = new PageCost();
    const pageType = pageTypeOf(site, urlText, document, page, cost);
    page.pageType = pageType?.name ?? null;

    let record: Record<string, unknown> | undefined;
    let error: Issue | undefined;
    if (pageType?.fields) {
      try {
        record = extractFields(pageType.fields, document, `${this.describe}: page type '${pageType.name}'`);
      } catch (err) {
        if (!(isInvokeError(err) && EXTRACTION_FAILURES.has(err.code))) throw err;
        const field = String((err.data as { field?: unknown } | undefined)?.field ?? "");
        const index = site.pageTypes.indexOf(pageType);
        error = {
          pointer: `/site/pageTypes/${index}/extract/fields/${field.split(".").join("/fields/")}`,
          code: ERR_CRAWL_EXTRACTION_FAILED,
          message: `${shown} has no value for field '${field}' of page type '${pageType.name}' (selector ${selectorOf(pageType.fields, field) ?? ""})`,
        };
      }
    }

    const { offered, dropped } = offeredLinks(site, document, page, (url) => this.normalized(url), this.crawler.settings.maxLinks, cost);
    const beyondDepth = site.maxDepth !== undefined && pending.depth + 1 > site.maxDepth;
    const followed = beyondDepth ? [] : offered;
    return {
      sample: {
        url: shown,
        status: response.status,
        pageType: pageType?.name ?? null,
        ...(record ? { record } : {}),
        ...(error ? { error } : {}),
        followed: followed.map((link) => writeUrlText(link.url)),
        dropped: dropped + (offered.length - followed.length),
        markup: reducedMarkup(document, maxMarkup),
      },
      next: followed.map((link) => ({ url: link.url, depth: pending.depth + 1, referrer: response.url })),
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
