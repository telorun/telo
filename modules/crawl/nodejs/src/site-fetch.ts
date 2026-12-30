import {
  InvokeError,
  isCancellationError,
  isInvokeError,
  resolveUrl,
  timestampMillis,
  toPlainJson,
  writeUrlText,
  type InvokeContext,
  type ResourceContext,
  type UrlValue,
} from "@telorun/sdk";
import type { HttpClient } from "@telorun/http-client";
import { fetchRules } from "@telorun/robots";
import { originOf } from "./crawl-scope.js";
import type { RobotsUnreachable } from "./crawl-state.js";
import type { Crawler } from "./crawler-controller.js";
import type { PreparedSite } from "./declared-site.js";
import { ERR_CRAWL_FETCH_FAILED, ERR_CRAWL_ROBOTS_UNREACHABLE, fetchReason } from "./failure-records.js";
import type { RequestContent } from "./request-body.js";

/**
 * How a site's requests go out — the client and credential it picked, robots.txt
 * read through them, and one request — shared by a crawl's visit and a preview.
 */

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

const ERR_HTTP_PROXY_FAILED = "ERR_HTTP_PROXY_FAILED";
const FETCH_FAILURES = new Set([
  "ERR_NETWORK_UNREACHABLE",
  "ERR_NETWORK_CONNECTION_LOST",
  "ERR_NETWORK_TIMEOUT",
  ERR_HTTP_PROXY_FAILED,
]);
export const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The way one site's requests go out: the client, its name and route as records give them, and the credential. */
export interface Route {
  readonly client: HttpClient;
  readonly name: string;
  /** `default`, `client:<key>` or `site:<site id>`. */
  readonly key: string;
  readonly credential: Dispatch | undefined;
}

/** What an `ERR_HTTP_PROXY_FAILED` says about the proxy. */
export interface ProxyFacts {
  readonly proxy: string;
  readonly status: number | null;
}

export function proxyFactsOf(err: unknown): ProxyFacts | undefined {
  if (!isInvokeError(err) || err.code !== ERR_HTTP_PROXY_FAILED) return undefined;
  const data = (err.data ?? {}) as { proxy?: unknown; status?: unknown };
  return { proxy: String(data.proxy ?? ""), status: typeof data.status === "number" ? data.status : null };
}

/** Whether `status` is one of the crawler's `statuses`, codes or classes. */
export function statusAccepted(status: number, accepted: ReadonlyArray<number | bigint | string>): boolean {
  return accepted.some((entry) =>
    typeof entry === "string" ? Math.floor(status / 100) === Number(entry[0]) : Number(entry) === status,
  );
}

/** How a site's requests go out: its own client, or the crawler's; its credential either way. `siteKey` names a declared site's own client route. */
export function routeOf(crawler: Crawler, site: PreparedSite, siteKey: string): Route {
  const own = site.route;
  if (own.client) {
    return { client: own.client, name: own.clientName ?? "client", key: own.key ?? siteKey, credential: own.credential };
  }
  const chosen = crawler.fetchClient();
  return { client: chosen.client, name: chosen.name, key: "default", credential: own.credential };
}

/** What a send carries beside the request: the site's credential and the crawler's fetch settings. */
export function sendOptions(crawler: Crawler, route: Route): { credential?: Dispatch; timeout?: number; retry?: Crawler["settings"]["fetchRetry"] } {
  const { fetchTimeout, fetchRetry } = crawler.settings;
  return {
    ...(route.credential ? { credential: route.credential } : {}),
    ...(fetchTimeout !== undefined ? { timeout: fetchTimeout } : {}),
    ...(fetchRetry !== undefined ? { retry: fetchRetry } : {}),
  };
}

/** A response as a visit or preview reads it. */
export interface FetchedResponse {
  url: UrlValue;
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** Validators a conditional request sends. */
export interface Validators {
  readonly etag?: string;
  readonly lastModified?: string;
}

/** What a client refuses by its own settings, sending nothing: the reason, and what is said of the URL. Asking again changes nothing. */
const CLIENT_REFUSALS: Readonly<Record<string, { reason: string; says(url: string, client: string): string }>> = {
  ERR_HTTP_EGRESS_DENIED: {
    reason: "egress",
    says: (url, client) => `${url} is not a destination the egress of client ${client} admits.`,
  },
  ERR_HTTP_CREDENTIAL_ORIGINS_MISSING: {
    reason: "credential",
    says: (url, client) =>
      `${url} was not requested: client ${client} names no origin to send the site's credential to. Give it a baseUrl or credentialOrigins.`,
  },
};

/** A client's own refusal as a fetch failure of its reason; undefined for any other failure. */
function clientRefusal(describe: string, urlText: string, client: string, err: unknown): InvokeError | undefined {
  if (!isInvokeError(err) || !Object.hasOwn(CLIENT_REFUSALS, err.code)) return undefined;
  const { reason, says } = CLIENT_REFUSALS[err.code]!;
  return new InvokeError(
    ERR_CRAWL_FETCH_FAILED,
    `${describe}: ${says(urlText, client)}`,
    { url: urlText, code: err.code, reason, client },
    { cause: err },
  );
}

/**
 * Requests `url` through `route`, its body a stream; redirects are not followed.
 * `accept` is the header a page is asked for with; a sitemap sends none. With
 * `content` it is a POST, repeated as a read is.
 * A network, timeout or proxy failure after the client's own retries is
 * `ERR_CRAWL_FETCH_FAILED`, and so is what the client's settings refuse: a
 * destination (`reason: egress`), or the site's credential (`reason: credential`).
 */
export async function fetchThrough(
  describe: string,
  crawler: Crawler,
  url: UrlValue,
  route: Route,
  stored: Validators | undefined,
  accept: string | undefined,
  content?: RequestContent,
  invokeCtx?: InvokeContext,
): Promise<FetchedResponse> {
  const headers: Record<string, string> = { "user-agent": crawler.settings.userAgent };
  if (accept !== undefined) headers.accept = accept;
  if (stored?.etag) headers["if-none-match"] = stored.etag;
  if (stored?.lastModified) headers["if-modified-since"] = stored.lastModified;
  if (content) headers["content-type"] = content.contentType;
  const urlText = writeUrlText(url);
  const sent = content ? { method: "POST", body: content.body, idempotent: true } : { method: "GET" };
  try {
    const result = await route.client.send(
      { url: urlText, ...sent, headers, responseType: "stream" },
      { ...sendOptions(crawler, route), maxRedirects: 0, throwOnHttpError: false },
      invokeCtx,
    );
    return { url: result.url, status: Number(result.status), headers: result.headers ?? {}, body: result.body };
  } catch (err) {
    const refusal = clientRefusal(describe, urlText, route.name, err);
    if (refusal) throw refusal;
    if (isInvokeError(err) && FETCH_FAILURES.has(err.code)) {
      const proxy = proxyFactsOf(err);
      const through = proxy ? `proxy ${proxy.proxy} of client ${route.name}` : `client ${route.name}`;
      throw new InvokeError(
        ERR_CRAWL_FETCH_FAILED,
        `${describe}: ${urlText} could not be fetched through ${through}: ${err.message}`,
        {
          url: urlText,
          code: err.code,
          reason: proxy ? "proxy" : fetchReason(err.code, err.data),
          client: route.name,
          ...(proxy ? { proxy: proxy.proxy, proxyStatus: proxy.status } : {}),
        },
        { cause: err },
      );
    }
    throw err;
  }
}

/**
 * A host's robots rules in their stored form, read through the 24-hour cache
 * every route shares; pages of one host arriving together on one route in this
 * process share one fetch. A first attempt on a route whose robots.txt was found
 * unreachable moments ago fails at once; a re-attempt reads it again.
 */
export class RobotsReader {
  /** The robots.txt fetch in flight per origin and route, so concurrent pages of a cold host share one. */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly describe: string,
    private readonly crawler: Crawler,
    private readonly ctx: ResourceContext,
  ) {}

  private now(): number {
    return timestampMillis(this.ctx.now());
  }

  async rules(url: UrlValue, route: Route, firstAttempt: boolean, invokeCtx?: InvokeContext): Promise<unknown> {
    const origin = originOf(url);
    const cached = await this.crawler.state.robots(origin, this.now());
    if (cached) return cached.rules;
    if (firstAttempt) {
      const failed = await this.crawler.state.robotsUnreachable(origin, route.key, this.now());
      if (failed) throw this.unreachable(url, origin, route, failed);
    }
    const shared = `${origin} ${route.key}`;
    for (;;) {
      const pending = this.inFlight.get(shared);
      if (!pending) {
        const own = this.fetch(url, origin, route, invokeCtx).finally(() => this.inFlight.delete(shared));
        this.inFlight.set(shared, own);
        return own;
      }
      try {
        return await pending;
      } catch (err) {
        // Another page's fetch was cancelled with its attempt; this one fetches anew.
        if (!isCancellationError(err) || invokeCtx?.cancellation.isCancelled) throw err;
      }
    }
  }

  /**
   * Fetches and caches an origin's rules through `route`. An unreachable robots.txt
   * allows nothing (RFC 9309 §2.3.1.4), so the entry is failed to be re-attempted;
   * the failure is recorded for its route alone, so one broken proxy blocks no other.
   */
  private async fetch(url: UrlValue, origin: string, route: Route, invokeCtx?: InvokeContext): Promise<unknown> {
    // The rule reads a proxy failure as unreachable; the last failure the send raised says which.
    let failure: unknown;
    const observed: HttpClient = {
      send: async (request, options, ctx) => {
        try {
          const response = await route.client.send(request, options, ctx);
          failure = undefined;
          return response;
        } catch (err) {
          failure = err;
          throw err;
        }
      },
    };
    let fetched;
    try {
      fetched = await fetchRules(observed, { url, userAgent: this.crawler.settings.userAgent }, sendOptions(this.crawler, route), invokeCtx);
    } catch (err) {
      // What the client refuses is no unreachable file: it is never cached as one, so nothing re-attempts it.
      const robotsUrl = resolveUrl(url, "/robots.txt");
      throw clientRefusal(this.describe, robotsUrl ? writeUrlText(robotsUrl) : `${origin}/robots.txt`, route.name, err) ?? err;
    }
    const rules = toPlainJson(fetched) as { availability?: unknown };
    if (rules.availability === "unreachable") {
      const proxy = proxyFactsOf(failure);
      const record: RobotsUnreachable = {
        reason: proxy ? "proxy" : "unreachable",
        proxy: proxy?.proxy ?? null,
        proxyStatus: proxy?.status ?? null,
        at: this.now(),
      };
      await this.crawler.state.putRobotsUnreachable(origin, route.key, record);
      throw this.unreachable(url, origin, route, record);
    }
    await this.crawler.state.putRobots(origin, { rules, fetchedAt: this.now() });
    return rules;
  }

  private unreachable(url: UrlValue, origin: string, route: Route, failed: RobotsUnreachable): InvokeError {
    const robotsUrl = resolveUrl(url, "/robots.txt");
    const through = failed.proxy ? ` through proxy ${failed.proxy} of client ${route.name}` : ` through client ${route.name}`;
    return new InvokeError(
      ERR_CRAWL_ROBOTS_UNREACHABLE,
      `${this.describe}: the robots.txt of ${origin} could not be read${through}, so nothing on the host may be fetched yet.`,
      {
        origin,
        url: robotsUrl ? writeUrlText(robotsUrl) : `${origin}/robots.txt`,
        reason: failed.reason,
        client: route.name,
        ...(failed.proxy ? { proxy: failed.proxy, proxyStatus: failed.proxyStatus } : {}),
      },
    );
  }
}
