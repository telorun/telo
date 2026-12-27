import {
  ERR_INVOKE_CANCELLED,
  ERR_NETWORK_CONNECTION_LOST,
  ERR_NETWORK_TIMEOUT,
  ERR_NETWORK_UNREACHABLE,
  InvokeError,
  RuntimeError,
  SEVERITY,
  Stream,
  celDurationFromNanos,
  deriveContext,
  durationNanos,
  isCelDuration,
  isInvokeError,
  isRetryable as mayAnswerDifferently,
  networkFailure,
  openAttempt,
  parseDurationMs,
  plainScalar,
  readUrlText,
  resolveUrl,
  retryAttempts,
  retryFactor,
  writePlainJson,
  writeUrlText,
  type AttemptedCall,
  type Clock,
  type InvokeContext,
  type Logger,
  type UrlValue,
} from "@telorun/sdk";
import type { Dispatcher, fetch as undiciFetch } from "undici";
import {
  ERR_HTTP_CREDENTIAL_ORIGINS_MISSING,
  credentialOriginsMissing,
  isScopedHeader,
  type CredentialScope,
} from "./credential-scope.js";
import { ERR_HTTP_EGRESS_DENIED, egressRefusalOf } from "./egress-refusal.js";
import {
  ERR_HTTP_PROXY_FAILED,
  proxyFailureIsRetryable,
  proxyFailureOf,
  type ProxyFailure,
} from "./proxy-failure.js";
import { PassThrough, Readable } from "stream";

// The send engine of an `Http.Client`: everything between a request and its
// response. Normative: docs/client-contract.md.

const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT = 10000;

/** What every HTTP client treats as worth another try, and what Google's API
 *  guidance mandates backoff on. A list rather than a predicate because this is
 *  the default: an author who needs more says so. */
const DEFAULT_RETRY_STATUSES = [408, 429, 500, 502, 503, 504];

/** The methods whose repeat leaves the server as one request does — what the mark on
 *  `Http.Request`'s `method` lists. */
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS", "TRACE", "PUT", "DELETE"];

/** The shared policy's defaults. The two delays are stated here and in the
 *  fragment's descriptions alone: a schema `default:` at a duration slot would be
 *  filled as plain JSON that nothing decodes. */
const DEFAULT_RETRY: ResolvedRetry = {
  attempts: 0,
  initialDelay: 250,
  factor: 2,
  maxDelay: 32_000,
  jitter: "full",
  honorRetryAfter: true,
  nonRetryable: [],
};

/** The policy after resolution: `delay` is folded into `initialDelay`, and both
 *  delays are milliseconds, so the authored spellings exist on the authored shape
 *  and nowhere past it. */
interface ResolvedRetry {
  attempts: number;
  initialDelay: number;
  factor: number;
  maxDelay: number;
  jitter: "none" | "full";
  honorRetryAfter: boolean;
  nonRetryable: string[];
}

/** The shared retry fragment as authored. */
export interface RetryPolicy {
  /** A CEL integer arrives as a bigint. */
  attempts?: number | bigint;
  /** A duration, or an integer number of milliseconds. */
  initialDelay?: unknown;
  factor?: number | bigint;
  /** A duration, or an integer number of milliseconds. */
  maxDelay?: unknown;
  jitter?: "none" | "full";
  honorRetryAfter?: boolean;
  nonRetryable?: string[];
  /** The wait after a failure: a duration or null, already resolved. A per-failure
   *  computation is the `retryAfter` send option. */
  retryAfter?: unknown;
  /** DEPRECATED duration string (`"250ms"`, `"1s"`) — read as `initialDelay`
   *  when that is absent, exactly as the step leaf reads it. */
  delay?: string;
}

/** A body that cannot be produced twice. Raised rather than silently re-sending
 *  nothing: a consumed stream re-read yields zero bytes, so the second attempt
 *  would succeed against an empty payload and look like a successful upload. */
const ERR_BODY_NOT_REPLAYABLE = "ERR_HTTP_BODY_NOT_REPLAYABLE";

/** A status the request did not declare successful, under `throwOnHttpError`. */
const ERR_HTTP_STATUS = "ERR_HTTP_STATUS";

/** How much of a failed response body is carried into the error.
 *
 *  An error body is a MESSAGE, so a bound is not a compromise: a failing
 *  endpoint that answers with megabytes must not turn the error path into an
 *  out-of-memory, and no explanation needs more than this. */
const MAX_FAILURE_BODY = 8192;

export type ResponseType = "json" | "text" | "bytes" | "stream";

/** The bytes to send, already resolved from whatever the manifest declared.
 *  A stream is kept as a handle, so nothing buffers it on the way in. */
type OutgoingBody = string | Uint8Array | Readable | undefined;

interface TeloResponse {
  /** Where the response came from: the last URL requested, after redirects. */
  url: UrlValue;
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** What `send` answers: `Http.Request`'s output. A streamed body is a `Stream`. */
export type HttpResponse = TeloResponse;

/** One request: `Http.Request`'s input contract. */
export interface SendRequest {
  url: string;
  method?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /** Sent as the `Idempotency-Key` header, the same value on every re-send; it wins over a header of that name. */
  idempotencyKey?: string;
  /** States that the request is safe to repeat: a read over POST, or a call the
   *  service deduplicates. Nothing is sent for it. */
  idempotent?: boolean;
  body?: unknown;
  bodyEncoding?: "utf8" | "base64";
  responseType?: ResponseType;
}

/** A response as `success` and `retryOn` judge it; `body` is null when streamed. */
export interface ResponseFacts {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** Which responses a classification accepts: a list of statuses, or a predicate. */
export type ResponseClassifier = readonly number[] | ((response: ResponseFacts) => boolean);

/** Applies a credential to one outgoing request: an invocable with
 *  `Http.Credential`'s contract. */
export type CredentialApplier = (
  inputs: Record<string, unknown>,
  invokeCtx?: InvokeContext,
) => Promise<unknown>;

/** A failure a retry decides about, as the policy's CEL reads it (`error`): a
 *  network failure under its own code, and a response the policy retries as the
 *  `ERR_HTTP_STATUS` failure it would otherwise be. */
export interface RetryFailure {
  code: string;
  message: string;
  data: Record<string, unknown>;
}

/** What one send may restate; each omitted member is the client's, then the default. */
export interface SendOptions {
  /** Replaces the client's own credential for this send, sent to the same origins. */
  credential?: CredentialApplier;
  /** Milliseconds for the whole call, redirects included. */
  timeout?: number;
  maxRedirects?: number;
  retry?: RetryPolicy;
  success?: ResponseClassifier;
  retryOn?: ResponseClassifier;
  /** The wait after this failure: a duration, or null to keep the computed delay. */
  retryAfter?: (error: RetryFailure) => unknown;
  throwOnHttpError?: boolean;
}

/** What `Http.Request` adds to its own sends: how a record names the call. */
export interface RequestSendOptions extends SendOptions {
  sender?: { kind: string; name: string };
}

/** A send that is not safe to repeat: neither a safe method, nor keyed, nor stated
 *  idempotent. Shared by every request of one call. */
interface UnsafeSend {
  /** As a record names it. */
  readonly call: Pick<AttemptedCall, "kind" | "name">;
  /** A response arrived, so a request of the call went out. */
  answered: boolean;
}

/** What sends through a client that sets TLS, a proxy or an egress list: undici's own
 *  fetch with the client's dispatcher, so settings never touch process-wide state. */
export interface ClientTransport {
  fetch: typeof undiciFetch;
  dispatcher: Dispatcher;
}

/** What a client contributes to every send, read when the send starts. */
export interface ClientSettings {
  /** The client's name, for a failure that is its configuration's; null for a default client. */
  name: string | null;
  baseUrl: unknown;
  headers: unknown;
  timeout: unknown;
  maxRedirects: unknown;
  throwOnHttpError?: boolean;
  retry?: RetryPolicy;
  credential: CredentialApplier | undefined;
  /** Where the credential and the client's own headers may go. */
  scope: CredentialScope;
  transport: ClientTransport | undefined;
  log: Logger;
  clock: Clock;
  /** Evaluates a policy's own `retryAfter` against the failure. */
  evaluateRetryAfter: (value: unknown, error: RetryFailure) => unknown;
}

const OPERATION = "Http.Request";

/** The statuses a client follows; any other 3xx is an ordinary response. */
const FOLLOWED_REDIRECTS = [301, 302, 303, 307, 308];

/** What a request itself never carries to an origin other than its own. */
const CREDENTIAL_HEADERS = ["authorization", "proxy-authorization", "cookie"];

const ERR_HTTP_TOO_MANY_REDIRECTS = "ERR_HTTP_TOO_MANY_REDIRECTS";

/** The assembled request URL is not a URL; raised before anything is sent. */
const ERR_HTTP_URL_INVALID = "ERR_HTTP_URL_INVALID";

/** A response arrived whole but its body could not be read as the declared type. */
const ERR_HTTP_BODY_INVALID = "ERR_HTTP_BODY_INVALID";

function timeoutError(url: string, timeout: number): InvokeError {
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : undefined;
  const nanos = celDurationFromNanos(BigInt(timeout) * 1_000_000n);
  if (nanos instanceof Error) throw nanos;
  return new InvokeError(
    ERR_NETWORK_TIMEOUT,
    `${OPERATION} timed out after ${timeout} ms requesting ${url}; whether the peer acted on it is unknown.`,
    { url, host, ...(port === undefined ? {} : { port }), timeout: nanos },
  );
}

function proxyError(failure: ProxyFailure, url: string, resource: string | null): InvokeError {
  const shown = redactUserinfo(url);
  return new InvokeError(
    ERR_HTTP_PROXY_FAILED,
    `${OPERATION}: ${failure.message} requesting ${shown}; check the client's '${failure.setting}'.`,
    {
      url: shown,
      proxy: failure.proxy,
      reason: failure.reason,
      status: failure.status,
      cause: failure.networkCause,
      resource,
      setting: failure.setting,
    },
  );
}

/** A connection the client's `egress` refuses. The address goes to the client's own record
 *  alone, and what the credential put in the URL nowhere: the failure may reach whoever
 *  supplied the URL. */
function egressError(req: ChainRequest, url: string, address: string | undefined): InvokeError {
  const shown = shownRefused(req, url);
  req.log.warn("The client's egress list does not admit the destination; the connection was refused", {
    "error.type": ERR_HTTP_EGRESS_DENIED,
    "http.request.method": req.method,
    ...(mayCarryCredential(req, url) ? serverAttributes(url) : urlAttributes(url)),
    ...(address === undefined ? {} : { "network.peer.address": address }),
  });
  const { hostname: host } = new URL(url);
  return new InvokeError(
    ERR_HTTP_EGRESS_DENIED,
    `${OPERATION}: the client may not connect to '${host}' requesting ${shown}; its 'egress' lists the destinations it may.`,
    { url: shown, host },
  );
}

/** A refused connection another request raised (a credential's, a body source's)
 *  after this call may have sent bytes: that request reaching nothing does not prove
 *  this call sent nothing, so the marked code is withdrawn. Any other failure passes
 *  unchanged. */
export function unprovenUnsent(err: unknown, url: string, mayHaveBeenSent: boolean): unknown {
  if (!mayHaveBeenSent || !isInvokeError(err) || err.code !== ERR_NETWORK_UNREACHABLE) return err;
  const endpoint = (err.data as { url?: unknown } | undefined)?.url;
  const lost = networkFailure(err.cause ?? err, typeof endpoint === "string" ? endpoint : url, {
    operation: OPERATION,
    mayHaveBeenSent: true,
  });
  return new InvokeError(ERR_NETWORK_CONNECTION_LOST, lost.message, lost.data, { cause: err });
}

function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    result[key.toLowerCase()] = value;
  }
  return result;
}

const ERR_HTTP_REDIRECT_INVALID = "ERR_HTTP_REDIRECT_INVALID";

/** The request target: a fragment is never part of what a client sends. */
function withoutFragment(url: string): string {
  const at = url.indexOf("#");
  return at < 0 ? url : url.slice(0, at);
}

/** The URL value of a URL `fetch` accepted, in its WHATWG serialization. */
function urlValueOf(url: string): UrlValue {
  const read = readUrlText(new URL(url).href);
  if ("value" in read) return read.value;
  throw new InvokeError(ERR_HTTP_REDIRECT_INVALID, `Http.Request: the response URL is not a URL: ${read.refusal}.`);
}

interface ChainRequest {
  /** The kernel's clock: the timeout is armed on it. */
  clock: Clock;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: OutgoingBody;
  timeout: number;
  responseType: ResponseType;
  maxRedirects: number;
  /** Where the client's scoped headers may go. */
  scope: CredentialScope;
  /** Names of the headers the credential contributed and only the client sets. */
  scopedHeaders: ReadonlySet<string>;
  /** The query parameters the credential contributed. */
  credentialQuery: Readonly<Record<string, string>>;
  log: Logger;
  callerSignal?: AbortSignal;
  transport?: ClientTransport;
  resource: string | null;
  unsafe?: UnsafeSend;
}

/** A response, and whether every request leading to it went to the client's own origins. */
interface Answer {
  response: TeloResponse;
  withinScope: boolean;
}

/**
 * One attempt: the request and every redirect it follows, under one timeout.
 *
 * Redirects are decided before anything judges the response, so `success` and
 * `retryOn` only ever see the final one. Only a followable status carrying a
 * `Location` is a redirect; every other response is returned as it came.
 */
async function executeRequest(req: ChainRequest): Promise<Answer> {
  const { timeout, responseType, maxRedirects, callerSignal, transport, clock } = req;
  let { method, headers, body } = req;
  const controller = new AbortController();
  const disarmTimeout = clock.schedule(timeout, () => controller.abort());
  // Caller cancellation and the request timeout both abort the fetch.
  const signal = callerSignal
    ? AbortSignal.any([controller.signal, callerSignal])
    : controller.signal;

  let currentUrl = withoutFragment(req.url);
  const originalOrigin = originOf(currentUrl);
  let withinScope = req.scope.covers(currentUrl);
  let requestCredentialsDropped = false;
  const dropHeaders = (dropped: (name: string) => boolean): void => {
    headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !dropped(name)));
  };
  let redirects = 0;

  try {
    while (true) {
      const send = (transport?.fetch ?? fetch) as typeof fetch;
      const response = await send(currentUrl, {
        ...(transport ? { dispatcher: transport.dispatcher } : {}),
        method,
        headers,
        body: body as BodyInit | undefined,
        // A Node stream body is half-duplex: without this, undici refuses to
        // send a request whose body is a stream.
        ...(body instanceof Readable ? { duplex: "half" } : {}),
        redirect: "manual",
        signal,
      } as RequestInit);
      if (req.unsafe) req.unsafe.answered = true;

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key.toLowerCase()] = value;
      });

      const location = response.headers.get("location");
      if (maxRedirects > 0 && location && FOLLOWED_REDIRECTS.includes(response.status)) {
        if (redirects >= maxRedirects) {
          throw new InvokeError(
            ERR_HTTP_TOO_MANY_REDIRECTS,
            `${OPERATION}: ${currentUrl} answered ${response.status} after ${maxRedirects} redirects already followed.`,
            { url: currentUrl, status: response.status, location, redirects: maxRedirects },
          );
        }
        // The Location is a URI reference: resolved as a browser resolves a link.
        const target = resolveUrl(urlValueOf(currentUrl), location);
        if (target === undefined) {
          throw new InvokeError(
            ERR_HTTP_REDIRECT_INVALID,
            `Http.Request: the server redirected (${response.status}) to a Location that is not a URL.`,
            { status: response.status },
          );
        }
        const nextUrl = withoutFragment(writeUrlText(target));
        const scheme = new URL(nextUrl).protocol;
        if (scheme !== "http:" && scheme !== "https:") {
          throw new InvokeError(
            ERR_HTTP_REDIRECT_INVALID,
            `Http.Request: the server redirected (${response.status}) to a ${scheme} address; only http and https are followed.`,
            { status: response.status },
          );
        }
        await response.body?.cancel();

        // WHATWG Fetch: a POST answered 301/302, and anything but GET/HEAD answered
        // 303, becomes a bodiless GET; every other redirect repeats the request.
        const becomesGet =
          ((response.status === 301 || response.status === 302) && method === "POST") ||
          (response.status === 303 && method !== "GET" && method !== "HEAD");
        if (becomesGet) {
          method = "GET";
          body = undefined;
          dropHeaders((name) => name.startsWith("content-"));
        } else {
          assertReplayable(body, currentUrl);
        }

        // What the client adds stays within its origins, and what the request itself
        // carries stays with the request's; a hop back restores neither.
        if (withinScope && !req.scope.covers(nextUrl)) {
          withinScope = false;
          dropHeaders((name) => req.scopedHeaders.has(name));
        }
        if (!withinScope && !requestCredentialsDropped && originOf(nextUrl) !== originalOrigin) {
          requestCredentialsDropped = true;
          dropHeaders((name) => CREDENTIAL_HEADERS.includes(name));
        }
        currentUrl = nextUrl;
        redirects++;
        continue;
      }

      return {
        response: {
          url: urlValueOf(currentUrl),
          status: response.status,
          headers: responseHeaders,
          body: await readBody(response, responseType, responseHeaders, () => controller.abort(), currentUrl),
        },
        withinScope,
      };
    }
  } catch (err) {
    // Caller cancellation (not the timeout) surfaces as the structured invoke
    // cancellation rather than masquerading as a network timeout.
    if (callerSignal?.aborted) {
      throw new InvokeError(ERR_INVOKE_CANCELLED, "Request cancelled");
    }
    // Not safe to repeat: a response, or a body already being read, means bytes may
    // be out, whatever the failure then looks like (a body source's own refusal).
    const mayHaveBeenSent = req.unsafe ? req.unsafe.answered || bodyBegun(body) : undefined;
    if (isInvokeError(err)) throw unprovenUnsent(err, currentUrl, mayHaveBeenSent === true);
    if (controller.signal.aborted) throw timeoutError(currentUrl, timeout);
    const denied = egressRefusalOf(err);
    if (denied) throw egressError(req, currentUrl, denied.address);
    const refused = proxyFailureOf(err);
    if (refused) throw proxyError(refused, currentUrl, req.resource);
    throw networkFailure(err, currentUrl, { operation: OPERATION, mayHaveBeenSent });
  } finally {
    disarmTimeout();
  }
}

/** Whether a redirect led to `url` after the credential wrote to the first URL's query: it can
 *  carry that URL on in any form, so nothing of `url` past its origin is shown. */
function mayCarryCredential(req: ChainRequest, url: string): boolean {
  return url !== withoutFragment(req.url) && Object.keys(req.credentialQuery).length > 0;
}

/** A refused URL as a failure may show it. */
function shownRefused(req: ChainRequest, url: string): string {
  if (mayCarryCredential(req, url)) return originOf(url);
  return redactUserinfo(withoutParameters(url, req.credentialQuery));
}

/** `url` without the query parameters `contributed` names with the same value, the rest as written. */
function withoutParameters(url: string, contributed: Readonly<Record<string, string>>): string {
  const at = url.indexOf("?");
  if (at < 0 || Object.keys(contributed).length === 0) return url;
  const kept = url
    .slice(at + 1)
    .split("&")
    .filter((part) => ![...new URLSearchParams(part)].some(([name, value]) => contributed[name] === value));
  return kept.length === 0 ? url.slice(0, at) : `${url.slice(0, at)}?${kept.join("&")}`;
}

/** The URL text with any userinfo replaced, so a credential never reaches a message. */
function redactUserinfo(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, "$1***@");
}

/** Refuse a request URL `fetch` would not parse, as a declared failure rather than a raw `TypeError`. */
function assertValidUrl(url: string): void {
  try {
    new URL(url);
  } catch {
    const shown = redactUserinfo(url);
    throw new InvokeError(ERR_HTTP_URL_INVALID, `${OPERATION}: '${shown}' is not a valid URL.`, {
      url: shown,
    });
  }
}

function originOf(url: string): string {
  return new URL(url).origin;
}

/**
 * Read the response body the way the call asked for.
 *
 * `bytes` exists because the buffered path used to be "parse when the content
 * type says JSON, otherwise a raw string", and reading binary as a string
 * corrupts it — a PNG that survives the wire does not survive `response.text()`.
 * `text` is the honest name for that old fallback, so a caller that wants a
 * string says so rather than getting one by omission.
 */
export async function readBody(
  response: Response,
  responseType: ResponseType,
  responseHeaders: Record<string, string>,
  abortRequest: () => void,
  url: string = response.url,
): Promise<unknown> {
  if (responseType === "stream") {
    // Pumped eagerly into a PassThrough so data flows as it arrives rather than
    // when the consumer first pulls.
    const webStream = response.body;
    const out = new PassThrough();
    if (!webStream) {
      out.end();
      return out;
    }
    const reader = webStream.getReader();
    // Whether the pump reached its own end — normally or by failing. It is the
    // only thing that distinguishes a stream nobody wants any more from one
    // that is simply finished, and both close the PassThrough.
    let settled = false;

    // ABANDONMENT. A consumer that stops draining destroys this PassThrough:
    // `for await` calls `return()` on `break`, and Node destroys the readable.
    // That close is the ONLY signal the transport gets, and without acting on
    // it the pump keeps reading a response nobody will ever read — socket open,
    // tokens billing, which is the editor's commonest path when a user stops a
    // turn. Cancelling the reader and aborting the request is what carries the
    // consumer's early exit back to the producer.
    out.on("close", () => {
      if (settled) return;
      settled = true;
      void reader.cancel().catch(() => {
        // The reader is already errored or released; the abort below is what
        // actually ends the request, so there is nothing this could add.
      });
      abortRequest();
    });

    void (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          out.push(Buffer.from(value));
        }
        settled = true;
        reader.releaseLock();
        out.end();
      } catch (err) {
        // An abandonment cancel surfaces here as a rejected read. The consumer
        // is already gone and the stream already destroyed, so re-destroying it
        // would replace their reason with ours.
        if (settled) return;
        settled = true;
        out.destroy(err as Error);
      }
    })();
    return out;
  }

  if (responseType === "bytes") {
    return new Uint8Array(await response.arrayBuffer());
  }

  if (responseType === "text") return response.text();

  if (isJsonMediaType(responseHeaders["content-type"] ?? "")) {
    // Only the parse is a body fault: a socket failing inside `text()` stays a
    // network failure.
    const text = await response.text();
    if (text.length === 0) return null;
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new InvokeError(
        ERR_HTTP_BODY_INVALID,
        `${OPERATION}: the response body from ${redactUserinfo(url)} is not valid JSON: ${(err as Error).message}`,
        {
          url: redactUserinfo(url),
          status: response.status,
          contentType: responseHeaders["content-type"] ?? "",
          reason: (err as Error).message,
        },
      );
    }
  }
  return response.text();
}

/** `application/json`, or any type with the `+json` structured-syntax suffix (RFC 6839). */
function isJsonMediaType(contentType: string): boolean {
  const essence = contentType.split(";", 1)[0].trim().toLowerCase();
  if (essence === "application/json") return true;
  const slash = essence.indexOf("/");
  return slash > 0 && essence.endsWith("+json") && essence.length > slash + "+json".length + 1;
}

/**
 * The provider's explanation of a failure, as text, whatever response type the
 * call asked for.
 *
 * A streamed body is DRAINED here rather than skipped: it is the one shape
 * where the bytes have arrived and nobody has read them, so leaving it alone is
 * what made a streamed failure report a status line with no cause. Bounded, and
 * destroyed afterwards — the caller never receives this stream, so if this does
 * not end it nothing will.
 */
async function failureDetail(
  body: unknown,
  responseType: ResponseType,
): Promise<string | undefined> {
  if (body === null || body === undefined) return undefined;

  if (responseType === "stream") {
    const stream = body as PassThrough;
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of stream) {
        const buf = Buffer.from(chunk as Buffer);
        chunks.push(buf);
        size += buf.length;
        if (size >= MAX_FAILURE_BODY) break;
      }
    } finally {
      stream.destroy();
    }
    const text = Buffer.concat(chunks).subarray(0, MAX_FAILURE_BODY).toString("utf8");
    return text.length > 0 ? text : undefined;
  }

  if (typeof body === "string") {
    return body.length > 0 ? body.slice(0, MAX_FAILURE_BODY) : undefined;
  }
  if (body instanceof Uint8Array) {
    const text = Buffer.from(body).subarray(0, MAX_FAILURE_BODY).toString("utf8");
    return text.length > 0 ? text : undefined;
  }
  // A parsed body came from JSON.parse, so it is acyclic and re-encodable.
  return JSON.stringify(body)?.slice(0, MAX_FAILURE_BODY);
}

/**
 * The safe half of a URL, as attributes that mean exactly what they say.
 *
 * NOT `url.full`: that convention means the absolute URL, and publishing a
 * query-stripped value under it hands an OTLP consumer a URL that silently
 * differs from the request actually made. `server.address` / `server.port` /
 * `url.path` / `url.scheme` are accurate as written.
 *
 * The query string and any userinfo are dropped rather than scrubbed, so no
 * credential can reach a record by construction — §14.4 requires a logged URL to
 * be scrubbed where credentials are identifiable (`X-Amz-Signature`, `sig`, …),
 * and not carrying the query is the only form of that which cannot be defeated
 * by a parameter nobody thought to list.
 */
function urlAttributes(url: string): Record<string, string | number> | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Unparseable — omit the keys entirely rather than emit empty strings, which
    // an OTLP consumer cannot tell from "the host really was empty".
    return undefined;
  }
  const attributes: Record<string, string | number> = {
    "url.scheme": parsed.protocol.replace(/:$/, ""),
    "server.address": parsed.hostname,
    "url.path": parsed.pathname,
  };
  if (parsed.port) attributes["server.port"] = Number(parsed.port);
  return attributes;
}

/** `urlAttributes` without the path, for a URL whose path another server wrote. */
function serverAttributes(url: string): Record<string, string | number> {
  const server = { ...urlAttributes(url) };
  delete server["url.path"];
  return server;
}

type Classify = (status: number, headers: Record<string, string>, body: unknown) => boolean;

interface RequestAttempt {
  /** The kernel's clock: the timeout and every backoff are armed on it. */
  clock: Clock;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: OutgoingBody;
  timeout: number;
  retry: ResolvedRetry;
  log: Logger;
  responseType: ResponseType;
  maxRedirects: number;
  scope: CredentialScope;
  scopedHeaders: ReadonlySet<string>;
  credentialQuery: Readonly<Record<string, string>>;
  isSuccess: Classify;
  isRetryable: Classify;
  /** What the policy's `retryAfter` asks to wait after this failure, in
   *  milliseconds, or undefined to keep the computed delay. */
  retryAfter: (failure: RetryFailure) => number | undefined;
  invokeCtx?: InvokeContext;
  transport?: ClientTransport;
  resource: string | null;
  /** Absent for a call safe to repeat. */
  unsafe?: UnsafeSend;
}

function statusFailure(response: TeloResponse, responseType: ResponseType): RetryFailure {
  const url = writeUrlText(response.url);
  return {
    code: ERR_HTTP_STATUS,
    message: `HTTP ${response.status} error from ${url}`,
    data: {
      status: response.status,
      url,
      headers: response.headers,
      // A streamed body is never read to decide a retry.
      body: responseType === "stream" ? null : (response.body ?? null),
    },
  };
}

/** A network failure — the request never reached the peer, its connection was lost or
 *  its timeout elapsed — or a proxy failure that may pass, as a retry reads it;
 *  undefined for any other failure, which is never retried. */
function transportFailure(err: unknown): RetryFailure | undefined {
  if (!isInvokeError(err)) return undefined;
  const retryable =
    err.code === ERR_NETWORK_UNREACHABLE ||
    err.code === ERR_NETWORK_CONNECTION_LOST ||
    err.code === ERR_NETWORK_TIMEOUT ||
    (err.code === ERR_HTTP_PROXY_FAILED &&
      proxyFailureIsRetryable((err.data as { status: number | null }).status));
  if (!retryable) return undefined;
  return {
    code: err.code,
    message: err.message,
    data: (err.data ?? {}) as Record<string, unknown>,
  };
}

/** The wait before re-attempt number `resend` (1-based), and never below what the
 *  server asked for. Full jitter picks uniformly from [0, delay]: a fleet that
 *  failed together must not re-attempt together, and spreading the whole interval
 *  is what actually decorrelates them.
 *
 *  A `retryAfter` the policy evaluated to a duration (`requested`) wins over both
 *  the curve and the `Retry-After` header: it is the author's reading of THIS
 *  failure, the header included if they chose to read it. It is waited as stated
 *  — no jitter — and capped by `maxDelay`, as the step engine caps it. */
function retryDelay(
  policy: ResolvedRetry,
  resend: number,
  headers: Record<string, string>,
  requested?: number,
): RetryWait {
  if (requested !== undefined) return { delay: Math.min(requested, policy.maxDelay) };
  const backoff = Math.min(
    policy.maxDelay,
    policy.initialDelay * Math.pow(policy.factor, Math.max(0, resend - 1)),
  );
  const jittered = policy.jitter === "full" ? Math.random() * backoff : backoff;
  if (!policy.honorRetryAfter) return { delay: jittered };
  const after = parseRetryAfter(headers["retry-after"]);
  if (after === undefined) return { delay: jittered };
  // A server asking for LONGER than the policy's own ceiling is not a delay to
  // honour — `Retry-After: 86400` would park the invocation for a day, and the
  // per-attempt timeout does not bound a wait. Past the ceiling the honest answer
  // is to stop retrying rather than to sleep past a bound the author set.
  if (after > policy.maxDelay) return { delay: after, exceedsCeiling: true };
  // Within the ceiling the server's number is better information than any local
  // curve, so it raises the delay — it never lowers one the policy chose.
  return { delay: Math.max(jittered, after) };
}

interface RetryWait {
  delay: number;
  /** The server asked for longer than `maxDelay`; the caller stops instead. */
  exceedsCeiling?: boolean;
}

/** `Retry-After` is either delta-seconds or an HTTP date. Milliseconds out; an
 *  unparseable or past value yields undefined rather than 0, which would read as
 *  "the server asked for no delay". */
function parseRetryAfter(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return undefined;
  const delta = at - Date.now();
  return delta > 0 ? delta : undefined;
}

/**
 * Wait, but stay cancellable.
 *
 * A bare timer parks a cancelled invocation for the whole delay — up to
 * `maxDelay` per attempt — because the caller's signal is threaded into `fetch`
 * and nowhere else, and the per-attempt timeout does not bound a sleep. Rejects
 * with the same structured cancellation the request path raises, so a cancelled
 * retry and a cancelled request are one error to a caller.
 */
function sleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new InvokeError(ERR_INVOKE_CANCELLED, "Request cancelled"));
  }
  return new Promise((resolve, reject) => {
    const disarm = clock.schedule(ms, () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
    function onAbort(): void {
      disarm();
      reject(new InvokeError(ERR_INVOKE_CANCELLED, "Request cancelled"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Says that a policy stopped with budget left, since the request may have taken effect. */
function reportWithheldRetry(
  attempt: RequestAttempt,
  failure: RetryFailure,
  blockedBy: AttemptedCall,
  resendCount: number,
): void {
  const { attempts } = attempt.retry;
  const left = attempts - resendCount;
  const why =
    blockedBy.code === undefined
      ? "may have taken effect"
      : `failed with ${blockedBy.code}, which does not say that repeating it is safe`;
  attempt.log.warn(
    `${OPERATION} failed with ${failure.code} and is not repeated (${left} re-attempt${left === 1 ? "" : "s"} left): ` +
      `${blockedBy.kind} '${blockedBy.name}' ${why}.`,
    {
      "error.type": failure.code,
      "telo.resource.kind": blockedBy.kind,
      "telo.resource.name": blockedBy.name,
      "telo.retry.attempt": resendCount + 1,
      "telo.retry.attempts": attempts,
      "http.request.method": attempt.method,
      ...urlAttributes(attempt.url),
      ...(failure.code === ERR_HTTP_STATUS ? { "http.response.status_code": failure.data.status as number } : {}),
    },
    { eventName: "telo.retry.withheld" },
  );
}

/**
 * One request, re-attempted while the policy allows and the outcome is
 * retryable.
 *
 * Two kinds of outcome are retryable and they arrive differently: a network
 * failure throws, a rejected response returns. Both run through the same
 * attempt counter and the same backoff, because an author who says "five
 * attempts" means five, not five-per-failure-mode.
 *
 * A request that is not safe to repeat is re-attempted only after a failure proving
 * that nothing was sent. It is written into a record of this loop's own, never into the
 * caller's attempt: what a retry around the caller repeats is its kind's to say, and the
 * kernel's to record.
 *
 * A NON-REPLAYABLE BODY IS REFUSED RATHER THAN RE-SENT. A stream has been
 * consumed by the first attempt, so a second would transmit nothing and a server
 * would answer 200 to an empty payload — a silent, successful-looking corruption.
 * Iterative rather than recursive so the attempt counter is the loop variable.
 */
async function executeWithRetry(attempt: RequestAttempt): Promise<Answer> {
  const {
    url,
    method,
    headers,
    body,
    timeout,
    retry,
    log,
    responseType,
    maxRedirects,
    scope,
    scopedHeaders,
    credentialQuery,
    isSuccess,
    isRetryable,
    retryAfter,
    invokeCtx,
    transport,
    clock,
    resource,
    unsafe,
  } = attempt;
  const callerSignal = invokeCtx?.cancellation.signal;
  const ownContext = invokeCtx && deriveContext(invokeCtx, { attempt: undefined });

  // Checked ONCE, before anything is sent. A stream body with a non-zero attempt
  // budget is a manifest fault knowable without a request, and raising it here
  // means the author is told what is wrong instead of learning it only when a
  // retry is reached — where the error would also have to displace the network
  // failure that prompted the retry, hiding whether it was a timeout or a refusal.
  if (retry.attempts > 0) assertReplayable(body, url);

  for (let resendCount = 0; ; resendCount++) {
    const canResend = resendCount < retry.attempts;
    const record = openAttempt(ownContext);
    const settle = unsafe && record.context.attempt?.enter(unsafe.call);
    try {
      const answer = await executeRequest({
        url,
        method,
        headers,
        body,
        timeout,
        responseType,
        maxRedirects,
        scope,
        scopedHeaders,
        credentialQuery,
        log,
        callerSignal,
        transport,
        clock,
        resource,
        unsafe,
      });
      const { response } = answer;
      const succeeded = isSuccess(response.status, response.headers, response.body);
      settle?.(false, succeeded ? undefined : ERR_HTTP_STATUS);
      if (succeeded) return answer;
      if (!canResend || !isRetryable(response.status, response.headers, response.body)) {
        return answer;
      }
      const failure = statusFailure(response, responseType);
      if (retry.nonRetryable.includes(failure.code)) return answer;
      if (record.blockedBy) {
        reportWithheldRetry(attempt, failure, record.blockedBy, resendCount);
        return answer;
      }
      const wait = retryDelay(retry, resendCount + 1, response.headers, retryAfter(failure));
      if (wait.exceedsCeiling) {
        log.warn("Retry-After exceeds the retry ceiling; returning the response", {
          "http.request.method": method,
          ...urlAttributes(url),
          "http.response.status_code": response.status,
          "http.request.resend_delay": wait.delay / 1000,
        });
        return answer;
      }
      log.warn("Request returned a retryable status; retrying", {
        "http.request.method": method,
        ...urlAttributes(url),
        "http.response.status_code": response.status,
        "http.request.resend_count": resendCount + 1,
        "http.request.resend_delay": wait.delay / 1000,
      });
      // A rejected response's body was buffered before this point, so nothing
      // is left open. A STREAM response is different: the caller asked not to
      // buffer, so `retryOn` on a streamed call is the author's statement that
      // the status alone decides, and the abandoned PassThrough is destroyed.
      if (responseType === "stream") (response.body as PassThrough | undefined)?.destroy();
      await sleep(clock, wait.delay, callerSignal);
      continue;
    } catch (err) {
      const code = isInvokeError(err) ? err.code : undefined;
      settle?.(code === ERR_NETWORK_UNREACHABLE, code);
      const failure = transportFailure(err);
      if (!canResend || failure === undefined) throw err;
      if (!mayAnswerDifferently(err, retry.nonRetryable)) throw err;
      if (record.blockedBy) {
        reportWithheldRetry(attempt, failure, record.blockedBy, resendCount);
        throw err;
      }
      // Only the FINAL failure reaches the caller, so an attempt that failed and
      // was retried is invisible to everything except this record — including the
      // common case where the retry succeeds and the call looks perfectly healthy.
      const wait = retryDelay(retry, resendCount + 1, {}, retryAfter(failure));
      log.warn("Request failed; retrying", {
        "http.request.method": method,
        ...urlAttributes(url),
        "http.request.resend_count": resendCount + 1,
        "http.request.resend_delay": wait.delay / 1000,
        "error.type": failure.code,
      });
      await sleep(clock, wait.delay, callerSignal);
    }
  }
}

/** A duration slot's value in milliseconds: the duration a decoded slot holds, or
 *  the integer milliseconds an older runtime — whose policy typed the delays as
 *  integers — delivers. Built from the SDK's long-standing exports, so this
 *  controller keeps loading on every runtime it already ran on. */
function durationMs(value: unknown): number | undefined {
  if (isCelDuration(value)) return Number(durationNanos(value)) / 1e6;
  return Number.isSafeInteger(value) ? (value as number) : undefined;
}

/** A retry delay in milliseconds, or undefined when the policy leaves it out. A
 *  delay that is not a duration of at least zero is refused rather than read as the
 *  default, which would be a silently different backoff. */
function retryDelayMs(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  const ms = durationMs(value);
  if (ms === undefined || ms < 0) {
    throw new RuntimeError(
      "ERR_INVALID_VALUE",
      `Http.Request: 'retry.${field}' must be a duration of at least zero, or an integer number of milliseconds.`,
    );
  }
  return ms;
}

/** Refuse to re-send what cannot be produced again. Named error rather than a
 *  bare throw so a manifest can catch it by name, and raised at the moment the
 *  re-send is decided rather than when the empty request comes back 200. */
function assertReplayable(body: OutgoingBody, url: string): void {
  if (body instanceof Readable) {
    throw new InvokeError(
      ERR_BODY_NOT_REPLAYABLE,
      `Http.Request: the body of ${url} is a stream, which has already been consumed and ` +
        `cannot be sent again — a retry, a credential re-send or a redirect needed it a ` +
        `second time, and it would transmit an empty payload. Buffer the body ` +
        `(send bytes or a string), or chunk the upload so each request carries a replayable ` +
        `piece.`,
      { url },
    );
  }
}

/**
 * Turn the declared body into the bytes to send, and say what content type it
 * implies.
 *
 * Bytes and a byte stream pass through untouched — that is the whole point of
 * admitting them, and `String(uint8array)` is what used to happen instead,
 * producing `137,80,78,...` on the wire with nothing to notice it. A string is
 * text unless `bodyEncoding` says it is base64, which is the escape hatch for a
 * payload that reached the manifest as text.
 */
function serializeBody(
  body: unknown,
  encoding: "utf8" | "base64" | undefined,
  declaredContentType: string | undefined,
): { body: OutgoingBody; contentType?: string } {
  if (body === undefined || body === null) return { body: undefined };
  if (body instanceof Uint8Array) {
    return { body, contentType: declaredContentType ?? "application/octet-stream" };
  }
  if (isNodeReadable(body)) {
    return { body, contentType: declaredContentType ?? "application/octet-stream" };
  }
  // A live Stream handle from another resource — an encoder, a chunker, an S3
  // get. Adapted rather than buffered: buffering here would defeat the reason
  // the producer streamed it.
  if (isAsyncIterable(body)) {
    return {
      body: Readable.from(body as AsyncIterable<Uint8Array>),
      contentType: declaredContentType ?? "application/octet-stream",
    };
  }
  if (typeof body === "object") {
    const contentType = declaredContentType ?? "application/json";
    // The receiving server is not Telo, so a CEL value in the body is written in
    // its plain encoding — RFC 3339 text for a timestamp, `"5400s"` for a
    // duration, base64url for bytes — never type-tagged.
    return {
      body: contentType.includes("application/x-www-form-urlencoded")
        ? new URLSearchParams(
            Object.entries(body as Record<string, unknown>).map(([key, value]) => [
              key,
              String(plainScalar(value) ?? value),
            ]),
          ).toString()
        : writePlainJson(body),
      contentType,
    };
  }
  const text = String(body);
  if (encoding === "base64") {
    return {
      body: Buffer.from(text, "base64"),
      contentType: declaredContentType ?? "application/octet-stream",
    };
  }
  // A plain string implies nothing: it always could have been any media type,
  // and guessing one here would start setting a header on requests that have
  // never carried it.
  return { body: text };
}

/** A streamed body whose reading has started. Every streamed body is a Node
 *  `Readable` here (a web stream or async iterable is adapted by `serializeBody`). */
function bodyBegun(body: OutgoingBody): boolean {
  return body instanceof Readable && (body.readableDidRead === true || body.readableFlowing === true);
}

function isNodeReadable(value: unknown): value is Readable {
  return (
    !!value &&
    typeof (value as Readable).pipe === "function" &&
    typeof (value as Readable).read === "function"
  );
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    value != null &&
    typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
  );
}

/** A classification option as a predicate; absent is `fallback`. */
function classifierOf(declared: ResponseClassifier | undefined, fallback: (status: number) => boolean): Classify {
  if (declared === undefined) return (status) => fallback(status);
  if (typeof declared === "function") return (status, headers, body) => declared({ status, headers, body: body ?? null });
  return (status) => declared.some((code) => Number(code) === status);
}

/** The policy in force: the send's own, else the client's, resolved to milliseconds.
 *  A policy replaces the other wholesale. */
function resolveRetry(declared: RetryPolicy | undefined): ResolvedRetry {
  const { delay, initialDelay, maxDelay, attempts, factor, retryAfter, ...declaredRest } = declared ?? {};
  return {
    ...DEFAULT_RETRY,
    ...declaredRest,
    ...(attempts !== undefined ? { attempts: retryAttempts({ attempts }) } : {}),
    ...(factor !== undefined ? { factor: retryFactor({ factor }) } : {}),
    // The deprecated spelling, resolved the way the step leaf resolves it:
    // `initialDelay` wins when both are present.
    initialDelay:
      retryDelayMs(initialDelay, "initialDelay") ??
      (delay !== undefined ? parseDurationMs(delay) : DEFAULT_RETRY.initialDelay),
    maxDelay: retryDelayMs(maxDelay, "maxDelay") ?? DEFAULT_RETRY.maxDelay,
  };
}

/** What a `retryAfter` yielded, in milliseconds; undefined keeps the computed delay. */
function retryAfterMs(value: unknown, failure: RetryFailure): number | undefined {
  if (value === null) return undefined;
  const ms = isCelDuration(value) ? durationMs(value) : undefined;
  if (ms === undefined || ms < 0) {
    throw new RuntimeError(
      "ERR_INVALID_VALUE",
      `Http.Request: 'retry.retryAfter' must yield a duration of at least zero or null, ` +
        `but produced ${value === undefined ? "nothing" : Array.isArray(value) ? "a list" : `a ${typeof value}`} ` +
        `while deciding about ${failure.code} (${failure.message}).`,
    );
  }
  return ms;
}

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * A request's `url` against the client's `baseUrl`: an `http://` or `https://`
 * URL (any case) as written; otherwise joined with exactly one `/` between the
 * base's trailing and the reference's leading slashes, an empty reference
 * giving the base unchanged. Normative: docs/client-contract.md.
 */
function joinBaseUrl(base: string, reference: string): string {
  if (/^https?:\/\//i.test(reference) || base === "") return reference;
  if (reference === "") return base;
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end--;
  let start = 0;
  while (start < reference.length && reference[start] === "/") start++;
  return `${base.slice(0, end)}/${reference.slice(start)}`;
}

/**
 * Send one request through a client: credential, redirects, timeout, retries,
 * the single 401 re-ask and the response classification. Normative:
 * docs/client-contract.md.
 */
export async function sendRequest(
  client: ClientSettings,
  request: SendRequest,
  options: RequestSendOptions = {},
  invokeCtx?: InvokeContext,
): Promise<HttpResponse> {
  const { log, clock } = client;
  const clientBaseUrl = typeof client.baseUrl === "string" ? client.baseUrl : "";
  const clientHeaders = normalizeHeaders((client.headers ?? {}) as Record<string, string>);
  const timeout = options.timeout ?? finiteNumber(client.timeout) ?? DEFAULT_TIMEOUT;
  const maxRedirects = options.maxRedirects ?? finiteNumber(client.maxRedirects) ?? DEFAULT_MAX_REDIRECTS;
  const throwOnHttpError = options.throwOnHttpError ?? client.throwOnHttpError ?? false;
  const { scope } = client;
  const applyCredential = options.credential ?? client.credential;
  if (options.credential && !scope.declared) {
    throw new InvokeError(
      ERR_HTTP_CREDENTIAL_ORIGINS_MISSING,
      credentialOriginsMissing(client.name, "the credential passed to its send"),
    );
  }

  const policy = options.retry ?? client.retry;
  const retry = resolveRetry(policy);
  const retryAfter = (failure: RetryFailure): number | undefined => {
    if (options.retryAfter) return retryAfterMs(options.retryAfter(failure), failure);
    if (policy?.retryAfter === undefined) return undefined;
    return retryAfterMs(client.evaluateRetryAfter(policy.retryAfter, failure), failure);
  };

  const method = ((request.method ?? "GET") || "GET").toUpperCase();
  const baseUrl = withoutFragment(joinBaseUrl(clientBaseUrl, request.url));
  const repeatable =
    SAFE_METHODS.includes(method) || typeof request.idempotencyKey === "string" || request.idempotent === true;
  const unsafe: UnsafeSend | undefined = repeatable
    ? undefined
    : { call: options.sender ?? { kind: "HttpClient.Client", name: client.name ?? "" }, answered: false };

  // Classification sees the same scope in both fields, and `retryOn` is
  // consulted only for what `success` rejected — so a status named by both is a
  // success, and nothing has to say which wins.
  const isSuccess = classifierOf(options.success, (status) => status < 400);
  const ignoresRetryOn = unsafe !== undefined && retry.attempts > 0 && options.retryOn !== undefined;
  if (ignoresRetryOn) {
    log.warn("'retryOn' is ignored: the request is not safe to repeat, so no response is retried", {
      "http.request.method": method,
      ...urlAttributes(baseUrl),
    });
  }
  const isRetryable = classifierOf(ignoresRetryOn ? undefined : options.retryOn, (status) => DEFAULT_RETRY_STATUSES.includes(status));

  const requestHeaders = normalizeHeaders((request.headers ?? {}) as Record<string, string>);
  if (typeof request.idempotencyKey === "string") requestHeaders["idempotency-key"] = request.idempotencyKey;
  const query = (request.query ?? {}) as Record<string, string>;
  const responseType: ResponseType = request.responseType ?? "json";

  // Append query params — the credential may contribute more (an API key in a
  // query parameter), so the URL is assembled per attempt rather than once.
  const buildUrl = (extraQuery?: Record<string, string>): string => {
    // Same precedence as headers: the request's own query wins over the credential's.
    const entries = Object.entries({ ...(extraQuery ?? {}), ...query });
    if (entries.length === 0) return baseUrl;
    const params = new URLSearchParams(entries);
    return `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}${params.toString()}`;
  };

  // Outside the client's origins its credential is not consulted and its scoped headers
  // stay behind.
  const startsInScope = scope.covers(baseUrl);
  const ownHeaders = Object.keys(clientHeaders).filter((name) => isScopedHeader(name) && requestHeaders[name] === undefined);
  const sentClientHeaders = startsInScope
    ? clientHeaders
    : Object.fromEntries(Object.entries(clientHeaders).filter(([name]) => !isScopedHeader(name)));

  // Client defaults < request-specific.
  const mergedHeaders: Record<string, string> = { ...sentClientHeaders, ...requestHeaders };

  // Headers DERIVED from the body rather than declared by anyone. Kept in their
  // own map and filled in last, only where nothing else set the key: the
  // credential path rebuilds the header set from the client/request maps, so a
  // value mutated into `mergedHeaders` here would be silently dropped from every
  // authenticated request that carries a body.
  const derivedHeaders: Record<string, string> = {};
  const declaredContentType = mergedHeaders["content-type"];
  const { body: serializedBody, contentType: impliedContentType } = serializeBody(
    request.body,
    request.bodyEncoding,
    declaredContentType,
  );
  if (!declaredContentType && impliedContentType) {
    derivedHeaders["content-type"] = impliedContentType;
  }

  /** Fill in derived headers wherever the key is still unset. */
  const withDerived = (headers: Record<string, string>): Record<string, string> => {
    const out = { ...headers };
    for (const [key, value] of Object.entries(derivedHeaders)) {
      if (out[key] === undefined) out[key] = value;
    }
    return out;
  };

  const attempt = async (forceRefresh: boolean): Promise<Answer & { url: string }> => {
    let headers = withDerived(mergedHeaders);
    let url = buildUrl();
    const scopedHeaders = new Set(ownHeaders);
    let credentialQuery: Record<string, string> = {};
    if (applyCredential && startsInScope) {
      const applied = (await applyCredential(
        { request: { method, url, headers, query }, forceRefresh },
        invokeCtx,
      ).catch((err: unknown) => {
        throw unprovenUnsent(err, url, unsafe?.answered === true);
      })) as { headers?: Record<string, string>; query?: Record<string, string> } | undefined;
      // Client defaults < credential < this request's own. An explicit per-call
      // header is the most specific statement of intent there is, so it must not
      // be silently replaced by the credential; the client's defaults are the
      // ones the credential is there to supersede. Derived headers fill in last,
      // and only where nothing above set the key.
      headers = withDerived({
        ...sentClientHeaders,
        ...normalizeHeaders(applied?.headers ?? {}),
        ...requestHeaders,
      });
      credentialQuery = applied?.query ?? {};
      url = buildUrl(credentialQuery);
      for (const name of Object.keys(applied?.headers ?? {})) {
        scopedHeaders.add(name.toLowerCase());
      }
    }
    assertValidUrl(url);
    const startedAt = Date.now();
    const answer = await executeWithRetry({
      url,
      method,
      headers,
      body: serializedBody,
      timeout,
      retry,
      log,
      responseType,
      maxRedirects,
      scope,
      scopedHeaders,
      credentialQuery,
      isSuccess,
      isRetryable,
      retryAfter,
      invokeCtx,
      transport: client.transport,
      clock,
      resource: client.name,
      unsafe,
    });
    if (log.enabled(SEVERITY.debug)) {
      log.debug("Request completed", {
        "http.request.method": method,
        ...urlAttributes(url),
        "http.response.status_code": answer.response.status,
        // OTel's name and OTel's unit — SECONDS, as a double.
        "http.client.request.duration": (Date.now() - startedAt) / 1000,
      });
    }
    return { ...answer, url };
  };

  let { response, withinScope, url: fullUrl } = await attempt(false);

  // A header is computed before the call, so it cannot react to a token the
  // server has just rejected. Asking the credential to re-acquire and retrying
  // once lives here — the one place — so every scheme and every module sending
  // through a client inherits it. Exactly one retry — a second rejection propagates.
  if (response.status === 401 && applyCredential && withinScope) {
    // `info`: the caller sees only the second response, so a credential that
    // needs re-acquiring on every call — a token TTL shorter than the client
    // believes — looks identical to one that never expires.
    log.info("Server rejected the credential; re-acquiring and retrying once", {
      "http.request.method": method,
      ...urlAttributes(fullUrl),
    });
    // This re-send is not governed by `retry` — it is the credential contract,
    // and it fires even at `attempts: 0` — so a non-replayable body has to be
    // refused here too, or the retry would send an empty payload with a fresh
    // token and be answered 200.
    assertReplayable(serializedBody, fullUrl);
    if (responseType === "stream") (response.body as PassThrough | undefined)?.destroy();
    ({ response, withinScope, url: fullUrl } = await attempt(true));
  }

  // The URL that answered, after redirects, not the one first requested.
  const answeredUrl = writeUrlText(response.url);
  let withheld: string | undefined;
  if (!withinScope && (applyCredential || ownHeaders.length > 0)) {
    const material = [...(applyCredential ? ["credential"] : []), ...(ownHeaders.length > 0 ? [`headers (${ownHeaders.join(", ")})`] : [])];
    const notice =
      `The client did not send its ${material.join(" or ")} to ${originOf(answeredUrl)}: ` +
      (scope.covers(answeredUrl)
        ? "a redirect on the way there left the origins of its 'baseUrl' and 'credentialOrigins'."
        : "it is neither the origin of its 'baseUrl' nor one of its 'credentialOrigins'.");
    const attributes = {
      "http.request.method": method,
      ...(answeredUrl === withoutFragment(fullUrl) ? urlAttributes(answeredUrl) : serverAttributes(answeredUrl)),
      "http.response.status_code": response.status,
    };
    if (response.status === 401 || response.status === 403) {
      withheld = notice;
      log.info(notice, attributes);
    } else {
      log.debug(notice, attributes);
    }
  }

  if (throwOnHttpError && !isSuccess(response.status, response.headers, response.body)) {
    // The provider's own explanation is IN the body, and under
    // `responseType: stream` that body is an unread PassThrough — so a
    // streamed call used to raise a status line and nothing else, in exactly
    // the case where the message matters most.
    const detail = await failureDetail(response.body, responseType);
    throw new InvokeError(
      ERR_HTTP_STATUS,
      `HTTP ${response.status} error from ${answeredUrl}${withheld ? ` (${withheld})` : ""}${detail ? `: ${detail}` : ""}`,
      {
        status: response.status,
        url: answeredUrl,
        ...(detail === undefined ? {} : { body: detail }),
      },
    );
  }

  // A streamed body is returned in `body`, the slot every other response type
  // fills, wrapped in a Stream so the value's constructor is the one CEL has
  // registered.
  if (responseType === "stream") return { ...response, body: new Stream(response.body as Readable) };
  return response;
}
