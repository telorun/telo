import { decodeToken, normalizeAddress } from "@telorun/deploy-protocol";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { writeFileAtomically } from "../atomic-file.js";
import { LockFileBusy, takeLockFile } from "../lock-file.js";
import type { DpopPrivateJwk } from "../sign-in/dpop-key.js";
import type { SignInAccount } from "../sign-in/credentials-file.js";

/**
 * `deploy-credentials.json`, beside `credentials.json` in telo's per-user directory: the sign-ins to
 * control planes and the OAuth grants made for them. A file of its own, because an older telo
 * rewrites `credentials.json` whole and would drop what it does not know.
 */

export const DEPLOY_CREDENTIALS_FILE = "deploy-credentials.json";
export const DEPLOY_CREDENTIALS_VERSION = 1;

/** A deploy token a sign-in obtained, keyed by the address it is for. */
export interface ControlPlaneSignIn {
  readonly token: string;
  /** RFC 3339; null when only disuse ends it. */
  readonly expiresAt: string | null;
  readonly signedInAt: string;
}

export interface GrantAccessToken {
  readonly token: string;
  /** `DPoP` or `Bearer`, as the authorization server bound it. */
  readonly tokenType: string;
  readonly expiresAt: string;
}

/** An OAuth grant made for a control plane, keyed `"<issuer> <clientId>"`. */
export interface DeployGrant {
  readonly issuer: string;
  readonly clientId: string;
  readonly dpopKey: DpopPrivateJwk;
  /** Null when the server granted none: the grant then ends with its access token. */
  readonly refreshToken: string | null;
  /** The resource each control plane address is reached as. */
  readonly resources: Readonly<Record<string, string>>;
  readonly account: SignInAccount | null;
  /** By resource. */
  readonly accessTokens: Readonly<Record<string, GrantAccessToken>>;
  readonly signedInAt: string;
}

export interface DeployCredentialsDocument {
  readonly version: typeof DEPLOY_CREDENTIALS_VERSION;
  readonly controlPlanes: Readonly<Record<string, ControlPlaneSignIn>>;
  readonly grants: Readonly<Record<string, DeployGrant>>;
}

/** What a change under the lock writes, and what it answers. */
export interface Change<T> {
  readonly document: DeployCredentialsDocument;
  readonly result: T;
}

export function grantKey(issuer: string, clientId: string): string {
  return `${issuer} ${clientId}`;
}

const EMPTY: DeployCredentialsDocument = { version: DEPLOY_CREDENTIALS_VERSION, controlPlanes: {}, grants: {} };
const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 30_000;

export class DeployCredentialsFile {
  readonly file: string;
  readonly lock: string;

  constructor(readonly directory: string) {
    this.file = path.join(directory, DEPLOY_CREDENTIALS_FILE);
    this.lock = `${this.file}.lock`;
  }

  /** The document as the file holds it; an empty one when there is none. Throws naming the file. */
  async read(): Promise<DeployCredentialsDocument> {
    let text: string;
    try {
      text = await fsp.readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY;
      throw new Error(`cannot read ${this.file}: ${(error as Error).message}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`${this.file} is not valid JSON (${(error as Error).message}); fix or delete it`);
    }
    return parseDocument(parsed, this.file);
  }

  /** Changes the document under its lock: read again, `change` applied, written 0600 in a 0700 directory. */
  async update<T>(
    change: (document: DeployCredentialsDocument) => Change<T> | Promise<Change<T>>,
    signal?: AbortSignal,
  ): Promise<T> {
    await fsp.mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await fsp.chmod(this.directory, 0o700);
    let lock;
    try {
      lock = await takeLockFile(this.lock, { staleMs: LOCK_STALE_MS, waitMs: LOCK_WAIT_MS, ...(signal ? { signal } : {}) });
    } catch (error) {
      if (error instanceof LockFileBusy) throw new Error(`another telo process holds ${this.lock} and did not release it within ${LOCK_WAIT_MS / 1000} s`);
      throw error;
    }
    try {
      const { document, result } = await change(await this.read());
      const now = Date.now();
      // A token that has ended is no sign-in any more.
      const controlPlanes = Object.fromEntries(
        Object.entries(document.controlPlanes).filter(([, signIn]) => signIn.expiresAt === null || Date.parse(signIn.expiresAt) > now),
      );
      await writeFileAtomically(this.file, `${JSON.stringify({ ...document, controlPlanes }, null, 2)}\n`, { lock, mode: 0o600 });
      return result;
    } finally {
      await lock.release();
    }
  }
}

function parseDocument(value: unknown, file: string): DeployCredentialsDocument {
  const refuse = (what: string): never => {
    throw new Error(`${file} ${what}; fix or delete it`);
  };
  if (!isObject(value)) return refuse("must hold an object");
  if (value.version !== DEPLOY_CREDENTIALS_VERSION) {
    return refuse(
      typeof value.version === "number" && value.version > DEPLOY_CREDENTIALS_VERSION
        ? `was written by a newer telo (version ${value.version}; this telo reads ${DEPLOY_CREDENTIALS_VERSION})`
        : `has no version this telo reads (${DEPLOY_CREDENTIALS_VERSION})`,
    );
  }
  if (!isObject(value.controlPlanes)) return refuse("has no controlPlanes object");
  if (!isObject(value.grants)) return refuse("has no grants object");
  const controlPlanes: Record<string, ControlPlaneSignIn> = {};
  for (const [address, signIn] of Object.entries(value.controlPlanes)) {
    if (!isObject(signIn) || typeof signIn.token !== "string" || typeof signIn.signedInAt !== "string" || (signIn.expiresAt !== null && typeof signIn.expiresAt !== "string")) {
      return refuse(`holds a sign-in for ${address} that is not { token, expiresAt, signedInAt }`);
    }
    let tokenAddress: string;
    try {
      tokenAddress = decodeToken(signIn.token).address;
    } catch {
      return refuse(`holds a sign-in for ${address} whose token does not read`);
    }
    let key: string;
    try {
      key = normalizeAddress(address);
    } catch {
      return refuse(`holds a sign-in under '${address}', which is no control plane's address`);
    }
    if (key !== address || tokenAddress !== address) return refuse(`holds a sign-in under ${address} whose token is for another address`);
    controlPlanes[address] = { token: signIn.token, expiresAt: signIn.expiresAt as string | null, signedInAt: signIn.signedInAt };
  }
  const grants: Record<string, DeployGrant> = {};
  for (const [key, grant] of Object.entries(value.grants)) {
    if (!isGrant(grant) || grantKey(grant.issuer, grant.clientId) !== key) return refuse(`holds a grant under '${key}' that does not read`);
    grants[key] = grant;
  }
  return { version: DEPLOY_CREDENTIALS_VERSION, controlPlanes, grants };
}

function isGrant(value: unknown): value is DeployGrant {
  if (!isObject(value)) return false;
  const key = value.dpopKey;
  const strings = (record: unknown): boolean => isObject(record) && Object.values(record).every((entry) => typeof entry === "string");
  return (
    typeof value.issuer === "string" &&
    typeof value.clientId === "string" &&
    typeof value.signedInAt === "string" &&
    (value.refreshToken === null || typeof value.refreshToken === "string") &&
    isObject(key) &&
    key.kty === "EC" &&
    ["x", "y", "d"].every((part) => typeof key[part] === "string") &&
    strings(value.resources) &&
    (value.account === null || (isObject(value.account) && typeof value.account.sub === "string")) &&
    isObject(value.accessTokens) &&
    Object.values(value.accessTokens).every(
      (token) => isObject(token) && typeof token.token === "string" && typeof token.tokenType === "string" && typeof token.expiresAt === "string",
    )
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
