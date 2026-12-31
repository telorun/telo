import { createHash } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import { OCI_MANIFEST_MEDIA_TYPE } from "./oci-client.js";

/** One request the registry received. `path` is the request target, query included. */
export interface RegistryRequest {
  method: string;
  path: string;
}

export interface InMemoryRegistryOptions {
  /** Challenge every `/v2/` request for a bearer token, answered at `/token`. */
  bearer?: boolean;
  /** What the token service answers instead of a token. Read with `bearer`. */
  tokenStatus?: number;
  /** Answer every `/v2/` request with this status, giving nothing out: after the
   *  token with `bearer`, at once without. */
  denyStatus?: 401 | 403;
}

/** An OCI distribution registry holding its content in memory, served over plain HTTP on
 *  `127.0.0.1` at a port of its choosing, so a client reaches it as it reaches any loopback
 *  registry. */
export interface InMemoryRegistry {
  /** `127.0.0.1:<port>`: what an `oci://` ref and a client name it as. */
  readonly host: string;
  /** Every request received so far, in order, the token route's included. */
  readonly requests: readonly RegistryRequest[];
  /** Stops serving: later requests meet a refused connection. */
  close(): Promise<void>;
}

const TOKEN = "in-memory-registry-token";
const DEFAULT_PAGE = 100;

interface StoredManifest {
  bytes: Buffer;
  contentType: string;
}

interface Repository {
  blobs: Map<string, Buffer>;
  manifests: Map<string, StoredManifest>;
  uploads: Map<string, true>;
}

const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Starts a registry on `127.0.0.1:0`. */
export async function startInMemoryRegistry(options: InMemoryRegistryOptions = {}): Promise<InMemoryRegistry> {
  const repositories = new Map<string, Repository>();
  const requests: RegistryRequest[] = [];
  let uploadSequence = 0;

  const repository = (name: string): Repository => {
    let held = repositories.get(name);
    if (!held) repositories.set(name, (held = { blobs: new Map(), manifests: new Map(), uploads: new Map() }));
    return held;
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        handle(req, res, Buffer.concat(chunks));
      } catch (error) {
        res.writeHead(500).end(String(error));
      }
    });
  });

  function handle(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): void {
    const method = req.method ?? "GET";
    const target = req.url ?? "/";
    requests.push({ method, path: target });
    const url = new URL(target, "http://registry");
    const send = (status: number, headers: Record<string, string | number> = {}, payload?: Buffer | string) => {
      res.writeHead(status, headers).end(method === "HEAD" ? undefined : payload);
    };
    const json = (value: unknown) =>
      send(200, { "content-type": "application/json" }, JSON.stringify(value));
    const path = url.pathname;

    if (options.bearer && path === "/token") {
      return options.tokenStatus === undefined ? json({ token: TOKEN }) : send(options.tokenStatus);
    }
    if (options.bearer && path.startsWith("/v2/") && req.headers.authorization !== `Bearer ${TOKEN}`) {
      return send(401, {
        "www-authenticate": `Bearer realm="http://${req.headers.host}/token",service="in-memory-registry"`,
      });
    }
    if (options.denyStatus !== undefined && path.startsWith("/v2")) return send(options.denyStatus);
    if (path === "/v2/" || path === "/v2") return json({});

    let match: RegExpMatchArray | null;
    if ((match = path.match(/^\/v2\/(.+)\/blobs\/uploads\/$/)) && method === "POST") {
      const id = `u${uploadSequence++}`;
      repository(match[1]).uploads.set(id, true);
      return send(202, { location: `/v2/${match[1]}/blobs/uploads/${id}` });
    }
    if ((match = path.match(/^\/v2\/(.+)\/blobs\/uploads\/([^/]+)$/)) && method === "PUT") {
      const held = repository(match[1]);
      if (!held.uploads.delete(match[2])) return send(404);
      const digest = url.searchParams.get("digest") ?? "";
      if (sha256(body) !== digest) return send(400, {}, "digest does not match the content");
      held.blobs.set(digest, body);
      return send(201, { location: `/v2/${match[1]}/blobs/${digest}`, "docker-content-digest": digest });
    }
    if ((match = path.match(/^\/v2\/(.+)\/blobs\/(sha256:[0-9a-f]+)$/)) && (method === "GET" || method === "HEAD")) {
      const blob = repositories.get(match[1])?.blobs.get(match[2]);
      if (!blob) return send(404);
      return send(200, { "content-length": blob.length, "docker-content-digest": match[2] }, blob);
    }
    if ((match = path.match(/^\/v2\/(.+)\/manifests\/([^/]+)$/))) {
      const [, name, reference] = match;
      if (method === "PUT") {
        const digest = sha256(body);
        if (reference.startsWith("sha256:") && reference !== digest) return send(400, {}, "digest does not match");
        const stored = {
          bytes: body,
          contentType: req.headers["content-type"] ?? OCI_MANIFEST_MEDIA_TYPE,
        };
        const held = repository(name);
        held.manifests.set(reference, stored);
        held.manifests.set(digest, stored);
        return send(201, { location: `/v2/${name}/manifests/${digest}`, "docker-content-digest": digest });
      }
      const stored = repositories.get(name)?.manifests.get(reference);
      if (!stored) return send(404);
      return send(
        200,
        {
          "content-type": stored.contentType,
          "content-length": stored.bytes.length,
          "docker-content-digest": sha256(stored.bytes),
        },
        stored.bytes,
      );
    }
    if ((match = path.match(/^\/v2\/(.+)\/tags\/list$/)) && method === "GET") {
      const held = repositories.get(match[1]);
      if (!held) return send(404);
      const all = [...held.manifests.keys()].filter((key) => !key.startsWith("sha256:")).sort();
      const last = url.searchParams.get("last");
      const size = Number(url.searchParams.get("n") ?? DEFAULT_PAGE);
      const rest = last === null ? all : all.filter((tag) => tag > last);
      const page = rest.slice(0, size);
      const link: Record<string, string> =
        rest.length > page.length
          ? { link: `</v2/${match[1]}/tags/list?last=${encodeURIComponent(page[page.length - 1])}&n=${size}>; rel="next"` }
          : {};
      return send(200, { "content-type": "application/json", ...link }, JSON.stringify({ name: match[1], tags: page }));
    }
    send(404);
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  let closing: Promise<void> | undefined;

  return {
    host: `127.0.0.1:${port}`,
    requests,
    close: () =>
      (closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      })),
  };
}
