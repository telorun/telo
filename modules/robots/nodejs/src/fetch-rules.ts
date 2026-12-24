import type { HttpClient, SendOptions } from "@telorun/http-client";
import {
  ERR_NETWORK_TIMEOUT,
  ERR_NETWORK_UNREACHABLE,
  InvokeError,
  readUrlText,
  resolveUrl,
  writeUrlText,
  type InvokeContext,
  type UrlValue,
} from "@telorun/sdk";
import { parseRobotsStream } from "./parse-controller.js";
import type { Availability, Rules } from "./rules.js";

export const ERR_ROBOTS_URL_INVALID = "ERR_ROBOTS_URL_INVALID";

/** RFC 9309 §2.3.1.2: a crawler follows at least five consecutive redirects. */
const MAX_REDIRECTS = 5;

/** Failures RFC 9309 §2.3.1.3–4 read as "the file could not be reached". */
const UNREACHABLE_CODES = [
  ERR_NETWORK_UNREACHABLE,
  "ERR_NETWORK_CONNECTION_LOST",
  ERR_NETWORK_TIMEOUT,
  "ERR_HTTP_PROXY_FAILED",
  "ERR_HTTP_REDIRECT_INVALID",
];

export interface RobotsFetch {
  /** Any http or https URL on the site; its origin names the robots.txt. */
  url: UrlValue | string;
  /** Sent as the request's `User-Agent`. */
  userAgent: string;
}

export type RobotsFetchOptions = Pick<SendOptions, "credential" | "timeout" | "retry" | "retryAfter">;

const noRules = (availability: Availability): Rules => ({
  availability,
  groups: [],
  sitemaps: [],
  ignored: [],
  truncated: false,
});

function robotsUrl(url: UrlValue | string): string {
  const value = typeof url === "string" ? readUrlText(url) : { value: url };
  const target = "value" in value ? resolveUrl(value.value, "/robots.txt") : undefined;
  if (target === undefined) {
    throw new InvokeError(ERR_ROBOTS_URL_INVALID, "The URL has no robots.txt address.");
  }
  return writeUrlText(target);
}

/**
 * Fetches the robots.txt of the site `url` belongs to through `client` and reads
 * it as RFC 9309 §2.3.1 says: a 2xx is parsed; a 4xx, or more than five
 * redirects, is `unavailable`; any other status and a network, timeout, proxy or
 * redirect failure (after any retries) is `unreachable`; anything else is thrown.
 */
export async function fetchRules(
  client: HttpClient,
  { url, userAgent }: RobotsFetch,
  options: RobotsFetchOptions = {},
  invokeCtx?: InvokeContext,
): Promise<Rules> {
  const target = robotsUrl(url);
  let response;
  try {
    response = await client.send(
      { url: target, method: "GET", headers: { "user-agent": userAgent }, responseType: "stream" },
      {
        ...options,
        maxRedirects: MAX_REDIRECTS,
        throwOnHttpError: false,
        success: ({ status }) => status >= 200 && status < 300,
      },
      invokeCtx,
    );
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ERR_HTTP_TOO_MANY_REDIRECTS") return noRules("unavailable");
    if (typeof code === "string" && UNREACHABLE_CODES.includes(code)) return noRules("unreachable");
    throw err;
  }
  const body = response.body as AsyncIterable<unknown>;
  if (response.status >= 200 && response.status < 300) return parseRobotsStream(body);
  // Nothing reads a refused body, so ending its stream ends the request.
  await body[Symbol.asyncIterator]().return?.();
  return noRules(response.status >= 400 && response.status < 500 ? "unavailable" : "unreachable");
}
