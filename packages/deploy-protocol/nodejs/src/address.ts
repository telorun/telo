import { normalizeAddress } from "@telorun/service-address";

export { InvalidAddressError, normalizeAddress, sameAddress } from "@telorun/service-address";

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
