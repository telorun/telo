import { isCancellationError } from "./cancellation.js";
import { celDurationFromNanos } from "./cel-value-identity.js";
import { InvokeError } from "./invoke-error.js";

/** Raised when a request never reached the peer — DNS, connect, reset, or TLS
 *  trust. Distinct from a non-OK HTTP response, which is a reply the caller
 *  interprets itself. */
export const ERR_NETWORK_UNREACHABLE = "ERR_NETWORK_UNREACHABLE";

/** Raised when a connection failed once the request may have been sent, or in a way
 *  that does not prove it was not. The outcome on the peer is unknown. Only
 *  {@link networkFailure} raises it. */
export const ERR_NETWORK_CONNECTION_LOST = "ERR_NETWORK_CONNECTION_LOST";

/** Raised when a request's own timeout elapsed — connecting, waiting or reading the
 *  body. The outcome on the peer is unknown: it may have acted on the request. */
export const ERR_NETWORK_TIMEOUT = "ERR_NETWORK_TIMEOUT";

/** Why a connection failed, in terms no platform spells differently. */
export type NetworkFailureReason =
  | "name-resolution"
  | "connection-refused"
  | "connection-reset"
  | "host-unreachable"
  | "connect-timeout"
  | "tls"
  | "other";

/** The portable reason for a platform failure code (`ENOTFOUND`, `CERT_HAS_EXPIRED`, …).
 *  The one mapping: every producer of {@link NetworkErrorData} fills `reason` through it. */
export function networkFailureReason(code: string | undefined): NetworkFailureReason {
  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "name-resolution";
    case "ECONNREFUSED":
      return "connection-refused";
    case "ECONNRESET":
    case "EPIPE":
    case "UND_ERR_SOCKET":
      return "connection-reset";
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return "host-unreachable";
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return "connect-timeout";
    case "CERT_HAS_EXPIRED":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "UNABLE_TO_GET_ISSUER_CERT":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "CERT_UNTRUSTED":
    case "CERT_NOT_YET_VALID":
    case "HOSTNAME_MISMATCH":
    case "EPROTO":
      return "tls";
    default:
      return code?.startsWith("ERR_TLS_") || code?.startsWith("ERR_SSL_") ? "tls" : "other";
  }
}

/** The facts a transport failure carries. Deliberately structured rather than
 *  pre-rendered: a controller reports *what happened*, and whoever displays the
 *  error turns it into a sentence. Prose baked into a controller would have to
 *  be re-typed identically by every language SDK (TS, Rust, Go, …) and would
 *  drift; `cause: "ENOTFOUND"` is the same symbol in every language.
 *
 *  `message` on the thrown error is a reasonable default for today's renderers;
 *  a kernel-side renderer can format from these fields instead. */
export interface NetworkErrorData {
  /** What was being attempted, e.g. `"Embedding model request"`. */
  operation: string;
  url: string;
  host: string;
  port?: number;
  /** The portable reason; `cause` is the platform code behind it. */
  reason: NetworkFailureReason;
  /** The OS/undici code — `ENOTFOUND`, `ECONNREFUSED`, `CERT_HAS_EXPIRED`, … */
  cause: string;
  /** The underlying error's own message, kept verbatim. Carries detail no code
   *  mapping has (`SSL alert number 80`, a resolver's remarks), so wrapping is
   *  never a downgrade on an unmapped code. */
  detail?: string;
  /** `metadata.name` of the resource whose configuration produced `url`, so the
   *  error names the actual instance rather than its kind. */
  resource?: string;
  /** The setting to change — a manifest field (`baseUrl`) or a CLI/env name
   *  (`--registry`). Structured rather than a pre-written sentence: this is the
   *  one genuinely actionable part, and prose here would be the thing every
   *  other language SDK has to retype and keep in sync. */
  setting?: string;
}

/** Human explanation per transport failure code. Interpolates only the facts
 *  already in `NetworkErrorData`, so a renderer in another language can produce
 *  the same sentence from the same fields. */
function explain(code: string, host: string, port?: number): string {
  const target = port ? `${host}:${port}` : host;
  switch (code) {
    case "ENOTFOUND":
      return `DNS lookup failed for host '${host}' — the name does not resolve`;
    case "EAI_AGAIN":
      return `DNS is temporarily unavailable resolving '${host}' — a transient resolver failure`;
    case "ECONNREFUSED":
      return `nothing is listening on ${target}`;
    case "ECONNRESET":
      return `the connection to ${target} was reset by the peer`;
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return `no network route to ${host}`;
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return `the connection to ${target} timed out`;
    case "CERT_HAS_EXPIRED":
      return `the TLS certificate presented by ${host} has expired`;
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
      return `the TLS certificate presented by ${host} is self-signed and not trusted`;
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return `the TLS certificate chain presented by ${host} could not be verified`;
    case "EPROTO":
      return `the TLS handshake with ${host} failed`;
    default:
      return `the request to ${target} failed at the transport layer`;
  }
}

/** The deepest `message` in the cause chain — the one carrying detail a code
 *  mapping cannot have. Skips undici's own `"fetch failed"`, which is the
 *  placeholder this whole module exists to replace. */
function causeDetail(err: unknown): string | undefined {
  let current: unknown = err;
  let detail: string | undefined;
  for (let depth = 0; current && depth < 5; depth++) {
    const message = (current as { message?: unknown }).message;
    if (typeof message === "string" && message && message !== "fetch failed") detail = message;
    current = (current as { cause?: unknown }).cause;
  }
  return detail;
}

/**
 * Walk the cause chain for the first `code` — undici wraps the real error one or
 * more levels down, which is exactly the detail lost when only `message` is
 * reported.
 *
 * Exported because classifying a network failure by substring-matching the
 * message does not work: `fetch` rejects with the literal text `"fetch failed"`
 * for DNS, refusal, and TLS alike, so a `message.includes("enotfound")` test
 * silently never matches and every failure collapses into whichever branch is
 * last. Callers with their own error contract should classify on this code
 * rather than on prose.
 */
export function networkCauseCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The {@link InvokeError} a transport failure is raised as: `ERR_NETWORK_UNREACHABLE`
 * carrying {@link NetworkErrorData}. Exported for a controller that sends its own
 * request and must report a failure exactly as {@link fetchOrThrow} does.
 */
export function networkUnreachable(
  err: unknown,
  url: string,
  context: { operation: string; resource?: string; setting?: string },
): InvokeError {
  return transportError(ERR_NETWORK_UNREACHABLE, err, url, context);
}

/** Codes that name the moment on their own: the name, or connecting. Bun's `fetch`
 *  reports a refused connection with no `syscall`, and raises the code for no other. */
const CONNECTING_CODES: ReadonlySet<string> = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

/** The client's own refusals of a server's certificate, made before it sends
 *  anything. A server's refusal of the client's is an alert, and has other codes. */
const CERTIFICATE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "CERT_CHAIN_TOO_LONG",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REJECTED",
  "CERT_REVOKED",
  "CERT_SIGNATURE_FAILURE",
  "CERT_UNTRUSTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "HOSTNAME_MISMATCH",
  "INVALID_CA",
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/**
 * Whether a failure proves that nothing was sent: it arose while resolving the
 * name, while connecting, or from the client's own check of the certificate.
 * Judged by what was happening, since one code names several moments (a reset
 * while connecting and one while reading), and false for a failure that cannot
 * be placed.
 */
function failedBeforeSending(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const { code, syscall, errors, cause } = current as { code?: unknown; syscall?: unknown; errors?: unknown; cause?: unknown };
    if (typeof code === "string") {
      if (typeof syscall === "string") return syscall === "connect" || syscall.startsWith("getaddrinfo");
      // Every address of a name was tried, and each has its own failure.
      if (Array.isArray(errors) && errors.length > 0) return errors.every(failedBeforeSending);
      return CONNECTING_CODES.has(code) || CERTIFICATE_REFUSAL_CODES.has(code);
    }
    current = cause;
  }
  return false;
}

/**
 * The {@link InvokeError} a connection failure is raised as where the caller
 * tells a request that was never sent from one that may have been:
 * `ERR_NETWORK_UNREACHABLE` when the failure proves that nothing was sent, else
 * `ERR_NETWORK_CONNECTION_LOST`, both carrying {@link NetworkErrorData}.
 *
 * @param context.mayHaveBeenSent An earlier part of the same call — a redirect
 *   hop, an attempt — may already have reached a peer, so no failure of a later
 *   part proves that the call did nothing.
 */
export function networkFailure(
  err: unknown,
  url: string,
  context: { operation: string; resource?: string; setting?: string; mayHaveBeenSent?: boolean },
): InvokeError {
  const unsent = !context.mayHaveBeenSent && failedBeforeSending(err);
  return transportError(unsent ? ERR_NETWORK_UNREACHABLE : ERR_NETWORK_CONNECTION_LOST, err, url, context);
}

function transportError(
  raised: typeof ERR_NETWORK_UNREACHABLE | typeof ERR_NETWORK_CONNECTION_LOST,
  err: unknown,
  url: string,
  context: { operation: string; resource?: string; setting?: string },
): InvokeError {
  const code = networkCauseCode(err) ?? "UNKNOWN";
  let host = url;
  let port: number | undefined;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    if (parsed.port) port = Number(parsed.port);
  } catch {
    // Non-absolute URL — fall back to the raw string as the host label.
  }

  const detail = causeDetail(err);
  const data: NetworkErrorData = {
    operation: context.operation,
    url,
    host,
    reason: networkFailureReason(code === "UNKNOWN" ? undefined : code),
    cause: code,
  };
  if (port !== undefined) data.port = port;
  if (detail) data.detail = detail;
  if (context.resource) data.resource = context.resource;
  if (context.setting) data.setting = context.setting;

  // `detail` is appended only when the code has no mapping of its own —
  // otherwise the explanation already says it better. Without this, wrapping
  // an unmapped code would *lose* information relative to the raw error.
  const explained = explain(code, host, port);
  const isMapped = !explained.startsWith("the request to");
  const because = isMapped || !detail ? explained : `${explained} (${detail})`;

  const fix = context.setting
    ? ` Check \`${context.setting}\`${context.resource ? ` on resource '${context.resource}'` : ""}.`
    : "";

  const lost = raised === ERR_NETWORK_CONNECTION_LOST;
  const message =
    `${context.operation} failed: ${lost ? "no complete answer from" : "cannot reach"} ${url} — ${code}: ${because}.` +
    `${lost ? " Whether a peer acted on the request is unknown." : ""}${fix}`;

  // The wrapped error stays reachable as `cause`: the code mapping is a
  // convenience, never a reason to destroy what was actually thrown.
  return new InvokeError(raised, message, data, { cause: err });
}

/**
 * The {@link InvokeError} a request's own timeout is raised as: `ERR_NETWORK_TIMEOUT`
 * carrying `url`, `host`, `port` when written and `timeout` when `timeoutMs` — the
 * duration the caller armed — is known.
 */
export function networkTimeout(
  url: string,
  context: { operation: string; timeoutMs?: number },
  cause: unknown,
): InvokeError {
  let host = url;
  let port: number | undefined;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    if (parsed.port) port = Number(parsed.port);
  } catch {
    // Non-absolute URL — fall back to the raw string as the host label.
  }
  const data: Record<string, unknown> = { url, host };
  if (port !== undefined) data.port = port;
  if (context.timeoutMs !== undefined) {
    const timeout = celDurationFromNanos(BigInt(context.timeoutMs) * 1_000_000n);
    if (timeout instanceof Error) throw timeout;
    data.timeout = timeout;
  }
  const after = context.timeoutMs === undefined ? "" : ` after ${context.timeoutMs} ms`;
  return new InvokeError(
    ERR_NETWORK_TIMEOUT,
    `${context.operation} timed out${after} requesting ${url}; whether the peer acted on it is unknown.`,
    data,
    { cause },
  );
}

/**
 * `fetch` that turns a transport-level failure into an {@link InvokeError}
 * carrying {@link NetworkErrorData}, instead of undici's opaque
 * `TypeError: fetch failed` whose real cause sits unread on `error.cause`.
 *
 * Only *transport* failures are wrapped. A non-OK response is returned
 * untouched, because a status code is a reply the caller interprets (and often
 * renders from the provider's own error body) — so this drops into an existing
 * call site without changing status handling. Cancellation is re-thrown as-is:
 * an aborted request is the caller's intent, not a network fault.
 *
 * @param context.operation What is being attempted, for the message.
 * @param context.timeoutMs The duration armed on `init.signal`, when it is a timeout,
 *   reported as `timeout` of `ERR_NETWORK_TIMEOUT`, which a signal's `TimeoutError` raises.
 * @param context.resource `metadata.name` of the resource whose configuration
 *   produced the URL, so the error names the instance, not just its kind.
 * @param context.setting The manifest field or CLI/env name to change. Passed
 *   as a bare identifier, never a sentence — the wording is composed here, in
 *   one place, so another language's SDK supplies the same two facts rather
 *   than retyping the same English.
 */
export async function fetchOrThrow(
  input: string | URL,
  init: RequestInit | undefined,
  context: { operation: string; resource?: string; setting?: string; timeoutMs?: number },
): Promise<Response> {
  const url = typeof input === "string" ? input : input.toString();
  try {
    return await fetch(input, init);
  } catch (err) {
    if (isCancellationError(err)) throw err;
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof DOMException && err.name === "TimeoutError") throw networkTimeout(url, context, err);

    throw networkUnreachable(err, url, context);
  }
}
