import { SignJWT, type JWK, type JWTPayload } from "jose";
import type { SigningKey } from "./key-set-contract.js";

export interface SignHeader {
  /** The `typ` header; `JWT` when omitted. */
  type?: string;
  /** The signer's public key, embedded as the `jwk` header. */
  jwk?: JWK;
}

/** Signs `payload` as a compact JWS JWT with a key the caller has already read. */
export async function signToken(signer: SigningKey, payload: JWTPayload, header: SignHeader = {}): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({
      alg: signer.alg,
      kid: signer.kid,
      typ: header.type ?? "JWT",
      ...(header.jwk ? { jwk: header.jwk } : {}),
    })
    .sign(signer.key);
}
