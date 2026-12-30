import { createHash } from "node:crypto";
import {
  celTimestampFromMillis,
  durationMs,
  InvokeError,
  isCancellationError,
  isCelDuration,
  isCelTimestamp,
  isInvokeError,
  isSuspension,
  readUrlText,
  resolveInvocableDispatcher,
  resolveUrl,
  RuntimeError,
  timestampMillis,
  writeUrlText,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type UrlValue,
} from "@telorun/sdk";
import type { ExtractionOutcome } from "@telorun/codec";
import type { Parsed } from "@telorun/html";
import { bodyBytes, encodeMessageBody } from "@telorun/queue";
import { canonicalJson } from "./canonical-json.js";
import { hostOf, originOf } from "./crawl-scope.js";
import { PAGE_RECORD_TTL_MS, type FileFacts, type PacingBase, type PageRecord, type StoredLink } from "./crawl-state.js";
import { entryId, requestKeyOf, type CrawlRequest } from "./crawl-identity.js";
import { isCrawler, type Crawler } from "./crawler-controller.js";
import type { PreparedLinkFilter, PreparedPageType, PreparedSite } from "./declared-site.js";
import {
  causeCodeOf,
  cut,
  ERR_CRAWL_EXTRACTION_FAILED,
  ERR_CRAWL_FETCH_FAILED,
  ERR_CRAWL_HANDLER_FAILED,
  ERR_CRAWL_LINK_FILTER_FAILED,
  ERR_CRAWL_LINKS_FAILED,
  ERR_CRAWL_PAGE_DISALLOWED,
  ERR_CRAWL_PAGE_MALFORMED,
  ERR_CRAWL_PAGE_TOO_LARGE,
  ERR_CRAWL_RENDER_FAILED,
  ERR_CRAWL_ROBOTS_UNREACHABLE,
  ERR_CRAWL_STATE_UNAVAILABLE,
  FOREIGN_TEXT_MAX,
  ownDisplayMessage,
  pageFailure,
  recordedUrl,
  statusFailure,
  type FailingPage,
} from "./failure-records.js";
import { isHtml } from "./media-types.js";
import { PageCost } from "./page-cost.js";
import {
  builtLinks,
  LINK_TEXT_MAX,
  linkBase,
  LinksFailure,
  noDocument,
  offeredLinks,
  pageTypeOf,
  readRecord,
  refusedLinksNote,
  type BuiltLinks,
  type Link,
  type OfferedLink,
} from "./page-reading.js";
import { fileNameOf } from "./response-body.js";
import { RobotsReader, routeOf, statusAccepted, type Validators } from "./site-fetch.js";
import { isRedirect, requestPage, type PageResponse as Response } from "./site-render.js";
import { ERR_CRAWL_STORE_UNAVAILABLE, inTransaction } from "./site-store-guard.js";
import type { EntryCounts, EntryFailure, EntryOutcome, FileResponse, StoredSite } from "./site-store-contract.js";

/** Failures raised around a visit rather than inside it — the attempt's time ran out, its
 *  worker died, or the site store could not take the visit's own record — so only a
 *  dead-letter can record them. */
const RAISED_AROUND_A_VISIT = new Set(["ERR_QUEUE_TIMEOUT", "ERR_QUEUE_LEASE_EXPIRED", ERR_CRAWL_STORE_UNAVAILABLE]);
/** The protocol's own bound on a sitemap; its own parser enforces it uncompressed. */
const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;
/** The queue's refusal of a message over its `maxMessageBytes`. */
const ERR_QUEUE_MESSAGE_TOO_LARGE = "ERR_QUEUE_MESSAGE_TOO_LARGE";
/** The most messages one enqueue takes. */
const ENQUEUE_BATCH = 1000;
/** How long an entry whose configuration this replica cannot prepare is set aside. */
const PARK_MS = 30_000;
const ZERO_COUNTS: EntryCounts = { extracted: 0, filterLimited: 0, linksFollowed: 0, filterCalls: 0, filterCacheHits: 0, newFiles: 0 };

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;
interface Callable {
  call(args: Record<string, unknown>): unknown;
}

interface FrontierEntry {
  site: string;
  run: string;
  type: "page" | "sitemap";
  url: UrlValue;
  depth: number | bigint;
  referrer: UrlValue | null;
  lastmod: CelTimestamp | null;
  link: Link | null;
  /** Present on a request with a body, which is a POST. */
  body?: string;
  contentType?: string;
}

interface Queued {
  id: string;
  message: FrontierEntry;
}

interface VisitorResource {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
  detect: unknown;
  allows: unknown;
  crawlDelay: unknown;
  sitemap: unknown;
  tree: unknown;
  enqueue: unknown;
  normalize?: unknown;
  defaultNormalize: unknown;
}

interface VisitInputs {
  op: "seed" | "page" | "dead";
  site?: string;
  run?: string;
  message?: FrontierEntry | null;
  delivery?: { messageId?: string; attempt?: unknown; enqueuedAt?: unknown };
  error?: Record<string, unknown>;
}

type VisitOutcome = EntryOutcome | "parked";

interface VisitResult {
  outcome?: VisitOutcome;
  deferUntil: CelTimestamp | null;
}

/** One delivery of an entry, with the site configuration it runs under. */
interface Delivery {
  site: PreparedSite;
  row: StoredSite;
  message: FrontierEntry;
  urlText: string;
  /** The entry's request, as its page record, its settlement and its file row are keyed. */
  requestKey: string;
  attempt: number;
  /** The monotonic instant the attempt's `timeout` passes. */
  deadline: number;
  /** 1 once this visit listed a file its run saw first, which it counts however it ends. */
  newFiles: number;
}

/** A header's instant (`Last-Modified`), or null when it is absent or not an HTTP date. */
function headerInstant(value: string | undefined): CelTimestamp | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? timestamp(ms) : null;
}

/** How a worked entry ends: its outcome, why, what it adds to the run's counts and the failure it records. */
type Finish = (outcome: EntryOutcome, reason?: string, counts?: Partial<EntryCounts>, failure?: EntryFailure) => Promise<VisitResult>;

function timestamp(ms: number): CelTimestamp {
  const value = celTimestampFromMillis(ms);
  if (!isCelTimestamp(value)) throw new RuntimeError("ERR_INVALID_VALUE", `${ms} is no instant.`);
  return value;
}

export function isCallable(value: unknown): value is Callable {
  return value !== null && typeof value === "object" && typeof (value as Callable).call === "function";
}

/** A followed link as a page record keeps it, and as an unchanged page follows it again. */
function storedLinkOf({ link, request }: OfferedLink): StoredLink {
  return { url: writeUrlText(link.url), text: link.text, rel: link.rel, nofollow: link.nofollow, ...contentOf(request) };
}

function offeredLinkOf(stored: StoredLink): OfferedLink | undefined {
  const reading = readUrlText(stored.url);
  if (!("value" in reading)) return undefined;
  const url = reading.value;
  const link = { url, text: stored.text, rel: [...stored.rel], nofollow: stored.nofollow };
  return { link, request: { url, ...contentOf(stored) } };
}

/** The body and content type a request with a body is sent with; nothing for one without. */
function contentOf({ body, contentType }: { readonly body?: string; readonly contentType?: string }): { body: string; contentType: string } | Record<string, never> {
  return body === undefined ? {} : { body, contentType: contentType! };
}

/** The failure of a page not worked to its end, grouped by the code that stopped it. */
function unfinishedFailure(page: FailingPage, cause: string): EntryFailure {
  const causeCode = cut(cause, FOREIGN_TEXT_MAX);
  return pageFailure(page, ERR_CRAWL_HANDLER_FAILED, { pageType: "", handler: "", causeCode, unfinished: 1 }, { causeCode });
}

/**
 * Works one frontier entry of any site of the crawler. Before anything else it
 * checks the entry's site row still holds the entry's run; then robots.txt, the
 * run's page budget and the host's turn under the strictest pacing asked of it,
 * the fetch, the page type, extraction and handler, and the links followed. Every
 * entry it works is settled in the site store under its delivery's attempt.
 */
class Visitor implements ResourceInstance<VisitInputs, VisitResult> {
  /** Failures this visitor already settled for its entry, so they are not settled again on their way out. */
  private readonly recorded = new WeakSet<object>();
  private bound?: Bound;

  constructor(
    private readonly describe: string,
    private readonly resource: VisitorResource,
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
  ) {
    this.robots = new RobotsReader(describe, crawler, ctx);
  }

  private readonly robots: RobotsReader;

  async invoke(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    switch (inputs.op) {
      case "seed":
        return this.seed(inputs, invokeCtx);
      case "dead":
        return this.dead(inputs, invokeCtx);
      case "page":
        return this.page(inputs, invokeCtx);
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  /** The collaborators, resolved once on first use. */
  private wired(): Bound {
    if (this.bound) return this.bound;
    const ctx = this.ctx;
    const resource = this.resource;
    const slot = (name: string) => () => `${this.describe}: '${name}'`;
    const dispatch = (name: keyof VisitorResource) => resolveInvocableDispatcher(resource[name], ctx, slot(name));
    const callable = (name: keyof VisitorResource, kind: string) => ctx.resolveRef(resource[name], isCallable, slot(name), kind);
    const written = resource.normalize !== undefined && resource.normalize !== null;
    this.bound = {
      detect: dispatch("detect"),
      sitemap: dispatch("sitemap"),
      tree: dispatch("tree"),
      enqueue: dispatch("enqueue"),
      allows: callable("allows", "Robots.Allows"),
      crawlDelay: callable("crawlDelay", "Robots.CrawlDelay"),
      normalize: callable(written ? "normalize" : "defaultNormalize", "Url.Normalize"),
    };
    return this.bound;
  }

  private now(): number {
    return timestampMillis(this.ctx.now());
  }

  private normalized(url: UrlValue): UrlValue {
    return this.wired().normalize.call({ url }) as UrlValue;
  }

  private queued(
    site: string,
    run: string,
    type: "page" | "sitemap",
    request: CrawlRequest,
    depth: number,
    referrer: UrlValue | null,
    lastmod: CelTimestamp | null,
    link: Link | null,
  ): Queued {
    const message = { site, run, type, url: request.url, depth, referrer, lastmod, link, ...contentOf(request) };
    return { id: entryId(site, run, requestKeyOf(request)), message };
  }

  /** Adds entries to the frontier. An id already holding another body is a URL
   *  found again by another way: the store settled every item, so it is dedupe. */
  private async enqueue(entries: Queued[], invokeCtx?: InvokeContext): Promise<void> {
    const unique = [...new Map(entries.map((entry) => [entry.id, entry])).values()];
    for (let start = 0; start < unique.length; start += ENQUEUE_BATCH) {
      try {
        await this.wired().enqueue({ messages: unique.slice(start, start + ENQUEUE_BATCH) }, invokeCtx);
      } catch (err) {
        if (!(isInvokeError(err) && err.code === "ERR_QUEUE_ID_CONFLICT")) throw err;
      }
    }
  }

  /** The site row of `id`, read for this delivery. */
  private row(id: string, invokeCtx?: InvokeContext): Promise<StoredSite | undefined> {
    return inTransaction(this.crawler.sites, (tx) => tx.site({ crawler: this.crawler.registryName, id }), invokeCtx);
  }

  /** The configuration a run of `row` is worked under here — this build's declaration, or its pinned saved revision — when this replica can prepare it. */
  private async prepared(row: StoredSite): Promise<PreparedSite | undefined> {
    const revision = row.run?.revision;
    if (revision === undefined) return undefined;
    return revision === null ? this.crawler.declaredSite(row.name) : this.crawler.savedSite(row.id, revision);
  }

  /** Enqueues a run's seeds, its seed sitemaps and, when asked, the sitemaps its seed hosts' robots.txt lists. */
  private async seed(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    const siteId = inputs.site!;
    const run = inputs.run!;
    const row = await this.row(siteId, invokeCtx);
    const site = row && row.run?.id === run ? await this.prepared(row) : undefined;
    if (!site) {
      if (row && row.run?.id === run) await this.stampUnprepared(row, invokeCtx);
      return { outcome: "parked", deferUntil: null };
    }
    const entries = [
      ...site.seeds.map((url) => this.queued(siteId, run, "page", { url: this.normalized(url) }, 0, null, null, null)),
      ...site.requests.map(({ url, content }) => this.queued(siteId, run, "page", { url: this.normalized(url), ...content }, 0, null, null, null)),
      ...site.sitemaps.map((url) => this.queued(siteId, run, "sitemap", { url: this.normalized(url) }, 0, null, null, null)),
    ];
    if (site.sitemapsFromRobots) {
      const origins = new Map([...site.seeds, ...site.requests.map((request) => request.url)].map((url) => [originOf(url), url]));
      const route = routeOf(this.crawler, site, `site:${row!.id}`);
      for (const url of origins.values()) {
        const rules = (await this.robots.rules(url, route, false, invokeCtx)) as { sitemaps?: unknown[] };
        const robotsUrl = resolveUrl(url, "/robots.txt") ?? null;
        for (const listed of rules.sitemaps ?? []) {
          const reading = readUrlText(String(listed));
          if (!("value" in reading)) continue;
          const sitemap = this.normalized(reading.value);
          const refused = site.scope.refusal(sitemap);
          if (refused) {
            this.ctx.log.info(`Not reading a sitemap robots.txt lists: ${refused}`, { "url.full": writeUrlText(sitemap) });
            continue;
          }
          entries.push(this.queued(siteId, run, "sitemap", { url: sitemap }, 0, robotsUrl, null, null));
        }
      }
    }
    await this.enqueue(entries, invokeCtx);
    return { deferUntil: null };
  }

  /**
   * Writes the one error log record of a dead page — its site, run and URL, and the
   * failure — then runs the crawler's `onDead`. The visit that failed recorded the
   * failure in the run already; a failure raised around the visit is recorded here.
   */
  private async dead(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    const message = inputs.message ?? null;
    const code = typeof inputs.error?.code === "string" ? inputs.error.code : "INTERNAL_ERROR";
    if (message) {
      const urlText = writeUrlText(message.url);
      this.ctx.log.error(`${this.describe}: a page of run ${message.run} failed for good with ${code}`, {
        "telo.crawl.site": message.site,
        "telo.crawl.run": message.run,
        "url.full": recordedUrl(urlText),
        "error.type": code,
        "error.message": String(inputs.error?.message ?? ""),
      });
      if (RAISED_AROUND_A_VISIT.has(code)) await this.settleUnfinished(message, urlText, code, Number(inputs.delivery?.attempt ?? 1), invokeCtx);
    }
    await this.crawler.onDead(message, inputs.delivery, inputs.error, invokeCtx);
    return { outcome: "failed", deferUntil: null };
  }

  /** Settles an entry whose attempt never ended in its own handling — it ran past the crawler's `timeout`, its worker died, or the site store failed — as `failed`, grouped by that cause. */
  private async settleUnfinished(message: FrontierEntry, urlText: string, cause: string, attempt: number, invokeCtx?: InvokeContext): Promise<void> {
    const row = await this.row(message.site, invokeCtx);
    if (!row || row.run?.id !== message.run) return;
    const page: FailingPage = {
      name: row.name,
      run: message.run,
      url: urlText,
      referrer: message.referrer === null ? null : writeUrlText(message.referrer),
      linkText: message.link?.text ?? null,
    };
    const failure = unfinishedFailure(page, cause);
    await this.settle(message, requestKeyOf(message), urlText, attempt, "failed", ZERO_COUNTS, failure, invokeCtx);
  }

  private async settle(
    message: FrontierEntry,
    requestKey: string,
    url: string,
    attempt: number,
    outcome: EntryOutcome,
    counts: EntryCounts,
    failure: EntryFailure | null,
    invokeCtx?: InvokeContext,
  ): Promise<void> {
    // A failure's values are held to its code's declared schema before they are kept.
    if (failure) this.crawler.displayMessage(failure.code, failure.data);
    // False when the site no longer holds the run, or a later delivery settled: nothing to count.
    await inTransaction(
      this.crawler.sites,
      (tx) =>
        tx.settleEntry({
          crawler: this.crawler.registryName,
          site: message.site,
          run: message.run,
          urlKey: requestKey,
          attempt,
          url: recordedUrl(url),
          outcome,
          counts,
          failure,
        }),
      invokeCtx,
    );
  }

  private async page(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    const deadline = this.ctx.clock.monotonicNow() + this.crawler.settings.leaseMs;
    const message = inputs.message;
    if (!message) throw new RuntimeError("ERR_INVALID_VALUE", `${this.describe}: a page needs its frontier entry.`);
    // Before robots, host slots or any request: an entry is worked only while its site runs its run.
    const row = await this.row(message.site, invokeCtx);
    if (!row || row.run?.id !== message.run) return { outcome: "skipped", deferUntil: null };
    const site = await this.prepared(row);
    if (!site) return this.park(row, invokeCtx);
    const urlText = writeUrlText(message.url);
    const visit: Delivery = { site, row, message, urlText, requestKey: requestKeyOf(message), attempt: Number(inputs.delivery?.attempt ?? 1), deadline, newFiles: 0 };
    try {
      return await this.work(visit, inputs, invokeCtx);
    } catch (err) {
      if (isCancellationError(err) || isSuspension(err) || (typeof err === "object" && err !== null && this.recorded.has(err))) throw err;
      await this.recordFailure(visit, err, invokeCtx);
      throw err;
    }
  }

  /**
   * Settles an entry whose attempt failed as `failed`, with the failure it records,
   * before the failure goes on to be retried or dead-lettered: a later attempt that
   * ends otherwise replaces it. The site store's own failure is left to the
   * dead-letter, since the store is what failed; a failure of the store while
   * recording replaces the attempt's own the same way.
   */
  private async recordFailure(visit: Delivery, err: unknown, invokeCtx?: InvokeContext): Promise<void> {
    const code = isInvokeError(err) ? err.code : undefined;
    if (code === ERR_CRAWL_STORE_UNAVAILABLE) return;
    const page = this.failingPage(visit);
    const data = isInvokeError(err) ? (err.data as Record<string, unknown> | undefined) : undefined;
    let failure: EntryFailure | null = null;
    if (code === ERR_CRAWL_FETCH_FAILED || code === ERR_CRAWL_ROBOTS_UNREACHABLE) {
      const reason = String(data?.reason ?? (code === ERR_CRAWL_FETCH_FAILED ? "other" : "unreachable"));
      const proxyStatus = typeof data?.proxyStatus === "number" ? data.proxyStatus : null;
      // A proxy's refusal is grouped by its status, since each status has its own remedy.
      const subject = { reason, ...(reason === "proxy" ? { status: proxyStatus } : {}) };
      const route = { client: String(data?.client ?? "default"), proxy: String(data?.proxy ?? ""), proxyStatus: proxyStatus ?? 0 };
      failure =
        code === ERR_CRAWL_FETCH_FAILED
          ? pageFailure(page, code, { host: hostOf(visit.message.url), reason, ...route }, subject)
          : pageFailure(page, code, { origin: String(data?.origin ?? originOf(visit.message.url)), reason, ...route }, subject);
    } else if (code === ERR_CRAWL_RENDER_FAILED) {
      const causeCode = String(data?.causeCode);
      failure = pageFailure(page, code, { causeCode }, { causeCode });
    } else if (code === ERR_CRAWL_STATE_UNAVAILABLE) {
      failure = pageFailure(page, code, {});
    } else if (code === ERR_QUEUE_MESSAGE_TOO_LARGE) {
      failure = unfinishedFailure(page, code);
    }
    await this.settleFailed(visit, {}, failure, invokeCtx);
  }

  /** Settles an entry as `failed`, keeping what it counted before it failed. */
  private settleFailed(visit: Delivery, counts: Partial<EntryCounts>, failure: EntryFailure | null, invokeCtx?: InvokeContext): Promise<void> {
    const kept = { ...ZERO_COUNTS, newFiles: visit.newFiles, ...counts };
    return this.settle(visit.message, visit.requestKey, visit.urlText, visit.attempt, "failed", kept, failure, invokeCtx);
  }

  /** The failing page's place in its run, as a failure names it. */
  private failingPage(visit: Delivery): FailingPage {
    const { message } = visit;
    return {
      name: visit.row.name,
      run: message.run,
      url: visit.urlText,
      referrer: message.referrer === null ? null : writeUrlText(message.referrer),
      linkText: message.link?.text ?? null,
    };
  }

  /** Sets aside an entry this replica cannot prepare, stamping its run, without counting an attempt. */
  private async park(row: StoredSite, invokeCtx?: InvokeContext): Promise<VisitResult> {
    await this.stampUnprepared(row, invokeCtx);
    return { outcome: "parked", deferUntil: timestamp(this.now() + PARK_MS) };
  }

  /** Stamps the run `row` holds as one this replica cannot prepare; a stamp already set keeps its instant. */
  private async stampUnprepared(row: StoredSite, invokeCtx?: InvokeContext): Promise<void> {
    await inTransaction(
      this.crawler.sites,
      (tx) =>
        tx.updateSite({
          crawler: this.crawler.registryName,
          id: row.id,
          expect: { runId: row.run!.id },
          set: { runUnprepared: true },
          actor: { kind: "system", id: "crawl" },
        }),
      invokeCtx,
    );
  }

  private async work(visit: Delivery, inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    const { site, message, urlText } = visit;
    const { state, settings } = this.crawler;
    const isPage = message.type === "page";
    const finish: Finish = async (outcome, reason, counts = {}, failure) => {
      await this.settle(message, visit.requestKey, urlText, visit.attempt, outcome, { ...ZERO_COUNTS, newFiles: visit.newFiles, ...counts }, failure ?? null, invokeCtx);
      this.ctx.log.info(`Crawled ${message.type} ${outcome}${reason ? `: ${reason}` : ""}`, {
        "url.full": urlText,
        "telo.crawl.outcome": outcome,
      });
      return { outcome, deferUntil: null };
    };

    // Every entry is held to the scope before any request, whatever enqueued it.
    const outOfScope = site.scope.refusal(message.url);
    if (outOfScope) return finish("skipped", outOfScope);

    const depth = Number(message.depth);
    // Read whether or not requests are conditional: it is also what says a URL answered with a file.
    // A request with a body keeps no record: it is never conditional and never listed as a file.
    const stored = isPage && message.body === undefined ? await state.page(message.site, visit.requestKey) : undefined;
    // A record answers the page only under the same result digest and with the links this depth needs.
    // A kept body the frontier no longer takes is rebuilt by the page's links, which report it.
    const usable =
      settings.conditional &&
      stored &&
      stored.digest === site.digest &&
      (stored.links !== null || this.beyondDepth(site, depth + 1)) &&
      // The seed requests are no part of the digest, and a kept body goes only where one still names.
      this.maySendKept(site, stored.links ?? []) &&
      !this.oversizedBody(this.keptEntries(site, (stored.links ?? []).filter((kept) => kept.body !== undefined), message))
        ? stored
        : undefined;
    if (usable && message.lastmod && usable.fetchedAt >= timestampMillis(message.lastmod)) {
      return this.unchanged(visit, usable, "the sitemap's lastmod is not after the last fetch", finish, invokeCtx);
    }

    const route = routeOf(this.crawler, site, `site:${visit.row.id}`);
    const rules = await this.robots.rules(message.url, route, visit.attempt === 1, invokeCtx);
    if (!this.wired().allows.call({ rules, userAgent: settings.token, url: message.url })) {
      return finish("disallowed", "robots.txt refuses it", {}, pageFailure(this.failingPage(visit), ERR_CRAWL_PAGE_DISALLOWED, { userAgent: settings.token }));
    }
    const crawlDelay = this.wired().crawlDelay.call({ rules, userAgent: settings.token });

    // The budget is taken before the host's turn and kept across deferrals, so an
    // entry past it ends at once instead of waiting for a slot it would not use.
    if (isPage && site.maxPages !== undefined) {
      const taken = await inTransaction(
        this.crawler.sites,
        (tx) =>
          tx.takeFetch({
            crawler: this.crawler.registryName,
            site: message.site,
            run: message.run,
            urlKey: visit.requestKey,
            attempt: visit.attempt,
            max: site.maxPages!,
          }),
        invokeCtx,
      );
      if (taken === undefined) return finish("skipped", "its site no longer holds the run");
      if (!taken) return finish("limited", "the run's page budget is spent");
    }

    // Pacing is per host, whichever client a site goes through.
    const host = hostOf(message.url);
    const base: PacingBase = {
      floorDelayMs: settings.floorDelayMs,
      floorConcurrency: settings.floorConcurrency,
      robotsDelayMs: isCelDuration(crawlDelay) ? (durationMs(crawlDelay) ?? 0) : 0,
      leaseMs: settings.leaseMs,
      site: message.site,
      demand: {
        delayMs: site.politeness.delayMs ?? settings.floorDelayMs,
        concurrency: site.politeness.concurrency ?? settings.floorConcurrency,
      },
    };
    const entry = entryId(message.site, message.run, visit.requestKey);
    const holder = `${entry}/${this.now()}`;
    const lane = await state.acquireLane(host, entry, holder, this.now(), base);
    if (!lane.acquired) return { deferUntil: timestamp(lane.notBefore) };

    let response!: Response;
    let fetchedAt = 0;
    let body: Uint8Array | undefined;
    let file: PageRecord | undefined;
    let refusal: Refusal | undefined;
    try {
      response = await requestPage(
        {
          describe: this.describe,
          detect: this.wired().detect,
          crawler: this.crawler,
          ctx: this.ctx,
          site,
          route,
          url: message.url,
          ...(message.body === undefined ? {} : { content: { body: message.body, contentType: message.contentType! } }),
          normalize: (url) => this.normalized(url),
          stored: usable,
          isPage,
          showsText: false,
          knownFile: stored?.file !== undefined,
          deadline: visit.deadline,
        },
        invokeCtx,
      );
      fetchedAt = this.now();
      // A renderer was sent no validator, so it has no 304 to answer. One that
      // ended elsewhere redirected, whatever it answered: nothing else is judged.
      refusal = response.redirectedTo
        ? { outcome: "redirected", reason: "its render ended elsewhere" }
        : this.refusal(response, isPage, response.rendered ? undefined : usable);
      if (!refusal && isPage && !isHtml(response.mediaType)) {
        // Listed before its body is read, so a file is in the inventory whatever becomes of its reading.
        if (message.body === undefined) file = await this.listFile(visit, response, fetchedAt, invokeCtx);
        if (!response.isRead) refusal = notAPage(response);
      }
      if (!refusal) {
        const maxBytes = isPage ? settings.maxBodyBytes : SITEMAP_MAX_BYTES;
        // A rendered document is not the body its Content-Length measures.
        const length = !isPage || response.rendered ? NaN : Number(response.headers["content-length"]);
        const read = length > maxBytes ? undefined : await response.body.upTo(maxBytes);
        if (read?.whole) body = read.bytes;
        else refusal = { outcome: "skipped", reason: "its body is larger than maxBodyBytes", tooLarge: true };
      }
      if (refusal) response.body.abandon();
    } finally {
      await state.releaseLane(host, holder, this.now(), base);
    }

    if (response.redirectedTo) {
      await this.redirect(site, response.redirectedTo, message, invokeCtx);
      return finish("redirected", refusal!.reason);
    }
    if (refusal?.outcome === "redirected") {
      const target = this.normalized(resolveUrl(response.url, response.headers.location!)!);
      // A 307 or 308 repeats the request; any other redirect is followed with a GET.
      await this.redirect(site, target, message, invokeCtx, response.status === 307 || response.status === 308);
      return finish("redirected");
    }
    if (refusal?.outcome === "unchanged") {
      await state.putPage(message.site, visit.requestKey, { ...usable!, fetchedAt: this.now() }, this.pageTtl(site));
      return this.unchanged(visit, usable!, refusal.reason, finish, invokeCtx);
    }
    if (refusal?.outcome === "identified") return this.identify(visit, file, refusal, finish, invokeCtx);
    // A file that answers 404 or 410 has gone; its row says so until it answers again.
    if (refusal?.outcome === "httpError" && (response.status === 404 || response.status === 410) && stored?.file) {
      await this.sightFile(visit, stored.file, stored, "gone", invokeCtx);
    }
    if (refusal) return finish(refusal.outcome, refusal.reason, {}, this.refusalFailure(visit, refusal, response.status));
    if (!isPage) return this.readSitemap(site, response, body!, message, finish, invokeCtx);
    return this.handle(visit, response, body!, file, fetchedAt, inputs, finish, invokeCtx);
  }

  /** Ends an entry the server or a sitemap reports unchanged: its file is seen again, and the links kept of it are followed again. */
  private async unchanged(visit: Delivery, stored: PageRecord, reason: string, finish: Finish, invokeCtx?: InvokeContext): Promise<VisitResult> {
    if (stored.file) await this.sightFile(visit, stored.file, stored, "notModified", invokeCtx);
    const followed = await this.followStored(visit.site, stored, visit.message, invokeCtx);
    return finish("unchanged", reason, { linksFollowed: followed });
  }

  /**
   * Lists a response that is not HTML as a file of the site, whoever reads it, and
   * answers its page record: its validators, so the next run asks for it
   * conditionally, and what the file is. What is stored meanwhile keeps only what
   * the file is, so a page that fails from here on is fetched in full again and
   * still known as a file once it is gone.
   */
  private async listFile(visit: Delivery, response: Response, fetchedAt: number, invokeCtx?: InvokeContext): Promise<PageRecord> {
    const { headers } = response;
    const leading = await response.body.leading();
    const length = headers["content-length"] === undefined ? NaN : Number(headers["content-length"]);
    const file: FileFacts = {
      mediaType: response.mediaType,
      size: Number.isSafeInteger(length) && length >= 0 ? length : leading.ended ? leading.bytes.byteLength : null,
      fileName: fileNameOf(headers["content-disposition"]),
    };
    const record: PageRecord = { digest: visit.site.digest, ...validatorsOf(response), fetchedAt, links: [], file };
    await this.sightFile(visit, file, record, "fetched", invokeCtx);
    if (response.isRead) {
      await this.crawler.state.putPage(visit.message.site, visit.requestKey, { digest: "", fetchedAt, links: null, file }, this.pageTtl(visit.site));
    }
    return record;
  }

  /** Ends a file no page type reads. */
  private async identify(visit: Delivery, record: PageRecord | undefined, { reason }: Refusal, finish: Finish, invokeCtx?: InvokeContext): Promise<VisitResult> {
    if (record) await this.crawler.state.putPage(visit.message.site, visit.requestKey, record, this.pageTtl(visit.site));
    return finish("identified", reason);
  }

  /** Records one sighting of a file in the site store. */
  private async sightFile(
    visit: Delivery,
    facts: FileFacts,
    validators: Pick<PageRecord, "etag" | "lastModified">,
    response: FileResponse,
    invokeCtx?: InvokeContext,
  ): Promise<void> {
    const { message } = visit;
    const link = message.link;
    const seen = await inTransaction(
      this.crawler.sites,
      (tx) =>
        tx.upsertFile({
          crawler: this.crawler.registryName,
          site: message.site,
          run: message.run,
          urlKey: visit.requestKey,
          url: recordedUrl(visit.urlText),
          mediaType: facts.mediaType,
          size: facts.size,
          fileName: facts.fileName,
          lastModified: headerInstant(validators.lastModified),
          etag: validators.etag ?? null,
          referrer: message.referrer === null ? null : recordedUrl(writeUrlText(message.referrer)),
          link: link
            ? { url: recordedUrl(writeUrlText(link.url)), text: cut(link.text, LINK_TEXT_MAX), rel: [...link.rel], nofollow: link.nofollow }
            : null,
          response,
        }),
      invokeCtx,
    );
    if (seen?.newInRun && response !== "gone") visit.newFiles = 1;
  }

  private beyondDepth(site: PreparedSite, depth: number): boolean {
    return site.maxDepth !== undefined && depth > site.maxDepth;
  }

  private maySendKept(site: PreparedSite, links: readonly StoredLink[]): boolean {
    return links.every((kept) => {
      if (kept.body === undefined) return true;
      const offered = offeredLinkOf(kept);
      return offered !== undefined && site.mayPost(offered.request.url, (url) => this.normalized(url));
    });
  }

  /** A page record, and a filter decision, lives at least a month, and two of the site's runs. */
  private pageTtl(site: PreparedSite): number {
    return Math.max(PAGE_RECORD_TTL_MS, 2 * (site.everyMs ?? 0));
  }

  /** What a refused response records: a status outside `statuses`, or a body past `maxBodyBytes`. */
  private refusalFailure(visit: Delivery, refusal: Refusal, status: number): EntryFailure | undefined {
    if (refusal.outcome === "httpError") return statusFailure(this.failingPage(visit), status, this.crawler.settings.token);
    if (refusal.tooLarge) {
      return pageFailure(this.failingPage(visit), ERR_CRAWL_PAGE_TOO_LARGE, { maxBodyBytes: this.crawler.settings.maxBodyBytes });
    }
    return undefined;
  }

  /** Why a response is not read as a page or sitemap, or undefined when it is. */
  private refusal(response: Response, isPage: boolean, stored: PageRecord | undefined): Refusal | undefined {
    const status = response.status;
    if (isRedirect(response)) return { outcome: "redirected", reason: `it redirects (${status})` };
    if (status === 304 && stored) return { outcome: "unchanged", reason: "the server answered 304" };
    if (isPage ? !statusAccepted(status, this.crawler.settings.statuses) : status < 200 || status > 299) {
      return { outcome: "httpError", reason: `the server answered ${status}` };
    }
    return undefined;
  }

  /** A redirect target is a frontier entry of the same type, depth and link, when in scope. */
  private async redirect(site: PreparedSite, target: UrlValue, message: FrontierEntry, invokeCtx?: InvokeContext, keepsBody = false): Promise<void> {
    const refused = site.scope.refusal(target);
    if (refused) {
      this.ctx.log.info(`Not following a redirect: ${refused}`, { "url.full": writeUrlText(target) });
      return;
    }
    await this.enqueue(
      [
        this.queued(
          message.site,
          message.run,
          message.type,
          { url: target, ...(keepsBody ? contentOf(message) : {}) },
          Number(message.depth),
          message.url,
          message.lastmod,
          message.link,
        ),
      ],
      invokeCtx,
    );
  }

  /** Re-enqueues an unchanged page's stored links, so a recrawl covers the same graph; answers how many. */
  private async followStored(site: PreparedSite, stored: PageRecord, message: FrontierEntry, invokeCtx?: InvokeContext): Promise<number> {
    const entries = this.keptEntries(site, stored.links ?? [], message);
    await this.enqueue(entries, invokeCtx);
    return entries.length;
  }

  /** The entries a page's kept links make one level deeper; none beyond the site's depth. */
  private keptEntries(site: PreparedSite, links: readonly StoredLink[], message: FrontierEntry): Queued[] {
    const depth = Number(message.depth) + 1;
    if (this.beyondDepth(site, depth)) return [];
    const entries: Queued[] = [];
    for (const kept of links) {
      const offered = offeredLinkOf(kept);
      if (offered) entries.push(this.queued(message.site, message.run, "page", offered.request, depth, message.url, null, offered.link));
    }
    return entries;
  }

  /** Works a page read whole: its page type, extraction, handler and links. */
  private async handle(
    visit: Delivery,
    response: Response,
    body: Uint8Array,
    file: PageRecord | undefined,
    fetchedAt: number,
    inputs: VisitInputs,
    finish: Finish,
    invokeCtx?: InvokeContext,
  ): Promise<VisitResult> {
    const { site, row, message, urlText } = visit;
    const { charset } = response;
    const document = isHtml(response.mediaType)
      ? ((await this.wired().tree({ html: { bytes: body, ...(charset ? { charset } : {}) }, baseUrl: response.baseUrl }, invokeCtx)) as Parsed)
      : noDocument(response.baseUrl);
    const page: Record<string, unknown> = {
      id: inputs.delivery?.messageId ?? entryId(message.site, message.run, visit.requestKey),
      site: { id: row.id, name: row.name, revision: row.run?.revision ?? null },
      pageType: null,
      run: message.run,
      url: response.url,
      status: BigInt(response.status),
      headers: response.headers,
      mediaType: response.mediaType,
      fileName: fileNameOf(response.headers["content-disposition"]),
      body,
      document,
      depth: BigInt(message.depth),
      referrer: message.referrer,
      link: message.link,
      requestBody: message.body ?? null,
      fetchedAt: timestamp(fetchedAt),
    };
    const cost = new PageCost();
    const pageType = pageTypeOf(site, urlText, document, page, cost);
    // Its selector or condition refused what its address and type let in: a file like any other.
    if (!pageType && !isHtml(response.mediaType)) return this.identify(visit, file, notAPage(response), finish, invokeCtx);
    page.pageType = pageType?.name ?? null;

    let record: Readonly<Record<string, unknown>> | undefined;
    let extractionFailure: EntryFailure | undefined;
    const read = await readRecord(pageType, response, body, invokeCtx);
    if (read?.outcome === "extracted") record = read.fields;
    else if (read) {
      extractionFailure = this.extractionFailure(visit, pageType!.name, read);
      this.ctx.log.warn(`A page failed its page type's extraction: ${read.message}`, {
        "url.full": recordedUrl(urlText),
        "error.type": extractionFailure.code,
      });
    }
    // A page that did not read skips the handler, keeps the links its elements give and is not retried.
    if (pageType?.handle && !extractionFailure) {
      try {
        await pageType.handle(record ? { record, page } : { page }, invokeCtx);
      } catch (err) {
        if (isCancellationError(err) || isSuspension(err)) throw err;
        await this.recordHandlerFailure(visit, pageType.name, pageType.handlerName ?? "handler", err, invokeCtx);
        throw err;
      }
    }

    const chain = this.beyondDepth(site, Number(message.depth) + 1)
      ? { kept: [], whole: false, counts: {} }
      : await this.links(visit, extractionFailure ? undefined : pageType, document, page, record, cost, invokeCtx);
    // A link set cut by maxDepth or a spent filter budget cannot answer the page whole.
    const links = chain.whole ? chain.kept.map(storedLinkOf) : null;
    if (this.crawler.settings.conditional && !extractionFailure && message.body === undefined) {
      await this.crawler.state.putPage(
        message.site,
        visit.requestKey,
        { digest: site.digest, ...(response.rendered ? {} : validatorsOf(response)), fetchedAt, links, ...(file?.file ? { file: file.file } : {}) },
        this.pageTtl(site),
      );
    }
    return finish(
      extractionFailure ? "extractionFailed" : "handled",
      undefined,
      { ...chain.counts, extracted: record ? 1 : 0, linksFollowed: chain.kept.length },
      extractionFailure,
    );
  }

  /** What a page records whose body its page type's extraction could not read: a document of another format, or a field it lacks. */
  private extractionFailure(visit: Delivery, pageType: string, read: Exclude<ExtractionOutcome, { outcome: "extracted" }>): EntryFailure {
    const page = this.failingPage(visit);
    if (read.outcome === "malformed") return pageFailure(page, ERR_CRAWL_PAGE_MALFORMED, { pageType }, { pageType });
    const { field, selector } = read;
    return pageFailure(page, ERR_CRAWL_EXTRACTION_FAILED, { pageType, field, selector }, { pageType, field });
  }

  /** Settles a page whose handler failed as `failed`, naming the page type, the handler and its code, with its own message when it gave one. */
  private async recordHandlerFailure(visit: Delivery, pageType: string, handler: string, err: unknown, invokeCtx?: InvokeContext): Promise<void> {
    const causeCode = causeCodeOf(err);
    const own = ownDisplayMessage(err);
    const failure = pageFailure(
      this.failingPage(visit),
      ERR_CRAWL_HANDLER_FAILED,
      { pageType, handler, causeCode, unfinished: 0, ...(own ? { displayLang: own.lang } : {}) },
      { pageType, handler, causeCode },
      own?.text ?? null,
    );
    if (typeof err === "object" && err !== null) this.recorded.add(err);
    await this.settleFailed(visit, {}, failure, invokeCtx);
  }

  /**
   * The page's links that are followed, enqueued one level deeper: those its page
   * type builds, then those in scope that `links.follow` keeps, at most
   * `maxLinksPerPage`, then judged by the site's link filter. Answers them,
   * whether the set is whole, and what the chain counts.
   */
  private async links(
    visit: Delivery,
    pageType: PreparedPageType | undefined,
    document: Parsed,
    page: Record<string, unknown>,
    record: Readonly<Record<string, unknown>> | undefined,
    cost: PageCost,
    invokeCtx?: InvokeContext,
  ): Promise<{ kept: OfferedLink[]; whole: boolean; counts: Partial<EntryCounts> }> {
    const { site, message } = visit;
    const depth = Number(message.depth) + 1;
    const normalize = (url: UrlValue) => this.normalized(url);
    const built = builtLinks(site, pageType, page, record, linkBase(document, page), normalize, cost);
    if (built instanceof LinksFailure) return this.failLinks(visit, pageType!.name, built, record !== undefined, invokeCtx);
    this.warnRefused(visit, built);
    const { offered } = offeredLinks(site, document, page, built, normalize, this.crawler.settings.maxLinks, cost);
    let kept = offered;
    let whole = true;
    let counts: Partial<EntryCounts> = {};
    if (site.filter && kept.length > 0) {
      ({ kept, whole, counts } = await this.judge(visit, site.filter, kept, record, invokeCtx));
    }
    const entries = kept.map(({ link, request }) => this.queued(message.site, message.run, "page", request, depth, message.url, null, link));
    // Every body is measured before the first batch is sent, so a page's links are followed whole or not at all.
    const oversized = this.oversizedBody(entries);
    if (oversized) return this.failLinks(visit, pageType!.name, new LinksFailure(oversized), record !== undefined, invokeCtx);
    await this.enqueue(entries, invokeCtx);
    return { kept, whole, counts };
  }

  /** The refusal the frontier's queue would give the first entry whose request body makes it too large. */
  private oversizedBody(entries: readonly Queued[]): InvokeError | undefined {
    const { maxMessageBytes } = this.crawler.frontier.settings();
    for (const { message } of entries) {
      if (message.body === undefined) continue;
      const bytes = bodyBytes(encodeMessageBody(message));
      if (bytes <= maxMessageBytes) continue;
      return new InvokeError(
        ERR_QUEUE_MESSAGE_TOO_LARGE,
        `A link's request body makes its message ${bytes} bytes, over the frontier's maxMessageBytes of ${maxMessageBytes}.`,
        { bytes, maxBytes: maxMessageBytes },
      );
    }
    return undefined;
  }

  private warnRefused(visit: Delivery, { refused }: BuiltLinks): void {
    if (refused.length === 0) return;
    this.ctx.log.warn(`Not following every link of a page: ${refusedLinksNote(refused)}`, {
      "url.full": recordedUrl(visit.urlText),
      "telo.crawl.site": visit.message.site,
    });
  }

  /** Fails a page for good whose page type's `links` failed: its handler's write stays, and nothing of it is followed. */
  private async failLinks(visit: Delivery, pageType: string, { cause, causeCode, reason }: LinksFailure, extracted: boolean, invokeCtx?: InvokeContext): Promise<never> {
    const failure = pageFailure(this.failingPage(visit), ERR_CRAWL_LINKS_FAILED, { pageType, causeCode }, { pageType, causeCode });
    await this.settleFailed(visit, { extracted: extracted ? 1 : 0 }, failure, invokeCtx);
    const url = recordedUrl(visit.urlText);
    const failed = new InvokeError(
      ERR_CRAWL_LINKS_FAILED,
      `${this.describe}: the links of page type '${pageType}' failed on ${url}: ${reason}`,
      { url, pageType, causeCode },
      { cause },
    );
    this.recorded.add(failed);
    throw failed;
  }

  /**
   * Judges `offered` with the site's link filter. A link with a saved decision is
   * answered from it, renewed past half its life; the rest go to one call, which
   * first reserves a unit of the run's `maxFilterCalls`. A spent budget leaves them
   * unfollowed and the set not whole. A filter that fails fails the page for good.
   */
  private async judge(
    visit: Delivery,
    filter: PreparedLinkFilter,
    offered: OfferedLink[],
    record: Readonly<Record<string, unknown>> | undefined,
    invokeCtx?: InvokeContext,
  ): Promise<{ kept: OfferedLink[]; whole: boolean; counts: Partial<EntryCounts> }> {
    const { message } = visit;
    const { state } = this.crawler;
    const ttl = this.pageTtl(visit.site);
    const now = this.now();
    const follows = new Map<Link, boolean>();
    // Requests with different bodies may offer one link, which is asked about once.
    const undecided = new Map<string, Link[]>();
    let hits = 0;
    for (const { link } of offered) {
      const key = decisionKey(filter, link);
      const saved = await state.decision(message.site, key);
      if (!saved) {
        undecided.set(key, [...(undecided.get(key) ?? []), link]);
        continue;
      }
      hits++;
      follows.set(link, saved.follow);
      if (now - saved.renewedAt > ttl / 2) await state.putDecision(message.site, key, { follow: saved.follow, renewedAt: now }, ttl);
    }
    let calls = 0;
    let limited = false;
    if (undecided.size > 0) {
      const taken =
        filter.maxCalls === undefined
          ? true
          : await inTransaction(
              this.crawler.sites,
              (tx) => tx.takeFilterCall({ crawler: this.crawler.registryName, site: message.site, run: message.run, max: filter.maxCalls! }),
              invokeCtx,
            );
      if (taken !== true) {
        limited = true;
      } else {
        calls = 1;
        const asked = [...undecided.values()].map((links) => links[0]!);
        const answered = await this.callFilter(visit, filter, asked, hits, record, invokeCtx);
        const decidedAt = this.now();
        for (const [key, links] of undecided) {
          const follow = answered.has(writeUrlText(links[0]!.url));
          for (const link of links) follows.set(link, follow);
          await state.putDecision(message.site, key, { follow, renewedAt: decidedAt }, ttl);
        }
      }
    }
    return {
      kept: offered.filter(({ link }) => follows.get(link) === true),
      whole: !limited,
      counts: { filterCalls: calls, filterCacheHits: hits, filterLimited: limited ? 1 : 0 },
    };
  }

  /** The URLs the filter follows of `links`, normalized; a failure is recorded and fails the page for good. */
  private async callFilter(
    visit: Delivery,
    filter: PreparedLinkFilter,
    links: Link[],
    hits: number,
    record: Readonly<Record<string, unknown>> | undefined,
    invokeCtx?: InvokeContext,
  ): Promise<Set<string>> {
    try {
      const answer = (await filter.call({ ...filter.inputs, links }, invokeCtx)) as { follow?: unknown } | null | undefined;
      const follow = answer?.follow;
      if (!Array.isArray(follow) || follow.some((url) => typeof url !== "string")) {
        throw new InvokeError("ERR_OUTPUT_INVALID", "The link filter answered no list of URLs at 'follow'.");
      }
      const answered = new Set<string>();
      for (const url of follow as string[]) {
        const reading = readUrlText(url);
        if ("value" in reading) answered.add(writeUrlText(this.normalized(reading.value)));
      }
      return answered;
    } catch (err) {
      if (isCancellationError(err) || isSuspension(err)) throw err;
      const causeCode = causeCodeOf(err);
      const own = ownDisplayMessage(err);
      const failure = pageFailure(
        this.failingPage(visit),
        ERR_CRAWL_LINK_FILTER_FAILED,
        { causeCode, ...(own ? { displayLang: own.lang } : {}) },
        { causeCode },
        own?.text ?? null,
      );
      await this.settleFailed(visit, { extracted: record ? 1 : 0, filterCalls: 1, filterCacheHits: hits }, failure, invokeCtx);
      const failed = new InvokeError(
        ERR_CRAWL_LINK_FILTER_FAILED,
        `${this.describe}: the link filter failed on the links of ${recordedUrl(visit.urlText)}: ${
          err instanceof Error ? cut(err.message, FOREIGN_TEXT_MAX) : String(err)
        }`,
        { url: recordedUrl(visit.urlText), causeCode },
        { cause: err },
      );
      this.recorded.add(failed);
      throw failed;
    }
  }

  /** Enqueues a sitemap's in-scope pages at depth 0, or an index's sitemaps. */
  private async readSitemap(
    site: PreparedSite,
    response: Response,
    body: Uint8Array,
    message: FrontierEntry,
    finish: Finish,
    invokeCtx?: InvokeContext,
  ): Promise<VisitResult> {
    const parsed = (await this.wired().sitemap({ content: body, location: response.url }, invokeCtx)) as {
      type: "urlset" | "sitemapindex" | "text";
      entries: AsyncIterable<Record<string, unknown>>;
    };
    const type = parsed.type === "sitemapindex" ? "sitemap" : "page";
    let batch: Queued[] = [];
    let listed = 0;
    try {
      for await (const item of parsed.entries) {
        if ("error" in item) {
          this.ctx.log.warn("A sitemap entry could not be read", {
            "url.full": writeUrlText(response.url),
            "error.type": String((item.error as { code?: unknown }).code),
          });
          continue;
        }
        if (!item.inScope) continue;
        const loc = this.normalized(item.loc as UrlValue);
        if (site.scope.refusal(loc)) continue;
        const lastmod = isCelTimestamp(item.lastmod) ? item.lastmod : null;
        batch.push(this.queued(message.site, message.run, type, { url: loc }, 0, response.url, type === "page" ? lastmod : null, null));
        listed++;
        if (batch.length === ENQUEUE_BATCH) {
          await this.enqueue(batch, invokeCtx);
          batch = [];
        }
      }
    } catch (err) {
      // A sitemap that is not one reads the same on every attempt.
      if (!(isInvokeError(err) && (err.code === "ERR_SITEMAP_MALFORMED" || err.code === "ERR_SITEMAP_LIMIT_EXCEEDED"))) {
        throw err;
      }
      this.ctx.log.warn(`A sitemap was read only in part: ${err.message}`, {
        "url.full": writeUrlText(response.url),
        "error.type": err.code,
      });
    }
    await this.enqueue(batch, invokeCtx);
    return finish("sitemap", `it lists ${listed} in-scope entries`);
  }
}

/** Why a response is not worked: its outcome, the reason logged, and whether its body was too large. */
interface Refusal {
  outcome: EntryOutcome;
  reason: string;
  tooLarge?: true;
}

/** A response that is no page of the site: not HTML, and read by none of its page types. */
function notAPage({ mediaType }: Response): Refusal {
  return { outcome: "identified", reason: `it is a file of type ${mediaType}` };
}

/** The validators a response gives a later conditional request. */
function validatorsOf({ headers }: Response): Validators {
  return {
    ...(headers.etag ? { etag: headers.etag } : {}),
    ...(headers["last-modified"] ? { lastModified: headers["last-modified"] } : {}),
  };
}

interface Bound {
  detect: Dispatch;
  sitemap: Dispatch;
  tree: Dispatch;
  enqueue: Dispatch;
  allows: Callable;
  crawlDelay: Callable;
  normalize: Callable;
}

/** What a filter's decision on `link` is saved under: the filter, its inputs and everything the filter sees of the link. */
function decisionKey(filter: PreparedLinkFilter, link: Link): string {
  const identity = canonicalJson([filter.id, filter.inputs, writeUrlText(link.url), link.text, [...link.rel].sort(), link.nofollow]);
  return createHash("sha256").update(identity, "utf8").digest("base64url");
}

/** Crawl.Visitor. */
export async function create(resource: VisitorResource, ctx: ResourceContext): Promise<Visitor> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const crawler = ctx.resolveRef(resource.crawler, isCrawler, () => `${describe}: 'crawler'`, "Crawl.Crawler");
  return new Visitor(describe, resource, ctx, crawler);
}
