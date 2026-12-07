import type { ProtectedResourceMetadata } from "@telorun/runner-protocol";

import { DPOP_ALGORITHM, withoutTrailingSlashes } from "./sign-in-config.js";

/**
 * A resource or issuer URL in the one form two spellings of it are compared in:
 * scheme and host lowercased, a default port dropped, no trailing slash. A value
 * that is not a URL is compared as written.
 */
export function normalizeResourceUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  const pathname = withoutTrailingSlashes(url.pathname);
  return `${url.protocol}//${url.host}${pathname}${url.search}`;
}

export function sameResource(a: string, b: string): boolean {
  return normalizeResourceUrl(a) === normalizeResourceUrl(b);
}

/**
 * Why a control plane's runner identity (RFC 9728) disagrees with its discovery, or `undefined` when
 * it agrees: its `resource` is the control plane's address, the `oauth` issuer its discovery names is
 * among its `authorization_servers`, and it accepts ES256 proofs. Checked before any token is asked for.
 */
export function controlPlaneIdentityProblem(
  address: string,
  identity: ProtectedResourceMetadata | undefined,
  issuer: string,
): string | undefined {
  if (identity === undefined || identity === null || typeof identity !== "object" || typeof identity.resource !== "string") {
    return `${address} advertises no identity for its runner protocol`;
  }
  if (!sameResource(identity.resource, address)) {
    return `${address} identifies its runner protocol as ${identity.resource}; a token is sent only to the address it was asked for`;
  }
  const servers = Array.isArray(identity.authorization_servers)
    ? identity.authorization_servers.filter((server): server is string => typeof server === "string")
    : [];
  if (!servers.some((server) => sameResource(server, issuer))) {
    return `${address} accepts sign-ins from ${servers.length > 0 ? servers.join(", ") : "no issuer"}, not ${issuer}, the issuer its own discovery names`;
  }
  const algorithms = Array.isArray(identity.dpop_signing_alg_values_supported) ? identity.dpop_signing_alg_values_supported : [];
  if (!algorithms.includes(DPOP_ALGORITHM)) {
    return `${address} accepts no DPoP key telo signs with (${DPOP_ALGORITHM})`;
  }
  return undefined;
}
