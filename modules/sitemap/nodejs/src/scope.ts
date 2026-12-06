import type { UrlValue } from "@telorun/sdk";

const directoryOf = (path: string | undefined): string => {
  const p = path ?? "/";
  return p.slice(0, p.lastIndexOf("/") + 1) || "/";
};

/**
 * sitemaps.org "Sitemap file location": an entry is in scope when it has the
 * sitemap's scheme, host and port and its path lies under the directory of the
 * sitemap's own path.
 */
export function inScope(loc: UrlValue, location: UrlValue): boolean {
  return (
    loc.scheme === location.scheme &&
    loc.host === location.host &&
    loc.port === location.port &&
    (loc.path ?? "/").startsWith(directoryOf(location.path))
  );
}
