/**
 * A control plane's address, spelled the one way the deploy protocol spells it
 * (§2): `https://host[:port][/path]`, `http` only for the machine itself,
 * lowercase host, no default port, no credentials, query, fragment, dot or
 * empty segment and no trailing slash.
 */

/** Whether `hostname` (as `URL` reports it) names the machine itself. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "[::1]") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** The normalized address `text` names, or null when it names none. */
export function controlPlaneAddress(text: unknown): string | null {
  if (typeof text !== "string" || text.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (path.split("/").slice(1).some((segment) => segment === "" || segment === "." || segment === "..")) return null;
  return `${url.protocol}//${url.host}${path}`;
}

/** Where a document of the address is read: the well-known segment inserted
 *  before the address's path (RFC 8615, as RFC 9728 does it). */
export function wellKnownUrl(address: string, name: string): string {
  const url = new URL(address);
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.origin}/.well-known/${name}${path}`;
}
