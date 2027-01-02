import type { Authorization } from "@telorun/deploy-protocol";
import { openBrowser } from "../open-browser.js";
import { deviceCodeSignIn, LOOPBACK_WAIT_MS, loopbackSignIn, type BrowserOpener, type SignInEvent } from "../sign-in/authorization-flows.js";
import { DpopKey } from "../sign-in/dpop-key.js";
import { endpointOf, readIssuerEndpoints, type IssuerEndpoints } from "../sign-in/issuer-metadata.js";
import { failureCause } from "../sign-in/request-failure.js";
import { accountFromIdToken, prefersDeviceCode, type RunnerSignIn } from "../sign-in/runner-sign-in.js";
import { sameResource } from "../sign-in/runner-identity.js";
import { CLI_CLIENT_ID } from "../sign-in/sign-in-config.js";
import { SignInError } from "../sign-in/sign-in-error.js";
import { refusalText, TOKEN_REQUEST_TIMEOUT_MS, TokenEndpoint } from "../sign-in/token-endpoint.js";
import type { ControlPlaneCredential, DiscoveredHost } from "./control-plane-client.js";
import { grantKey, type DeployCredentialsFile, type DeployGrant, type GrantAccessToken } from "./deploy-credentials-file.js";
import { DeployError } from "./deploy-error.js";

/**
 * The `oauth` way to a control plane: a stored grant at the issuer for the client that covers the
 * resource — the sign-in kept in `credentials.json` first, refreshed and written back as it is kept,
 * else one made for a control plane and kept in `deploy-credentials.json` — or, at a sign-in, a new
 * authorization by the same engine. Nothing names an issuer: one is matched by its URL.
 */

export interface OAuthAuthorization {
  readonly issuer: string;
  readonly clientId: string;
  readonly resource: string;
  readonly scopes: readonly string[];
}

/** The `oauth` entry of a discovery, when it carries every member it needs. */
function oauthAuthorization(entry: Authorization): OAuthAuthorization | undefined {
  if (entry.type !== "oauth" || typeof entry.issuer !== "string" || typeof entry.clientId !== "string" || typeof entry.resource !== "string") return undefined;
  if (!URL.canParse(entry.issuer) || !URL.canParse(entry.resource)) return undefined;
  return { issuer: entry.issuer, clientId: entry.clientId, resource: entry.resource, scopes: Array.isArray(entry.scopes) ? entry.scopes.filter((scope) => typeof scope === "string") : [] };
}

/**
 * The one `oauth` entry the CLI signs in by: its own, else the first a host lists. A kept sign-in is
 * looked for under this entry alone, so one made for another client is never sent.
 */
export function cliOAuthAuthorization(host: DiscoveredHost): OAuthAuthorization | undefined {
  const entries = host.discovery.authorization.map(oauthAuthorization).filter((entry) => entry !== undefined);
  return entries.find((entry) => entry.clientId === CLI_CLIENT_ID) ?? entries[0];
}

export interface OAuthDependencies {
  readonly signIn: RunnerSignIn;
  readonly credentials: DeployCredentialsFile | null;
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  /** Opens an authorization page; the system browser (`BROWSER`, else the platform's opener) when absent. */
  readonly openBrowser?: BrowserOpener;
}

/** A token this long from its end is refreshed first, unless the caller names a lifetime it needs. */
const MIN_LIFETIME_MS = 60_000;

/** An access token a stored grant gives for a control plane, with the proofs that go with it. */
export interface OAuthToken {
  readonly accessToken: string;
  readonly expiresAt: Date;
  /** `DPoP` or `Bearer`, as the authorization server bound it. */
  readonly tokenType: string;
  /** A DPoP proof for one request; undefined for a token that is no DPoP one. */
  proof(request: { htm: string; htu: string; nonce?: string }): string | undefined;
}

/** The token a stored grant gives for the host; `undefined` when none here covers it. */
export async function storedOAuthToken(
  host: DiscoveredHost,
  oauth: OAuthAuthorization,
  deps: OAuthDependencies,
  signal: AbortSignal,
  minLifetimeMs: number = MIN_LIFETIME_MS,
): Promise<OAuthToken | undefined> {
  const kept = await deps.signIn.grantCredential({ issuer: oauth.issuer, clientId: oauth.clientId, resource: oauth.resource, minLifetimeMs, signal }).catch((error: unknown) => {
    if (error instanceof SignInError) return { kind: "problem" as const, message: error.message };
    throw error;
  });
  if (kept?.kind === "credential") {
    return { accessToken: kept.accessToken, expiresAt: kept.expiresAt, tokenType: "DPoP", proof: (request) => kept.proof(request) };
  }
  if (kept?.kind === "problem") {
    throw new DeployError(
      "ERR_DEPLOY_NOT_SIGNED_IN",
      `The sign-in at ${oauth.issuer} gave no token for ${host.address}: ${kept.message}. Run \`telo auth login ${host.address}\`.`,
      { address: host.address, ...("unavailable" in kept && kept.unavailable ? { unavailable: true } : {}) },
    );
  }
  if (!deps.credentials) return undefined;
  const key = grantKey(oauth.issuer, oauth.clientId);
  const grant = (await deps.credentials.read()).grants[key];
  if (!grant || !sameResource(grant.resources[host.address] ?? "", oauth.resource)) return undefined;
  const token = await freshToken(grant, oauth, deps, signal, host.address, minLifetimeMs);
  return {
    accessToken: token.token,
    expiresAt: new Date(token.expiresAt),
    tokenType: token.tokenType,
    proof: proofsOf(token, () => DpopKey.fromJwk(grant.dpopKey)),
  };
}

/** The credential a stored grant gives for the host; `undefined` when none here covers it. */
export async function storedOAuthCredential(host: DiscoveredHost, oauth: OAuthAuthorization, deps: OAuthDependencies, signal: AbortSignal): Promise<ControlPlaneCredential | undefined> {
  const token = await storedOAuthToken(host, oauth, deps, signal);
  return token && oauthCredential(oauth, token);
}

function oauthCredential(oauth: OAuthAuthorization, token: Pick<OAuthToken, "accessToken" | "proof">): ControlPlaneCredential {
  return {
    source: `the sign-in at ${oauth.issuer}`,
    fromEnvironment: false,
    headers: (method, url, nonce): Record<string, string> => {
      const proof = token.proof({ htm: method, htu: url, ...(nonce === undefined ? {} : { nonce }) });
      return proof === undefined ? { authorization: `Bearer ${token.accessToken}` } : { authorization: `DPoP ${token.accessToken}`, dpop: proof };
    },
  };
}

/** The proof of one request for a token bound to `key`; none for a token that is no DPoP one. */
function proofsOf(token: GrantAccessToken, key: () => DpopKey): OAuthToken["proof"] {
  if (token.tokenType.toLowerCase() !== "dpop") return () => undefined;
  const bound = key();
  return (request) => bound.proof({ ...request, accessToken: token.token });
}

/** The grant's token for the resource, refreshed under the file's lock when it is about to end. */
async function freshToken(grant: DeployGrant, oauth: OAuthAuthorization, deps: OAuthDependencies, signal: AbortSignal, address: string, minLifetimeMs: number): Promise<GrantAccessToken> {
  const usable = (held: DeployGrant): GrantAccessToken | undefined => {
    const token = held.accessTokens[oauth.resource];
    return token && Date.parse(token.expiresAt) - Date.now() > minLifetimeMs ? token : undefined;
  };
  const now = usable(grant);
  if (now) return now;
  const key = grantKey(oauth.issuer, oauth.clientId);
  const signedOut = (why: string): DeployError =>
    new DeployError("ERR_DEPLOY_NOT_SIGNED_IN", `The sign-in at ${oauth.issuer} for ${address} ${why}. Run \`telo auth login ${address}\`.`, { address });
  const endpoints = await endpointsOf(oauth.issuer, deps, signal);
  const tokens = new TokenEndpoint(endpoints.tokenEndpoint, deps.fetch ?? fetch);
  // Under the lock, so a refresh token another process rotated is the one presented.
  const outcome = await deps.credentials!.update<GrantAccessToken | DeployError>(async (document) => {
    const held = document.grants[key];
    if (!held) return { document, result: signedOut("was removed meanwhile") };
    const ready = usable(held);
    if (ready) return { document, result: ready };
    if (held.refreshToken === null) return { document, result: signedOut("has ended, and its server granted no refresh token") };
    const answer = await tokens.request(
      { grant_type: "refresh_token", refresh_token: held.refreshToken, client_id: held.clientId, resource: oauth.resource },
      DpopKey.fromJwk(held.dpopKey),
      { signal, timeoutMs: TOKEN_REQUEST_TIMEOUT_MS },
    );
    if (answer.kind === "unreachable") {
      return { document, result: new DeployError("ERR_DEPLOY_NOT_SIGNED_IN", `${oauth.issuer} could not be reached to refresh the sign-in for ${address}: ${answer.cause}.`, { address, unavailable: true }) };
    }
    if (answer.kind === "refused") {
      if (answer.error !== "invalid_grant") return { document, result: signedOut(`was refused a refresh: ${refusalText(answer)}`) };
      const grants = Object.fromEntries(Object.entries(document.grants).filter(([name]) => name !== key));
      return { document: { ...document, grants }, result: signedOut(`is no longer valid (${refusalText(answer)})`) };
    }
    const token: GrantAccessToken = { token: answer.body.access_token, tokenType: answer.body.token_type, expiresAt: new Date(answer.sentAt + answer.body.expires_in * 1000).toISOString() };
    const refreshed: DeployGrant = { ...held, refreshToken: answer.body.refresh_token ?? held.refreshToken, accessTokens: { ...held.accessTokens, [oauth.resource]: token } };
    return { document: { ...document, grants: { ...document.grants, [key]: refreshed } }, result: token };
  }, signal);
  if (outcome instanceof DeployError) throw outcome;
  return outcome;
}

const endpointReads = new Map<string, Promise<IssuerEndpoints>>();

function endpointsOf(issuer: string, deps: OAuthDependencies, signal: AbortSignal): Promise<IssuerEndpoints> {
  let read = endpointReads.get(issuer);
  if (!read) {
    read = readIssuerEndpoints(issuer, { fetch: deps.fetch ?? fetch, signal, timeoutMs: TOKEN_REQUEST_TIMEOUT_MS });
    endpointReads.set(issuer, read);
    read.catch(() => endpointReads.delete(issuer));
  }
  return read;
}

export interface AuthorizeOptions<Confirmed> {
  readonly deviceCode?: boolean;
  readonly onEvent: (event: SignInEvent) => void;
  readonly signal: AbortSignal;
  readonly openBrowser?: BrowserOpener;
  readonly platform?: NodeJS.Platform;
  /** Asks the host who the new sign-in is; a sign-in it refuses is revoked and nothing is written. */
  readonly confirm: (credential: ControlPlaneCredential) => Promise<Confirmed>;
  /** Forgets the deploy token kept for the host, in the write that keeps the grant. */
  readonly replacesDeployToken: boolean;
  /** An earlier or refused sign-in that stays valid at the issuer. */
  readonly onWarning: (warning: string) => void;
}

/**
 * Authorizes anew at the issuer for the resource — authorization code with PKCE on a loopback
 * redirect, or a device code — bound to a fresh DPoP key, confirms it with the host, and keeps the
 * grant in `deploy-credentials.json`, revoking the one it replaces. Throws a {@link SignInError} for
 * a sign-in the issuer did not give, and whatever `confirm` throws.
 */
export async function authorizeOAuth<Confirmed>(
  host: DiscoveredHost,
  oauth: OAuthAuthorization,
  deps: OAuthDependencies,
  options: AuthorizeOptions<Confirmed>,
): Promise<{ confirmed: Confirmed; replacedDeployToken: boolean }> {
  const { signal } = options;
  if (!deps.credentials) throw new SignInError(undefined, "this machine has no per-user state directory to keep the sign-in in (HOME, or LOCALAPPDATA on Windows, is unset)");
  await deps.credentials.read().catch((error: unknown) => {
    throw new SignInError(undefined, (error as Error).message);
  });
  const fetchImpl = deps.fetch ?? fetch;
  const endpoints = await endpointsOf(oauth.issuer, deps, signal).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new SignInError(undefined, failureCause(error));
  });
  const tokens = new TokenEndpoint(endpoints.tokenEndpoint, fetchImpl);
  const request = { endpoints, clientId: oauth.clientId, scopes: oauth.scopes, resources: [oauth.resource], tokenResource: oauth.resource, key: DpopKey.generate() };
  let granted: Awaited<ReturnType<typeof deviceCodeSignIn>> | "browser-failed" = "browser-failed";
  if (!options.deviceCode && !prefersDeviceCode(deps.env, options.platform ?? process.platform)) {
    granted = await loopbackSignIn(request, tokens, {
      signal,
      onEvent: options.onEvent,
      openBrowser: options.openBrowser ?? deps.openBrowser ?? ((url, onFailure) => openBrowser(url, { env: deps.env, onFailure })),
      waitMs: LOOPBACK_WAIT_MS,
    });
  }
  if (granted === "browser-failed") granted = await deviceCodeSignIn(request, tokens, { signal, onEvent: options.onEvent, fetch: fetchImpl });
  const { body, sentAt, nonce } = granted;
  const account = body.id_token === undefined ? null : accountFromIdToken(body.id_token, oauth.issuer, oauth.clientId, nonce);
  const key = grantKey(oauth.issuer, oauth.clientId);
  const token: GrantAccessToken = { token: body.access_token, tokenType: body.token_type, expiresAt: new Date(sentAt + body.expires_in * 1000).toISOString() };
  const revoke = async (refreshToken: string | null | undefined, which: string): Promise<void> => {
    if (!refreshToken) return;
    const failure = await revokeRefreshToken(endpoints, oauth.clientId, refreshToken, fetchImpl);
    if (failure !== undefined) options.onWarning(`${which} at ${oauth.issuer} could not be revoked (${failure}); it stays valid until it is revoked there`);
  };
  let confirmed: Confirmed;
  try {
    confirmed = await options.confirm(oauthCredential(oauth, { accessToken: token.token, proof: proofsOf(token, () => request.key) }));
  } catch (error) {
    await revoke(body.refresh_token, "the sign-in that was not kept");
    throw error;
  }
  const replaced = await deps.credentials.update((document) => {
    const earlier = document.grants[key];
    const grant: DeployGrant = {
      issuer: oauth.issuer,
      clientId: oauth.clientId,
      dpopKey: request.key.jwk,
      refreshToken: body.refresh_token ?? null,
      // The control planes the earlier grant served keep being reached as they were.
      resources: { ...(earlier?.resources ?? {}), [host.address]: oauth.resource },
      account,
      accessTokens: { [oauth.resource]: token },
      signedInAt: new Date().toISOString(),
    };
    const { [host.address]: kept, ...others } = document.controlPlanes;
    return {
      document: { ...document, controlPlanes: options.replacesDeployToken ? others : document.controlPlanes, grants: { ...document.grants, [key]: grant } },
      result: { refreshToken: earlier?.refreshToken, deployToken: options.replacesDeployToken && kept !== undefined },
    };
  }, signal);
  await revoke(replaced.refreshToken, "the earlier sign-in");
  return { confirmed, replacedDeployToken: replaced.deployToken };
}

/** Forgets that `address` is reached through a kept grant; the grant itself is revoked and removed once it serves no control plane. */
export async function forgetGrantsOf(address: string, deps: OAuthDependencies): Promise<{ forgotten: boolean; warnings: string[] }> {
  if (!deps.credentials) return { forgotten: false, warnings: [] };
  const revoke: DeployGrant[] = [];
  const forgotten = await deps.credentials.update((document) => {
    let changed = false;
    const grants: Record<string, DeployGrant> = {};
    for (const [key, grant] of Object.entries(document.grants)) {
      if (!(address in grant.resources)) {
        grants[key] = grant;
        continue;
      }
      changed = true;
      const { [address]: gone, ...resources } = grant.resources;
      void gone;
      if (Object.keys(resources).length > 0) grants[key] = { ...grant, resources };
      else revoke.push(grant);
    }
    return { document: { ...document, grants }, result: changed };
  });
  const warnings: string[] = [];
  for (const grant of revoke) {
    if (grant.refreshToken === null) continue;
    let failure: string | undefined;
    try {
      const endpoints = await endpointsOf(grant.issuer, deps, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS));
      failure = await revokeRefreshToken(endpoints, grant.clientId, grant.refreshToken, deps.fetch ?? fetch);
    } catch (error) {
      failure = failureCause(error);
    }
    if (failure !== undefined) warnings.push(`the sign-in at ${grant.issuer} was forgotten here but could not be revoked (${failure}); it stays valid until it is revoked there`);
  }
  return { forgotten, warnings };
}

/** RFC 7009; the reason it failed, which the caller says, else `undefined`. */
async function revokeRefreshToken(endpoints: IssuerEndpoints, clientId: string, refreshToken: string, fetchImpl: typeof fetch): Promise<string | undefined> {
  try {
    const revocationEndpoint = endpointOf(endpoints, "revocationEndpoint");
    const response = await fetchImpl(revocationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token", client_id: clientId }).toString(),
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    });
    return response.ok ? undefined : `${revocationEndpoint} answered ${response.status}`;
  } catch (error) {
    return failureCause(error);
  }
}
