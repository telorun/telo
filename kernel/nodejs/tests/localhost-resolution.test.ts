import { createHash } from "node:crypto";
import dns from "node:dns";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  installLocalhostResolution,
  localhostLookup,
  localhostPromiseLookup,
} from "../src/localhost-resolution.js";

const { rows } = JSON.parse(
  readFileSync(new URL("../../localhost-resolution-conformance/vectors.json", import.meta.url), "utf8"),
) as { rows: { id: string; name: string; addresses: string[] | null }[] };

describe("localhost names", () => {
  it.each(rows)("$id", async ({ name, addresses }) => {
    const answered = await new Promise((resolve) => {
      const lookup = localhostLookup(() => resolve(null));
      lookup(name, { all: true }, (_err: unknown, found: { address: string }[]) => resolve(found.map((each) => each.address)));
    });
    expect(answered).toEqual(addresses);
  });

  it("are answered by the lookup without asking the resolver, as each option asks", async () => {
    const resolver = vi.fn();
    const lookup = localhostLookup(resolver);
    const answer = (...args: unknown[]) =>
      new Promise<unknown[]>((resolve) => lookup("App.localhost.", ...args, (...result: unknown[]) => resolve(result)));

    expect(await answer()).toEqual([null, "127.0.0.1", 4]);
    expect(await answer(6)).toEqual([null, "::1", 6]);
    expect(await answer({ family: "IPv4", all: true })).toEqual([null, [{ address: "127.0.0.1", family: 4 }]]);
    expect(await answer({ all: true, order: "ipv6first" })).toEqual([
      null,
      [
        { address: "::1", family: 6 },
        { address: "127.0.0.1", family: 4 },
      ],
    ]);
    const promised = localhostPromiseLookup(resolver);
    expect(await promised("localhost", { all: true })).toEqual([
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 },
    ]);
    expect(await promised("localhost", { family: 6 })).toEqual({ address: "::1", family: 6 });
    expect(resolver).not.toHaveBeenCalled();

    const callback = () => {};
    lookup("example.com", { all: true }, callback);
    lookup("app.localhost", { family: 5 }, callback);
    expect(resolver.mock.calls).toEqual([
      ["example.com", { all: true }, callback],
      ["app.localhost", { family: 5 }, callback],
    ]);
  });
});

describe("a connection to a *.localhost address", () => {
  const servers: http.Server[] = [];
  const sockets = new Set<net.Socket>();
  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  });

  /** A loopback listener answering a plain socket, an HTTP request and a WebSocket upgrade. */
  async function listener(): Promise<number> {
    const server = http.createServer((_request, response) => response.end("http"));
    server.on("upgrade", (request, socket) => {
      const accept = createHash("sha1")
        .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.end(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
    });
    server.on("connection", (socket) => sockets.add(socket));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as net.AddressInfo).port;
  }

  it("reaches the loopback listener over TCP, HTTP and WebSocket once installed, never asking the resolver", async () => {
    const resolver = dns.lookup;
    dns.lookup = ((hostname: string, ...rest: unknown[]) => {
      if (net.isIP(hostname) === 0) throw new Error(`the resolver was asked for ${hostname}`);
      return (resolver as (...args: unknown[]) => unknown)(hostname, ...rest);
    }) as typeof dns.lookup;
    installLocalhostResolution();
    const port = await listener();

    await new Promise<void>((resolve, reject) => {
      const socket = net.connect(port, "db.localhost", () => {
        socket.destroy();
        resolve();
      });
      socket.on("error", reject);
    });
    expect(await (await fetch(`http://api.localhost:${port}/`)).text()).toBe("http");
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(`ws://events.localhost:${port}/`);
      socket.onopen = () => {
        socket.close();
        resolve();
      };
      socket.onerror = () => reject(new Error("the WebSocket did not open"));
    });
  });
});
