import {
  ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE,
  ERR_PLAYWRIGHT_CONTENT_TOO_LARGE,
  ERR_PLAYWRIGHT_HOST_OVERLOADED,
  ERR_PLAYWRIGHT_HOST_REFUSED,
  ERR_PLAYWRIGHT_HOST_UNREACHABLE,
  ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE,
  ERR_PLAYWRIGHT_OPERATION_FAILED,
  ERR_PLAYWRIGHT_ORIGIN_REFUSED,
  ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
  ERR_PLAYWRIGHT_RUN_CODE_DISABLED,
  ERR_PLAYWRIGHT_SESSION_CONFLICT,
  ERR_PLAYWRIGHT_SESSION_DIVERGED,
  ERR_PLAYWRIGHT_SESSION_LIMIT,
  ERR_PLAYWRIGHT_SESSION_LOST,
  ERR_PLAYWRIGHT_SESSION_MISDIRECTED,
  ERR_PLAYWRIGHT_SESSION_NOT_FOUND,
  ERR_PLAYWRIGHT_SESSION_OVERLOADED,
  ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE,
  hostRefused,
  hostUnreachable,
  outcomeUnknown,
} from "@telorun/playwright";
import { ERR_INPUT_INVALID, ERR_NETWORK_TIMEOUT, ERR_NETWORK_UNREACHABLE, InvokeError, type NetworkErrorData, type NetworkFailureReason } from "@telorun/sdk";

// Every failure is worded from the facts of the client's own error, which is therefore not
// carried as its cause.

/** The codes a server of the wire answers. */
const WIRE_CODES: ReadonlySet<string> = new Set([
  ERR_INPUT_INVALID,
  ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE,
  ERR_PLAYWRIGHT_CONTENT_TOO_LARGE,
  ERR_PLAYWRIGHT_HOST_OVERLOADED,
  ERR_PLAYWRIGHT_HOST_REFUSED,
  ERR_PLAYWRIGHT_HOST_UNREACHABLE,
  ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE,
  ERR_PLAYWRIGHT_OPERATION_FAILED,
  ERR_PLAYWRIGHT_ORIGIN_REFUSED,
  ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
  ERR_PLAYWRIGHT_RUN_CODE_DISABLED,
  ERR_PLAYWRIGHT_SESSION_CONFLICT,
  ERR_PLAYWRIGHT_SESSION_DIVERGED,
  ERR_PLAYWRIGHT_SESSION_LIMIT,
  ERR_PLAYWRIGHT_SESSION_LOST,
  ERR_PLAYWRIGHT_SESSION_MISDIRECTED,
  ERR_PLAYWRIGHT_SESSION_NOT_FOUND,
  ERR_PLAYWRIGHT_SESSION_OVERLOADED,
  ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE,
]);

/** Why a connection was never made, so that nothing of the request left. */
const NEVER_CONNECTED: ReadonlySet<NetworkFailureReason> = new Set([
  "name-resolution",
  "connection-refused",
  "host-unreachable",
  "connect-timeout",
  "tls",
]);

/** The failure a request that got no response ended with; undefined for one that is not
 *  the network's, such as a credential's. */
export function transportFailure(session: string, { code, data }: { code: string; data?: unknown }): InvokeError | undefined {
  switch (code) {
    case ERR_NETWORK_UNREACHABLE: {
      const { reason, cause, host, port, detail } = data as NetworkErrorData;
      const why = `${reason} (${cause}) at ${port === undefined ? host : `${host}:${port}`}`;
      // A connection in use that loses its peer reports the codes of one that never found it.
      const wasConnected = reason !== "tls" && /^(read|write) /.test(detail ?? "");
      return NEVER_CONNECTED.has(reason) && !wasConnected
        ? hostUnreachable(session, why)
        : outcomeUnknown(session, `the connection failed: ${why}`);
    }
    case ERR_NETWORK_TIMEOUT:
      return outcomeUnknown(session, "the browser host did not answer within `timeout`");
    case "ERR_HTTP_PROXY_FAILED": {
      const { proxy, status } = data as { proxy: string; status: number | null };
      return status !== null && status < 500
        ? hostRefused(session, status)
        : hostUnreachable(session, `the proxy ${proxy} did not connect to it`);
    }
    case "ERR_HTTP_URL_INVALID":
      return hostUnreachable(session, "the client's `baseUrl` is missing, or no address");
    default:
      return undefined;
  }
}

/** The failure a response is; undefined for an answer. */
export function responseFailure(
  session: string,
  { status, headers, body }: { status: number; headers: Record<string, string>; body: unknown },
): InvokeError | undefined {
  if (status >= 200 && status < 300) return undefined;
  if (mediaTypeOf(headers) === "application/problem+json") {
    const problem = jsonOf(body);
    if (problem && WIRE_CODES.has(problem.code as string)) {
      return new InvokeError(problem.code as string, String(problem.title ?? `The browser host answered ${problem.code}.`), problem.data);
    }
  }
  return status >= 300 && status < 500
    ? hostRefused(session, status)
    : outcomeUnknown(session, `the server answered HTTP ${status}, which is no browser host's`);
}

export function mediaTypeOf(headers: Record<string, string>): string {
  return (headers["content-type"] ?? "").split(";", 1)[0]!.trim().toLowerCase();
}

/** The JSON object some response bytes hold; undefined when they hold none. */
export function jsonOf(body: unknown): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body as Uint8Array));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
