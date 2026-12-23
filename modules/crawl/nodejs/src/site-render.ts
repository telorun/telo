import {
  celDurationFromNanos,
  createCancellationSource,
  deriveContext,
  integerInput,
  InvokeError,
  isInvokeError,
  isSuspension,
  isUrlValue,
  readUrlText,
  resolveUrl,
  UNCANCELLABLE_CONTEXT,
  writeUrlText,
  type InvokeContext,
  type ResourceContext,
  type UrlValue,
} from "@telorun/sdk";
import type { Crawler } from "./crawler-controller.js";
import type { PreparedRender, PreparedSite } from "./declared-site.js";
import { causeCodeOf, cut, ERR_CRAWL_FETCH_FAILED, ERR_CRAWL_RENDER_FAILED, FOREIGN_TEXT_MAX, recordedUrl } from "./failure-records.js";
import { abandonBody, charsetOf, FILE_WINDOW, mediaTypeOf, readLeading } from "./response-body.js";
import { fetchThrough, HTML_TYPES, REDIRECTS, statusAccepted, type FetchedResponse, type Route, type Validators } from "./site-fetch.js";

/**
 * How a site's page is got — through its client, or from its renderer when the
 * site renders the URL — shared by a crawl's visit and a preview. Only a page is
 * rendered; a sitemap, and whatever is a file, goes through the client, and so
 * does a page whose render failed, once.
 */

/**
 * A response with how its body reads; a rendered one is the document as UTF-8
 * HTML, its `url` the one asked for unless the render ended elsewhere.
 */
export interface PageResponse extends FetchedResponse {
  /** What the document's relative links resolve against. */
  readonly baseUrl: UrlValue;
  /** Where a render that ended elsewhere ended, normalized: a redirect, its document dropped. */
  readonly redirectedTo?: UrlValue;
  readonly mediaType: string;
  readonly charset: string | undefined;
  readonly rendered: boolean;
}

export interface PageRequest {
  readonly describe: string;
  readonly crawler: Crawler;
  readonly ctx: ResourceContext;
  readonly site: PreparedSite;
  readonly route: Route;
  readonly url: UrlValue;
  /** The crawler's URL normalization. */
  readonly normalize: (url: UrlValue) => UrlValue;
  /** Validators of a conditional request; never sent to a renderer. */
  readonly stored: Validators | undefined;
  readonly isPage: boolean;
  /** The URL was identified as a file before, so the client is asked first. */
  readonly knownFile: boolean;
  /** The monotonic instant the work this page belongs to has to end by. */
  readonly deadline: number;
}

export async function requestPage(request: PageRequest, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { site, url, isPage, crawler } = request;
  const render = isPage && site.render?.matchesUrl(writeUrlText(url)) ? site.render : undefined;
  if (!render) return fetchPage(request, request.stored, invokeCtx);
  const worked = (status: number) => statusAccepted(status, crawler.settings.statuses);
  if (request.knownFile) {
    const response = await fetchPage(request, request.stored, invokeCtx);
    // A file that now answers a page is rendered as any other.
    if (!worked(response.status) || !HTML_TYPES.has(response.mediaType)) return response;
    abandonBody(response.body);
    return judged(request, await renderPage(request, render, invokeCtx));
  }
  let rendered: PageResponse;
  try {
    rendered = await renderPage(request, render, invokeCtx);
  } catch (err) {
    if (invokeCtx?.cancellation.isCancelled || !isInvokeError(err) || err.code !== ERR_CRAWL_RENDER_FAILED) throw err;
    return askClient(request, err, invokeCtx);
  }
  const response = judged(request, rendered);
  if (response.redirectedTo) return response;
  const declared = response.headers["content-type"];
  // What the server says is no HTML is a file, which the client identifies.
  if (worked(response.status) && declared !== undefined && !HTML_TYPES.has(mediaTypeOf(declared))) {
    return fetchAgain(request, invokeCtx);
  }
  return response;
}

/** The URL asked of the site's client. */
async function fetchPage(request: PageRequest, stored: Validators | undefined, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { describe, crawler, url, route, isPage } = request;
  const response = await fetchThrough(describe, crawler, url, route, stored, isPage, invokeCtx);
  const contentType = response.headers["content-type"];
  return { ...response, baseUrl: response.url, mediaType: mediaTypeOf(contentType), charset: charsetOf(contentType), rendered: false };
}

/**
 * The client's answer with its body already read as far as anything reads it, so
 * that `ms` and the caller bound the body and not only the headers. `readsPages`
 * says whether an HTML page is one of the things read.
 */
function fetchWhole(
  request: PageRequest,
  stored: Validators | undefined,
  readsPages: boolean,
  ms: number,
  overrun: () => Error,
  invokeCtx?: InvokeContext,
): Promise<PageResponse> {
  return within(
    request.ctx,
    ms,
    async (context) => {
      const response = await fetchPage(request, stored, context);
      return { ...response, body: await readAhead(request.crawler, response, readsPages) };
    },
    overrun,
    invokeCtx,
  );
}

function isRedirect({ status, headers, url }: PageResponse): boolean {
  return REDIRECTS.has(status) && headers.location !== undefined && resolveUrl(url, headers.location) !== undefined;
}

async function readAhead(crawler: Crawler, response: PageResponse, readsPages: boolean): Promise<unknown> {
  const isPage = HTML_TYPES.has(response.mediaType);
  if (isRedirect(response) || !statusAccepted(response.status, crawler.settings.statuses) || (isPage && !readsPages)) {
    abandonBody(response.body);
    return new Uint8Array();
  }
  // One byte past the bound is what says the page is too large.
  if (isPage) return (await readLeading(response.body, crawler.settings.maxBodyBytes + 1)).bytes;
  const { bytes } = await readLeading(response.body, FILE_WINDOW);
  // A stream still, so its reader sees a body cut at the window as unended.
  return {
    async *[Symbol.asyncIterator]() {
      if (bytes.byteLength > 0) yield bytes;
    },
  };
}

/** A page whose rendered answer declares no HTML, fetched again within the time the work has left. */
function fetchAgain(request: PageRequest, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { describe, ctx, route, url } = request;
  const ms = Math.max(1, Math.ceil(request.deadline - ctx.clock.monotonicNow()));
  const urlText = writeUrlText(url);
  const overrun = () =>
    new InvokeError(
      ERR_CRAWL_FETCH_FAILED,
      `${describe}: ${urlText} could not be fetched through client ${route.name}: it did not answer within ${ms}ms`,
      { url: urlText, code: "ERR_NETWORK_TIMEOUT", reason: "timeout", client: route.name },
    );
  return fetchWhole(request, request.stored, true, ms, overrun, invokeCtx);
}

/**
 * Where a render ended against the URL asked for, both normalized and without
 * their fragments: elsewhere it is a redirect, and otherwise the page is the one
 * asked for, whatever address its scripts left in the tab.
 */
function judged(request: PageRequest, rendered: PageResponse): PageResponse {
  const place = (url: UrlValue) => writeUrlText(url).split("#", 1)[0];
  const ended = request.normalize(rendered.url);
  if (place(ended) !== place(request.normalize(request.url))) return { ...rendered, redirectedTo: ended };
  return { ...rendered, url: request.url };
}

/** What the site's client said of a page whose render failed, by the failure that says it. */
const clientAnswers = new WeakMap<object, string>();

export function clientAnswerOf(failure: object): string | undefined {
  return clientAnswers.get(failure);
}

/**
 * A page whose render failed, asked of the site's client once, within the time
 * the work has left: a file or a redirect answers for the page, and anything
 * else leaves the render's failure, saying what the client answered.
 */
async function askClient(request: PageRequest, failure: InvokeError, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { ctx, crawler } = request;
  const left = Math.ceil(request.deadline - ctx.clock.monotonicNow());
  if (left <= 0) throw failure;
  const because = (answer: string): InvokeError => {
    const told = new InvokeError(
      failure.code,
      `${failure.message}; ${answer}`,
      failure.data,
      failure.cause === undefined ? undefined : { cause: failure.cause },
    );
    clientAnswers.set(told, answer);
    return told;
  };
  let response: PageResponse;
  try {
    response = await fetchWhole(
      request,
      undefined,
      false,
      left,
      () => new InvokeError("ERR_INVOKE_CANCELLED", `the client did not answer within ${left}ms`),
      invokeCtx,
    );
  } catch (err) {
    if (invokeCtx?.cancellation.isCancelled || isSuspension(err)) throw err;
    // A fetch failure names the client's own code, which is the one to report.
    const fetchCode = isInvokeError(err) && err.code === ERR_CRAWL_FETCH_FAILED ? (err.data as { code?: unknown }).code : undefined;
    throw because(`the site's client could not fetch it either (${typeof fetchCode === "string" ? fetchCode : causeCodeOf(err)})`);
  }
  const { status, mediaType } = response;
  if (isRedirect(response)) return response;
  if (statusAccepted(status, crawler.settings.statuses) && !HTML_TYPES.has(mediaType)) return response;
  throw because(`the site's client got HTTP ${status}${mediaType ? ` ${mediaType}` : ""}`);
}

/**
 * One call of the renderer, given the time left as `timeout` and cancelled when
 * it passes, whether or not the renderer keeps to it. A failure, an answer of
 * another shape included, is `ERR_CRAWL_RENDER_FAILED`.
 */
async function renderPage(request: PageRequest, render: PreparedRender, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { describe, crawler, ctx, url } = request;
  const { userAgent, maxBodyBytes, fetchTimeout } = crawler.settings;
  const shown = recordedUrl(writeUrlText(url));
  const left = request.deadline - ctx.clock.monotonicNow();
  const ms = Math.max(1, Math.ceil(Math.min(fetchTimeout ?? left, left)));
  const failed = (causeCode: string, reason: string, cause?: unknown) =>
    new InvokeError(
      ERR_CRAWL_RENDER_FAILED,
      `${describe}: ${shown} could not be rendered: ${cut(reason, FOREIGN_TEXT_MAX)}`,
      { url: shown, causeCode },
      cause === undefined ? undefined : { cause },
    );
  let answer: unknown;
  try {
    answer = await within(
      ctx,
      ms,
      (context) =>
        render.call(
          { url, userAgent, timeout: celDurationFromNanos(BigInt(ms) * 1_000_000n), maxBytes: BigInt(maxBodyBytes) },
          context,
        ),
      () => failed("ERR_INVOKE_CANCELLED", `the renderer did not answer within ${ms}ms`),
      invokeCtx,
    );
  } catch (err) {
    if (invokeCtx?.cancellation.isCancelled || isSuspension(err) || (err as { code?: unknown }).code === ERR_CRAWL_RENDER_FAILED) {
      throw err;
    }
    throw failed(causeCodeOf(err), err instanceof Error ? err.message : String(err), err);
  }
  const rendered = renderedResponse(answer);
  if (typeof rendered === "string") throw failed("ERR_OUTPUT_INVALID", `the renderer answered ${rendered}`);
  return rendered;
}

/** `call` under a context cancelled after `ms`, or with the caller; answers no later than that. */
function within<T>(
  ctx: ResourceContext,
  ms: number,
  call: (context: InvokeContext) => Promise<T>,
  overrun: () => Error,
  invokeCtx?: InvokeContext,
): Promise<T> {
  const base = invokeCtx ?? UNCANCELLABLE_CONTEXT;
  base.cancellation.throwIfCancelled();
  const source = createCancellationSource(ctx.clock);
  return new Promise<T>((resolve, reject) => {
    const disarm = ctx.clock.schedule(ms, () => {
      reject(overrun());
      source.cancel("deadline-exceeded");
    });
    const unlink = base.cancellation.onCancelled((reason) => {
      source.cancel(reason);
      try {
        base.cancellation.throwIfCancelled();
      } catch (err) {
        reject(err);
      }
    });
    call(deriveContext(base, { cancellation: source.token }))
      .then(resolve, reject)
      .finally(() => {
        disarm();
        unlink();
        source.dispose();
      });
  });
}

function answeredAddress(value: unknown): UrlValue | undefined {
  if (isUrlValue(value)) return value;
  const reading = readUrlText(String(value));
  return "value" in reading ? reading.value : undefined;
}

/** The renderer's answer as a response, or what is wrong with it. */
function renderedResponse(answer: unknown): PageResponse | string {
  const { url, baseUrl, status, headers, html } = (answer ?? {}) as {
    url?: unknown;
    baseUrl?: unknown;
    status?: unknown;
    headers?: unknown;
    html?: unknown;
  };
  const address = answeredAddress(url);
  if (!address) return "no URL at 'url'";
  const base = baseUrl === undefined ? address : answeredAddress(baseUrl);
  if (!base) return "no URL at 'baseUrl'";
  const code = integerInput(status);
  if (code === undefined || code < 100 || code > 599) return "no HTTP status at 'status'";
  if (headers === null || typeof headers !== "object" || Object.values(headers).some((value) => typeof value !== "string")) {
    return "no header map at 'headers'";
  }
  if (typeof html !== "string") return "no document at 'html'";
  return {
    url: address,
    baseUrl: base,
    status: code,
    headers: Object.fromEntries(Object.entries(headers as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value])),
    body: new TextEncoder().encode(html),
    mediaType: "text/html",
    charset: "utf-8",
    rendered: true,
  };
}
