import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, KeyObject } from "node:crypto";
import { decodeBase64Url, encodeBase64Url } from "./base64url.js";
import { invalid } from "./errors.js";

// DER prefixes wrapping a raw Ed25519 key: SubjectPublicKeyInfo and PKCS#8 (RFC 8410).
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** A key pair as the tools hold it: both halves unpadded base64url over the raw 32 bytes. */
export interface Ed25519KeyPair {
  keyid: string;
  publicKey: string;
  /** The 32-byte seed (RFC 8032 private key). */
  privateKey: string;
}

/** The lowercase hex SHA-256 of the raw 32-byte public key. */
export function keyIdOf(publicKey: string): string {
  return createHash("sha256").update(rawPublicKey(publicKey)).digest("hex");
}

export function rawPublicKey(publicKey: string): Uint8Array {
  const raw = decodeBase64Url(publicKey, "A public key");
  if (raw.length !== 32) throw invalid("A public key is not 32 bytes.");
  return raw;
}

export function publicKeyObject(publicKey: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, rawPublicKey(publicKey)]), format: "der", type: "spki" });
}

export function privateKeyObject(privateKey: string): KeyObject {
  const seed = decodeBase64Url(privateKey, "A private key");
  if (seed.length !== 32) throw invalid("A private key is not a 32-byte seed.");
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
}

export function generateKeyPair(): Ed25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = encodeBase64Url(publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_PREFIX.length));
  const seed = encodeBase64Url(privateKey.export({ format: "der", type: "pkcs8" }).subarray(PKCS8_PREFIX.length));
  return { keyid: keyIdOf(pub), publicKey: pub, privateKey: seed };
}

/** The key pair of a seed, for tests and vectors. */
export function keyPairFromSeed(privateKey: string): Ed25519KeyPair {
  const object = privateKeyObject(privateKey);
  const publicKey = encodeBase64Url(createPublicKey(object).export({ format: "der", type: "spki" }).subarray(SPKI_PREFIX.length));
  return { keyid: keyIdOf(publicKey), publicKey, privateKey };
}
