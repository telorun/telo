import type { HttpClient } from "@telorun/http-client";

/** Whether a credential may go through `client`: only one that says it names no origin is refused.
 *  A client of an older `http-client` does not say, and its send decides. */
export function takesCredential(client: HttpClient): boolean {
  return client.namesOrigin !== false;
}
