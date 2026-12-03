import { normalizeAddress } from "./address.js";
import { decodeBase64url } from "./base64url.js";

/** Where a host whose tokens carry a `ca` answers its certificates, below its address's origin. */
export const CERTIFICATES_PATH = "/.well-known/telo-ca.pem";
/** What a client reads of that file. */
export const MAX_CERTIFICATES_BYTES = 64 * 1024;

const BEGIN = "-----BEGIN CERTIFICATE-----";
const END = "-----END CERTIFICATE-----";

/** Where the certificates of the host at `address` are fetched, with no credential and unverified. */
export function certificatesUrl(address: string): string {
  return `${new URL(normalizeAddress(address)).origin}${CERTIFICATES_PATH}`;
}

/**
 * The certificates (DER) of a PEM file, in order: a client takes the one whose SHA-256 is its token's
 * `ca`. `null` for a file that is too large, holds none, or holds one that does not read. Text outside
 * the certificates is passed over.
 */
export function readCertificates(pem: string): Uint8Array[] | null {
  if (new TextEncoder().encode(pem).length > MAX_CERTIFICATES_BYTES) return null;
  const certificates: Uint8Array[] = [];
  let rest = pem;
  for (;;) {
    const begin = rest.indexOf(BEGIN);
    if (begin === -1) break;
    const end = rest.indexOf(END, begin + BEGIN.length);
    if (end === -1) return null;
    const bytes = decodeBase64(rest.slice(begin + BEGIN.length, end).replace(/[ \t\r\n]/g, ""));
    if (bytes === null || bytes.length === 0) return null;
    certificates.push(bytes);
    rest = rest.slice(end + END.length);
  }
  return certificates.length > 0 ? certificates : null;
}

/** Padded base64 of the standard alphabet, written the one way. */
function decodeBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || /[-_]/.test(text)) return null;
  return decodeBase64url(text.replace(/={1,2}$/, "").replaceAll("+", "-").replaceAll("/", "_"));
}
