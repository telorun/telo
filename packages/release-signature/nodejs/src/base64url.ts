import { ReleaseSignatureError } from "./errors.js";

/** Unpadded base64url, the one encoding of keys, signatures and payloads. */
export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Strict decode: only the unpadded base64url alphabet, canonical trailing bits. */
export function decodeBase64Url(text: string, what: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    throw new ReleaseSignatureError("release_signature_invalid", `${what} is not unpadded base64url.`);
  }
  const bytes = Buffer.from(text, "base64url");
  if (bytes.toString("base64url") !== text) {
    throw new ReleaseSignatureError("release_signature_invalid", `${what} is not canonical base64url.`);
  }
  return new Uint8Array(bytes);
}
