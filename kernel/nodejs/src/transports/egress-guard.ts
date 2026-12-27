import { egressDenialOf } from "@telorun/egress-policy";
import { egressFetch } from "@telorun/oci-client";
import { isCancellationError, networkTimeout, networkUnreachable } from "@telorun/sdk";

import { hostEnv } from "../host-env.js";

export { EgressDeniedError, egressDenialOf } from "@telorun/egress-policy";

/** The `fetch` every module and artifact fetch is sent with, under the
 *  `TELO_EGRESS` policy: a refusal is an `EgressDeniedError`. Read through
 *  `hostEnv()`: a manifest binding `env: TELO_EGRESS` must not be able to switch
 *  this security control off. */
export const transportFetch = egressFetch(hostEnv);

/** The SDK's `fetchOrThrow` sent with `fetchImpl`: a failure to reach the host
 *  is `ERR_NETWORK_UNREACHABLE`, a timeout `ERR_NETWORK_TIMEOUT`, and an egress
 *  refusal neither — it is thrown as it is. */
export async function transportFetchOrThrow(
  url: string,
  init: RequestInit | undefined,
  context: { operation: string; setting?: string },
  fetchImpl: typeof fetch = transportFetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (err) {
    const denial = egressDenialOf(err);
    if (denial) throw denial;
    if (isCancellationError(err) || (err instanceof DOMException && err.name === "AbortError")) throw err;
    if (err instanceof DOMException && err.name === "TimeoutError") throw networkTimeout(url, context, err);
    throw networkUnreachable(err, url, context);
  }
}
