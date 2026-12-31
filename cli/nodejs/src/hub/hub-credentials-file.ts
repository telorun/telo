/**
 * `hub-credentials.json`, in telo's per-user directory: the API key of every hub
 * this machine is signed in to. A file of its own, because an older telo
 * rewrites the other credential files whole and would drop what it does not
 * know; what this telo does not know in it survives a rewrite.
 */
import { normalizeAddress } from "@telorun/service-address";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { writeFileAtomically } from "../atomic-file.js";
import { isSendableKey } from "./hub-sendable-key.js";
import { userAppDirectory } from "../desktop/desktop-app-directory.js";
import { LockFileBusy, takeLockFile } from "../lock-file.js";

export const HUB_CREDENTIALS_FILE = "hub-credentials.json";
export const HUB_CREDENTIALS_VERSION = 1;

export interface HubSignIn {
  readonly apiKey: string;
  /** The key's public id, which the hub's operator revokes it by. */
  readonly keyId: string;
  /** RFC 3339; null when the key does not end. */
  readonly expiresAt: string | null;
  readonly signedInAt: string;
}

export interface HubCredentialsDocument {
  readonly version: typeof HUB_CREDENTIALS_VERSION;
  /** By hub address. */
  readonly hubs: Readonly<Record<string, HubSignIn>>;
}

const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 30_000;

export class HubCredentialsFile {
  readonly file: string;
  readonly lock: string;

  constructor(readonly directory: string) {
    this.file = path.join(directory, HUB_CREDENTIALS_FILE);
    this.lock = `${this.file}.lock`;
  }

  /** The store of this user; `null` where there is no per-user directory. */
  static forUser(env: NodeJS.ProcessEnv): HubCredentialsFile | null {
    const directory = userAppDirectory("telo", { env });
    return directory === null ? null : new HubCredentialsFile(directory);
  }

  /** The document as the file holds it; an empty one when there is none. Throws naming the file. */
  async read(): Promise<HubCredentialsDocument> {
    let text: string;
    try {
      text = await fsp.readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: HUB_CREDENTIALS_VERSION, hubs: {} };
      throw new Error(`cannot read ${this.file}: ${(error as Error).message}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // The parser's message quotes the text, which holds keys.
      throw new Error(`${this.file} is not valid JSON; fix or delete it`);
    }
    return checkDocument(parsed, this.file);
  }

  /** Changes the document under its lock: read again, `change` applied, written 0600 in a 0700 directory. */
  async update(change: (document: HubCredentialsDocument) => HubCredentialsDocument, signal?: AbortSignal): Promise<void> {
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
      const document = change(await this.read());
      await writeFileAtomically(this.file, `${JSON.stringify(document, null, 2)}\n`, { lock, mode: 0o600 });
    } finally {
      await lock.release();
    }
  }
}

function checkDocument(value: unknown, file: string): HubCredentialsDocument {
  const refuse = (what: string): never => {
    throw new Error(`${file} ${what}; fix or delete it`);
  };
  if (!isObject(value)) return refuse("must hold an object");
  if (value.version !== HUB_CREDENTIALS_VERSION) {
    return refuse(
      typeof value.version === "number" && value.version > HUB_CREDENTIALS_VERSION
        ? `was written by a newer telo (version ${value.version}; this telo reads ${HUB_CREDENTIALS_VERSION})`
        : `has no version this telo reads (${HUB_CREDENTIALS_VERSION})`,
    );
  }
  if (!isObject(value.hubs)) return refuse("has no hubs object");
  for (const [address, signIn] of Object.entries(value.hubs)) {
    let spelled: string;
    try {
      spelled = normalizeAddress(address);
    } catch {
      return refuse("holds a sign-in under text that is no hub address");
    }
    if (spelled !== address) return refuse(`holds a sign-in under an address not spelled as '${spelled}'`);
    if (
      !isObject(signIn) ||
      typeof signIn.apiKey !== "string" ||
      !isSendableKey(signIn.apiKey) ||
      typeof signIn.keyId !== "string" ||
      typeof signIn.signedInAt !== "string" ||
      (signIn.expiresAt !== null && typeof signIn.expiresAt !== "string")
    ) {
      return refuse(`holds a sign-in for ${address} that is not { apiKey, keyId, expiresAt, signedInAt }`);
    }
  }
  return value as unknown as HubCredentialsDocument;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
