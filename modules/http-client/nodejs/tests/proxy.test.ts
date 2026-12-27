import { HOST_CLOCK, readUrlText, type UrlValue } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { createServer as createHttp, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { createServer as createNet } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { create as createClient } from "../src/http-client-controller.js";
import { create as createRequest } from "../src/http-request-controller.js";
import { noProxyMatcher } from "../src/no-proxy.js";
import { startForwardProxy, type ForwardProxyOptions } from "./forward-proxy.js";

const dir = fileURLToPath(new URL("../../tests/__fixtures__/tls/", import.meta.url));
const pem = (name: string) => readFileSync(dir + name, "utf8");
const trust = { ca: [{ pem: pem("ca.pem") }] };
const SENTINEL = "s3ntinel-proxy-pa55word";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function url(text: string): UrlValue {
  const read = readUrlText(text);
  if (!("value" in read)) throw new Error(read.refusal);
  return read.value;
}

/** An origin recording the headers of every request it served. */
async function origin(scheme: "http" | "https", answer?: RequestListener) {
  const served: IncomingHttpHeaders[] = [];
  const listener: RequestListener = (request, response) => {
    served.push(request.headers);
    if (answer) return answer(request, response);
    response.writeHead(200, { "content-type": "text/plain" }).end("ok");
  };
  const server: Server =
    scheme === "https"
      ? createHttps({ cert: pem("server.pem"), key: pem("server.key") }, listener)
      : createHttp(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as { port: number };
  return { port, url: `${scheme}://127.0.0.1:${port}/x`, served };
}

async function proxy(options?: ForwardProxyOptions) {
  const started = await startForwardProxy(options);
  cleanups.push(() => started.close());
  return { ...started, url: url(`${options?.tls ? "https" : "http"}://127.0.0.1:${started.port}`) };
}

/** A client and a request through it, started as the kernel starts them; every
 *  log record is kept, being what a sink would receive. */
async function through(client: Record<string, unknown>, request: Record<string, unknown> = {}) {
  const records: unknown[] = [];
  const record = (...args: unknown[]) => records.push(args);
  const ctx = {
    log: { warn: record, info: record, debug: record, enabled: () => true },
    clock: HOST_CLOCK,
    expandValue: (value: unknown) => value,
    effect: async (unused: string, body: () => Promise<{ inverse: () => Promise<unknown> }>) => {
      const { inverse } = await body();
      cleanups.push(inverse);
    },
    resolveRef: (ref: unknown) => ref,
  };
  const instance = await createClient({ metadata: { name: "api" }, ...client } as never, ctx as never);
  await instance.init(ctx as never);
  const call = await createRequest({ client: instance, ...request } as never, ctx as never);
  return {
    records,
    invoke: (target: string) => call.invoke({ url: target }),
    failure: (target: string) =>
      call.invoke({ url: target }).then(
        () => {
          throw new Error("the request succeeded");
        },
        (err: { code: string; data: Record<string, unknown>; message: string }) => err,
      ),
  };
}

async function closedPort(): Promise<number> {
  const server = createNet();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const credential = async () => ({ headers: { authorization: "Bearer origin-key" } });

describe("a client with a proxy", () => {
  it("tunnels https with CONNECT, the client's tls judging the origin", async () => {
    const server = await origin("https");
    const via = await proxy({ credentials: `u:${SENTINEL}` });
    const client = await through({
      baseUrl: server.url,
      tls: trust,
      headers: { "x-client": "yes" },
      credential: { invoke: credential },
      proxy: { url: via.url, username: "u", password: SENTINEL },
    });

    expect((await client.invoke(server.url)).body).toBe("ok");

    expect(via.reached.map(({ method, target }) => [method, target])).toEqual([
      ["CONNECT", `127.0.0.1:${server.port}`],
    ]);
    // Nothing of the client's reaches the proxy, and nothing of the proxy's the origin.
    expect(via.reached[0].headers.authorization).toBeUndefined();
    expect(via.reached[0].headers["x-client"]).toBeUndefined();
    expect(server.served[0]).toMatchObject({ authorization: "Bearer origin-key", "x-client": "yes" });
    expect(server.served[0]["proxy-authorization"]).toBeUndefined();
  });

  it("forwards http in absolute form with the proxy's own credentials", async () => {
    const server = await origin("http");
    const via = await proxy({ credentials: `u:${SENTINEL}` });
    const client = await through({ proxy: { url: via.url, username: "u", password: SENTINEL } });

    expect((await client.invoke(server.url)).body).toBe("ok");

    expect(via.reached).toMatchObject([{ method: "GET", target: server.url }]);
    expect(server.served[0]).toMatchObject({ host: `127.0.0.1:${server.port}` });
    expect(server.served[0]["proxy-authorization"]).toBeUndefined();
  });

  it("sends a noProxy host direct, after a redirect too", async () => {
    const direct = await origin("http");
    const redirecting = await origin("http", (unused, response) => {
      response.writeHead(302, { location: direct.url }).end();
    });
    const via = await proxy();
    const client = await through({
      proxy: { url: via.url, noProxy: [`127.0.0.1:${direct.port}`] },
    });

    expect((await client.invoke(redirecting.url)).body).toBe("ok");

    expect(via.reached.map(({ target }) => target)).toEqual([redirecting.url]);
    expect(direct.served).toHaveLength(1);
  });

  it.each(["https", "http"] as const)(
    "raises a 407 on %s after one attempt, naming proxy.username and no password",
    async (scheme) => {
      const server = await origin(scheme);
      const via = await proxy({ credentials: "u:other" });
      const client = await through(
        { proxy: { url: via.url, username: "u", password: SENTINEL } },
        { retry: { attempts: 3, initialDelay: 1 } },
      );

      const err = await client.failure(server.url);

      expect(err.code).toBe("ERR_HTTP_PROXY_FAILED");
      expect(err.data).toEqual({
        url: server.url,
        proxy: `127.0.0.1:${via.port}`,
        reason: "refused",
        status: 407,
        cause: null,
        resource: "api",
        setting: "proxy.username",
      });
      expect(via.reached).toHaveLength(1);
      expect(JSON.stringify([err.message, err.data, client.records])).not.toContain(SENTINEL);
    },
  );

  it("re-attempts a proxy answering 503", async () => {
    const via = await proxy({ refuse: 503 });
    const client = await through({ proxy: { url: via.url } }, { retry: { attempts: 2, initialDelay: 1 } });

    const err = await client.failure("https://origin.invalid/x");

    expect(err.data).toMatchObject({ reason: "refused", status: 503, setting: "proxy.url" });
    expect(via.reached).toHaveLength(3);
  });

  it.each(["https://origin.invalid/x", "http://origin.invalid/x"])(
    "reports a proxy that cannot be reached for %s",
    async (target) => {
      const port = await closedPort();
      const client = await through({
        proxy: { url: url(`http://127.0.0.1:${port}`), username: "u", password: SENTINEL },
      });

      const err = await client.failure(target);

      expect(err.data).toMatchObject({
        reason: "unreachable",
        status: null,
        cause: "connection-refused",
        setting: "proxy.url",
      });
      expect(JSON.stringify([err.message, err.data, client.records])).not.toContain(SENTINEL);
    },
  );

  it("reaches an https proxy under proxy.tls, and reports a certificate it does not trust", async () => {
    const server = await origin("https");
    const via = await proxy({ tls: { cert: pem("server.pem"), key: pem("server.key") } });

    const trusting = await through({ tls: trust, proxy: { url: via.url, tls: trust } });
    expect((await trusting.invoke(server.url)).body).toBe("ok");

    const wary = await through({ tls: trust, proxy: { url: via.url } });
    expect((await wary.failure(server.url)).data).toMatchObject({
      reason: "tls",
      cause: "tls",
      setting: "proxy.tls",
    });
  });
});

// Internal by necessity: a name or a range can only be observed through a request
// if it resolves, and these hosts do not.
describe("noProxy entries", () => {
  const bypasses = noProxyMatcher([
    "Intra.example",
    "api.example:8443",
    "*.corp.example",
    "10.1.0.0/16",
    "192.168.0.7",
    "2001:db8::1",
    "[2001:db8::2]:81",
    "fd00::/8",
  ]);

  it.each([
    ["http://intra.example/", true],
    ["http://sub.intra.example/", false],
    ["https://api.example:8443/", true],
    ["https://api.example/", false],
    ["http://a.b.corp.example/", true],
    ["http://corp.example/", false],
    ["http://10.1.200.3/", true],
    ["http://10.2.0.1/", false],
    ["http://192.168.0.7:9/", true],
    ["http://[2001:DB8:0::1]/", true],
    ["http://[2001:db8::2]:81/", true],
    ["http://[2001:db8::2]/", false],
    ["http://[fd12::1]/", true],
  ])("%s goes direct: %s", (target, direct) => {
    expect(bypasses(new URL(target))).toBe(direct);
  });
});
