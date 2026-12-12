import type { InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface RegistryFront {
  /** `127.0.0.1:<port>` */
  host: string;
  close(): Promise<void>;
}

/** A server in front of `upstream` that answers what `answer` takes and relays everything else:
 *  the replies no working registry gives (a refusal, bytes that are not their digest's). */
export async function startRegistryFront(
  upstream: InMemoryRegistry,
  answer: (url: URL) => Response | undefined,
): Promise<RegistryFront> {
  const server = http.createServer((req, res) => {
    void (async () => {
      const reply =
        answer(new URL(req.url ?? "/", "http://front")) ??
        (await fetch(`http://${upstream.host}${req.url}`, { method: req.method }));
      const headers: Record<string, string> = {};
      for (const name of ["content-type", "docker-content-digest", "link"]) {
        const value = reply.headers.get(name);
        if (value) headers[name] = value;
      }
      res.writeHead(reply.status, headers).end(req.method === "HEAD" ? undefined : Buffer.from(await reply.arrayBuffer()));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
