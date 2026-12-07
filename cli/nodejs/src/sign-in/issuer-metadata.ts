import { failureCause } from "./request-failure.js";
import { sameResource } from "./runner-identity.js";

/** The endpoints a sign-in uses, from the issuer's RFC 8414 metadata; the last two are optional members there. */
export interface IssuerEndpoints {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  deviceAuthorizationEndpoint?: string;
  revocationEndpoint?: string;
}

const OPTIONAL_MEMBERS = { deviceAuthorizationEndpoint: "device_authorization_endpoint", revocationEndpoint: "revocation_endpoint" } as const;

/** An optional endpoint a flow needs; throws an `Error` naming the member the issuer's metadata lacks. */
export function endpointOf(endpoints: IssuerEndpoints, member: keyof typeof OPTIONAL_MEMBERS): string {
  const value = endpoints[member];
  if (value === undefined) throw new Error(`${endpoints.issuer}'s metadata has no ${OPTIONAL_MEMBERS[member]}`);
  return value;
}

/** RFC 8414 §3: the metadata URL, the well-known segment inserted before an issuer's path. */
export function issuerMetadataUrl(issuer: string): string {
  const url = new URL(issuer);
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}/.well-known/oauth-authorization-server${pathname}`;
}

/** Reads the issuer's metadata; throws an `Error` naming the issuer and what is wrong. */
export async function readIssuerEndpoints(
  issuer: string,
  options: { fetch: typeof fetch; signal: AbortSignal; timeoutMs: number },
): Promise<IssuerEndpoints> {
  const url = issuerMetadataUrl(issuer);
  let document: Record<string, unknown>;
  try {
    const response = await options.fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]),
    });
    if (!response.ok) throw new Error(`${url} answered ${response.status} ${response.statusText}`.trimEnd());
    document = (await response.json()) as Record<string, unknown>;
  } catch (error) {
    options.signal.throwIfAborted();
    throw new Error(`could not read ${issuer}'s metadata: ${failureCause(error)}`);
  }
  if (typeof document.issuer !== "string" || !sameResource(document.issuer, issuer)) {
    throw new Error(`${url} names the issuer ${String(document.issuer)}, not ${issuer}`);
  }
  const optional = (name: string): string | undefined => {
    const value = document[name];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !URL.canParse(value)) throw new Error(`${issuer}'s metadata has a ${name} that is no URL`);
    return value;
  };
  const endpoint = (name: string): string => {
    const value = optional(name);
    if (value === undefined) throw new Error(`${issuer}'s metadata has no ${name}`);
    return value;
  };
  const device = optional("device_authorization_endpoint");
  const revocation = optional("revocation_endpoint");
  return {
    issuer,
    authorizationEndpoint: endpoint("authorization_endpoint"),
    tokenEndpoint: endpoint("token_endpoint"),
    ...(device === undefined ? {} : { deviceAuthorizationEndpoint: device }),
    ...(revocation === undefined ? {} : { revocationEndpoint: revocation }),
  };
}
