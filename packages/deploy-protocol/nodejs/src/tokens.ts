import { normalizeAddress } from "./address.js";
import { decodeBase64url, encodeBase64url } from "./base64url.js";

/** The prefixes of what a control plane issues, by what each is for. */
export const TOKEN_PREFIXES = { deploy: "tdt_", enrollment: "tet_", "sign-in-code": "tsc_", invite: "tin_", refresh: "trt_", "project-invitation": "tpi_" } as const;

export type TokenKind = keyof typeof TOKEN_PREFIXES;

/** What a token says. */
export interface TokenContent {
  readonly kind: TokenKind;
  /** The one control plane it is sent to, normalized. */
  readonly address: string;
  /** SHA-256 of that host's CA certificate (DER), lowercase hex, for one no public CA vouches for. */
  readonly ca?: string;
  /** 32 random bytes, unpadded base64url. */
  readonly secret: string;
}

/** Text that is no token. The message never quotes it. */
export class TokenError extends Error {
  readonly code = "token_invalid";
}

const MAX_LENGTH = 4096;

export function encodeToken(content: TokenContent): string {
  checkSecret(content.secret);
  checkCa(content.ca);
  const { address, ca, secret } = { ...content, address: normalizeAddress(content.address) };
  const json = JSON.stringify(ca === undefined ? { address, secret } : { address, ca, secret });
  return TOKEN_PREFIXES[content.kind] + encodeBase64url(new TextEncoder().encode(json));
}

export function decodeToken(text: string): TokenContent {
  if (text.length > MAX_LENGTH) throw new TokenError("the token is too long");
  const kind = (Object.keys(TOKEN_PREFIXES) as TokenKind[]).find((name) => text.startsWith(TOKEN_PREFIXES[name]));
  if (kind === undefined) throw new TokenError(`the token starts with none of ${Object.values(TOKEN_PREFIXES).join(", ")}`);
  const bytes = decodeBase64url(text.slice(TOKEN_PREFIXES[kind].length));
  if (bytes === null) throw new TokenError("the token is not unpadded base64url after its prefix; it may be cut short");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    throw new TokenError("the token does not hold a JSON document; it may be cut short");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TokenError("the token does not hold an object");
  const { address, ca, secret } = value as Record<string, unknown>;
  if (typeof address !== "string") throw new TokenError("the token names no address");
  let normalized: string;
  try {
    normalized = normalizeAddress(address);
  } catch {
    throw new TokenError("the token's address is not a control plane's");
  }
  if (normalized !== address) throw new TokenError("the token's address is not normalized");
  checkCa(ca);
  checkSecret(secret);
  return { kind, address, ...(ca === undefined ? {} : { ca }), secret };
}

function checkCa(ca: unknown): asserts ca is string | undefined {
  if (ca !== undefined && (typeof ca !== "string" || !/^[0-9a-f]{64}$/.test(ca))) throw new TokenError("the token's CA fingerprint is not 64 lowercase hex digits");
}

function checkSecret(secret: unknown): asserts secret is string {
  if (typeof secret !== "string" || decodeBase64url(secret)?.length !== 32) throw new TokenError("the token's secret is not 32 bytes of unpadded base64url");
}

/**
 * The tokens of a variable that may hold several, separated by whitespace, each with what it says.
 * Two of one kind for one address are refused: which to send would be a guess.
 */
export function decodeTokens(text: string): readonly { readonly token: string; readonly content: TokenContent }[] {
  const decoded = text.split(/\s+/).filter(Boolean).map((token) => ({ token, content: decodeToken(token) }));
  const seen = new Set<string>();
  for (const { content } of decoded) {
    const key = `${content.kind} ${content.address}`;
    if (seen.has(key)) throw new TokenError(`two ${content.kind} tokens are for ${content.address}`);
    seen.add(key);
  }
  return decoded;
}
