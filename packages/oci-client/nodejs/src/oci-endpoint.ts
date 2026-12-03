/** Where one registry's `/v2` API is asked: the registry itself, or a mirror of it. */
export interface OciEndpoint {
  /** `<scheme>://<host>[:<port>]`, with no path. */
  origin: string;
  /** Path a repository's name is placed under at this endpoint. */
  prefix?: string;
  /** The registry the endpoint answers for, sent as `ns` on every request. */
  namespace?: string;
}

/** The registry itself, over HTTPS. */
export function directEndpoint(registry: string): OciEndpoint {
  return { origin: `https://${registry}` };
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
