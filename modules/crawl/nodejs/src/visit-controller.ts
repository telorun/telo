import { createHash } from "node:crypto";
import {
  celTimestampFromMillis,
  durationMs,
  durationNanosFromText,
  getRefIdentity,
  InvokeError,
  isCancellationError,
  isCelDuration,
  isCelTimestamp,
  isInvokeError,
  isUrlValue,
  predicateResult,
  readUrlText,
  resolveInvocableDispatcher,
  resolveUrl,
  RuntimeError,
  timestampMillis,
  toPlainJson,
  writeUrlText,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type UrlValue,
} from "@telorun/sdk";
import type { KvStore } from "@telorun/kv-store";
import { isAddressableQueueStore, type AddressableQueueStore } from "@telorun/queue";
import { CrawlScope, hostOf, originOf } from "./crawl-scope.js";
import { CrawlState, OUTCOMES, type Outcome, type Pacing, type PageRecord, type RunCounts } from "./crawl-state.js";
import { claimFrontier } from "./frontier-claims.js";
import { abandonBody, charsetOf, mediaTypeOf, readBody } from "./response-body.js";
import { isProgressReporter, type ProgressReporter } from "./progress-controller.js";
import { productToken } from "./user-agent.js";

const ERR_CRAWL_FETCH_FAILED = "ERR_CRAWL_FETCH_FAILED";
const ERR_CRAWL_ROBOTS_UNREACHABLE = "ERR_CRAWL_ROBOTS_UNREACHABLE";
const FETCH_FAILURES = new Set(["ERR_NETWORK_UNREACHABLE", "ERR_NETWORK_TIMEOUT"]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const DEFAULT_MEDIA_TYPES = ["text/html", "application/xhtml+xml"];
const DEFAULT_DELAY_MS = 1000;
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_LINKS = 1000;
/** The protocol's own bound on a sitemap; its own parser enforces it uncompressed. */
const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;
/** The most messages one enqueue takes. */
const ENQUEUE_BATCH = 1000;

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;
interface Callable {
  call(args: Record<string, unknown>): unknown;
}

interface FrontierEntry {
  run: string;
  type: "page" | "sitemap";
  url: UrlValue;
  depth: number | bigint;
  referrer: UrlValue | null;
  lastmod: CelTimestamp | null;
}

interface VisitResource {
  metadata: { name: string; module?: string };
  frontier?: unknown;
  state?: unknown;
  request?: unknown;
  robots?: unknown;
  allows?: unknown;
  crawlDelay?: unknown;
  sitemap?: unknown;
  tree?: unknown;
  extract?: unknown;
  enqueue?: unknown;
  normalize?: unknown;
  progress?: unknown;
  handler?: unknown;
  inputs?: Record<string, unknown>;
  follow?: unknown;
  onDead?: { invoke?: unknown; inputs?: Record<string, unknown> };
  seeds?: { urls?: unknown[]; sitemaps?: unknown[]; sitemapsFromRobots?: boolean };
  scope?: { hosts?: string[]; include?: string[]; exclude?: string[] };
  maxDepth?: number | bigint;
  maxPages?: number | bigint;
  maxBodyBytes?: number | bigint;
  maxLinksPerPage?: number | bigint;
  politeness?: { delay?: unknown; concurrency?: number | bigint };
  userAgent: string;
  mediaTypes?: string[];
  statuses?: Array<number | bigint | string>;
  conditionalRequests?: boolean;
  timeout?: unknown;
}

interface VisitInputs {
  op: "seed" | "page" | "dead" | "counts";
  run?: string;
  message?: FrontierEntry | null;
  delivery?: { messageId?: string; attempt?: unknown; enqueuedAt?: unknown };
  error?: Record<string, unknown>;
}

interface VisitResult {
  outcome?: Outcome | "sitemap" | "dead";
  deferUntil: CelTimestamp | null;
  counts?: Record<string, unknown>;
}

interface Response {
  url: UrlValue;
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** The frontier id of a URL in a run: a digest, so one URL is one entry per run. */
export function frontierId(run: string, url: string): string {
  return createHash("sha256").update(`${run}\n${url}`, "utf8").digest("hex");
}

function urlOf(value: unknown, owner: string): UrlValue {
  if (isUrlValue(value)) return value;
  const reading = readUrlText(String(value));
  if ("value" in reading) return reading.value;
  throw new RuntimeError("ERR_INVALID_VALUE", `${owner}: a seed is not a URL: ${reading.refusal}.`);
}

function msOf(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") {
    const nanos = durationNanosFromText(value);
    if (typeof nanos === "bigint") return Number(nanos / 1_000_000n);
  }
  const ms = durationMs(value);
  if (ms === undefined) throw new RuntimeError("ERR_INVALID_VALUE", `'${String(value)}' is not a duration.`);
  return ms;
}

function nowMs(ctx: ResourceContext): number {
  return timestampMillis(ctx.now());
}

function timestamp(ms: number): CelTimestamp {
  const value = celTimestampFromMillis(ms);
  if (!isCelTimestamp(value)) throw new RuntimeError("ERR_INVALID_VALUE", `${ms} is no instant.`);
  return value;
}

function isCallable(value: unknown): value is Callable {
  return value !== null && typeof value === "object" && typeof (value as Callable).call === "function";
}

function isKvStore(value: unknown): value is KvStore {
  const store = value as KvStore | undefined;
  return (
    !!store &&
    typeof store.get === "function" &&
    typeof store.putIfAbsent === "function" &&
    typeof store.compareAndSet === "function" &&
    typeof store.compareAndDelete === "function"
  );
}

/** Two plain-JSON values are the same shape. */
function sameShape(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a).filter((key) => (a as Record<string, unknown>)[key] !== undefined);
  const keysB = Object.keys(b).filter((key) => (b as Record<string, unknown>)[key] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => sameShape((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function statusAccepted(status: number, accepted: ReadonlyArray<number | bigint | string>): boolean {
  return accepted.some((entry) =>
    typeof entry === "string" ? Math.floor(status / 100) === Number(entry[0]) : Number(entry) === status,
  );
}

class Visit implements ResourceInstance<VisitInputs, VisitResult> {
  private readonly label = "Crawl.Crawler";
  private readonly token: string;
  private readonly seeds: UrlValue[];
  private readonly sitemaps: UrlValue[];
  private readonly scope: CrawlScope;
  private readonly identity = Symbol("crawler");
  private readonly delayMs: number;
  private readonly hostLanes: number;
  private readonly leaseMs: number;
  private readonly maxBodyBytes: number;
  private readonly maxLinks: number;
  private readonly maxDepth: number | undefined;
  private readonly maxPages: number | undefined;
  private readonly mediaTypes: string[];
  private readonly statuses: ReadonlyArray<number | bigint | string>;
  private readonly conditional: boolean;
  /** The robots.txt fetch in flight per origin, so concurrent pages of a cold site share one. */
  private readonly robotsFetches = new Map<string, Promise<unknown>>();
  private bound?: Bound;

  constructor(
    private readonly resource: VisitResource,
    private readonly ctx: ResourceContext,
  ) {
    const token = productToken(resource.userAgent);
    if (token === undefined) {
      throw new RuntimeError(
        "ERR_CRAWL_USER_AGENT_TOKEN_INVALID",
        `${this.label}: the user agent '${resource.userAgent}' does not start with a robots.txt product token ` +
          "(letters, '-' and '_'), so no robots.txt group could name it.",
      );
    }
    this.token = token;
    this.seeds = (resource.seeds?.urls ?? []).map((url) => urlOf(url, this.label));
    this.sitemaps = (resource.seeds?.sitemaps ?? []).map((url) => urlOf(url, this.label));
    if (this.seeds.length + this.sitemaps.length === 0) {
      throw new RuntimeError(
        "ERR_CRAWL_SEEDS_EMPTY",
        `${this.label}: 'seeds' names no URL or sitemap, so a run has nowhere to start.`,
      );
    }
    this.scope = CrawlScope.of(resource.scope, [...this.seeds, ...this.sitemaps]);
    this.delayMs = msOf(resource.politeness?.delay, DEFAULT_DELAY_MS);
    this.hostLanes = Number(resource.politeness?.concurrency ?? 1);
    this.leaseMs = msOf(resource.timeout, 60_000);
    this.maxBodyBytes = Number(resource.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
    this.maxLinks = Number(resource.maxLinksPerPage ?? DEFAULT_MAX_LINKS);
    this.maxDepth = resource.maxDepth === undefined || resource.maxDepth === null ? undefined : Number(resource.maxDepth);
    this.maxPages = resource.maxPages === undefined || resource.maxPages === null ? undefined : Number(resource.maxPages);
    this.mediaTypes = (resource.mediaTypes ?? DEFAULT_MEDIA_TYPES).map((type) => type.toLowerCase());
    this.statuses = resource.statuses ?? ["2xx"];
    this.conditional = resource.conditionalRequests ?? true;
  }

  init() {
    return this.ctx.effect("frontier claim", async () => {
      const frontier = this.frontier();
      const expected = this.ctx.lookupSchema("FrontierEntry");
      if (!expected || !sameShape(toPlainJson(frontier.settings().messageType), toPlainJson(expected))) {
        throw new RuntimeError(
          "ERR_CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH",
          `${this.label}: the frontier's message type is not Crawl.FrontierEntry.`,
        );
      }
      const release = claimFrontier(this.ctx.kernelInstanceId, frontier, this.identity);
      if (!release) {
        throw new RuntimeError(
          "ERR_CRAWL_FRONTIER_SHARED",
          `${this.label}: another crawler already works this frontier; give each crawler a frontier of its own.`,
        );
      }
      return { result: undefined, inverse: release };
    });
  }

  async invoke(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    switch (inputs.op) {
      case "seed":
        await this.seed(inputs.run ?? "default", invokeCtx);
        await this.report(inputs.run ?? "default", await this.wired().state.counts(inputs.run ?? "default"));
        return { deferUntil: null };
      case "counts": {
        const run = inputs.run ?? "default";
        const counts = await this.wired().state.counts(run);
        await this.report(run, counts);
        const reported: Record<string, unknown> = { run };
        for (const outcome of OUTCOMES) reported[outcome] = counts[outcome];
        return { deferUntil: null, counts: reported };
      }
      case "dead":
        return this.dead(inputs, invokeCtx);
      case "page":
        return this.page(inputs, invokeCtx);
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private frontier(): AddressableQueueStore {
    return this.ctx.resolveRef(
      this.resource.frontier,
      isAddressableQueueStore,
      () => `${this.label}: 'frontier'`,
      "Queue.AddressableQueue",
    );
  }

  /** The collaborators, resolved once on first use. */
  private wired(): Bound {
    if (this.bound) return this.bound;
    const ctx = this.ctx;
    const resource = this.resource;
    const describe = (slot: string) => () => `${this.label}: '${slot}'`;
    const callable = (slot: keyof VisitResource, kind: string) =>
      ctx.resolveRef(resource[slot], isCallable, describe(slot), kind);
    const frontier = this.frontier();
    const store = ctx.resolveRef(resource.state, isKvStore, describe("state"), "KvStore.Store");
    // The queue's durable name, so renaming the resource keeps the crawl's state.
    const name = frontier.settings().name ?? getRefIdentity(frontier)?.name;
    if (!name) throw new RuntimeError("ERR_REF_UNRESOLVED", `${this.label}: the frontier has no name.`);
    this.bound = {
      state: new CrawlState(store, `crawl/${name}`, ctx.clock),
      request: resolveInvocableDispatcher(resource.request, ctx, describe("request")),
      robots: resolveInvocableDispatcher(resource.robots, ctx, describe("robots")),
      sitemap: resolveInvocableDispatcher(resource.sitemap, ctx, describe("sitemap")),
      tree: resolveInvocableDispatcher(resource.tree, ctx, describe("tree")),
      extract: resolveInvocableDispatcher(resource.extract, ctx, describe("extract")),
      enqueue: resolveInvocableDispatcher(resource.enqueue, ctx, describe("enqueue")),
      handler: resource.handler === undefined ? undefined : resolveInvocableDispatcher(resource.handler, ctx, describe("handler")),
      onDead:
        resource.onDead?.invoke === undefined
          ? undefined
          : resolveInvocableDispatcher(resource.onDead.invoke, ctx, describe("onDead")),
      allows: callable("allows", "Robots.Allows"),
      crawlDelay: callable("crawlDelay", "Robots.CrawlDelay"),
      normalize: callable("normalize", "Url.Normalize"),
      progress: ctx.resolveRef(resource.progress, isProgressReporter, describe("progress"), "Crawl.Progress"),
    };
    return this.bound;
  }

  /** Counts an entry's outcome once and reports the run's counts. */
  private async count(message: FrontierEntry, outcome: Outcome): Promise<void> {
    const entry = frontierId(message.run, writeUrlText(message.url));
    await this.report(message.run, await this.wired().state.count(message.run, entry, outcome));
  }

  private report(run: string, counts: RunCounts): Promise<void> {
    return this.wired().progress.report(run, counts);
  }

  private normalized(url: UrlValue): UrlValue {
    return this.wired().normalize.call({ url }) as UrlValue;
  }

  private entry(
    run: string,
    type: "page" | "sitemap",
    url: UrlValue,
    depth: number,
    referrer: UrlValue | null,
    lastmod: CelTimestamp | null = null,
  ): { id: string; message: FrontierEntry } {
    return { id: frontierId(run, writeUrlText(url)), message: { run, type, url, depth, referrer, lastmod } };
  }

  /** Adds entries to the frontier. An id already holding another body is a URL
   *  found again by another way: the store settled every item, so it is dedupe. */
  private async enqueue(entries: Array<{ id: string; message: FrontierEntry }>, invokeCtx?: InvokeContext): Promise<void> {
    const unique = [...new Map(entries.map((entry) => [entry.id, entry])).values()];
    for (let start = 0; start < unique.length; start += ENQUEUE_BATCH) {
      try {
        await this.wired().enqueue({ messages: unique.slice(start, start + ENQUEUE_BATCH) }, invokeCtx);
      } catch (err) {
        if (!(isInvokeError(err) && err.code === "ERR_QUEUE_ID_CONFLICT")) throw err;
      }
    }
  }

  private async seed(run: string, invokeCtx?: InvokeContext): Promise<void> {
    const entries = [
      ...this.seeds.map((url) => this.entry(run, "page", this.normalized(url), 0, null)),
      ...this.sitemaps.map((url) => this.entry(run, "sitemap", this.normalized(url), 0, null)),
    ];
    if (this.resource.seeds?.sitemapsFromRobots) {
      const origins = new Map(this.seeds.map((url) => [originOf(url), url]));
      for (const url of origins.values()) {
        const rules = (await this.rules(url, invokeCtx)) as { sitemaps?: unknown[] };
        const robotsUrl = resolveUrl(url, "/robots.txt") ?? null;
        for (const listed of rules.sitemaps ?? []) {
          const reading = readUrlText(String(listed));
          if (!("value" in reading)) continue;
          const sitemap = this.normalized(reading.value);
          const refused = this.scope.refusal(sitemap);
          if (refused) {
            this.ctx.log.info(`Not reading a sitemap robots.txt lists: ${refused}`, { "url.full": writeUrlText(sitemap) });
            continue;
          }
          entries.push(this.entry(run, "sitemap", sitemap, 0, robotsUrl));
        }
      }
    }
    await this.enqueue(entries, invokeCtx);
  }

  private async dead(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    const { onDead } = this.wired();
    const message = inputs.message ?? null;
    if (message?.type === "page") await this.count(message, "failed");
    if (onDead) {
      const args = this.ctx.expandValue(this.resource.onDead?.inputs ?? {}, {
        message,
        delivery: inputs.delivery,
        error: inputs.error,
      });
      await onDead(args ?? {}, invokeCtx);
    }
    return { outcome: "dead", deferUntil: null };
  }

  /** The site's robots rules in their stored form, read through the 24-hour cache;
   *  pages of one site arriving together in this process share one fetch. */
  private async rules(url: UrlValue, invokeCtx?: InvokeContext): Promise<unknown> {
    const origin = originOf(url);
    const cached = await this.wired().state.robots(origin, nowMs(this.ctx));
    if (cached) return cached.rules;
    for (;;) {
      const shared = this.robotsFetches.get(origin);
      if (!shared) {
        const own = this.fetchRules(url, origin, invokeCtx).finally(() => this.robotsFetches.delete(origin));
        this.robotsFetches.set(origin, own);
        return own;
      }
      try {
        return await shared;
      } catch (err) {
        // Another page's fetch was cancelled with its attempt; this one fetches anew.
        if (!isCancellationError(err) || invokeCtx?.cancellation.isCancelled) throw err;
      }
    }
  }

  /** Fetches and caches an origin's rules. An unreachable robots.txt allows nothing
   *  (RFC 9309 §2.3.1.4), so the page is failed to be re-attempted, and nothing is cached. */
  private async fetchRules(url: UrlValue, origin: string, invokeCtx?: InvokeContext): Promise<unknown> {
    const { state, robots } = this.wired();
    const rules = toPlainJson(await robots({ url, userAgent: this.resource.userAgent }, invokeCtx)) as {
      availability?: unknown;
    };
    if (rules.availability === "unreachable") {
      const robotsUrl = resolveUrl(url, "/robots.txt");
      throw new InvokeError(
        ERR_CRAWL_ROBOTS_UNREACHABLE,
        `${this.label}: the robots.txt of ${origin} could not be read, so nothing on the site may be fetched yet.`,
        { origin, url: robotsUrl ? writeUrlText(robotsUrl) : `${origin}/robots.txt` },
      );
    }
    await state.putRobots(origin, { rules, fetchedAt: nowMs(this.ctx) });
    return rules;
  }

  private async page(inputs: VisitInputs, invokeCtx?: InvokeContext): Promise<VisitResult> {
    const message = inputs.message;
    if (!message) throw new RuntimeError("ERR_INVALID_VALUE", `${this.label}: a page needs its frontier entry.`);
    const { state } = this.wired();
    const url = message.url;
    const urlText = writeUrlText(url);
    const isPage = message.type === "page";
    const depth = Number(message.depth);
    const finish = async (outcome: Outcome, reason?: string): Promise<VisitResult> => {
      if (isPage) await this.count(message, outcome);
      this.ctx.log.info(`Crawled ${message.type} ${outcome}${reason ? `: ${reason}` : ""}`, {
        "url.full": urlText,
        "telo.crawl.outcome": outcome,
      });
      return { outcome, deferUntil: null };
    };

    // Every entry is held to the scope before any request, whatever enqueued it.
    const outOfScope = this.scope.refusal(url);
    if (outOfScope) return finish("skipped", outOfScope);

    const stored = isPage && this.conditional ? await state.page(urlText) : undefined;
    if (stored && message.lastmod && stored.fetchedAt >= timestampMillis(message.lastmod)) {
      await this.followStored(stored, message, invokeCtx);
      return finish("unchanged", "the sitemap's lastmod is not after the last fetch");
    }

    const rules = await this.rules(url, invokeCtx);
    if (!this.wired().allows.call({ rules, userAgent: this.token, url })) return finish("disallowed", "robots.txt refuses it");
    const crawlDelay = this.wired().crawlDelay.call({ rules, userAgent: this.token });
    const spacingMs = Math.max(this.delayMs, isCelDuration(crawlDelay) ? (durationMs(crawlDelay) ?? 0) : 0);

    const entry = frontierId(message.run, urlText);
    // The budget is taken before the host's turn and kept across deferrals, so a
    // page past it ends at once instead of waiting for a slot it would not use.
    if (isPage && this.maxPages !== undefined) {
      const attempt = Number(inputs.delivery?.attempt ?? 1);
      if (!(await state.takeFetch(message.run, entry, attempt, this.maxPages))) {
        return finish("limited", "the run's page budget is spent");
      }
    }

    const host = hostOf(url);
    const pacing: Pacing = { lanes: this.hostLanes, spacingMs, leaseMs: this.leaseMs };
    const holder = `${entry}/${nowMs(this.ctx)}`;
    const lane = await state.acquireLane(host, entry, holder, nowMs(this.ctx), pacing);
    if (!lane.acquired) return { deferUntil: timestamp(lane.notBefore) };

    let response!: Response;
    let fetchedAt = 0;
    let body: Uint8Array | undefined;
    let refusal: { outcome: Outcome; reason: string } | undefined;
    try {
      response = await this.fetch(url, stored, isPage, invokeCtx);
      fetchedAt = nowMs(this.ctx);
      refusal = this.refusal(response, isPage, stored);
      if (refusal) {
        await abandonBody(response.body);
      } else {
        body = await readBody(response.body, isPage ? this.maxBodyBytes : SITEMAP_MAX_BYTES);
        if (!body) refusal = { outcome: "skipped", reason: "its body is larger than maxBodyBytes" };
      }
    } finally {
      await state.releaseLane(host, holder, nowMs(this.ctx), pacing);
    }

    if (REDIRECTS.has(response.status) && refusal?.outcome === "redirected") {
      await this.redirect(response, message, invokeCtx);
      return finish("redirected");
    }
    if (response.status === 304 && refusal?.outcome === "unchanged" && stored) {
      await this.followStored(stored, message, invokeCtx);
      await state.putPage(urlText, { ...stored, fetchedAt: nowMs(this.ctx) });
      return finish("unchanged", "the server answered 304");
    }
    if (refusal) return finish(refusal.outcome, refusal.reason);
    if (!isPage) return this.readSitemap(response, body!, message, invokeCtx);
    return this.handle(response, body!, fetchedAt, message, inputs, invokeCtx);
  }

  /** Why a response is not handled, or undefined when it is. */
  private refusal(
    response: Response,
    isPage: boolean,
    stored: PageRecord | undefined,
  ): { outcome: Outcome; reason: string } | undefined {
    const status = response.status;
    if (REDIRECTS.has(status) && response.headers.location !== undefined && resolveUrl(response.url, response.headers.location)) {
      return { outcome: "redirected", reason: `it redirects (${status})` };
    }
    if (status === 304 && stored) return { outcome: "unchanged", reason: "the server answered 304" };
    if (isPage ? !statusAccepted(status, this.statuses) : status < 200 || status > 299) {
      return { outcome: "httpError", reason: `the server answered ${status}` };
    }
    if (!isPage) return undefined;
    const mediaType = mediaTypeOf(response.headers["content-type"]);
    if (!this.mediaTypes.includes(mediaType)) return { outcome: "skipped", reason: `its media type ${mediaType} is not fetched` };
    const length = Number(response.headers["content-length"]);
    if (Number.isFinite(length) && length > this.maxBodyBytes) {
      return { outcome: "skipped", reason: "its body is larger than maxBodyBytes" };
    }
    return undefined;
  }

  private async fetch(
    url: UrlValue,
    stored: PageRecord | undefined,
    isPage: boolean,
    invokeCtx?: InvokeContext,
  ): Promise<Response> {
    const headers: Record<string, string> = { "User-Agent": this.resource.userAgent };
    if (isPage) {
      headers.Accept = this.mediaTypes.join(", ");
      if (stored?.etag) headers["If-None-Match"] = stored.etag;
      if (stored?.lastModified) headers["If-Modified-Since"] = stored.lastModified;
    }
    const urlText = writeUrlText(url);
    try {
      const result = (await this.wired().request(
        { url: urlText, method: "GET", headers, responseType: "stream" },
        invokeCtx,
      )) as { url: UrlValue; status: number | bigint; headers: Record<string, string>; body: unknown };
      return { url: result.url, status: Number(result.status), headers: result.headers ?? {}, body: result.body };
    } catch (err) {
      if (isInvokeError(err) && FETCH_FAILURES.has(err.code)) {
        throw new InvokeError(
          ERR_CRAWL_FETCH_FAILED,
          `${this.label}: ${urlText} could not be fetched: ${err.message}`,
          { url: urlText, code: err.code },
          { cause: err },
        );
      }
      throw err;
    }
  }

  /** A redirect target is a frontier entry of the same type and depth, when in scope. */
  private async redirect(response: Response, message: FrontierEntry, invokeCtx?: InvokeContext): Promise<void> {
    const target = this.normalized(resolveUrl(response.url, response.headers.location!)!);
    const refused = this.scope.refusal(target);
    if (refused) {
      this.ctx.log.info(`Not following a redirect: ${refused}`, { "url.full": writeUrlText(target) });
      return;
    }
    await this.enqueue(
      [this.entry(message.run, message.type, target, Number(message.depth), message.url, message.lastmod)],
      invokeCtx,
    );
  }

  /** Re-enqueues an unchanged page's stored links, so a recrawl covers the same graph. */
  private async followStored(stored: PageRecord, message: FrontierEntry, invokeCtx?: InvokeContext): Promise<void> {
    const depth = Number(message.depth) + 1;
    if (this.maxDepth !== undefined && depth > this.maxDepth) return;
    const entries = [];
    for (const text of stored.links) {
      const reading = readUrlText(text);
      if (!("value" in reading) || this.scope.refusal(reading.value)) continue;
      entries.push(this.entry(message.run, "page", reading.value, depth, message.url));
    }
    await this.enqueue(entries, invokeCtx);
  }

  private async handle(
    response: Response,
    body: Uint8Array,
    fetchedAt: number,
    message: FrontierEntry,
    inputs: VisitInputs,
    invokeCtx?: InvokeContext,
  ): Promise<VisitResult> {
    const { state, handler } = this.wired();
    const contentType = response.headers["content-type"];
    const mediaType = mediaTypeOf(contentType);
    const urlText = writeUrlText(message.url);
    const charset = charsetOf(contentType);
    const document = HTML_TYPES.has(mediaType)
      ? ((await this.wired().tree(
          { html: { bytes: body, ...(charset ? { charset } : {}) }, baseUrl: response.url },
          invokeCtx,
        )) as { nodes: unknown[]; baseUrl?: UrlValue })
      : null;
    const page = {
      id: inputs.delivery?.messageId ?? frontierId(message.run, urlText),
      run: message.run,
      url: response.url,
      status: BigInt(response.status),
      headers: response.headers,
      mediaType,
      body,
      document,
      depth: BigInt(message.depth),
      referrer: message.referrer,
      fetchedAt: timestamp(fetchedAt),
    };
    if (handler) await handler(this.ctx.expandValue(this.resource.inputs ?? {}, { page }) ?? {}, invokeCtx);

    const links = document ? await this.links(document, page, message, invokeCtx) : [];
    if (this.conditional) {
      await state.putPage(urlText, {
        ...(response.headers.etag ? { etag: response.headers.etag } : {}),
        ...(response.headers["last-modified"] ? { lastModified: response.headers["last-modified"] } : {}),
        fetchedAt,
        links: links.map((link) => writeUrlText(link)),
      });
    }
    await this.count(message, "handled");
    return { outcome: "handled", deferUntil: null };
  }

  /** The page's links that are followed, enqueued one level deeper. */
  private async links(
    document: { baseUrl?: UrlValue },
    page: Record<string, unknown>,
    message: FrontierEntry,
    invokeCtx?: InvokeContext,
  ): Promise<UrlValue[]> {
    const depth = Number(message.depth) + 1;
    if (this.maxDepth !== undefined && depth > this.maxDepth) return [];
    const extracted = (await this.wired().extract({ document }, invokeCtx)) as { fields: { links: string[] } };
    const base = document.baseUrl ?? (page.url as UrlValue);
    const followed = new Map<string, UrlValue>();
    for (const href of extracted.fields.links) {
      if (followed.size >= this.maxLinks) break;
      const resolved = resolveUrl(base, href);
      if (!resolved || (resolved.scheme !== "http" && resolved.scheme !== "https")) continue;
      const link = this.normalized(resolved);
      const text = writeUrlText(link);
      if (followed.has(text) || this.scope.refusal(link)) continue;
      if (this.resource.follow !== undefined && this.resource.follow !== null) {
        const verdict = this.ctx.expandValue(this.resource.follow, { link, page });
        if (!predicateResult(verdict, "links.follow")) continue;
      }
      followed.set(text, link);
    }
    const links = [...followed.values()];
    await this.enqueue(
      links.map((link) => this.entry(message.run, "page", link, depth, message.url)),
      invokeCtx,
    );
    return links;
  }

  /** Enqueues a sitemap's in-scope pages at depth 0, or an index's sitemaps. */
  private async readSitemap(
    response: Response,
    body: Uint8Array,
    message: FrontierEntry,
    invokeCtx?: InvokeContext,
  ): Promise<VisitResult> {
    const parsed = (await this.wired().sitemap({ content: body, location: response.url }, invokeCtx)) as {
      type: "urlset" | "sitemapindex" | "text";
      entries: AsyncIterable<Record<string, unknown>>;
    };
    const type = parsed.type === "sitemapindex" ? "sitemap" : "page";
    let batch: Array<{ id: string; message: FrontierEntry }> = [];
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
        if (this.scope.refusal(loc)) continue;
        const lastmod = isCelTimestamp(item.lastmod) ? item.lastmod : null;
        batch.push(this.entry(message.run, type, loc, 0, response.url, type === "page" ? lastmod : null));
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
    this.ctx.log.info(`Read a sitemap listing ${listed} in-scope entries`, { "url.full": writeUrlText(response.url) });
    return { outcome: "sitemap", deferUntil: null };
  }
}

interface Bound {
  state: CrawlState;
  request: Dispatch;
  robots: Dispatch;
  sitemap: Dispatch;
  tree: Dispatch;
  extract: Dispatch;
  enqueue: Dispatch;
  handler?: Dispatch;
  onDead?: Dispatch;
  allows: Callable;
  crawlDelay: Callable;
  normalize: Callable;
  progress: ProgressReporter;
}

export async function create(resource: VisitResource, ctx: ResourceContext): Promise<Visit> {
  return new Visit(resource, ctx);
}
