import { networkCauseCode, networkFailureReason, type NetworkFailureReason } from "@telorun/sdk";

export const ERR_HTTP_PROXY_FAILED = "ERR_HTTP_PROXY_FAILED";

/** A request stopped by the proxy it was to go through, as the dispatcher raises
 *  it. It carries facts only: never the proxy's credentials. */
export class ProxyFailure extends Error {
  private constructor(
    /** `host:port` of the proxy. */
    readonly proxy: string,
    readonly reason: "unreachable" | "tls" | "refused",
    /** The proxy's answer; null unless it refused. */
    readonly status: number | null,
    /** The portable network reason; null when the proxy answered. */
    readonly networkCause: NetworkFailureReason | null,
  ) {
    super(
      reason === "refused"
        ? `proxy ${proxy} refused the request (HTTP ${status})`
        : reason === "tls"
          ? `the TLS connection to proxy ${proxy} failed`
          : `proxy ${proxy} could not be reached (${networkCause})`,
    );
    this.name = "ProxyFailure";
  }

  static refused(proxy: string, status: number): ProxyFailure {
    return new ProxyFailure(proxy, "refused", status, null);
  }

  /** A connection to the proxy that failed before it answered. */
  static unreachable(proxy: string, err: unknown): ProxyFailure {
    const cause = networkFailureReason(networkCauseCode(err));
    return new ProxyFailure(proxy, cause === "tls" ? "tls" : "unreachable", null, cause);
  }

  /** The field of the client's `proxy` to change. */
  get setting(): string {
    if (this.status === 407) return "proxy.username";
    if (this.status === 403) return "proxy.noProxy";
    return this.reason === "tls" ? "proxy.tls" : "proxy.url";
  }
}

/** The proxy failure in an error's cause chain, which `fetch` wraps. */
export function proxyFailureOf(err: unknown): ProxyFailure | undefined {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    if (current instanceof ProxyFailure) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** A proxy that may answer differently next time: not reached, throttling or
 *  failing. Any other refusal stands until the configuration changes. */
export function proxyFailureIsRetryable(status: number | null): boolean {
  return status === null || status === 429 || status >= 500;
}
