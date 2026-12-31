import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { DestinationList, guardedFetch } from "@telorun/egress-policy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  blobDigest,
  dockerCredentials,
  fetchRequest,
  OciClient,
  OciDigestMismatchError,
  OciUnreachableError,
  registryReplyOf,
  type OciClientOptions,
  type OciEndpoint,
} from "../src/index.js";

interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

interface Seen {
  method: string;
  url: string;
  authorization?: string;
}

let server: http.Server;
let host: string;
let answer: (request: Seen) => Answer;
let seen: Seen[];

beforeEach(async () => {
  seen = [];
  server = http.createServer((req, res) => {
    const request: Seen = { method: req.method ?? "", url: req.url ?? "" };
    if (req.headers.authorization) request.authorization = req.headers.authorization;
    seen.push(request);
    const { status, headers, body } = answer(request);
    res.writeHead(status, headers).end(req.method === "HEAD" ? undefined : body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const mirror = (extra: Partial<OciEndpoint> = {}): OciEndpoint => ({
  origin: `http://${host}`,
  prefix: "proxy",
  namespace: "registry.example:5000",
  ...extra,
});

function client(options: OciClientOptions = {}): OciClient {
  return new OciClient("registry.example:5000", "acme/tool", {
    endpoint: mirror(),
    credentials: async () => null,
    ...options,
  });
}

const BLOB = Buffer.from("the layer's bytes");
const NS = "ns=registry.example%3A5000";

describe("OciClient", () => {
  it("asks an endpoint under its prefix, naming the registry on every request", async () => {
    const manifest = JSON.stringify({ schemaVersion: 2, layers: [] });
    answer = ({ url }) =>
      url.includes("/manifests/")
        ? { status: 200, body: manifest }
        : url.includes("/blobs/")
          ? { status: 200, body: BLOB }
          : url.includes("last=")
            ? { status: 200, body: JSON.stringify({ tags: ["2.0.0"] }) }
            : {
                status: 200,
                body: JSON.stringify({ tags: ["1.0.0"] }),
                headers: {
                  link: `<https://registry.example:5000/v2/proxy/acme/tool/tags/list?n=1000&last=1.0.0&ns=other>; rel="next"`,
                },
              };
    const oci = client();

    expect(await oci.pullManifest("1.0.0")).toMatchObject({ schemaVersion: 2 });
    expect(await oci.headManifest("1.0.0")).toBe(blobDigest(Buffer.from(manifest)));
    expect(await oci.pullBlob(blobDigest(BLOB))).toEqual(BLOB);
    expect(await oci.listTags()).toEqual(["1.0.0", "2.0.0"]);
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET /v2/proxy/acme/tool/manifests/1.0.0?${NS}`,
      `HEAD /v2/proxy/acme/tool/manifests/1.0.0?${NS}`,
      `GET /v2/proxy/acme/tool/manifests/1.0.0?${NS}`,
      `GET /v2/proxy/acme/tool/blobs/${blobDigest(BLOB)}?${NS}`,
      `GET /v2/proxy/acme/tool/tags/list?n=1000&${NS}`,
      `GET /v2/proxy/acme/tool/tags/list?n=1000&last=1.0.0&${NS}`,
    ]);
  });

  it("answers a manifest as served, with its media type, and refuses one that is not the digest asked", async () => {
    // Spacing no serializer would reproduce: the bytes are what a digest names.
    const served = '{ "schemaVersion": 2,\n  "manifests": [] }';
    const type = "application/vnd.oci.image.index.v1+json";
    answer = () => ({ status: 200, body: served, headers: { "content-type": `${type}; charset=utf-8` } });
    const { bytes, digest, mediaType } = await client().pullManifestBytes(blobDigest(Buffer.from(served)));
    expect(Buffer.from(bytes).toString("utf8")).toBe(served);
    expect(digest).toBe(blobDigest(Buffer.from(served)));
    expect(mediaType).toBe(type);
    await expect(client().pullManifestBytes(blobDigest(Buffer.from("other")))).rejects.toBeInstanceOf(OciDigestMismatchError);
  });

  it("asks the registry itself over HTTPS with no namespace when no endpoint is given", async () => {
    const urls: string[] = [];
    const oci = new OciClient("registry.example", "acme/tool", {
      credentials: async () => null,
      request: async (url) => {
        urls.push(url);
        return new Response("{}");
      },
    });
    await oci.pullManifest("1.0.0");
    expect(urls).toEqual(["https://registry.example/v2/acme/tool/manifests/1.0.0"]);
  });

  it("answers a bearer challenge with a token got with the endpoint host's credentials", async () => {
    const asked: string[] = [];
    answer = ({ url, authorization }) => {
      if (url.startsWith("/token")) return { status: 200, body: JSON.stringify({ token: "granted" }) };
      if (authorization === "Bearer granted") return { status: 200, body: "{}" };
      return {
        status: 401,
        headers: { "www-authenticate": `Bearer realm="http://${host}/token",service="proxy",scope="repository:proxy/acme/tool:pull"` },
      };
    };
    const oci = client({
      credentials: async (of) => {
        asked.push(of);
        return { username: "ada", password: "pw" };
      },
    });
    await oci.pullManifest("1.0.0");
    await oci.pullManifest("2.0.0");
    const basic = `Basic ${Buffer.from("ada:pw").toString("base64")}`;
    expect(asked).toEqual([host]);
    expect(seen.map(({ authorization }) => authorization)).toEqual([undefined, basic, "Bearer granted", "Bearer granted"]);
  });

  it.each([
    [429, 429],
    [503, 503],
    [401, 401],
    [403, 401],
  ])("reports a token service answering %i as a %i", async (tokenStatus, reported) => {
    answer = ({ url }) =>
      url.startsWith("/token")
        ? { status: tokenStatus }
        : { status: 401, headers: { "www-authenticate": `Bearer realm="http://${host}/token"` } };
    const failure = await client().findTags().catch((error: unknown) => error);
    expect(registryReplyOf(failure)).toEqual({ status: reported, read: "tags" });
  });

  it("asks the endpoint for a further page of tags, whatever host the link spells", async () => {
    answer = ({ url, authorization }) => {
      if (authorization === undefined) return { status: 401, headers: { "www-authenticate": "Basic realm=x" } };
      return url.includes("last=")
        ? { status: 200, body: JSON.stringify({ tags: ["2.0.0"] }) }
        : {
            status: 200,
            headers: { link: '<https://elsewhere.example/v2/acme/tool/tags/list?n=1000&last=1.0.0>; rel="next"' },
            body: JSON.stringify({ tags: ["1.0.0"] }),
          };
    };
    const registry = client({
      endpoint: { origin: `http://${host}` },
      credentials: async () => ({ username: "ada", password: "pw" }),
    });
    expect(await registry.listTags()).toEqual(["1.0.0", "2.0.0"]);
    expect(seen.map(({ url }) => url)).toEqual([
      "/v2/acme/tool/tags/list?n=1000",
      "/v2/acme/tool/tags/list?n=1000",
      "/v2/acme/tool/tags/list?n=1000&last=1.0.0",
    ]);
  });

  it("answers a basic challenge with the endpoint host's credentials, and reports the 401 without any", async () => {
    const basic = `Basic ${Buffer.from("ada:pw").toString("base64")}`;
    answer = ({ authorization }) =>
      authorization === basic
        ? { status: 200, body: "{}" }
        : { status: 401, headers: { "www-authenticate": 'Basic realm="the registry"' } };
    await client({ credentials: async () => ({ username: "ada", password: "pw" }) }).pullManifest("1.0.0");
    const refused = await client().pullManifest("1.0.0").catch((error: unknown) => error);
    expect(registryReplyOf(refused)).toEqual({ status: 401, read: "manifest" });
    expect((refused as Error).message).toContain(`registry.example:5000 through http://${host}/proxy failed: 401`);
  });

  it("refuses a manifest that is not what the digest reference names", async () => {
    answer = () => ({ status: 200, body: "{}" });
    const wanted = `sha256:${"0".repeat(64)}`;
    await expect(client().pullManifest(wanted)).rejects.toMatchObject({
      name: "OciDigestMismatchError",
      read: "manifest",
      expected: wanted,
      received: blobDigest(Buffer.from("{}")),
    });
  });

  it("reports a registry that gives no reply by type, naming the URL", async () => {
    const oci = client({ endpoint: mirror({ origin: "http://127.0.0.1:1" }) });
    const failure = await oci.pullManifest("1.0.0").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(OciUnreachableError);
    expect((failure as Error).message).toContain("http://127.0.0.1:1/v2/proxy/acme/tool/manifests/1.0.0");
  });

  it("pushes a blob and a manifest, and finds the tag it pushed", async () => {
    const pushed = new Map<string, true>();
    answer = ({ method, url }) => {
      const at = new URL(url, "http://x");
      if (method === "HEAD") return { status: 404 };
      if (method === "POST") return { status: 202, headers: { location: "/upload/1" } };
      if (method === "PUT") {
        pushed.set(at.searchParams.get("digest") ?? at.pathname, true);
        return { status: 201 };
      }
      return { status: 500 };
    };
    const oci = new OciClient(host, "acme/tool", {
      endpoint: { origin: `http://${host}` },
      credentials: async () => null,
    });
    const digest = await oci.pushBlob(BLOB);
    await oci.pushManifest("1.0.0", { schemaVersion: 2, config: await oci.pushEmptyConfig(), layers: [] });
    expect([...pushed.keys()]).toEqual([
      digest,
      `sha256:${createHash("sha256").update("{}").digest("hex")}`,
      "/v2/acme/tool/manifests/1.0.0",
    ]);
  });
});

describe("a streamed blob", () => {
  const CHUNKS = [Buffer.from("first "), Buffer.from("second")];

  /** A client whose registry serves `chunks` one pull at a time. */
  function streaming(chunks: Buffer[]) {
    const state = { pulled: 0, cancelled: false };
    const oci = client({
      request: async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                const chunk = chunks[state.pulled++];
                if (chunk) controller.enqueue(chunk);
                else controller.close();
              },
              cancel() {
                state.cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-length": "12" } },
        ),
    });
    return { oci, state };
  }

  it("hands the bytes on as they arrive and ends when they are the digest's", async () => {
    const { oci, state } = streaming(CHUNKS);
    const blob = await oci.openBlob(blobDigest(Buffer.concat(CHUNKS)));
    expect(blob.size).toBe(12);
    const reader = blob.stream.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe("first ");
    expect(state.pulled).toBe(1);
    expect(Buffer.from((await reader.read()).value!).toString()).toBe("second");
    expect((await reader.read()).done).toBe(true);
  });

  it("fails instead of ending when the bytes are not the digest's", async () => {
    const { oci } = streaming(CHUNKS);
    await expect(oci.pullBlob(blobDigest(Buffer.from("other")))).rejects.toBeInstanceOf(OciDigestMismatchError);
  });

  it("cancels the reply of a reader that stops", async () => {
    const { oci, state } = streaming(CHUNKS);
    const { stream } = await oci.openBlob(blobDigest(Buffer.concat(CHUNKS)));
    await stream.cancel();
    expect(state).toEqual({ pulled: 0, cancelled: true });
  });

  it("ends for a blob with no bytes", async () => {
    answer = () => ({ status: 200 });
    expect(await client().pullBlob(blobDigest(Buffer.alloc(0)))).toEqual(Buffer.alloc(0));
  });
});

describe("dockerCredentials", () => {
  it("reads the entry of the host asked, and none of another", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-oci-client-"));
    try {
      fs.writeFileSync(
        path.join(dir, "config.json"),
        JSON.stringify({
          auths: {
            "mirror.example:5000": { auth: Buffer.from("ada:p:w").toString("base64") },
            "explicit.example": { username: "bob", password: "pw" },
          },
        }),
      );
      const credentials = dockerCredentials(() => ({ DOCKER_CONFIG: dir }));
      expect(await credentials("mirror.example:5000")).toEqual({ username: "ada", password: "p:w" });
      expect(await credentials("explicit.example")).toEqual({ username: "bob", password: "pw" });
      expect(await credentials("mirror.example")).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("OciClient schemes", () => {
  const asking = (registry: string, request: OciClientOptions["request"], options: OciClientOptions = {}) =>
    new OciClient(registry, "acme/tool", { credentials: async () => null, request, ...options });

  it("asks a loopback registry over plain HTTP and any other over HTTPS", async () => {
    const urls: string[] = [];
    const request: OciClientOptions["request"] = async (url) => {
      urls.push(url);
      return new Response("{}");
    };
    await asking("localhost:5000", request).pullManifest("1");
    await asking("10.0.0.1:5000", request).pullManifest("1");
    expect(urls).toEqual([
      "http://localhost:5000/v2/acme/tool/manifests/1",
      "https://10.0.0.1:5000/v2/acme/tool/manifests/1",
    ]);
  });

  it("refuses a loopback registry under the process's TELO_EGRESS=public-only before asking it", async () => {
    answer = () => ({ status: 200, body: "{}" });
    process.env.TELO_EGRESS = "public-only";
    try {
      await expect(asking(host, undefined).pullManifest("1")).rejects.toMatchObject({ name: "EgressDeniedError" });
      expect(seen).toEqual([]);
    } finally {
      delete process.env.TELO_EGRESS;
    }
  });

  it("refuses a blob redirected to an address its egress policy does not admit, connecting to none of it", async () => {
    let connections = 0;
    const storage = http.createServer((_req, res) => res.end(BLOB)).on("connection", () => connections++);
    await new Promise<void>((resolve) => storage.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = storage.address() as AddressInfo;
      answer = () => ({ status: 307, headers: { location: `http://127.0.0.1:${port}/blob` } });
      const request = fetchRequest(guardedFetch(DestinationList.of([host])));
      await expect(asking(host, request).pullBlob(blobDigest(BLOB))).rejects.toMatchObject({
        name: "EgressDeniedError",
        address: "127.0.0.1",
      });
      expect(seen).toHaveLength(1);
      expect(connections).toBe(0);
    } finally {
      storage.close();
    }
  });

  it("follows a redirect to HTTPS or to a loopback host and refuses one to plain HTTP elsewhere", async () => {
    const urls: string[] = [];
    const moved = (to: string): OciClientOptions["request"] => async (url) => {
      urls.push(url);
      return urls.length === 1 ? new Response(null, { status: 307, headers: { location: to } }) : new Response("{}");
    };
    await asking("ghcr.io", moved("http://127.0.0.1:9000/blob")).pullManifest("1");
    expect(urls).toEqual(["https://ghcr.io/v2/acme/tool/manifests/1", "http://127.0.0.1:9000/blob"]);

    urls.length = 0;
    await expect(asking("ghcr.io", moved("http://storage.example/blob")).pullManifest("1")).rejects.toThrow(
      /redirected to http:\/\/storage\.example\/blob, which is not HTTPS/,
    );
    expect(urls).toHaveLength(1);
  });
});
