import { createHash, sign as edSign, verify as edVerify } from "node:crypto";
import { decodeBase64Url, encodeBase64Url } from "./base64url.js";
import { invalid, ReleaseSignatureError } from "./errors.js";
import { privateKeyObject, publicKeyObject } from "./keys.js";

export interface DsseSignature {
  keyid: string;
  /** Unpadded base64url. */
  sig: string;
}

/** A DSSE envelope; `payload` is unpadded base64url of the exact signed bytes. */
export interface DsseEnvelope {
  payloadType: string;
  payload: string;
  signatures: DsseSignature[];
}

/** DSSE v1 pre-authentication encoding: `DSSEv1 <len(type)> <type> <len(body)> <body>`. */
export function pae(payloadType: string, payload: Uint8Array): Uint8Array {
  const type = new TextEncoder().encode(payloadType);
  const head = new TextEncoder().encode(`DSSEv1 ${type.length} `);
  const middle = new TextEncoder().encode(` ${payload.length} `);
  const out = new Uint8Array(head.length + type.length + middle.length + payload.length);
  out.set(head, 0);
  out.set(type, head.length);
  out.set(middle, head.length + type.length);
  out.set(payload, head.length + type.length + middle.length);
  return out;
}

/** An envelope file's text or bytes, or the JSON already parsed. */
export type EnvelopeInput = string | Uint8Array | object;

export function envelopeOf(input: EnvelopeInput, what: string): DsseEnvelope {
  let value: unknown = input;
  if (typeof input === "string" || input instanceof Uint8Array) {
    try {
      value = JSON.parse(typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input));
    } catch {
      throw invalid(`${what} is not JSON.`);
    }
  }
  return parseEnvelope(value);
}

/** The payload as JSON, held to `type`. */
export function payloadJson(envelope: DsseEnvelope, type: string, what: string): unknown {
  if (envelope.payloadType !== type) throw invalid(`${what} has payload type ${JSON.stringify(envelope.payloadType)}, not ${type}.`);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(envelopePayload(envelope)));
  } catch (error) {
    if (error instanceof ReleaseSignatureError) throw error;
    throw invalid(`${what}'s payload is not JSON.`);
  }
}

/** `sha256:<hex>` over the exact payload bytes: how a closed key lists a release. */
export function payloadDigest(envelope: DsseEnvelope): string {
  return `sha256:${createHash("sha256").update(envelopePayload(envelope)).digest("hex")}`;
}

/** The envelope's shape, checked, and nothing else about it. */
export function parseEnvelope(value: unknown): DsseEnvelope {
  const object = value as Record<string, unknown> | null;
  if (typeof object !== "object" || object === null || Array.isArray(object)) throw invalid("An envelope is not an object.");
  if (typeof object.payloadType !== "string" || typeof object.payload !== "string") {
    throw invalid("An envelope lacks its payloadType or payload.");
  }
  if (!Array.isArray(object.signatures)) throw invalid("An envelope lacks its signatures.");
  const signatures = object.signatures.map((raw: unknown): DsseSignature => {
    const entry = raw as Record<string, unknown> | null;
    if (typeof entry !== "object" || entry === null || typeof entry.keyid !== "string" || typeof entry.sig !== "string") {
      throw invalid("A signature lacks its keyid or sig.");
    }
    return { keyid: entry.keyid, sig: entry.sig };
  });
  return { payloadType: object.payloadType, payload: object.payload, signatures };
}

export function envelopePayload(envelope: DsseEnvelope): Uint8Array {
  return decodeBase64Url(envelope.payload, "An envelope's payload");
}

/** Signs `payload` as it is, never canonicalized. */
export function signEnvelope(payloadType: string, payload: Uint8Array, signer: { keyid: string; privateKey: string }): DsseEnvelope {
  const signature = edSign(null, pae(payloadType, payload), privateKeyObject(signer.privateKey));
  return {
    payloadType,
    payload: encodeBase64Url(payload),
    signatures: [{ keyid: signer.keyid, sig: encodeBase64Url(signature) }],
  };
}

/**
 * Whether one signature of the envelope by one of `keys` (`keyid` to public key) verifies over the
 * PAE of its payload type and payload. Signatures of unknown keys are skipped; one valid suffices.
 */
export function verifiedBy(envelope: DsseEnvelope, keys: ReadonlyMap<string, string>): string | null {
  const message = pae(envelope.payloadType, envelopePayload(envelope));
  for (const signature of envelope.signatures) {
    const publicKey = keys.get(signature.keyid);
    if (publicKey === undefined) continue;
    let sig: Uint8Array;
    try {
      sig = decodeBase64Url(signature.sig, "A signature");
    } catch {
      continue;
    }
    if (sig.length === 64 && edVerify(null, message, publicKeyObject(publicKey), sig)) return signature.keyid;
  }
  return null;
}
