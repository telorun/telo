import { createHash } from "node:crypto";
import { envelopeOf, payloadDigest, payloadJson, verifiedBy, type EnvelopeInput } from "./dsse.js";
import { invalid, ReleaseSignatureError } from "./errors.js";
import { RELEASE_PAYLOAD_TYPE, validateReleasePayload, type ReleaseFile, type ReleasePayload, type ReleaseProduct } from "./payloads.js";
import type { CurrentReleaseKeys } from "./release-keys.js";
import { compareSemver } from "./semver.js";

export interface VerifyReleaseOptions {
  /** What `currentReleaseKeys` answered for the envelope attached to this release. */
  keys: CurrentReleaseKeys;
  /** `release.dsse.json`. */
  release: EnvelopeInput;
  /** The product and exact version asked for. */
  expected: { product: ReleaseProduct; version: string };
}

export interface VerifiedRelease {
  release: ReleasePayload;
  /** The version of the keys set it verified under. */
  keysVersion: number;
  /** The release key that signed. */
  signedBy: string;
}

/**
 * Verifies a release under the current keys set: by one listed key, open or closed over this very
 * payload; then the product and version as asked. Hashes of what is then fetched are checked with
 * `checkReleaseFile` before the bytes are used.
 */
export function verifyRelease(options: VerifyReleaseOptions): VerifiedRelease {
  const { keys } = options.keys;
  const envelope = envelopeOf(options.release, "The release envelope");
  const digest = payloadDigest(envelope);
  const trusted = keys.keys.filter((key) => key.releases === undefined || key.releases.includes(digest));
  const signedBy = verifiedBy(envelope, new Map(trusted.map((key) => [key.keyid, key.publicKey])));
  if (signedBy === null) {
    const signers = [...new Set(envelope.signatures.map((signature) => signature.keyid))];
    throw invalid(
      signers.length === 0
        ? `The release envelope is not signed. The release keys in force are version ${keys.version}.`
        : `The release envelope is signed by ${signers.map((keyid) => keySays(keyid, keys.keys, digest)).join(", ")}; the release keys version ${keys.version} does not trust it for this release.`,
    );
  }
  const release = validateReleasePayload(payloadJson(envelope, RELEASE_PAYLOAD_TYPE, "The release envelope"));
  if (release.product !== options.expected.product) {
    throw invalid(`The release is for ${release.product}, not ${options.expected.product}.`);
  }
  if (release.version !== options.expected.version) {
    throw invalid(`The release is version ${release.version}, not ${options.expected.version}.`);
  }
  return { release, keysVersion: keys.version, signedBy };
}

/** A signer as a refusal names it. A `keyid` is the envelope's own text, unverified. */
function keySays(keyid: string, keys: CurrentReleaseKeys["keys"]["keys"], digest: string): string {
  const name = /^[0-9a-f]{64}$/.test(keyid) ? keyid : "a key with no valid id";
  const listed = keys.find((key) => key.keyid === keyid);
  if (listed === undefined) return `${name} (not listed)`;
  return listed.releases !== undefined && !listed.releases.includes(digest) ? `${name} (closed, and not for ${digest})` : `${name} (the signature does not verify)`;
}

/**
 * Never backwards: SemVer precedence of `candidate` against the version running. Lower is refused as
 * `release_older`; equal is `"same"`, a no-op.
 */
export function decideVersion(input: { running: string | null; candidate: string }): "newer" | "same" {
  if (input.running === null) return "newer";
  const order = compareSemver(input.candidate, input.running);
  if (order < 0) throw new ReleaseSignatureError("release_older", `Version ${input.candidate} is older than the running ${input.running}.`);
  return order === 0 ? "same" : "newer";
}

/** Holds a file's bytes to the size and hash the signed release lists; feed chunks to `update`, then `finish`. */
export function releaseFileCheck(file: ReleaseFile): { update(chunk: Uint8Array): void; finish(): void } {
  const hash = createHash("sha256");
  let bytes = 0;
  return {
    update(chunk) {
      bytes += chunk.length;
      hash.update(chunk);
    },
    finish() {
      if (bytes !== file.bytes) throw invalid(`${file.name} is ${bytes} bytes, not the signed ${file.bytes}.`);
      if (hash.digest("hex") !== file.sha256) throw invalid(`${file.name} does not match its signed SHA-256.`);
    },
  };
}

export function checkReleaseFile(file: ReleaseFile, bytes: Uint8Array): void {
  const check = releaseFileCheck(file);
  check.update(bytes);
  check.finish();
}
