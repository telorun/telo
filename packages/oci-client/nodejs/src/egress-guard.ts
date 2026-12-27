import { EgressDeniedError, egressDenialOf, guardedFetch, PUBLIC_DESTINATIONS } from "@telorun/egress-policy";

import type { HostEnvironment } from "./host-environment.js";

const publicFetch = guardedFetch(PUBLIC_DESTINATIONS);

/**
 * A `fetch` following the `TELO_EGRESS` of `env`, read per call. Under `public-only` every
 * connection, a redirect's included, is judged on the address it opens to, and one to an address
 * that is not public is refused with an `EgressDeniedError` naming the variable; the connection is
 * direct, whatever proxy the environment names. Otherwise it is the global `fetch`, unrestricted.
 */
export function egressFetch(env: HostEnvironment): typeof fetch {
  return async (input, init) => {
    if ((env().TELO_EGRESS ?? "").toLowerCase() !== "public-only") return fetch(input, init);
    try {
      return await publicFetch(input, init);
    } catch (err) {
      const denial = egressDenialOf(err);
      throw denial ? namingTheVariable(denial) : err;
    }
  };
}

function namingTheVariable({ host, address, message }: EgressDeniedError): EgressDeniedError {
  return Object.assign(new EgressDeniedError(host, address), {
    message: `${message} TELO_EGRESS=public-only allows connections to public addresses only.`,
  });
}
