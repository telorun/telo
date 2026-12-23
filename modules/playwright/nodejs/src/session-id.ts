import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const LENGTH = 22;

/** `pws_` and 22 base-62 characters. */
export const SESSION_ID_PATTERN = "^pws_[0-9A-Za-z]{22}$";

const sessionId = new RegExp(SESSION_ID_PATTERN);

/** A new browser session id: 131 random bits. Whoever holds it may drive the session. */
export function mintSessionId(): string {
  let id = "";
  while (id.length < LENGTH) {
    for (const byte of randomBytes(LENGTH)) {
      // 248 is the largest multiple of 62 in a byte: past it a character would be likelier.
      if (byte < 248 && id.length < LENGTH) id += ALPHABET[byte % 62];
    }
  }
  return `pws_${id}`;
}

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && sessionId.test(value);
}

/** What names a session where its id must not be read: a journal key, a request path, a
 *  log. The lowercase hexadecimal SHA-256 of the id. */
export function sessionDigest(session: string): string {
  return createHash("sha256").update(session).digest("hex");
}
