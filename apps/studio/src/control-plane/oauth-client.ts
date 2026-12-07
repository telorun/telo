import { signDpopProof, type DpopKey } from "../run/dpop-proof";
import { controlPlaneAddress, wellKnownUrl } from "./address";

/**
 * Studio as a public OAuth 2.1 client (`studio`) of a control plane that is
 * its own authorization server (deploy protocol §3.4): RFC 8414 metadata, and
 * token and revocation requests, each token request carrying a DPoP proof and
 * tried once more with the server's nonce when it asks for one.
 */

export const CLIENT_ID = "studio";

export interface AuthorizationServer {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string;
}

/** A refusal of the token or revocation endpoint (RFC 6749 §5.2). */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    description: string,
  ) {
    super(description);
    this.name = "OAuthError";
  }
}

export interface TokenAnswer {
  accessToken: string;
  /** Seconds. */
  expiresIn: number;
  refreshToken?: string;
}

/** Signs proofs for the token endpoint, keeping the nonce it hands out. */
export interface TokenProofs {
  key(): Promise<DpopKey>;
  nonce: { value?: string };
}

export async function readAuthorizationServer(issuer: string, fetchImpl: typeof fetch): Promise<AuthorizationServer> {
  const response = await fetchImpl(wellKnownUrl(issuer, "oauth-authorization-server"), {
    headers: { accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error(`${issuer} answered HTTP ${response.status} for its sign-in metadata.`);
  const body = (await response.json()) as Record<string, unknown>;
  if (controlPlaneAddress(body.issuer) !== issuer) {
    throw new Error(`${issuer} published sign-in metadata for another issuer (${String(body.issuer)}).`);
  }
  const methods = body.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) {
    throw new Error(`${issuer} does not take PKCE with S256.`);
  }
  const origin = new URL(issuer).origin;
  const endpoint = (name: string): string => {
    const value = body[name];
    if (typeof value !== "string" || !sameOrigin(value, origin)) {
      throw new Error(`${issuer}'s sign-in metadata names no ${name} of its own.`);
    }
    return value;
  };
  return {
    issuer,
    authorizationEndpoint: endpoint("authorization_endpoint"),
    tokenEndpoint: endpoint("token_endpoint"),
    revocationEndpoint: endpoint("revocation_endpoint"),
  };
}

/** One token request: a proof per attempt, a second attempt only for a nonce
 *  the server handed out that the first proof did not carry. */
export async function tokenRequest(
  server: AuthorizationServer,
  form: Record<string, string>,
  proofs: TokenProofs,
  fetchImpl: typeof fetch,
  now: () => number = Date.now,
): Promise<TokenAnswer> {
  const key = await proofs.key();
  for (let attempt = 0; attempt < 2; attempt++) {
    const signedNonce = proofs.nonce.value;
    const proof = await signDpopProof(
      key,
      { method: "POST", url: server.tokenEndpoint, ...(signedNonce !== undefined ? { nonce: signedNonce } : {}) },
      now(),
    );
    const response = await fetchImpl(server.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", dpop: proof },
      body: new URLSearchParams({ ...form, client_id: CLIENT_ID }).toString(),
      redirect: "error",
    });
    const handedOut = response.headers.get("dpop-nonce") ?? undefined;
    if (handedOut !== undefined) proofs.nonce.value = handedOut;
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      // the status says it
    }
    if (response.ok) return tokenAnswer(server.issuer, body);
    const error = typeof body.error === "string" ? body.error : `http_${response.status}`;
    if (error === "use_dpop_nonce" && attempt === 0 && handedOut !== undefined && handedOut !== signedNonce) continue;
    const description = typeof body.error_description === "string" ? body.error_description : `HTTP ${response.status}`;
    throw new OAuthError(error, description);
  }
  throw new OAuthError("use_dpop_nonce", `${server.issuer} refused the nonce it handed out.`);
}

function tokenAnswer(issuer: string, body: Record<string, unknown>): TokenAnswer {
  const { access_token: accessToken, expires_in: expiresIn, token_type: type, refresh_token: refreshToken } = body;
  if (typeof accessToken !== "string" || accessToken === "" || typeof expiresIn !== "number" || !(expiresIn > 0)) {
    throw new Error(`${issuer} answered a token Studio cannot use.`);
  }
  if (typeof type !== "string" || type.toLowerCase() !== "dpop") {
    throw new Error(`${issuer} answered a token not bound to Studio's key (${String(type)}).`);
  }
  return { accessToken, expiresIn, ...(typeof refreshToken === "string" ? { refreshToken } : {}) };
}

/** RFC 7009: ends the sign-in the refresh token names. */
export async function revokeToken(server: AuthorizationServer, token: string, fetchImpl: typeof fetch): Promise<void> {
  const response = await fetchImpl(server.revocationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, client_id: CLIENT_ID }).toString(),
    redirect: "error",
  });
  if (!response.ok) {
    let description = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as Record<string, unknown>;
      if (typeof body.error_description === "string") description = body.error_description;
    } catch {
      // the status says it
    }
    throw new Error(`${server.issuer} did not end the sign-in: ${description}`);
  }
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}
