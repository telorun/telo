import { Readable } from "node:stream";
import type { ControlPlane } from "./control-plane-client.js";
import { openRequest } from "./control-plane-wire.js";
import type { ReleaseMirror } from "./release-places.js";

/**
 * A control plane's copy of telo's releases (`teloVersions`), asked over the same trust and
 * credential its other requests carry: the credential goes to its own origin alone, a pinned
 * authority is the only root, and a redirect is an answer. What it serves is verified by the release
 * signature before use.
 */
export function releaseMirrorOf(controlPlane: ControlPlane): ReleaseMirror {
  const { origin } = new URL(controlPlane.address);
  const fetchOverWire = async (input: Parameters<typeof fetch>[0], init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => (headers[name] = value));
    if (new URL(url).origin === origin) Object.assign(headers, controlPlane.credential.headers(method, url));
    const answer = await openRequest({
      method,
      url,
      headers,
      ...(controlPlane.host.ca !== undefined && new URL(url).origin === origin ? { ca: controlPlane.host.ca } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
    });
    const responseHeaders = new Headers();
    for (const name of ["content-type", "content-length", "docker-content-digest", "www-authenticate", "location", "retry-after"]) {
      const value = answer.header(name);
      if (value !== null) responseHeaders.set(name, value);
    }
    const body = method === "HEAD" || answer.status === 204 || answer.status === 304 ? null : (Readable.toWeb(answer.body) as unknown as ReadableStream<Uint8Array>);
    if (body === null) answer.body.resume();
    return new Response(body, { status: answer.status, headers: responseHeaders });
  };
  return { url: controlPlane.address, headers: () => ({}), fetch: fetchOverWire as typeof fetch };
}
