import { userAppDirectory } from "../desktop/desktop-app-directory.js";
import { LockFileBusy, takeLockFile, type LockHold } from "../lock-file.js";
import { openBrowser } from "../open-browser.js";
import {
  deviceCodeSignIn,
  LOOPBACK_WAIT_MS,
  loopbackSignIn,
  type BrowserOpener,
  type GrantRequest,
  type GrantTokens,
  type SignInEvent,
} from "./authorization-flows.js";
import { CredentialsFile, type CredentialsDocument, type SignInAccount, type SignInRecord, type SignInResources, type StoredAccessToken } from "./credentials-file.js";
import { DpopKey } from "./dpop-key.js";
import { endpointOf, readIssuerEndpoints, type IssuerEndpoints } from "./issuer-metadata.js";
import { failureCause } from "./request-failure.js";
import { sameResource } from "./runner-identity.js";
import { CLI_CLIENT_ID, CLI_SCOPES, resolveAccountsIssuer, resolveCloudApiUrl } from "./sign-in-config.js";
import { SignInError } from "./sign-in-error.js";
import { refusalText, TOKEN_REQUEST_TIMEOUT_MS, TokenEndpoint, type TokenAnswer } from "./token-endpoint.js";

/** A lock untouched this long is a crashed process's, and is taken over. */
const LOCK_STALE_MS = 60_000;
/** How long a credential request waits for another process's refresh or login. */
const LOCK_WAIT_MS = 30_000;
/** A refresh whose answer was lost is presented again only while it still
 *  reaches accounts inside its 30 s window for identical retries. */
const REPRESENT_WITHIN_MS = 28_000;
const MIN_REPRESENT_BUDGET_MS = 2_000;

/** What `telo auth status` and `telo auth login` answer. */
export interface SignInStatus {
  ok: boolean;
  signedIn: boolean;
  issuer: string;
  account: SignInAccount | null;
  resources: { cloud: string } | null;
  /** Whether accounts confirmed the sign-in just now. */
  verified: boolean;
  problem?: { code: string | null; message: string };
}

export type LogoutResult =
  | { outcome: "not-signed-in"; issuer: string }
  | { outcome: "signed-out"; issuer: string; account: SignInAccount }
  /** Forgotten on this machine; the grant at accounts is still live. */
  | { outcome: "revoke-failed"; issuer: string; account: SignInAccount; error: SignInError };

export interface LoginOptions {
  /** `--device-code`: never the browser. */
  deviceCode?: boolean;
  signal: AbortSignal;
  /** Called with the URL to open, or the code to enter, and when the browser cannot be opened. */
  onEvent: (event: SignInEvent) => void;
}

export interface RunnerSignInOptions {
  /** Where `TELO_ACCOUNTS_URL`, `TELO_CLOUD_API_URL`, the display and the state directory are read from. */
  env: NodeJS.ProcessEnv;
  /** `credentials.json`'s directory; telo's per-user state directory when absent. */
  directory?: string;
  fetch?: typeof fetch;
  openBrowser?: BrowserOpener;
  platform?: NodeJS.Platform;
  /** How long a browser sign-in waits for the redirect back. */
  loopbackWaitMs?: number;
}

/** A DPoP-bound access token a stored sign-in gave, or why it gave none. */
export type GrantCredential =
  | { kind: "credential"; accessToken: string; expiresAt: Date; proof: (request: { htm: string; htu: string; nonce?: string }) => string }
  | { kind: "problem"; message: string; /** accounts could not be asked just now; asking again may help */ unavailable?: boolean };

/** What one look at the store and, if need be, accounts gave. */
type Obtained =
  | { kind: "token"; record: SignInRecord; token: StoredAccessToken }
  | { kind: "signed-out" }
  | { kind: "not-covered"; resource: string }
  /** Accounts answered `invalid_grant`; the record is deleted. */
  | { kind: "revoked"; reason: string }
  /** Accounts refused the refresh for good (`invalid_dpop_proof`, `invalid_target`); the record is kept. */
  | { kind: "refused"; reason: string }
  | { kind: "unavailable"; message: string };

/** A signal nothing aborts: a refresh holding the lock runs to its own deadlines,
 *  since a rotated refresh token that is not written is lost for good. */
const UNCANCELLED = new AbortController().signal;

/**
 * The CLI's sign-in to Telo accounts: one grant naming the Cloud API, its DPoP key,
 * and the tokens refreshed from it, which a control plane offering `oauth` may reuse. The file is the
 * only source of truth: every call reads `credentials.json` again, and every
 * refresh or change happens under `credentials.json.lock`.
 */
export class RunnerSignIn {
  private readonly fetchImpl: typeof fetch;
  private endpointsRead: { issuer: string; read: Promise<IssuerEndpoints> } | undefined;
  private tokenEndpoint: TokenEndpoint | undefined;

  constructor(private readonly options: RunnerSignInOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** The directory `credentials.json` is kept in; null where this machine has none. */
  get directory(): string | null {
    return this.options.directory ?? userAppDirectory("telo", { env: this.options.env, platform: this.options.platform });
  }

  /** The accounts issuer, read from the environment at each call, so a value an
   *  `.env` file supplies after construction applies. */
  get issuer(): string {
    return resolveAccountsIssuer(this.options.env);
  }

  /** The grant's Cloud API resource, read as {@link issuer} is. */
  get cloudResource(): string {
    return resolveCloudApiUrl(this.options.env);
  }

  /** Whether `credentials.json` holds a sign-in for the issuer; nothing is asked of accounts. */
  async hasSignIn(): Promise<boolean> {
    return (await this.readOrRefuse(this.file())).signIns[this.issuer] !== undefined;
  }

  /**
   * Signs this machine in: authorizes one grant naming the Cloud API, bound to a fresh ES256 key, and
   * writes it to `credentials.json` in place of any earlier one for the issuer.
   * The browser flow, or a device code when no browser can reach the person.
   * Throws a {@link SignInError}, or the signal's reason.
   */
  async login(options: LoginOptions): Promise<SignInStatus> {
    const { signal } = options;
    const issuer = this.issuer;
    const cloudResource = this.cloudResource;
    const file = this.file();
    // A store that cannot be read is refused before a grant is created that could not be kept.
    await this.readOrRefuse(file);
    const endpoints = await this.endpoints(signal).catch((error: unknown) => {
      signal.throwIfAborted();
      throw new SignInError(undefined, failureCause(error));
    });
    const tokens = this.tokens(endpoints);
    // `runner` repeats the Cloud API: a telo that predates control-plane shares reads the file only when the key is there.
    const resources: SignInResources = { cloud: cloudResource, runner: cloudResource };
    const request: GrantRequest = {
      endpoints,
      clientId: CLI_CLIENT_ID,
      scopes: CLI_SCOPES,
      resources: [resources.cloud],
      tokenResource: resources.cloud,
      key: DpopKey.generate(),
    };

    let granted: GrantTokens | "browser-failed" = "browser-failed";
    if (!options.deviceCode && !prefersDeviceCode(this.options.env, this.options.platform ?? process.platform)) {
      granted = await loopbackSignIn(request, tokens, {
        signal,
        onEvent: options.onEvent,
        openBrowser: this.options.openBrowser ?? ((url, onFailure) => openBrowser(url, { env: this.options.env, onFailure })),
        waitMs: this.options.loopbackWaitMs ?? LOOPBACK_WAIT_MS,
      });
    }
    if (granted === "browser-failed") {
      granted = await deviceCodeSignIn(request, tokens, { signal, onEvent: options.onEvent, fetch: this.fetchImpl });
    }

    const { body, sentAt, nonce } = granted;
    if (body.token_type.toLowerCase() !== "dpop") {
      throw new SignInError("ERR_SIGN_IN_FAILED", `${this.issuer} issued a ${body.token_type} token, not one bound to telo's key`);
    }
    if (typeof body.refresh_token !== "string") {
      throw new SignInError("ERR_SIGN_IN_FAILED", `${this.issuer} granted no refresh token (offline_access)`);
    }
    const account = accountFromIdToken(body.id_token, issuer, CLI_CLIENT_ID, nonce);
    const record: SignInRecord = {
      clientId: CLI_CLIENT_ID,
      dpopKey: request.key.jwk,
      refreshToken: body.refresh_token,
      resources,
      account,
      accessTokens: { [resources.cloud]: { token: body.access_token, expiresAt: new Date(sentAt + body.expires_in * 1000).toISOString() } },
      signedInAt: new Date().toISOString(),
    };
    // The record in the file when the new one is written — the latest rotated
    // token, whichever process rotated it — is the one the new sign-in replaces.
    let replaced: SignInRecord | undefined;
    try {
      replaced = await this.underLock(file, signal, async (lock) => {
        const document = await this.readOrRefuse(file);
        await file.write({ ...document, signIns: { ...document.signIns, [issuer]: record } }, lock);
        return document.signIns[issuer];
      });
    } catch (error) {
      // The grant exists at accounts and nothing here holds it: revoke it, outside the lock.
      const failure = await this.revoke(record, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS));
      if (signal.aborted || !(error instanceof SignInError)) throw error;
      const outcome =
        failure === undefined
          ? `the new sign-in at ${issuer} was revoked again`
          : `the new sign-in at ${issuer} could not be revoked (${failure}); it stays valid until revoked under Apps and devices at ${issuer}`;
      throw new SignInError("ERR_SIGN_IN_FAILED", `${error.message}; ${outcome}`, error.hints);
    }
    const status: SignInStatus = { ok: true, signedIn: true, issuer, account, resources: { cloud: resources.cloud }, verified: true };
    if (replaced === undefined) return status;
    const failure = await this.revoke(replaced, signal);
    if (failure === undefined) return status;
    return {
      ...status,
      problem: {
        code: "ERR_SIGN_IN_REVOKE_FAILED",
        message: `signed in, but the earlier sign-in at ${issuer} could not be revoked (${failure}); it stays valid until revoked under Apps and devices at ${issuer}`,
      },
    };
  }

  /**
   * Revokes the refresh token at accounts (RFC 7009), then forgets the sign-in
   * whatever accounts answered. Throws a {@link SignInError} when the store
   * cannot be read or locked, or the signal's reason (after forgetting).
   */
  async logout(options: { signal: AbortSignal }): Promise<LogoutResult> {
    const { signal } = options;
    const file = this.file();
    return this.underLock(file, signal, async (lock) => {
      const document = await this.readOrRefuse(file);
      const record = document.signIns[this.issuer];
      if (record === undefined) return { outcome: "not-signed-in", issuer: this.issuer };
      const failure = await this.revoke(record, signal);
      const { [this.issuer]: forgotten, ...rest } = document.signIns;
      await file.write({ ...document, signIns: rest }, lock);
      if (failure === undefined) return { outcome: "signed-out", issuer: this.issuer, account: forgotten!.account };
      return {
        outcome: "revoke-failed",
        issuer: this.issuer,
        account: forgotten!.account,
        error: new SignInError(
          "ERR_SIGN_IN_REVOKE_FAILED",
          `signed out on this machine, but the sign-in at ${this.issuer} could not be revoked (${failure}); it stays valid until revoked under Apps and devices at ${this.issuer}`,
        ),
      };
    });
  }

  /** The stored sign-in, confirmed by refreshing the Cloud API audience under the
   *  lock; `invalid_grant` deletes it and reports signed out. */
  async status(options: { signal: AbortSignal }): Promise<SignInStatus> {
    const signedOut = (problem?: SignInStatus["problem"]): SignInStatus => ({
      ok: false,
      signedIn: false,
      issuer: this.issuer,
      account: null,
      resources: null,
      verified: false,
      ...(problem ? { problem } : {}),
    });
    let record: SignInRecord | undefined;
    try {
      record = (await this.file().read()).signIns[this.issuer];
    } catch (error) {
      return signedOut({ code: null, message: (error as Error).message });
    }
    if (record === undefined) return signedOut();
    let obtained: Obtained;
    try {
      obtained = await untilAborted(this.obtain(record.resources.cloud, Number.POSITIVE_INFINITY, options.signal, true), options.signal);
    } catch (error) {
      options.signal.throwIfAborted();
      throw error;
    }
    if (obtained.kind === "token") {
      return { ok: true, signedIn: true, issuer: this.issuer, account: obtained.record.account, resources: { cloud: obtained.record.resources.cloud }, verified: true };
    }
    if (obtained.kind === "signed-out") return signedOut();
    if (obtained.kind === "revoked" || obtained.kind === "refused") return signedOut({ code: null, message: obtained.reason });
    if (obtained.kind === "not-covered") {
      return signedOut({ code: null, message: `the sign-in at ${this.issuer} was replaced while it was confirmed` });
    }
    return {
      ok: false,
      signedIn: true,
      issuer: this.issuer,
      account: record.account,
      resources: { cloud: record.resources.cloud },
      verified: false,
      problem: { code: null, message: obtained.message },
    };
  }

  /**
   * An access token for `resource` from the sign-in this file holds at `issuer` for `clientId`,
   * refreshed under the lock and written back as it is kept; `undefined` when no sign-in here
   * covers the resource. How a control plane offering `oauth` reuses this sign-in.
   */
  async grantCredential(request: { issuer: string; clientId: string; resource: string; minLifetimeMs: number; signal: AbortSignal }): Promise<GrantCredential | undefined> {
    if (!sameResource(request.issuer, this.issuer)) return undefined;
    const record = (await this.readOrRefuse(this.file())).signIns[this.issuer];
    if (record === undefined || record.clientId !== request.clientId) return undefined;
    if (!Object.values(record.resources).some((resource) => sameResource(resource, request.resource))) return undefined;
    // A caller that gives up stops waiting; a refresh under way still completes and is written.
    const obtained = await untilAborted(this.obtain(request.resource, request.minLifetimeMs, request.signal, false), request.signal);
    switch (obtained.kind) {
      case "signed-out":
      case "not-covered":
        return undefined;
      case "revoked":
      case "refused":
        return { kind: "problem", message: obtained.reason };
      case "unavailable":
        return { kind: "problem", message: obtained.message, unavailable: true };
      case "token": {
        const key = DpopKey.fromJwk(obtained.record.dpopKey);
        const accessToken = obtained.token.token;
        return {
          kind: "credential",
          accessToken,
          expiresAt: new Date(obtained.token.expiresAt),
          proof: ({ htm, htu, nonce }) => key.proof({ htm, htu, accessToken, ...(nonce === undefined ? {} : { nonce }) }),
        };
      }
    }
  }

  /**
   * The token for the resource `wanted`: the stored one when it outlives
   * `minLifetimeMs` (no lock), else under the lock, a token another process just
   * wrote or a refresh written before the lock is released. `force` refreshes
   * whatever is stored. `lockWait` ends only the wait for the lock: once it is
   * held the refresh and its write are bound by the request deadlines alone.
   * Rejects only with `lockWait`'s reason.
   */
  private async obtain(wanted: string, minLifetimeMs: number, lockWait: AbortSignal, force: boolean): Promise<Obtained> {
    let waitAborted = false;
    try {
      const file = this.file();
      const first = this.covering(await file.read(), wanted, minLifetimeMs, force);
      if (first.kind !== "refresh") return first;
      let lock: LockHold;
      try {
        lock = await takeLockFile(file.lock, { staleMs: LOCK_STALE_MS, waitMs: LOCK_WAIT_MS, signal: lockWait });
      } catch (error) {
        if (lockWait.aborted) {
          waitAborted = true;
          throw lockWait.reason;
        }
        if (error instanceof LockFileBusy) {
          return { kind: "unavailable", message: `another telo process holds the sign-in lock ${file.lock} and did not release it within ${LOCK_WAIT_MS / 1000} s` };
        }
        throw error;
      }
      try {
        const document = await file.read();
        const settled = this.covering(document, wanted, minLifetimeMs, force);
        if (settled.kind !== "refresh") return settled;
        return await this.refresh(file, document, settled.record, settled.resource, lock);
      } finally {
        await lock.release();
      }
    } catch (error) {
      if (waitAborted) throw error;
      return { kind: "unavailable", message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** What the stored document says for `wanted` before asking accounts: the
   *  resource the grant names. */
  private covering(
    document: CredentialsDocument,
    wanted: string,
    minLifetimeMs: number,
    force: boolean,
  ): Obtained | { kind: "refresh"; record: SignInRecord; resource: string } {
    const record = document.signIns[this.issuer];
    if (record === undefined) return { kind: "signed-out" };
    const resource = Object.values(record.resources).find((named) => sameResource(named, wanted));
    if (resource === undefined) return { kind: "not-covered", resource: Object.values(record.resources).join(", ") };
    if (!sameResource(resource, wanted)) return { kind: "not-covered", resource };
    const token = record.accessTokens[resource];
    if (!force && token !== undefined && Date.parse(token.expiresAt) - Date.now() > minLifetimeMs) {
      return { kind: "token", record, token };
    }
    return { kind: "refresh", record, resource };
  }

  /** Refreshes the audience `resource` and writes the rotated refresh token with
   *  the new access token, under the lock the caller holds. */
  private async refresh(file: CredentialsFile, document: CredentialsDocument, record: SignInRecord, resource: string, lock: LockHold): Promise<Obtained> {
    const endpoints = await this.endpoints(UNCANCELLED);
    const tokens = this.tokens(endpoints);
    const key = DpopKey.fromJwk(record.dpopKey);
    const form = { grant_type: "refresh_token", refresh_token: record.refreshToken, client_id: record.clientId, resource };
    const firstSent = Date.now();
    let answer: TokenAnswer = await tokens.request(form, key, { signal: UNCANCELLED, timeoutMs: TOKEN_REQUEST_TIMEOUT_MS });
    if (answer.kind === "unreachable" && answer.mayBeLost) {
      // Settled inside this attempt: the next attempt would fall outside accounts'
      // window for identical retries, and a rotated token presented then revokes the grant.
      const budget = firstSent + REPRESENT_WITHIN_MS - Date.now();
      if (budget >= MIN_REPRESENT_BUDGET_MS) {
        answer = await tokens.request(form, key, { signal: UNCANCELLED, timeoutMs: Math.min(TOKEN_REQUEST_TIMEOUT_MS, budget) });
      }
    }
    if (answer.kind === "unreachable") {
      return { kind: "unavailable", message: `could not reach ${this.issuer} (${endpoints.tokenEndpoint}): ${answer.cause}` };
    }
    if (answer.kind === "refused") {
      if (answer.error === "invalid_grant") {
        const { [this.issuer]: revoked, ...rest } = document.signIns;
        await file.write({ ...document, signIns: rest }, lock);
        return { kind: "revoked", reason: `the sign-in at ${this.issuer} is no longer valid (${refusalText(answer)})` };
      }
      const reason = `${this.issuer} refused to refresh the sign-in: ${refusalText(answer)}`;
      // The grant is intact, the request is what it refused: the record stays.
      if (answer.error === "invalid_dpop_proof" || answer.error === "invalid_target") return { kind: "refused", reason };
      return { kind: "unavailable", message: reason };
    }
    const { body, sentAt } = answer;
    if (body.token_type.toLowerCase() !== "dpop") {
      return { kind: "unavailable", message: `${this.issuer} issued a ${body.token_type} token, not one bound to the sign-in's key` };
    }
    const token: StoredAccessToken = { token: body.access_token, expiresAt: new Date(sentAt + body.expires_in * 1000).toISOString() };
    const refreshed: SignInRecord = {
      ...record,
      refreshToken: body.refresh_token ?? record.refreshToken,
      accessTokens: { ...record.accessTokens, [resource]: token },
    };
    await file.write({ ...document, signIns: { ...document.signIns, [this.issuer]: refreshed } }, lock);
    return { kind: "token", record: refreshed, token };
  }

  /** Revokes the record's refresh token; the reason it could not, else `undefined`. */
  private async revoke(record: SignInRecord, signal: AbortSignal): Promise<string | undefined> {
    try {
      const revocationEndpoint = endpointOf(await this.endpoints(signal), "revocationEndpoint");
      const response = await this.fetchImpl(revocationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: record.refreshToken, token_type_hint: "refresh_token", client_id: record.clientId }).toString(),
        signal: AbortSignal.any([signal, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)]),
      });
      if (response.ok) return undefined;
      const text = await response.text().catch(() => "");
      let error: string | undefined;
      try {
        const body = JSON.parse(text) as { error?: unknown; error_description?: unknown };
        if (typeof body.error === "string") error = typeof body.error_description === "string" ? `${body.error}: ${body.error_description}` : body.error;
      } catch {
        error = undefined;
      }
      return `${revocationEndpoint} answered ${response.status}${error ? ` ${error}` : ""}`;
    } catch (error) {
      if (signal.aborted) return "cancelled before accounts answered";
      return failureCause(error);
    }
  }

  private async underLock<T>(file: CredentialsFile, signal: AbortSignal, work: (lock: LockHold) => Promise<T>): Promise<T> {
    let lock: LockHold;
    try {
      await file.ensureDirectory();
      lock = await takeLockFile(file.lock, { staleMs: LOCK_STALE_MS, waitMs: LOCK_WAIT_MS, signal });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof LockFileBusy) {
        throw new SignInError(undefined, `another telo process holds the sign-in lock ${file.lock} and did not release it within ${LOCK_WAIT_MS / 1000} s`);
      }
      throw new SignInError(undefined, (error as Error).message);
    }
    try {
      return await work(lock);
    } catch (error) {
      if (error instanceof SignInError || signal.aborted) throw error;
      throw new SignInError(undefined, error instanceof Error ? error.message : String(error));
    } finally {
      await lock.release();
    }
  }

  private async readOrRefuse(file: CredentialsFile): Promise<CredentialsDocument> {
    try {
      return await file.read();
    } catch (error) {
      throw new SignInError(undefined, (error as Error).message);
    }
  }

  private file(): CredentialsFile {
    const directory = this.options.directory ?? userAppDirectory("telo", { env: this.options.env, platform: this.options.platform });
    if (directory === null) {
      throw new SignInError(undefined, "this machine has no per-user state directory to keep the sign-in in (HOME, or LOCALAPPDATA on Windows, is unset)");
    }
    return new CredentialsFile(directory);
  }

  /** The issuer's endpoints, read once per process and issuer; a failed read is
   *  asked again next time. Shared by concurrent calls, so only a deadline bounds the read. */
  private endpoints(signal: AbortSignal): Promise<IssuerEndpoints> {
    const issuer = this.issuer;
    if (this.endpointsRead?.issuer !== issuer) {
      const read = readIssuerEndpoints(issuer, { fetch: this.fetchImpl, signal: new AbortController().signal, timeoutMs: TOKEN_REQUEST_TIMEOUT_MS });
      const entry = { issuer, read };
      this.endpointsRead = entry;
      read.then(undefined, () => {
        if (this.endpointsRead === entry) this.endpointsRead = undefined;
      });
    }
    return untilAborted(this.endpointsRead.read, signal);
  }

  private tokens(endpoints: IssuerEndpoints): TokenEndpoint {
    if (this.tokenEndpoint?.url !== endpoints.tokenEndpoint) this.tokenEndpoint = new TokenEndpoint(endpoints.tokenEndpoint, this.fetchImpl);
    return this.tokenEndpoint;
  }
}

/**
 * Whether a browser on this machine cannot reach the person: over SSH a redirect
 * to `127.0.0.1` lands on the remote machine, and a Linux session with no display
 * and no `BROWSER` has nothing to open.
 */
export function prefersDeviceCode(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (env.SSH_CONNECTION || env.SSH_TTY) return true;
  return platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY && !env.BROWSER;
}

/**
 * The account an ID token names. It arrived from the token endpoint over the
 * connection the CLI opened, so its signature is not checked (OIDC Core §3.1.3.7);
 * its issuer, audience and nonce are.
 */
export function accountFromIdToken(idToken: string | undefined, issuer: string, clientId: string, nonce: string | undefined): SignInAccount {
  if (typeof idToken !== "string") throw new SignInError("ERR_SIGN_IN_FAILED", `${issuer} answered no ID token`);
  let claims: Record<string, unknown>;
  try {
    const payload = idToken.split(".")[1];
    claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new SignInError("ERR_SIGN_IN_FAILED", `${issuer} answered an ID token that is not a JWT`);
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (typeof claims.iss !== "string" || !sameResource(claims.iss, issuer)) {
    throw new SignInError("ERR_SIGN_IN_FAILED", `the ID token was issued by ${String(claims.iss)}, not ${issuer}`);
  }
  if (!audiences.includes(clientId)) throw new SignInError("ERR_SIGN_IN_FAILED", `the ID token is not for ${clientId}`);
  if (nonce !== undefined && claims.nonce !== nonce) throw new SignInError("ERR_SIGN_IN_FAILED", "the ID token does not carry this sign-in's nonce");
  if (typeof claims.sub !== "string" || claims.sub === "") throw new SignInError("ERR_SIGN_IN_FAILED", "the ID token names no subject");
  return { sub: claims.sub, username: typeof claims.preferred_username === "string" && claims.preferred_username !== "" ? claims.preferred_username : null };
}

/** `promise`, or the signal's reason once it aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => reject(signal.reason);
    // The work is already under way: its outcome is observed even when the caller gave up first.
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", aborted);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", aborted);
        reject(error);
      },
    );
  });
}
