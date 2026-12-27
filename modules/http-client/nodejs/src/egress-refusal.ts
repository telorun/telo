import { egressDenialOf } from "@telorun/egress-policy";

export const ERR_HTTP_EGRESS_DENIED = "ERR_HTTP_EGRESS_DENIED";

/** A destination behind a proxy that the client's `egress` names nowhere. Only the proxy resolves
 *  its name, so no address is known here. */
export class UnlistedProxiedHostError extends Error {
  constructor(host: string) {
    super(`'${host}' is reached through the proxy and no egress entry names it.`);
    this.name = "UnlistedProxiedHostError";
  }
}

/** The refusal in an error's cause chain, which `fetch` wraps: the address refused, undefined for a
 *  name only the proxy resolves. */
export function egressRefusalOf(err: unknown): { address?: string } | undefined {
  const denial = egressDenialOf(err);
  if (denial) return { address: denial.address };
  for (let at = err, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth++) {
    if (at instanceof UnlistedProxiedHostError) return {};
  }
  return undefined;
}
