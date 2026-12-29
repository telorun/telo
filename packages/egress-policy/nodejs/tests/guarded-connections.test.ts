import { once } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { Agent, fetch as undiciFetch } from "undici/index.js";

import { guardedConnector } from "../src/guarded-connector.js";
import {
  connectGuarded,
  DestinationList,
  egressDenialOf,
  guardedFetch,
  PUBLIC_DESTINATIONS,
  type ResolveHost,
} from "../src/index.js";

// Runs under Node and under Bun, whose own `fetch` and `undici` ignore a custom lookup. The two
// loopback addresses stand for one admitted and one refused, so nothing here leaves the machine;
// macOS has no other address of 127.0.0.0/8.

const ADMITTED = "::1";
const LOOPBACK = "127.0.0.1";

const servers: net.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    (server as Partial<http.Server>).closeAllConnections?.();
    server.close();
  }
});

async function listening<S extends net.Server>(server: S, address: string, port = 0): Promise<{ server: S; port: number; connections: () => number }> {
  let connections = 0;
  server.on(server instanceof https.Server ? "secureConnection" : "connection", () => connections++);
  server.listen(port, address);
  await once(server, "listening");
  servers.push(server);
  return { server, port: (server.address() as AddressInfo).port, connections: () => connections };
}

const answering = (text: string) =>
  http.createServer((request, response) => response.setHeader("connection", "close").end(`${text} ${request.headers.host}`));

const always =
  (...addresses: string[]): ResolveHost =>
  async () =>
    addresses;

async function denialOf(work: Promise<unknown>): Promise<{ host: string; address: string } | undefined> {
  const denial = egressDenialOf(await work.then(() => undefined, (err: unknown) => err));
  return denial && { host: denial.host, address: denial.address };
}

describe("guardedFetch", () => {
  it("opens no connection to a name resolving to a refused address", async () => {
    const { port, connections } = await listening(answering("app"), LOOPBACK);
    const resolve = always(LOOPBACK);
    const url = `http://app.test:${port}/`;

    expect(await denialOf(guardedFetch(PUBLIC_DESTINATIONS, { resolve })(url))).toEqual({ host: "app.test", address: LOOPBACK });

    const admitting = guardedFetch(DestinationList.of(["public", "app.test"]), { resolve });
    expect(await (await admitting(url)).text()).toBe(`app app.test:${port}`);
    expect(connections()).toBe(1);
  });

  it("refuses a name when one of its addresses is refused", async () => {
    const { port } = await listening(answering("app"), LOOPBACK);
    const list = DestinationList.of([LOOPBACK]);
    expect(await denialOf(guardedFetch(list, { resolve: always(LOOPBACK, "10.0.0.5") })(`http://app.test:${port}/`))).toEqual({
      host: "app.test",
      address: "10.0.0.5",
    });
  });

  it("never follows a name that answers with loopback once it is judged", async () => {
    const admitted = await listening(answering("admitted"), ADMITTED);
    const loopback = await listening(answering("loopback"), LOOPBACK, admitted.port);
    const answers = [ADMITTED, LOOPBACK];
    const rebinding: ResolveHost = async () => [answers.shift() ?? LOOPBACK];
    const url = `http://app.test:${admitted.port}/`;

    const guarded = guardedFetch(DestinationList.of([ADMITTED]), { resolve: rebinding });
    expect(await (await guarded(url)).text()).toBe(`admitted app.test:${admitted.port}`);
    expect(await denialOf(guarded(url))).toEqual({ host: "app.test", address: LOOPBACK });

    const admitting = guardedFetch(DestinationList.of(["app.test"]), { resolve: rebinding });
    expect(await (await admitting(url)).text()).toBe(`loopback app.test:${admitted.port}`);
    expect(loopback.connections()).toBe(1);
  });

  it("refuses a redirect to a refused address at the hop", async () => {
    const target = await listening(answering("target"), ADMITTED);
    const { port } = await listening(
      http.createServer((_request, response) => response.writeHead(302, { location: `http://target.test:${target.port}/` }).end()),
      LOOPBACK,
    );
    const resolve: ResolveHost = async (host) => [host === "target.test" ? ADMITTED : LOOPBACK];
    const url = `http://app.test:${port}/`;

    expect(await denialOf(guardedFetch(DestinationList.of([LOOPBACK]), { resolve })(url))).toEqual({
      host: "target.test",
      address: ADMITTED,
    });

    const admitting = guardedFetch(DestinationList.of([LOOPBACK, "*.test"]), { resolve });
    expect(await (await admitting(url)).text()).toBe(`target target.test:${target.port}`);
    expect(target.connections()).toBe(1);
  });

  it("refuses an address written in the URL, and a localhost name with no resolver asked", async () => {
    const { port, connections } = await listening(answering("app"), LOOPBACK);
    const resolve: ResolveHost = (host) => Promise.reject(new Error(`${host} was resolved.`));
    const guarded = guardedFetch(PUBLIC_DESTINATIONS, { resolve });

    for (const host of [LOOPBACK, "0x7f.1", "[::ffff:127.0.0.1]", "localhost", "app.localhost"]) {
      expect((await denialOf(guarded(`http://${host}:${port}/`)))?.address).toMatch(/^(127\.0\.0\.1|::ffff:7f00:1)$/);
    }

    const admitting = guardedFetch(DestinationList.of(["127.0.0.0/8", "::1"]), { resolve });
    expect(await (await admitting(`http://${LOOPBACK}:${port}/`)).text()).toBe(`app ${LOOPBACK}:${port}`);
    expect(await (await admitting(`http://app.localhost:${port}/`)).text()).toBe(`app app.localhost:${port}`);
    expect(connections()).toBe(2);
  });

  it("reports a name nothing resolves as the failure it is", async () => {
    const unresolved = Object.assign(new Error("no such name"), { code: "ENOTFOUND" });
    const failure = await guardedFetch(PUBLIC_DESTINATIONS, { resolve: () => Promise.reject(unresolved) })("http://app.test/").catch(
      (err: Error) => err,
    );
    expect((failure as Error).cause).toBe(unresolved);
  });

  it("sends a Request and a form as fetch does", async () => {
    const { port } = await listening(
      http.createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += String(chunk);
        response.end(JSON.stringify({ method: request.method, asked: request.headers["x-asked"], body }));
      }),
      LOOPBACK,
    );
    const guarded = guardedFetch(DestinationList.of([LOOPBACK]));
    const url = `http://${LOOPBACK}:${port}/`;

    const request = new Request(url, { method: "PUT", headers: { "x-asked": "yes" }, body: "text" });
    expect(await (await guarded(request)).json()).toEqual({ method: "PUT", asked: "yes", body: "text" });

    const form = new FormData();
    form.set("field", "value");
    const sent = (await (await guarded(url, { method: "POST", body: form })).json()) as { body: string };
    expect(sent.body).toContain('form-data; name="field"\r\n\r\nvalue');
  });
});

describe("guardedConnector", () => {
  const pem = (name: string) => readFileSync(new URL(`certificates/${name}.pem`, import.meta.url), "utf8");

  it("holds the certificate and Host to the name, with the caller's own TLS settings", async () => {
    const { port, connections } = await listening(
      https.createServer({ cert: pem("server"), key: pem("server-key") }, (request, response) =>
        response.end(`${(request.socket as TLSSocket & { servername: string }).servername} ${request.headers.host}`),
      ),
      LOOPBACK,
    );
    const ask = async (list: DestinationList): Promise<string> => {
      const dispatcher = new Agent({ connect: guardedConnector(list, { ca: pem("authority"), resolve: always(LOOPBACK) }) });
      try {
        return await (await undiciFetch(`https://app.test:${port}/`, { dispatcher })).text();
      } finally {
        await dispatcher.close();
      }
    };

    expect(await denialOf(ask(PUBLIC_DESTINATIONS))).toEqual({ host: "app.test", address: LOOPBACK });
    expect(await ask(DestinationList.of(["app.test"]))).toBe(`app.test app.test:${port}`);
    expect(connections()).toBe(1);
  });

  it("ends a handshake the server never answers", async () => {
    const { port } = await listening(net.createServer(), LOOPBACK);
    const guarded = guardedFetch(DestinationList.of([LOOPBACK]), { timeout: 100 });
    const failure = await guarded(`https://${LOOPBACK}:${port}/`).catch((err: Error) => err);
    expect((failure as Error).cause).toMatchObject({ code: "UND_ERR_CONNECT_TIMEOUT" });
  });
});

describe("connectGuarded", () => {
  it("opens a socket to an admitted destination and none to a refused one", async () => {
    const { port, connections } = await listening(net.createServer((socket) => socket.end("hello")), LOOPBACK);
    const destination = { host: "app.test", port };
    const resolve = always(LOOPBACK);

    expect(await denialOf(connectGuarded(destination, PUBLIC_DESTINATIONS, { resolve }))).toEqual({ host: "app.test", address: LOOPBACK });

    const socket = await connectGuarded(destination, DestinationList.of([`app.test:${port}`]), { resolve });
    let received = "";
    for await (const chunk of socket) received += String(chunk);
    expect(received).toBe("hello");
    expect(connections()).toBe(1);
  });

  it("gives up with the caller's reason while a name is still being resolved", async () => {
    const reason = new Error("the caller left");
    const leaving = new AbortController();
    const resolve: ResolveHost = () => {
      queueMicrotask(() => leaving.abort(reason));
      return new Promise(() => {});
    };
    await expect(connectGuarded({ host: "app.test", port: 80 }, PUBLIC_DESTINATIONS, { resolve, signal: leaving.signal })).rejects.toBe(
      reason,
    );
  });
});
