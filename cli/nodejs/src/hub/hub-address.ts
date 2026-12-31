/**
 * Which hub a command talks to, and how its address is spelled.
 */
import { InvalidAddressError, normalizeAddress } from "@telorun/service-address";

export const DEFAULT_HUB_URL = "https://telo.sh";

/**
 * The hub of a command that names none itself: `--hub-url` or the command's
 * argument (`explicit`), else `TELO_HUB_URL`, else the public hub. An empty
 * value counts as unset. The workspace file is never consulted here. Answered as
 * written: {@link parseHubAddress} judges the spelling.
 */
export function selectHubAddress(explicit: string | undefined, env: NodeJS.ProcessEnv): string {
  return explicit || env.TELO_HUB_URL || DEFAULT_HUB_URL;
}

/** A hub's address in its one spelling. */
export interface HubAddress {
  readonly address: string;
  /** False for plain http off this machine: the hub is reached anonymously only. */
  readonly takesKey: boolean;
}

/**
 * `text` as a hub address: https, or http. Plain http off loopback is a hub to
 * reach without a key; every other refusal of the address rule stands. Throws
 * {@link InvalidAddressError}, whose message quotes nothing of the text.
 */
export function parseHubAddress(text: string): HubAddress {
  try {
    return { address: normalizeAddress(text), takesKey: true };
  } catch (error) {
    if (!(error instanceof InvalidAddressError) || !/^http:/i.test(text)) throw error;
    // Judged by every other part of the rule, as the https address it would be.
    normalizeAddress(text.replace(/^http:/i, "https:"));
    const url = new URL(text);
    return { address: url.origin + url.pathname.replace(/\/$/, ""), takesKey: false };
  }
}
