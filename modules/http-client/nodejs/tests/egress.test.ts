import { HOST_CLOCK } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { createServer as createHttp, type RequestListener, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { create as createClient } from "../src/http-client-controller.js";

// What a manifest cannot read: the client's own log records, and TLS beside a list.

const dir = fileURLToPath(new URL("../../tests/__fixtures__/tls/", import.meta.url));
const pem = (name: string) => readFileSync(dir + name, "utf8");

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ok: RequestListener = (_request, response) => void response.writeHead(200, { "content-type": "text/plain" }).end("ok");

/** The port of `server`, and how many connections it accepted. */
async function listen(server: Server) {
  const accepted = { count: 0 };
  server.on("connection", () => accepted.count++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { port: (server.address() as { port: number }).port, accepted };
}

/** A client started as the kernel starts it, and every record it writes at `warn`. */
async function started(manifest: Record<string, unknown>) {
  const warned: { message: string; attributes: Record<string, unknown> }[] = [];
  const ignore = () => {};
  const ctx = {
    log: { warn: (message: string, attributes: Record<string, unknown>) => void warned.push({ message, attributes }), info: ignore, debug: ignore, enabled: () => false },
    clock: HOST_CLOCK,
    expandValue: (value: unknown) => value,
    resolveRef: (ref: unknown) => ref,
    effect: async (_reason: string, body: () => Promise<{ inverse: () => Promise<unknown> }>) => {
      cleanups.push((await body()).inverse);
    },
  };
  const client = await createClient({ metadata: { name: "reader" }, ...manifest } as never, ctx as never);
  await client.init(ctx as never);
  return { client, warned };
}

describe("a client with an egress list", () => {
  it("records the address a name led to, and keeps it out of the failure", async () => {
    const server = await listen(createHttp(ok));
    const { client, warned } = await started({ egress: ["public"] });

    const failure = await client.send({ url: `http://localhost:${server.port}/x` }).then(
      () => undefined,
      (err: { code: string; message: string; data: unknown; cause?: unknown }) => err,
    );

    expect(failure).toMatchObject({
      code: "ERR_HTTP_EGRESS_DENIED",
      data: { url: `http://localhost:${server.port}/x`, host: "localhost" },
    });
    expect(JSON.stringify([failure!.message, failure!.data])).not.toContain("127.0.0.1");
    expect(failure!.cause).toBeUndefined();
    expect(warned.map(({ attributes }) => attributes)).toEqual([
      expect.objectContaining({ "error.type": "ERR_HTTP_EGRESS_DENIED", "server.address": "localhost", "network.peer.address": "127.0.0.1" }),
    ]);
    expect(server.accepted.count).toBe(0);
  });

  it("keeps what its credential put in the URL out of the failure, redirected or not", async () => {
    const refused = await listen(createHttp(ok));
    const own = await listen(
      // As a sign-in proxy does: the whole first URL inside one parameter.
      createHttp((request, response) => {
        const first = encodeURIComponent(`http://${request.headers.host}${request.url}`);
        response.writeHead(302, { location: `http://127.0.0.1:${refused.port}/start/${first}` }).end();
      }),
    );
    const credential = { invoke: async () => ({ query: { key: "vendor key" } }) };
    const failed = async (settings: Record<string, unknown>) => {
      const { client, warned } = await started({ credential, ...settings });
      return client.send({ url: "/x?page=1", query: { q: "a" } }).then(
        () => undefined,
        ({ code, message, data }: { code: string; message: string; data: { url: string } }) => ({
          code,
          url: data.url,
          told: /vendor/.test(message) || /vendor/.test(JSON.stringify(warned)),
        }),
      );
    };

    expect([
      await failed({ baseUrl: `http://127.0.0.1:${own.port}`, egress: ["public"] }),
      await failed({ baseUrl: `http://127.0.0.1:${own.port}`, egress: [`127.0.0.1:${own.port}`] }),
    ]).toEqual([
      { code: "ERR_HTTP_EGRESS_DENIED", url: `http://127.0.0.1:${own.port}/x?page=1&q=a`, told: false },
      { code: "ERR_HTTP_EGRESS_DENIED", url: `http://127.0.0.1:${refused.port}`, told: false },
    ]);
  });

  it("keeps its TLS settings for the servers it admits", async () => {
    const server = await listen(createHttps({ cert: pem("server.pem"), key: pem("server.key") }, ok));
    const { client } = await started({ egress: [`127.0.0.1:${server.port}`], tls: { ca: [{ pem: pem("ca.pem") }] } });

    expect(await client.send({ url: `https://127.0.0.1:${server.port}/x` })).toMatchObject({ status: 200, body: "ok" });
  });
});
