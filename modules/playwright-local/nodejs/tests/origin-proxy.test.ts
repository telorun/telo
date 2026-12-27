import { NOOP_LOGGER } from "@telorun/sdk";
import * as http from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EgressGate } from "../src/egress-gate.js";
import { OriginProxy } from "../src/origin-proxy.js";
import { OriginRules } from "../src/origin-rules.js";

// Tested directly: no manifest can make a client reset its connection, or a site write
// bytes no HTTP server writes, and watch the process survive it.

/** A site that writes each request's connection exactly what a test says, whether or
 *  not an HTTP server could. */
let site: net.Server;
let answerWith: (socket: net.Socket, received: string) => void;
let port: number;
let proxy: OriginProxy;
const connections = new Set<net.Socket>();
const anywhere = new EgressGate(undefined, NOOP_LOGGER);

beforeEach(async () => {
  answerWith = (socket, received) => socket.write(received);
  site = net.createServer((socket) => {
    connections.add(socket);
    socket.on("data", (data) => answerWith(socket, data.toString("latin1")));
    socket.on("close", () => connections.delete(socket));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  port = (site.address() as AddressInfo).port;
  const allowed = [`https://127.0.0.1:${port}`, `http://127.0.0.1:${port}`];
  proxy = await OriginProxy.start(new OriginRules(allowed, undefined), anywhere, NOOP_LOGGER);
});

afterEach(async () => {
  await proxy.stop();
  for (const socket of connections) socket.destroy();
  await new Promise((resolve) => site.close(resolve));
});

const basic = ({ username, password }: { username: string; password: string }): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Ask for an `http://` address as a browser does; a dropped connection rejects. */
function fetched(target: string, authorization: string | undefined = basic(proxy.credentials)): Promise<Answer> {
  const { hostname, port: proxyPort } = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    http
      .request(
        {
          host: hostname,
          port: proxyPort,
          path: target,
          headers: authorization === undefined ? {} : { "proxy-authorization": authorization },
          agent: false,
        },
        (response) => {
          let body = "";
          response.on("data", (data) => (body += data));
          response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body }));
          response.on("error", reject);
        },
      )
      .on("error", reject)
      .end();
  });
}

/** Ask the proxy for a tunnel as a browser does for `https://` and `wss://`. */
function tunnel(
  target: string,
  authorization: string | undefined = basic(proxy.credentials),
): Promise<{ status: number; headers: http.IncomingHttpHeaders; socket: net.Socket }> {
  const { hostname, port: proxyPort } = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    http
      .request({
        host: hostname,
        port: proxyPort,
        method: "CONNECT",
        path: target,
        headers: authorization === undefined ? {} : { "proxy-authorization": authorization },
      })
      .on("connect", (response, socket) => resolve({ status: response.statusCode!, headers: response.headers, socket }))
      .on("error", reject)
      .end();
  });
}

const ok = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
const site_ = (path = "/"): string => `http://127.0.0.1:${port}${path}`;

it("carries a tunnel to an allowed origin and refuses any other", async () => {
  const { status, socket } = await tunnel(`127.0.0.1:${port}`);
  expect(status).toBe(200);
  const answer = new Promise((resolve) => socket.once("data", (data) => resolve(data.toString())));
  socket.write("hello");
  expect(await answer).toBe("hello");
  socket.destroy();

  const refused = await tunnel(`localhost:${port}`);
  expect(refused.status).toBe(403);
  refused.socket.destroy();
});

describe("only the browser holding the proxy's credential", () => {
  const others = [
    ["none", () => undefined],
    ["another password", () => basic({ username: proxy.credentials.username, password: "guess" })],
    ["another password of its length", () => basic({ ...proxy.credentials, password: "x".repeat(proxy.credentials.password.length) })],
    ["another name", () => basic({ username: "guess", password: proxy.credentials.password })],
  ] as const;

  it.each(others)("fetches nothing with %s", async (_which, authorization) => {
    let asked = false;
    answerWith = () => (asked = true);
    const { status, headers } = await fetched(site_(), authorization() ?? "");
    expect([status, headers["proxy-authenticate"]]).toEqual([407, 'Basic realm="browser"']);
    expect(asked).toBe(false);
  });

  it.each(others)("tunnels nowhere with %s", async (_which, authorization) => {
    const { status, headers, socket } = await tunnel(`127.0.0.1:${port}`, authorization() ?? "");
    expect([status, headers["proxy-authenticate"]]).toEqual([407, 'Basic realm="browser"']);
    socket.destroy();
  });

  it("is fetched for, and the credential does not leave the proxy", async () => {
    let received = "";
    answerWith = (socket, data) => {
      received += data;
      socket.end(ok);
    };
    await expect(fetched(site_())).resolves.toMatchObject({ status: 200, body: "ok" });
    expect(received).not.toContain(proxy.credentials.password);
    expect(received.toLowerCase()).not.toContain("proxy-authorization");
  });

  it("is answered by the proxy itself at the address a browser is asked for it", async () => {
    await expect(fetched(proxy.admissionUrl, "")).resolves.toMatchObject({ status: 407 });
    await expect(fetched(proxy.admissionUrl)).resolves.toMatchObject({ status: 200, body: "" });
  });

  it("differs from one proxy to the next", async () => {
    const other = await OriginProxy.start(new OriginRules([], undefined), anywhere, NOOP_LOGGER);
    expect(other.credentials.password).not.toBe(proxy.credentials.password);
    await other.stop();
  });
});

describe("an answer that cannot be passed on", () => {
  it.each([
    ["a control character in its reason", "HTTP/1.1 200 O\x01K\r\nContent-Length: 0\r\n\r\n"],
    ["status 099", "HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n"],
    ["status 000", "HTTP/1.1 000 Odd\r\nContent-Length: 0\r\n\r\n"],
    ["a protocol switch nobody asked for", "HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"],
    ["a demand for a proxy credential", 'HTTP/1.1 407 No\r\nProxy-Authenticate: Basic realm="x"\r\nContent-Length: 0\r\n\r\n'],
  ])("drops the request, having %s, and serves the next", async (_which, hostile) => {
    answerWith = (socket) => socket.write(hostile, "latin1");
    await expect(fetched(site_())).rejects.toMatchObject({ code: "ECONNRESET" });
    answerWith = (socket) => socket.end(ok);
    await expect(fetched(site_())).resolves.toMatchObject({ status: 200, body: "ok" });
  });

  it("is passed on without the trailers it announced", async () => {
    answerWith = (socket) =>
      socket.end("HTTP/1.1 200 OK\r\nTrailer: Expires\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
    const { status, headers, body } = await fetched(site_());
    expect([status, headers.trailer, body]).toEqual([200, undefined, "ok"]);
  });
});

/** Ask with a raw connection and reset it before an answer can be read. */
async function resetAfter(request: string): Promise<void> {
  const { port: proxyPort } = new URL(proxy.url);
  const socket = net.connect({ host: "127.0.0.1", port: Number(proxyPort) });
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  await new Promise<void>((resolve) => socket.write(request, () => resolve()));
  socket.resetAndDestroy();
}

it.each([
  ["a tunnel refused for its origin", () => `CONNECT localhost:1 HTTP/1.1\r\nProxy-Authorization: ${basic(proxy.credentials)}\r\n\r\n`],
  ["a tunnel refused for its credential", () => `CONNECT 127.0.0.1:${port} HTTP/1.1\r\n\r\n`],
  ["a tunnel being opened", () => `CONNECT 127.0.0.1:${port} HTTP/1.1\r\nProxy-Authorization: ${basic(proxy.credentials)}\r\n\r\n`],
])("outlives a client that resets %s", async (_which, request) => {
  for (let attempt = 0; attempt < 20; attempt++) await resetAfter(request());
  // Answered after every reset connection was accepted, so none is still to be served.
  answerWith = (socket) => socket.end(ok);
  await expect(fetched(site_())).resolves.toMatchObject({ status: 200 });
});
