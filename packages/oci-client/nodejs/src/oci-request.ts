/** Sends one request and answers its reply, whatever its status; rejects only when
 *  no reply was had. `purpose` tells the registry from its token service. */
export type OciRequest = (
  url: string,
  init: RequestInit,
  purpose: "registry" | "token",
) => Promise<Response>;

/** A request that reached no host. */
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

/** Global `fetch`, its failure to reach a host told apart by type. */
export const fetchRequest: OciRequest = async (url, init) => {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new OciUnreachableError(url, error);
  }
};
