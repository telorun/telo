import { createHash } from "node:crypto";

/** A blob's OCI digest, `sha256:` + lowercase hex. */
export function blobDigest(bytes: Uint8Array): string {
  // codeql[js/insufficient-password-hash] the OCI content digest of a blob's or response's bytes; the credential only authorizes the request and is never hashed
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}
