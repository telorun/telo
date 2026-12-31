/**
 * Which key goes to which hub: `TELO_HUB_API_KEY`, else the sign-in this
 * machine keeps, else none. A key is looked up by the hub's exact address, after
 * the hub is chosen.
 */
import { InvalidAddressError, normalizeAddress } from "@telorun/service-address";
import type { HubCredentialsFile, HubSignIn } from "./hub-credentials-file.js";
import { HubError } from "./hub-error.js";
import { isSendableKey } from "./hub-sendable-key.js";

export const HUB_API_KEY_ENV = "TELO_HUB_API_KEY";

export type HubKey =
  | { readonly source: "environment"; readonly apiKey: string }
  | { readonly source: "sign-in"; readonly apiKey: string; readonly signIn: HubSignIn };

/**
 * `TELO_HUB_API_KEY` by address: `<address>=<key>` pairs separated by
 * whitespace. Throws `ERR_HUB_API_KEY_INVALID`, naming the pair by its position:
 * nothing of the variable is quoted, since any part of it may be a key.
 */
export function readHubApiKeys(env: NodeJS.ProcessEnv): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  const pairs = (env[HUB_API_KEY_ENV] ?? "").split(/\s+/).filter((pair) => pair !== "");
  for (const [index, pair] of pairs.entries()) {
    const refuse = (why: string): HubError =>
      new HubError("ERR_HUB_API_KEY_INVALID", `pair ${index + 1} of ${HUB_API_KEY_ENV} ${why}. Each is <address>=<key>.`);
    const at = pair.indexOf("=");
    if (at < 0) throw refuse("names no hub address");
    if (at === 0) throw refuse("has no address before '='");
    let address: string;
    try {
      address = normalizeAddress(pair.slice(0, at));
    } catch (error) {
      if (!(error instanceof InvalidAddressError)) throw error;
      throw refuse(`has no hub address before '=': ${error.message}`);
    }
    const key = pair.slice(at + 1);
    if (key === "") throw refuse("has no key after '='");
    if (!isSendableKey(key)) throw refuse("holds a key with a character no request can carry");
    if (keys.has(address)) throw refuse("names a hub an earlier pair names");
    keys.set(address, key);
  }
  return keys;
}

/**
 * The key for the hub at `address`, or `null`. The credential file is read only
 * when the environment holds none for it.
 */
export async function lookupHubKey(
  address: string,
  env: NodeJS.ProcessEnv,
  credentials: HubCredentialsFile | null,
): Promise<HubKey | null> {
  const fromEnvironment = readHubApiKeys(env).get(address);
  if (fromEnvironment !== undefined) return { source: "environment", apiKey: fromEnvironment };
  const signIn = credentials ? (await credentials.read()).hubs[address] : undefined;
  return signIn ? { source: "sign-in", apiKey: signIn.apiKey, signIn } : null;
}
