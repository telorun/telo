import { NOOP_LOGGER, type HandedConnection, type HandedDatagram, type Logger } from "@telorun/sdk";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { HELD_DATAGRAM_BYTES } from "../src/held-listeners.js";
import { attachListeners, HostListeners } from "../src/host-listeners.js";

/**
 * The host-supplied listener's hold / hand-over / answer rules
 * (`kernel/specs/controller-protocol.md` §9.4), over in-memory sockets.
 */
const PORT = 53817;

function listeners() {
  return new HostListeners({
    ports: [{ port: PORT, address: "127.0.0.1" }],
    unavailable: ({ port, failure }) => ({
      contentType: "text/plain",
      body: failure ? `refused ${port}: ${(failure as Error).message}` : `starting ${port}`,
    }),
  });
}

/** One admitted connection: what the peer reads back from it. */
function connection(head = "GET / HTTP/1.1\r\n\r\n") {
  const socket = new PassThrough();
  let written = "";
  const ended = new Promise<string>((resolve) => {
    socket.on("data", (chunk) => (written += String(chunk)));
    socket.on("end", () => resolve(written));
  });
  return { socket, head: Buffer.from(head), peer: "127.0.0.1:53901", ended };
}

async function firstChunk(connection: HandedConnection): Promise<string> {
  for await (const chunk of connection.inbound) return Buffer.from(chunk).toString();
  return "";
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("a host-supplied listener", () => {
  it("holds a connection admitted before the claim and hands it over, replayed bytes first", async () => {
    const set = listeners();
    const kernel = attachListeners(set, "k1");
    const early = connection("GET /early HTTP/1.1\r\n\r\n");
    set.admit(PORT, early);
    const accepted: HandedConnection[] = [];
    const claim = kernel.claim(PORT, (c) => accepted.push(c), "Http.Server/web", NOOP_LOGGER);
    expect(claim?.address).toBe("127.0.0.1");
    expect(accepted).toEqual([]);
    await tick();
    expect(accepted.map((c) => c.peer)).toEqual(["127.0.0.1:53901"]);
    expect(await firstChunk(accepted[0]!)).toBe("GET /early HTTP/1.1\r\n\r\n");
  });

  it("answers null for a port the host holds no socket for", () => {
    expect(attachListeners(listeners(), "k1").claim(9090, () => {}, "Http.Server/web", NOOP_LOGGER)).toBeNull();
  });

  it("refuses a second claim of a claimed port", () => {
    const kernel = attachListeners(listeners(), "k1");
    kernel.claim(PORT, () => {}, "Http.Server/a", NOOP_LOGGER);
    expect(() => kernel.claim(PORT, () => {}, "Http.Server/b", NOOP_LOGGER)).toThrow(
      expect.objectContaining({ code: "ERR_LISTENER_CLAIMED" }),
    );
  });

  it("holds again after a release, even once startup has ended, until the port is claimed anew", async () => {
    const set = listeners();
    const kernel = attachListeners(set, "k1");
    const claim = kernel.claim(PORT, () => {}, "Http.Server/web", NOOP_LOGGER)!;
    expect(kernel.startupEnded()).toEqual([]);
    await claim.release();
    const later = connection();
    set.admit(PORT, later);
    const accepted: HandedConnection[] = [];
    kernel.claim(PORT, (c) => accepted.push(c), "Http.Server/web", NOOP_LOGGER);
    await tick();
    expect(accepted).toHaveLength(1);
  });

  it("answers what no server claimed by the end of startup with the host's 503, and reports the port", async () => {
    const set = listeners();
    const kernel = attachListeners(set, "k1");
    const held = connection();
    set.admit(PORT, held);
    expect(kernel.startupEnded()).toEqual([{ port: PORT, transport: "tcp" }]);
    expect(await held.ended).toBe(
      "HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nContent-Length: 14\r\n" +
        "Cache-Control: no-store\r\nConnection: close\r\n\r\nstarting 53817",
    );
  });

  it("answers with the failure when startup failed", async () => {
    const set = listeners();
    attachListeners(set, "k1").startupFailed(new Error("no such kind"));
    const late = connection();
    set.admit(PORT, late);
    expect(await late.ended).toContain("\r\n\r\nrefused 53817: no such kind");
  });

  it("leaves when startup ends to the kernel that owns the set, never to one it started", () => {
    const set = listeners();
    attachListeners(set, "parent");
    const child = attachListeners(set, "child");
    const held = connection();
    set.admit(PORT, held);
    expect(child.startupEnded()).toEqual([]);
    child.stopped();
    expect(held.socket.writableEnded).toBe(false);
  });
});

describe("a host-supplied udp socket", () => {
  function datagramListeners(sent: Array<{ data: string; peer: string }>) {
    return new HostListeners({
      ports: [
        { port: PORT, address: "127.0.0.1" },
        {
          port: PORT,
          address: "127.0.0.1",
          transport: "udp",
          send: async (data, peer) => void sent.push({ data: Buffer.from(data).toString(), peer }),
        },
      ],
      unavailable: () => ({ contentType: "text/plain", body: "" }),
    });
  }
  const datagram = (text: string, peer = "127.0.0.1:40000"): HandedDatagram => ({ data: Buffer.from(text), peer });
  const texts = (received: HandedDatagram[]) => received.map((d) => `${d.peer} ${Buffer.from(d.data).toString()}`);

  it("is claimed apart from the tcp socket of its number, holds what arrives before the claim, and sends through the host", async () => {
    const sent: Array<{ data: string; peer: string }> = [];
    const set = datagramListeners(sent);
    const kernel = attachListeners(set, "k1");
    set.admitDatagram(PORT, datagram("early"));
    expect(kernel.claim(PORT, () => {}, "Acme.Web/web", NOOP_LOGGER)).not.toBeNull();
    const received: HandedDatagram[] = [];
    const claim = kernel.claimDatagrams(PORT, (d) => received.push(d), "Acme.Echo/echo", NOOP_LOGGER)!;
    expect(claim).toMatchObject({ address: "127.0.0.1", suppliedBy: "host" });
    expect(received).toEqual([]);
    await tick();
    set.admitDatagram(PORT, datagram("late", "127.0.0.1:40001"));
    expect(texts(received)).toEqual(["127.0.0.1:40000 early", "127.0.0.1:40001 late"]);
    await claim.send(Buffer.from("pong"), "127.0.0.1:40000");
    expect(sent).toEqual([{ data: "pong", peer: "127.0.0.1:40000" }]);
    await claim.release();
    await expect(claim.send(Buffer.from("pong"), "127.0.0.1:40000")).rejects.toThrow(/after releasing it/);
  });

  it("refuses a name, an unbracketed IPv6 peer and a datagram over 65535 bytes before the socket, sending nothing", async () => {
    const sent: Array<{ data: string; peer: string }> = [];
    const kernel = attachListeners(datagramListeners(sent), "k1");
    const claim = kernel.claimDatagrams(PORT, () => {}, "Acme.Echo/echo", NOOP_LOGGER)!;
    await expect(claim.send(Buffer.from("q"), "localhost:53")).rejects.toThrow(TypeError);
    await expect(claim.send(Buffer.from("q"), "::1:53")).rejects.toThrow(TypeError);
    await expect(claim.send(new Uint8Array(65536), "127.0.0.1:53")).rejects.toThrow(RangeError);
    await claim.send(new Uint8Array(65535), "[::1]:53");
    expect(sent.map((s) => s.peer)).toEqual(["[::1]:53"]);
  });

  it("refuses a second claim of a claimed udp port", () => {
    const kernel = attachListeners(datagramListeners([]), "k1");
    kernel.claimDatagrams(PORT, () => {}, "Acme.Echo/a", NOOP_LOGGER);
    expect(() => kernel.claimDatagrams(PORT, () => {}, "Acme.Echo/b", NOOP_LOGGER)).toThrow(
      expect.objectContaining({ code: "ERR_LISTENER_CLAIMED" }),
    );
  });

  it("holds at most its byte bound of datagrams for a claim, dropping what would exceed it", async () => {
    const set = datagramListeners([]);
    const kernel = attachListeners(set, "k1");
    set.admitDatagram(PORT, { data: new Uint8Array(HELD_DATAGRAM_BYTES - 1), peer: "127.0.0.1:40000" });
    set.admitDatagram(PORT, datagram("over"));
    set.admitDatagram(PORT, datagram("x"));
    const received: HandedDatagram[] = [];
    kernel.claimDatagrams(PORT, (d) => received.push(d), "Acme.Echo/echo", NOOP_LOGGER);
    await tick();
    expect(received.map((d) => d.data.length)).toEqual([HELD_DATAGRAM_BYTES - 1, 1]);
  });

  it("drops what no server claimed by the end of startup, and reports the port with its transport", async () => {
    const set = datagramListeners([]);
    const kernel = attachListeners(set, "k1");
    kernel.claim(PORT, () => {}, "Acme.Web/web", NOOP_LOGGER);
    set.admitDatagram(PORT, datagram("early"));
    expect(kernel.startupEnded()).toEqual([{ port: PORT, transport: "udp" }]);
    set.admitDatagram(PORT, datagram("late"));
    const received: HandedDatagram[] = [];
    kernel.claimDatagrams(PORT, (d) => received.push(d), "Acme.Echo/echo", NOOP_LOGGER);
    await tick();
    expect(received).toEqual([]);
  });
});

describe("a server that throws on what it is handed", () => {
  const recording = () => {
    const error = vi.fn();
    return { error, log: { error } as unknown as Logger };
  };
  const failing = () => {
    throw new Error("the server refused it");
  };

  it("has its connection destroyed and logged, whether it arrived after the claim or before it", async () => {
    const set = listeners();
    const kernel = attachListeners(set, "k1");
    const { error, log } = recording();
    const early = connection();
    set.admit(PORT, early);
    kernel.claim(PORT, failing, "Http.Server/web", log);
    const late = connection();
    await tick();
    expect(() => set.admit(PORT, late)).not.toThrow();
    expect(early.socket.destroyed).toBe(true);
    expect(late.socket.destroyed).toBe(true);
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls[0]![0]).toContain(
      `Http.Server/web failed to take a connection from 127.0.0.1:53901 on port ${PORT}: the server refused it`,
    );
  });

  it("has its datagram dropped and logged, whether it arrived after the claim or before it", async () => {
    const set = new HostListeners({
      ports: [{ port: PORT, address: "127.0.0.1", transport: "udp", send: async () => {} }],
      unavailable: () => ({ contentType: "text/plain", body: "" }),
    });
    const kernel = attachListeners(set, "k1");
    const { error, log } = recording();
    set.admitDatagram(PORT, { data: Buffer.from("early"), peer: "127.0.0.1:40000" });
    kernel.claimDatagrams(PORT, failing, "Acme.Echo/echo", log);
    await tick();
    expect(() => set.admitDatagram(PORT, { data: Buffer.from("late"), peer: "127.0.0.1:40001" })).not.toThrow();
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls[1]![0]).toContain(
      `Acme.Echo/echo failed to take a datagram from 127.0.0.1:40001 on udp port ${PORT}: the server refused it`,
    );
  });
});
