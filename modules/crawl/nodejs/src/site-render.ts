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
import { isHtml, isText } from "./media-types.js";
import { acceptFor, readsPage } from "./page-reading.js";
import type { RequestContent } from "./request-body.js";
import { abandonBody, charsetOf, mediaTypeOf, ResponseBody } from "./response-body.js";
import { fetchThrough, REDIRECTS, statusAccepted, type FetchedResponse, type Route, type Validators } from "./site-fetch.js";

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
export interface PageResponse extends Omit<FetchedResponse, "body"> {
  readonly body: ResponseBody;
  /** What the document's relative links resolve against. */
  readonly baseUrl: UrlValue;
  /** Where a render that ended elsewhere ended, normalized: a redirect, its document dropped. */
  readonly redirectedTo?: UrlValue;
  /** What a worked page's first bytes prove it to be, else the declared type. */
  readonly mediaType: string;
  /** The body is read whole: it is HTML, or a page type of the address reads its type. */
  readonly isRead: boolean;
  readonly charset: string | undefined;
  readonly rendered: boolean;
}

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

export interface PageRequest {
  readonly describe: string;
  /** The `MediaType.Detector` a page's first bytes are read with. */
  readonly detect: Dispatch;
  readonly crawler: Crawler;
  readonly ctx: ResourceContext;
  readonly site: PreparedSite;
  readonly route: Route;
  readonly url: UrlValue;
  /** The body the request is sent with; such a request is never rendered. */
  readonly content?: RequestContent;
  /** The crawler's URL normalization. */
  readonly normalize: (url: UrlValue) => UrlValue;
  /** Validators of a conditional request; never sent to a renderer. */
  readonly stored: Validators | undefined;
  readonly isPage: boolean;
  /** A text no page type reads is read too, to be shown. */
  readonly showsText: boolean;
  /** The URL was identified as a file before, so the client is asked first. */
  readonly knownFile: boolean;
  /** The monotonic instant the work this page belongs to has to end by. */
  readonly deadline: number;
}

export async function requestPage(request: PageRequest, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { site, url, isPage, crawler } = request;
  const render = isPage && !request.content && site.render?.matchesUrl(writeUrlText(url)) ? site.render : undefined;
  if (!render) return fetchPage(request, request.stored, true, invokeCtx);
  const worked = (status: number) => statusAccepted(status, crawler.settings.statuses);
  if (request.knownFile) {
    const response = await fetchPage(request, request.stored, false, invokeCtx);
    // A file that now answers a page is rendered as any other.
    if (!worked(response.status) || !isHtml(response.mediaType)) return response;
    response.body.abandon();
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
  // What the server says is no HTML is asked of the client, which gets it as sent.
  if (worked(response.status) && declared !== undefined && !isHtml(mediaTypeOf(declared))) {
    return fetchAgain(request, invokeCtx);
  }
  return response;
}

/** The URL asked of the site's client, a worked page's type resolved from its first bytes; `readsHtml` says whether an HTML page is read further. */
async function fetchPage(request: PageRequest, stored: Validators | undefined, readsHtml: boolean, invokeCtx?: InvokeContext): Promise<PageResponse> {
  const { describe, crawler, site, url, route, isPage } = request;
  const accept = isPage ? acceptFor(site, writeUrlText(url)) : undefined;
  const fetched = await fetchThrough(describe, crawler, url, route, stored, accept, request.content, invokeCtx);
  const declared = fetched.headers["content-type"];
  const response: PageResponse = {
    ...fetched,
    body: new ResponseBody(fetched.body),
    baseUrl: fetched.url,
    mediaType: mediaTypeOf(declared),
    isRead: false,
    charset: charsetOf(declared),
    rendered: false,
  };
  if (!isPage || isRedirect(response) || !statusAccepted(response.status, crawler.settings.statuses)) return response;
  const typeOf = async (bytes: Uint8Array): Promise<string> => {
    const detected = (await request.detect({ input: bytes, ...(declared ? { declared } : {}) }, invokeCtx)) as { mediaType: string; output?: unknown };
    // The detector hands back the bytes it read; nothing reads them further.
    abandonBody(detected.output);
    return detected.mediaType;
  };
  // An HTML page nobody reads is waited for no longer than its first bytes take.
  let mediaType = !readsHtml && isHtml(response.mediaType) ? await typeOf(await response.body.first()) : undefined;
  if (mediaType === undefined || !isHtml(mediaType)) mediaType = await typeOf((await response.body.leading()).bytes);
  return { ...response, mediaType, isRead: readsPage(site, writeUrlText(url), mediaType) };
}

/**
 * The client's answer with its body already read as far as anything reads it, so
 * that `ms` and the caller bound the body and not only the headers. `readsHtml`
 * says whether an HTML page is one of the things read.
 */
function fetchWhole(
  request: PageRequest,
  stored: Validators | undefined,
  readsHtml: boolean,
  ms: number,
  overrun: () => Error,
  invokeCtx?: InvokeContext,
): Promise<PageResponse> {
  return within(
    request.ctx,
    ms,
    async (context) => {
      const response = await fetchPage(request, stored, readsHtml, context);
      const { isRead, mediaType } = response;
      const shown = request.showsText && isText(mediaType) && !isRedirect(response) && statusAccepted(response.status, request.crawler.settings.statuses);
      if (isHtml(mediaType) ? isRead && readsHtml : isRead || shown) {
        await response.body.upTo(request.crawler.settings.maxBodyBytes);
      }
      response.body.abandon();
      return response;
    },
    overrun,
    invokeCtx,
  );
}

export function isRedirect({ status, headers, url }: Pick<PageResponse, "status" | "headers" | "url">): boolean {
  return REDIRECTS.has(status) && headers.location !== undefined && resolveUrl(url, headers.location) !== undefined;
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
  if (statusAccepted(status, crawler.settings.statuses) && !isHtml(mediaType)) return response;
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
    body: new ResponseBody(html),
    mediaType: "text/html",
    isRead: true,
    charset: "utf-8",
    rendered: true,
  };
}
