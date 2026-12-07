import { controlPlaneAddress } from "./address";

/**
 * The one host a deploy-protocol token (§3.2) is for: `<prefix><base64url>`
 * of `{ "address", "ca"?, "secret" }`. A token is sent to no other host, a
 * refresh token to no other issuer. Null when `token` is not of that kind or
 * does not read.
 */
export function tokenAddress(token: string, prefix: string): string | null {
  if (!token.startsWith(prefix)) return null;
  const encoded = token.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  let text: string;
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const address = (body as Record<string, unknown>).address;
  return typeof address === "string" && controlPlaneAddress(address) === address ? address : null;
}
