import { egressDenialOf } from "@telorun/egress-policy";

/** Sends one request and answers its reply, whatever its status; rejects only when
 *  no reply was had. `purpose` tells the registry from its token service. */
export type OciRequest = (
  url: string,
  init: RequestInit,
  purpose: "registry" | "token",
) => Promise<Response>;

/** A request that reached no host. An egress refusal is never one. */
export class OciUnreachableError extends Error {
  constructor(
    readonly url: string,
    cause: unknown,
  ) {
    super(`OCI ${new URL(url).host} cannot be reached for ${url}: ${deepestMessage(cause)}`, { cause });
    this.name = "OciUnreachableError";
  }
}

function deepestMessage(error: unknown): string {
  let current = error;
  let message = String(error);
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    if (current.message) message = current.message;
    current = current.cause;
  }
  return message;
}

/** An {@link OciRequest} sent with `fetchImpl`: a failure to reach a host is an
 *  {@link OciUnreachableError}, an egress refusal is thrown as it is. */
export function fetchRequest(fetchImpl: typeof fetch): OciRequest {
  return async (url, init) => {
    try {
      return await fetchImpl(url, init);
    } catch (error) {
      throw egressDenialOf(error) ?? new OciUnreachableError(url, error);
    }
  };
}
