import { signDpopProof, type DpopKey } from "./dpop-proof";
import type { RunnerCredentials } from "./runner-credentials";
import type { RunnerAccessToken } from "./runner-token";

/** A token this close to expiry is renewed before it is sent. */
export const RUNNER_TOKEN_RENEWAL_MS = 60_000;

export interface IdentityCredentialsOptions {
  /** The runner's audience: the canonical base every request is sent under. */
  resource: string;
  tokens: { token(resource: string): Promise<RunnerAccessToken> };
  key: () => Promise<DpopKey>;
  now?: () => number;
  /** The same sign-in's credentials at another origin (a session's front). */
  at?: (origin: string) => RunnerCredentials;
}

/**
 * The signed-in identity as a runner credential: `Authorization: DPoP <token>`
 * and a proof signed for every request (fresh `jti` and `iat`, so a retry is
 * never a replay). The access token is held in memory only, renewed 60 s
 * before it expires, and once more when the runner answers `invalid_token`.
 * A server nonce (`DPoP-Nonce`) is signed into every later proof, and a
 * `use_dpop_nonce` refusal is tried once more when it hands out a nonce other
 * than the one that request's own proof carried, whatever concurrent requests did.
 */
export function identityCredentials(options: IdentityCredentialsOptions): RunnerCredentials {
  const now = options.now ?? Date.now;
  let held: RunnerAccessToken | null = null;
  let renewing: Promise<RunnerAccessToken> | null = null;
  let nonce: string | undefined;
  // The nonce each answered header set was signed with, found again by identity.
  const signedWith = new WeakMap<object, string | undefined>();

  const current = async (): Promise<string> => {
    if (held && held.expiresAt - RUNNER_TOKEN_RENEWAL_MS > now()) return held.accessToken;
    renewing ??= options.tokens.token(options.resource).finally(() => {
      renewing = null;
    });
    const renewed = await renewing;
    held = renewed;
    return renewed.accessToken;
  };

  return {
    async headers({ method, url }) {
      const accessToken = await current();
      const used = nonce;
      const proof = await signDpopProof(
        await options.key(),
        { method, url, accessToken, ...(used !== undefined ? { nonce: used } : {}) },
        now(),
      );
      const sent = { authorization: `DPoP ${accessToken}`, dpop: proof };
      signedWith.set(sent, used);
      return sent;
    },
    async retry(response, sent) {
      const handedOut = response.headers.get("dpop-nonce") ?? undefined;
      if (handedOut !== undefined) nonce = handedOut;
      if (response.status !== 401) return false;
      const code = await refusalCode(response);
      if (code === "use_dpop_nonce") return handedOut !== undefined && handedOut !== signedWith.get(sent);
      if (code !== "invalid_token") return false;
      held = null;
      return true;
    },
    ...(options.at ? { at: options.at } : {}),
  };
}

/** The OAuth error a 401 names: the `WWW-Authenticate` challenge's `error`,
 *  else the body's. */
export async function refusalCode(response: Response): Promise<string | null> {
  const challenge = response.headers.get("www-authenticate");
  const fromChallenge = challenge ? challengeParam(challenge, "error") : null;
  if (fromChallenge) return fromChallenge;
  try {
    const body = (await response.clone().json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

/** One auth-param of a challenge (`error="invalid_token"`). */
export function challengeParam(challenge: string, name: string): string | null {
  const match = new RegExp(`(?:^|[\\s,])${name}="([^"]*)"`, "i").exec(challenge);
  if (match) return match[1]!;
  const bare = new RegExp(`(?:^|[\\s,])${name}=([^\\s,"]+)`, "i").exec(challenge);
  return bare ? bare[1]! : null;
}
