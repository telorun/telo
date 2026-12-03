import { createHash } from "node:crypto";
import { encodeBase64Url, keyPairFromSeed, type Ed25519KeyPair } from "../src/index.js";

/** The committed TEST keys: each seed is the SHA-256 of a label, so anyone can re-derive it. */
export function testKey(label: string): Ed25519KeyPair {
  return keyPairFromSeed(encodeBase64Url(createHash("sha256").update(`telo-release-signature-test/${label}`).digest()));
}
