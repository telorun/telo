/**
 * Whether a control plane's sign-in may be sent to the runner protocol Studio
 * reached through it.
 *
 * The runner protocol advertises the sign-in it accepts as RFC 9728 metadata
 * on its capabilities. Studio never takes the advertised `resource` as the
 * audience to ask a token for: it checks that it IS the control plane's
 * address Studio dialled. A host advertising another one's address would
 * otherwise collect a token that works there.
 */
import { isLoopbackHost } from "../control-plane/address";

/** `identity` on `/v1/capabilities`: RFC 9728 protected-resource metadata. */
export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  dpop_bound_access_tokens_required?: boolean;
  dpop_signing_alg_values_supported?: string[];
}

export type IdentityEligibility =
  | { use: true; resource: string }
  /** `reason` says why the sign-in is not sent, so no session can be had. */
  | { use: false; reason: string };

export interface IdentityEligibilityInput {
  /** The address Studio dialled (`RunnerConnection.audience`), as dialled. */
  audience: string;
  /** The advertised `identity`, as read off the wire. */
  identity: unknown;
  /** The sign-in's issuer. */
  issuer: string;
}

export function runnerIdentityEligibility(input: IdentityEligibilityInput): IdentityEligibility {
  const refused = (why: string): IdentityEligibility => ({ use: false, reason: `${why} No session can be had there.` });
  const { audience } = input;
  if (input.identity === undefined || input.identity === null) {
    return refused(`${audience} does not say which sign-in its sessions accept, so Studio sends it none.`);
  }
  const metadata = protectedResourceMetadata(input.identity);
  if (!metadata) return refused(`${audience} advertises a sign-in Studio cannot read.`);
  if (canonicalAudience(audience) === null) {
    return refused(`${audience} is not a canonical https address, so it cannot be a sign-in audience.`);
  }
  if (metadata.resource !== audience) {
    return refused(
      `The address its sessions advertise (${metadata.resource}) does not match the address Studio connects to (${audience}), so no sign-in token is sent to it.`,
    );
  }
  if (!metadata.authorization_servers.includes(input.issuer)) {
    return refused(`${audience} does not accept its own sign-in (${input.issuer}) for sessions.`);
  }
  const algs = metadata.dpop_signing_alg_values_supported;
  if (algs !== undefined && !algs.includes("ES256")) {
    return refused(`${audience} does not accept the proof-of-possession algorithm Studio signs with (ES256).`);
  }
  return { use: true, resource: metadata.resource };
}

/** The canonical form of an audience — an https origin plus path, or http for
 *  the machine itself, no trailing slash — when `text` is exactly that form;
 *  null otherwise. */
export function canonicalAudience(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) return null;
  const canonical = url.origin + (url.pathname === "/" ? "" : url.pathname);
  return canonical === text && !text.endsWith("/") ? canonical : null;
}

function protectedResourceMetadata(value: unknown): ProtectedResourceMetadata | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.resource !== "string") return null;
  if (!Array.isArray(v.authorization_servers) || !v.authorization_servers.every((s) => typeof s === "string")) {
    return null;
  }
  const algs = v.dpop_signing_alg_values_supported;
  if (algs !== undefined && (!Array.isArray(algs) || !algs.every((a) => typeof a === "string"))) return null;
  return {
    resource: v.resource,
    authorization_servers: v.authorization_servers as string[],
    ...(algs !== undefined ? { dpop_signing_alg_values_supported: algs as string[] } : {}),
  };
}
