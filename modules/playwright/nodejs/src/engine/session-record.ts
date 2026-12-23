import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { decodeTypedFrame, encodeTypedFrame, withoutAbsentMembers } from "@telorun/sdk";
import type { OperationName } from "../operation-contract.js";
import type { ResolvedSessionOptions } from "./session-options.js";

/** What a session's journal key holds, one encrypted entry each. */
export type SessionRecord = OpenRecord | StepRecord | OutcomeRecord | DivergenceRecord;

export interface OpenRecord {
  type: "open";
  options: ResolvedSessionOptions;
  /** Epoch milliseconds: what `absoluteLifetime` counts from. */
  openedAt: number;
  /** The host's declared name and its browser engine: another host never replays the session. */
  host: string;
  engine: string;
}

/** Written before the step acts, its references already locators. */
export interface StepRecord {
  type: "step";
  operation: OperationName;
  inputs: Record<string, unknown>;
  timeoutMs: number;
}

/** How the step recorded under the id `step` ended: it `failed`, was `withdrawn` before
 *  it acted, or `succeeded` — written only while the step is the last record, since the
 *  next step's record says as much. */
export interface OutcomeRecord {
  type: "outcome";
  step: number;
  outcome: "failed" | "withdrawn" | "succeeded";
}

/** Why the session diverged; last on its key. */
export interface DivergenceRecord {
  type: "divergence";
  step: number;
  operation: OperationName;
  cause: string;
}

export const ENCRYPTION_KEY_BYTES = 32;

const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM over each record, bound to the session's digest. */
export class RecordCipher {
  private readonly key: Uint8Array;

  constructor(key: Uint8Array) {
    if (key.length !== ENCRYPTION_KEY_BYTES) {
      throw new Error(`The browser session encryption key must be ${ENCRYPTION_KEY_BYTES} bytes, got ${key.length}.`);
    }
    this.key = Uint8Array.from(key);
  }

  seal(digest: string, record: SessionRecord): string {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce).setAAD(Buffer.from(digest));
    const text = encodeTypedFrame(withoutAbsentMembers(record));
    const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([Uint8Array.of(VERSION), nonce, sealed, cipher.getAuthTag()]).toString("base64");
  }

  /** Throws when the entry was not sealed with this key for this session. */
  unseal(digest: string, entry: unknown): SessionRecord {
    const bytes = Buffer.from(typeof entry === "string" ? entry : "", "base64");
    if (bytes[0] !== VERSION || bytes.length < 1 + NONCE_BYTES + TAG_BYTES) {
      throw new Error("The entry is not a browser session record this version reads.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, bytes.subarray(1, 1 + NONCE_BYTES), {
      authTagLength: TAG_BYTES,
    })
      .setAAD(Buffer.from(digest))
      .setAuthTag(bytes.subarray(-TAG_BYTES));
    const text = Buffer.concat([decipher.update(bytes.subarray(1 + NONCE_BYTES, -TAG_BYTES)), decipher.final()]);
    return decodeTypedFrame(text.toString("utf8")) as SessionRecord;
  }
}
