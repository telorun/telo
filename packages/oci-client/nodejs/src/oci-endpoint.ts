import { isIP } from "node:net";

/** Where one registry's `/v2` API is asked: the registry itself, or a mirror of it. */
export interface OciEndpoint {
  /** `<scheme>://<host>[:<port>]`, with no path. */
  origin: string;
  /** Path a repository's name is placed under at this endpoint. */
  prefix?: string;
  /** The registry the endpoint answers for, sent as `ns` on every request. */
  namespace?: string;
}

/** The registry itself: over plain HTTP when it names this machine (`localhost`, a name
 *  under `.localhost`, `127.0.0.0/8`, `[::1]`), over HTTPS otherwise. */
export function directEndpoint(registry: string): OciEndpoint {
  return { origin: `${isLoopbackHost(registry) ? "http" : "https"}://${registry}` };
}

/** Whether `host` (with an optional port) names this machine. */
export function isLoopbackHost(host: string): boolean {
  const bracketed = host.match(/^\[([^\]]*)\]/)?.[1];
  const name = bracketed ?? (host.lastIndexOf(":") < 0 ? host : host.slice(0, host.lastIndexOf(":")));
  const bare = name.endsWith(".") ? name.slice(0, -1) : name;
  const lower = bare.toLowerCase();
  if (lower === "localhost" || (lower.endsWith(".localhost") && lower.length > ".localhost".length)) return true;
  const family = isIP(bare);
  return family === 4 ? bare.startsWith("127.") : family === 6 && new URL(`http://[${bare}]`).hostname === "[::1]";
}

/** Whether a redirect from a request to `registry` through `endpoint` may lead to `next`
 *  (absolute): to HTTPS, or to plain HTTP on a loopback host or from a mirror named over
 *  plain HTTP. */
export function endpointPermitsRedirect(endpoint: OciEndpoint, registry: string, next: string): boolean {
  let url: URL;
  try {
    url = new URL(next);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  const direct = directEndpoint(registry);
  const mirrorOverHttp =
    (endpoint.origin !== direct.origin || endpoint.prefix !== undefined || endpoint.namespace !== undefined) &&
    endpoint.origin.startsWith("http://");
  return mirrorOverHttp || isLoopbackHost(url.host);
}

/** The `<host>[:<port>]` credentials for this endpoint are looked up under. */
export function endpointAuthority(endpoint: OciEndpoint): string {
  return endpoint.origin.slice(endpoint.origin.indexOf("://") + 3);
}

/** The repository's name as this endpoint knows it. */
export function endpointRepository(endpoint: OciEndpoint, repository: string): string {
  return endpoint.prefix ? `${endpoint.prefix}/${repository}` : repository;
}

/** `<origin>/v2/<repository>/<path>`, `path` optionally carrying a query. */
export function endpointUrl(endpoint: OciEndpoint, repository: string, path: string): string {
  return withNamespace(endpoint, `${endpoint.origin}/v2/${endpointRepository(endpoint, repository)}/${path}`);
}

/** The next page a `Link` header names, asked of this endpoint whatever host the link
 *  spells, so an authorization never leaves the host it was obtained for; at a mirror,
 *  with its namespace. */
export function endpointNextPage(endpoint: OciEndpoint, linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const target = part.match(/<([^>]+)>\s*;[^,]*rel="?next"?/i)?.[1];
    if (target === undefined) continue;
    const next = new URL(target, endpoint.origin);
    if (endpoint.namespace !== undefined) next.searchParams.delete("ns");
    return withNamespace(endpoint, `${endpoint.origin}${next.pathname}${next.search}`);
  }
  return null;
}

function withNamespace(endpoint: OciEndpoint, url: string): string {
  if (endpoint.namespace === undefined) return url;
  return `${url}${url.includes("?") ? "&" : "?"}ns=${encodeURIComponent(endpoint.namespace)}`;
}
