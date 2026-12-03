import { payloadDigest, signEnvelope, type DsseEnvelope, type EnvelopeInput } from "./dsse.js";
import { EMBEDDED_RELEASE_KEYS } from "./embedded-release-keys.js";
import { invalid } from "./errors.js";
import {
  RELEASE_KEYS_PAYLOAD_TYPE,
  RELEASE_PAYLOAD_TYPE,
  validateReleaseKeysPayload,
  validateReleasePayload,
  type ReleaseKey,
  type ReleaseKeysPayload,
  type ReleasePayload,
} from "./payloads.js";
import { currentReleaseKeys } from "./release-keys.js";
import { verifyRelease } from "./verify.js";

export interface Signer {
  keyid: string;
  /** Unpadded base64url of the 32-byte seed. */
  privateKey: string;
}

/** What a release signature is held to before it leaves; this build's own unless a test supplies another. */
export interface SigningTrust {
  /** The committed `release-keys.dsse.json`. */
  keys?: EnvelopeInput;
  roots?: readonly ReleaseKey[];
}

/**
 * Signs a release payload with a release key. The payload is validated, the key must be an open
 * entry of the committed keys file, and the result is verified before it is answered.
 */
export function signRelease(payload: ReleasePayload, signer: Signer, trust: SigningTrust = {}): DsseEnvelope {
  validateReleasePayload(payload);
  const keys = currentReleaseKeys({
    embedded: trust.keys ?? EMBEDDED_RELEASE_KEYS,
    ...(trust.roots === undefined ? {} : { roots: trust.roots }),
  });
  const listed = keys.keys.keys.find((key) => key.keyid === signer.keyid);
  if (listed === undefined || listed.releases !== undefined) {
    throw invalid(`The key ${signer.keyid} is ${listed === undefined ? "not listed" : "closed"} in the release keys version ${keys.keys.version}, so it signs nothing. List it as an open key first.`);
  }
  const envelope = signEnvelope(RELEASE_PAYLOAD_TYPE, new TextEncoder().encode(JSON.stringify(payload)), signer);
  verifyRelease({ keys, release: envelope, expected: { product: payload.product, version: payload.version } });
  return envelope;
}

/** One row of `signed-releases.json`: a release as a closed key would have to list it. */
export interface SignedRelease {
  product: ReleasePayload["product"];
  version: string;
  keyid: string;
  /** The payload digest. */
  payload: string;
}

export function signedRelease(payload: ReleasePayload, envelope: DsseEnvelope): SignedRelease {
  return { product: payload.product, version: payload.version, keyid: envelope.signatures[0]!.keyid, payload: payloadDigest(envelope) };
}

/** Signs a keys payload with a root. */
export function signReleaseKeys(payload: ReleaseKeysPayload, root: Signer): DsseEnvelope {
  validateReleaseKeysPayload(payload);
  return signEnvelope(RELEASE_KEYS_PAYLOAD_TYPE, new TextEncoder().encode(JSON.stringify(payload)), root);
}

/** The text of an envelope file, `release.dsse.json` or `release-keys.dsse.json`. */
export function serializeEnvelope(envelope: DsseEnvelope): string {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}
