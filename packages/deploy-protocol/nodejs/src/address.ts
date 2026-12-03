/** An address that is no control plane's. The message says why, and quotes no credential. */
export class InvalidAddressError extends Error {
  readonly code = "address_invalid";
}

const LOOPBACK = /^(localhost|.+\.localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/;

/**
 * The one spelling of a control plane's address: `https`, or `http` on a loopback host; the host
 * lowercase, no default port, no credentials, query, fragment, dot segment or trailing slash.
 */
export function normalizeAddress(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new InvalidAddressError("the address is not a URL");
  }
  if (url.username !== "" || url.password !== "") throw new InvalidAddressError("the address carries credentials");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new InvalidAddressError("the address is not an https URL");
  if (url.protocol === "http:" && !LOOPBACK.test(url.hostname)) throw new InvalidAddressError("the address is http on a host that is not this machine; use https");
  if (url.search !== "" || url.hash !== "" || /[?#]/.test(text)) throw new InvalidAddressError("the address has a query or a fragment");
  if (url.hostname.endsWith(".")) throw new InvalidAddressError("the address's host ends in a dot");
  if (/%2f|%5c|\/\//i.test(url.pathname)) throw new InvalidAddressError("the address's path has an empty or encoded segment separator");
  return url.origin + url.pathname.replace(/\/$/, "");
}

/** Whether two addresses are one control plane's. Text that is no address equals nothing. */
export function sameAddress(left: string, right: string): boolean {
  try {
    return normalizeAddress(left) === normalizeAddress(right);
  } catch {
    return false;
  }
}

/** Where a control plane at `address` says what it is: the well-known segment before its path. */
export function discoveryUrl(address: string): string {
  const url = new URL(normalizeAddress(address));
  return `${url.origin}/.well-known/telo-deploy${url.pathname === "/" ? "" : url.pathname}`;
}

/** Whether `url` is of the address's origin, as a generation's `url` must be. */
export function sharesOrigin(address: string, url: string): boolean {
  try {
    return new URL(url).origin === new URL(normalizeAddress(address)).origin;
  } catch {
    return false;
  }
}
