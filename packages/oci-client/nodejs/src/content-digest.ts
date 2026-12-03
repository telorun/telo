import { createHash } from "node:crypto";

/** A blob's OCI digest, `sha256:` + lowercase hex. */
export function blobDigest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}
