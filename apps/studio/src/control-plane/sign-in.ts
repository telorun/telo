import { jwkThumbprint } from "../run/dpop-proof";
import type { RunnerAccessToken } from "../run/runner-token";
import type { ControlPlane } from "./discovery";
import {
  OAuthError,
  readAuthorizationServer,
  revokeToken,
  tokenRequest,
  type AuthorizationServer,
  type TokenProofs,
} from "./oauth-client";
import { newPkce } from "./pkce";
import type { SignInStore } from "./sign-in-store";
import { tokenAddress } from "./token-address";

/**
 * The browser build's sign-in to its control plane: an authorization code
 * with PKCE (S256) bound to the page's DPoP key, redirected back to Studio's
 * own origin; the DPoP-bound refresh token kept in the page beside that key
 * (`sign-in-store.ts`), every access token in memory only and asked for one
 * audience (`resource`) at a time — the control plane's address, or a
 * session's front at its `sessionUrl` origin. Refresh tokens are never
 * rotated, so tabs refreshing at once never race.
 */

const REFRESH_PREFIX = "trt_";
/** A first token this close to expiry is not handed out. */
const RENEWAL_MS = 60_000;

/** A sign-in started in this tab, kept across the authorization's redirect. */
export interface PendingSignIn {
  address: string;
  state: string;
  verifier: string;
  redirectUri: string;
}

export interface SignInEnvironment {
  fetch: typeof fetch;
  now(): number;
  /** The page's origin; the authorization redirects back to `<origin>/`. */
  origin: string;
  navigate(url: string): void;
  pending: { read(): PendingSignIn | null; write(value: PendingSignIn | null): void };
}

/** No sign-in is held for the control plane: the user signs in first. */
export class SignInRequiredError extends Error {
  constructor(name: string) {
    super(`Sign in to ${name} to run here.`);
    this.name = "SignInRequiredError";
  }
}

export class ControlPlaneSignIn {
  private server: Promise<AuthorizationServer> | null = null;
  private readonly proofs: TokenProofs;
  private firstToken: { resource: string; token: RunnerAccessToken } | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly controlPlane: ControlPlane,
    private readonly store: SignInStore,
    private readonly env: SignInEnvironment,
  ) {
    this.proofs = { key: () => store.key(controlPlane.address), nonce: {} };
  }

  get address(): string {
    return this.controlPlane.address;
  }

  /** Told whenever the page signs in or out. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async isSignedIn(): Promise<boolean> {
    return (await this.store.refreshToken(this.address)) !== null;
  }

  /** Leave for the control plane's sign-in page; it comes back to Studio's
   *  origin with a code (`completeRedirect`). */
  async begin(): Promise<void> {
    const { url, pending } = await this.authorization();
    this.env.pending.write(pending);
    this.env.navigate(url);
  }

  /** The authorization's answer on Studio's own address: false when the query
   *  holds none of this page's sign-ins. */
  async completeRedirect(query: URLSearchParams): Promise<boolean> {
    const pending = this.env.pending.read();
    const state = query.get("state");
    if (!pending || pending.address !== this.address || state === null || state !== pending.state) return false;
    this.env.pending.write(null);
    const issuer = query.get("iss");
    if (issuer !== null && issuer !== this.controlPlane.oauth.issuer) {
      throw new Error(`The sign-in answer came from ${issuer}, not ${this.controlPlane.oauth.issuer}.`);
    }
    const error = query.get("error");
    if (error !== null) {
      throw new Error(`${this.controlPlane.name} did not sign you in: ${query.get("error_description") ?? error}`);
    }
    const code = query.get("code");
    if (code === null) throw new Error(`${this.controlPlane.name} answered the sign-in with no code.`);
    await this.exchange(code, pending);
    return true;
  }

  /**
   * A sign-in code handed over in the address's fragment
   * (`#sign-in-code=tsc_…`, where the control plane's `/sign-in?code=` sends
   * it): an authorization is started in the background, the code is posted to
   * the sign-in page it lands on, and the code the authorization answers is
   * redeemed — so the owner of a fresh install is signed in with no click.
   * Studio must be served at the control plane's own origin for this.
   */
  async redeemSignInCode(signInCode: string): Promise<void> {
    if (new URL(this.address).origin !== this.env.origin) {
      throw new Error("A sign-in code is redeemed only by the Studio its server serves.");
    }
    const { url, pending } = await this.authorization();
    const started = await this.env.fetch(url, { redirect: "follow" });
    await started.body?.cancel();
    const page = new URL(started.url);
    const request = page.searchParams.get("request");
    if (page.origin !== this.env.origin || request === null) {
      const error = page.searchParams.get("error_description") ?? page.searchParams.get("error");
      throw new Error(`${this.controlPlane.name} refused the sign-in${error ? `: ${error}` : "."}`);
    }
    const posted = await this.env.fetch(`${page.origin}${page.pathname}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request, code: signInCode }).toString(),
      redirect: "follow",
    });
    await posted.body?.cancel();
    const landed = new URL(posted.url);
    if (landed.searchParams.get("state") !== pending.state || landed.searchParams.get("code") === null) {
      throw new Error(
        `${this.controlPlane.name} did not take the sign-in code: it is used or over. Print another with \`telo-studio-server sign-in\`, or sign in with your password.`,
      );
    }
    const issuer = landed.searchParams.get("iss");
    if (issuer !== null && issuer !== this.controlPlane.oauth.issuer) {
      throw new Error(`The sign-in answer came from ${issuer}, not ${this.controlPlane.oauth.issuer}.`);
    }
    await this.exchange(landed.searchParams.get("code")!, pending);
  }

  /** An access token whose audience is `resource`, held by the caller in
   *  memory: the one the sign-in answered for it, once, then refreshed. */
  async token(resource: string): Promise<RunnerAccessToken> {
    const first = this.firstToken;
    if (first?.resource === resource) {
      this.firstToken = null;
      if (first.token.expiresAt - RENEWAL_MS > this.env.now()) return first.token;
    }
    const refreshToken = await this.store.refreshToken(this.address);
    if (refreshToken === null) throw new SignInRequiredError(this.controlPlane.name);
    if (tokenAddress(refreshToken, REFRESH_PREFIX) !== this.address) {
      // Never sent to a host it does not name.
      await this.store.setRefreshToken(this.address, null);
      this.changed();
      throw new SignInRequiredError(this.controlPlane.name);
    }
    let answer;
    try {
      answer = await tokenRequest(
        await this.authorizationServer(),
        { grant_type: "refresh_token", refresh_token: refreshToken, resource },
        this.proofs,
        this.env.fetch,
        this.env.now,
      );
    } catch (err) {
      if (err instanceof OAuthError && (err.error === "invalid_grant" || err.error === "invalid_dpop_proof")) {
        await this.store.setRefreshToken(this.address, null);
        this.changed();
        throw new Error(`Your sign-in to ${this.controlPlane.name} has ended (${err.message}). Sign in again.`);
      }
      throw err;
    }
    return { accessToken: answer.accessToken, expiresAt: this.env.now() + answer.expiresIn * 1000 };
  }

  /** Ends the sign-in at the control plane (`POST /oauth/revoke`) and forgets
   *  the key and the refresh token. Forgotten here even when the control plane
   *  could not be told, which is then the error. */
  async signOut(): Promise<void> {
    const refreshToken = await this.store.refreshToken(this.address);
    this.firstToken = null;
    try {
      if (refreshToken !== null && tokenAddress(refreshToken, REFRESH_PREFIX) === this.address) {
        await revokeToken(await this.authorizationServer(), refreshToken, this.env.fetch);
      }
    } finally {
      await this.store.forget(this.address);
      this.proofs.nonce.value = undefined;
      this.changed();
    }
  }

  private authorizationServer(): Promise<AuthorizationServer> {
    this.server ??= readAuthorizationServer(this.controlPlane.oauth.issuer, this.env.fetch).catch((err: unknown) => {
      this.server = null;
      throw err;
    });
    return this.server;
  }

  private async authorization(): Promise<{ url: string; pending: PendingSignIn }> {
    const server = await this.authorizationServer();
    const pkce = await newPkce();
    const key = await this.store.key(this.address);
    const state = crypto.randomUUID();
    const redirectUri = `${this.env.origin}/`;
    const url = new URL(server.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.controlPlane.oauth.clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", pkce.challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("resource", this.controlPlane.oauth.resource);
    url.searchParams.set("dpop_jkt", await jwkThumbprint(key.publicJwk));
    return { url: url.toString(), pending: { address: this.address, state, verifier: pkce.verifier, redirectUri } };
  }

  private async exchange(code: string, pending: PendingSignIn): Promise<void> {
    const resource = this.controlPlane.oauth.resource;
    const answer = await tokenRequest(
      await this.authorizationServer(),
      { grant_type: "authorization_code", code, redirect_uri: pending.redirectUri, code_verifier: pending.verifier, resource },
      this.proofs,
      this.env.fetch,
      this.env.now,
    );
    if (!answer.refreshToken || tokenAddress(answer.refreshToken, REFRESH_PREFIX) !== this.address) {
      throw new Error(`${this.controlPlane.name} answered the sign-in with no refresh token of its own.`);
    }
    await this.store.setRefreshToken(this.address, answer.refreshToken);
    this.firstToken = {
      resource,
      token: { accessToken: answer.accessToken, expiresAt: this.env.now() + answer.expiresIn * 1000 },
    };
    this.changed();
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
