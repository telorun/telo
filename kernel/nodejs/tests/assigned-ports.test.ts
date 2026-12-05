import * as dgram from "node:dgram";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import { NOOP_LOGGER, type Logger } from "@telorun/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssignedPortCarry, assignPortSocket } from "../src/assigned-ports.js";
import { HeldListenerTable } from "../src/held-listeners.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A port supplied `0`: the kernel resolving it binds a socket on `127.0.0.1`
 * with a number the OS assigns, holds it for the load, and hands its
 * connections to the server configured with that number.
 */
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__");

class Capture {
  readonly chunks: string[] = [];
  get stream(): NodeJS.WritableStream {
    return { write: (chunk: string) => void this.chunks.push(String(chunk)) } as never;
  }
  get text(): string {
    return this.chunks.join("");
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function booted(entry: string, env: Record<string, string>, stderr = new Capture()) {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env, stderr: stderr.stream });
  cleanups.push(() => kernel.teardown());
  await kernel.load(path.join(FIXTURES, entry));
  await kernel.boot();
  await kernel.runTargets();
  return kernel;
}

/** The whole response to one request over a fresh connection to `host`. */
function request(port: number, host = "127.0.0.1"): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    let received = "";
    socket.on("data", (chunk) => (received += String(chunk)));
    socket.on("error", reject);
    socket.on("close", () => resolve(received));
    socket.write(`GET /v1/port HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  });
}

/** What a connection to `port` received before it closed, however it closed. */
function receivedBeforeClose(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => (received += String(chunk)));
    // A close with unread bytes is a reset; either way nothing was answered.
    socket.on("error", () => {});
    socket.on("close", () => resolve(received));
    socket.write(`GET /v1/port HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
  });
}

/** Why a connection to `host:port` failed, or `connected`. */
function connectOutcome(port: number, host = "127.0.0.1"): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, host);
    socket.once("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.once("error", (error: Error & { code?: string }) => resolve(error.code ?? error.message));
  });
}

/** The answer to one datagram sent to `port` on `127.0.0.1`. */
async function exchange(port: number, text: string): Promise<string> {
  const client = dgram.createSocket("udp4");
  try {
    return await new Promise<string>((resolve, reject) => {
      client.once("error", reject);
      client.once("message", (answer) => resolve(String(answer)));
      client.send(text, port, "127.0.0.1", (error) => error && reject(error));
    });
  } finally {
    client.close();
  }
}

const externalAddress = Object.values(os.networkInterfaces())
  .flat()
  .find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;

describe("a port supplied 0", () => {
  it("gives two copies of one application each a free port the kernel holds and serves to its server", async () => {
    const log = new Capture();
    const [first, second] = [
      await booted("assigned-port/web", { WEB_PORT: "0" }, log),
      await booted("assigned-port/web", { WEB_PORT: "0" }),
    ];
    const [a, b] = [first.getResolvedPorts()[0]!, second.getResolvedPorts()[0]!];
    const resolved = { name: "http", protocol: "http", transport: "tcp", exposure: "network", address: "127.0.0.1", suppliedBy: "kernel" };
    expect(a).toEqual({ ...resolved, port: expect.any(Number) });
    expect(b).toEqual({ ...resolved, port: expect.any(Number) });
    expect(a.port).toBeGreaterThan(0);
    expect(a.port).not.toBe(b.port);
    // Each server listens on 0.0.0.0, and serves its kernel's socket instead.
    expect(await request(a.port)).toMatch(new RegExp(`^HTTP/1\\.1 200 OK[\\s\\S]*\\{"port":${a.port}\\}$`));
    expect(await request(b.port)).toMatch(new RegExp(`\\{"port":${b.port}\\}$`));
    // The server reports whose socket it serves.
    expect(log.text).toMatch(/"server\.socket\.supplied_by":"kernel"[^\n]*"event_name":"acme\.web\.started"/);
    await first.teardown();
    expect(await connectOutcome(a.port)).toBe("ECONNREFUSED");
  }, 60_000);

  it.skipIf(externalAddress === undefined)(
    "is held on 127.0.0.1 alone, whatever address the server writes",
    async () => {
      const kernel = await booted("assigned-port/web", { WEB_PORT: "0" });
      const { port } = kernel.getResolvedPorts()[0]!;
      expect(await connectOutcome(port)).toBe("connected");
      expect(await connectOutcome(port, externalAddress)).toBe("ECONNREFUSED");
    },
    60_000,
  );

  it("closes a connection no server claimed by the end of startup, and warns about the port", async () => {
    const stderr = new Capture();
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { IDLE_PORT: "0" }, stderr: stderr.stream });
    await kernel.load(path.join(FIXTURES, "host-listener", "unclaimed"));
    const { port, suppliedBy } = kernel.getResolvedPorts()[0]!;
    expect(suppliedBy).toBe("kernel");
    const answer = receivedBeforeClose(port);
    await kernel.start();
    expect(await answer).toBe("");
    expect(stderr.text).toContain(`no server claimed the socket the kernel assigned for port ${port} (ports.idle)`);
  }, 60_000);

  it("is refused with ERR_PORT_ASSIGNMENT_FAILED when the OS assigns none, naming the entry, its variable and the reason", async () => {
    const declaration: ApplicationPortDeclaration = {
      name: "http",
      description: "",
      env: "PORT",
      arg: null,
      protocol: "http",
      transport: "tcp",
      exposure: "network",
    };
    const refusal = Object.assign(new Error("listen EADDRNOTAVAIL: address not available 127.0.0.1"), {
      code: "EADDRNOTAVAIL",
    });
    await expect(
      assignPortSocket(declaration, new HeldListenerTable("kernel", () => {}), NOOP_LOGGER, async () => {
        throw refusal;
      }),
    ).rejects.toMatchObject({
      code: "ERR_PORT_ASSIGNMENT_FAILED",
      message:
        "ports.http (PORT) is supplied 0, and the OS refused to assign it a tcp port on 127.0.0.1: " +
        "listen EADDRNOTAVAIL: address not available 127.0.0.1. Supply a concrete port number through PORT instead.",
    });
  });
});

describe("a udp port supplied 0", () => {
  it("is held by the kernel and served as datagrams to the server claiming it, which answers through it", async () => {
    const kernel = await booted("assigned-port/datagram", { ECHO_PORT: "0" });
    const resolved = kernel.getResolvedPorts()[0]!;
    expect(resolved).toEqual({
      name: "echo",
      protocol: "acme-echo",
      transport: "udp",
      exposure: "network",
      address: "127.0.0.1",
      suppliedBy: "kernel",
      port: expect.any(Number),
    });
    expect(await exchange(resolved.port, "ping")).toBe("kernel:ping");
    expect(await exchange(resolved.port, "again")).toBe("kernel:again");
  }, 60_000);

  it("forwarded by a parent to a child application, is served by the child's server", async () => {
    const parent = new Kernel({ sources: [new LocalFileSource()], env: { IDLE_PORT: "0" }, stderr: new Capture().stream });
    cleanups.push(() => parent.teardown());
    await parent.load(path.join(FIXTURES, "assigned-port", "datagram-unclaimed"));
    const { port } = parent.getResolvedPorts()[0]!;
    // What the runtime seam hands a child application it starts.
    const child = new Kernel({
      sources: [new LocalFileSource()],
      env: { ECHO_PORT: String(port) },
      inheritedListeners: parent.listenersForChild,
    });
    cleanups.push(() => child.teardown());
    await child.load(path.join(FIXTURES, "assigned-port", "datagram"));
    await child.boot();
    await child.runTargets();
    await parent.boot();
    await parent.runTargets();
    expect(child.getResolvedPorts()[0]).toMatchObject({ port, address: "127.0.0.1", suppliedBy: "kernel" });
    expect(await exchange(port, "ping")).toBe("kernel:ping");
  }, 60_000);

  it("resolves a send the socket refuses, and logs one telo.listener.send_refused per OS error code", async () => {
    const stderr = new Capture();
    const kernel = await booted("assigned-port/send-refused", { PROBE_PORT: "0" }, stderr);
    const { port } = kernel.getResolvedPorts()[0]!;
    expect(await exchange(port, "go")).toBe("sent");
    const refusals = stderr.text
      .split("\n")
      .filter((line) => line.includes('"telo.listener.send_refused"'))
      .map((line) => JSON.parse(line).attributes)
      .sort((a, b) => String(a["error.type"]).localeCompare(String(b["error.type"])));
    expect(refusals).toEqual([
      expect.objectContaining({
        "server.port": port,
        "server.socket.supplied_by": "kernel",
        "error.type": "EACCES",
        "network.peer.address": "255.255.255.255",
        "network.peer.port": 9,
      }),
      expect.objectContaining({
        "server.port": port,
        "server.socket.supplied_by": "kernel",
        "error.type": "EMSGSIZE",
        "network.peer.address": "127.0.0.1",
      }),
    ]);
  }, 60_000);

  it("warns about the port when no server claimed it by the end of startup", async () => {
    const stderr = new Capture();
    const kernel = await booted("assigned-port/datagram-unclaimed", { IDLE_PORT: "0" }, stderr);
    const { port } = kernel.getResolvedPorts()[0]!;
    expect(stderr.text).toContain(
      `no server claimed the udp socket the kernel assigned for port ${port} (ports.idle) by the end of startup — ` +
        "configure a server with that port to serve it; until one claims it, its datagrams are dropped.",
    );
  }, 60_000);
});

describe("a carry of assigned sockets", () => {
  it("keeps a port's number and its socket open from one kernel to the next, until the session closes it", async () => {
    const carry = new AssignedPortCarry();
    const generation = async () => {
      const kernel = new Kernel({
        sources: [new LocalFileSource()],
        env: { WEB_PORT: "0" },
        stderr: new Capture().stream,
        carriedPorts: carry,
      });
      await kernel.load(path.join(FIXTURES, "assigned-port/web"));
      return kernel;
    };
    const first = await generation();
    const { port } = first.getResolvedPorts()[0]!;
    await first.teardown();
    // Between generations the port is never released.
    expect(await connectOutcome(port)).toBe("connected");
    const second = await generation();
    expect(second.getResolvedPorts()[0]).toMatchObject({ port, suppliedBy: "kernel" });
    await second.teardown();
    expect(await connectOutcome(port)).toBe("connected");
    await carry.close();
    expect(await connectOutcome(port)).toBe("ECONNREFUSED");
  }, 60_000);
});

describe("a socket failing after it listens", () => {
  const recording = () => {
    const error = vi.fn();
    return { error, log: { error } as unknown as Logger };
  };
  const declaration = (transport: "tcp" | "udp"): ApplicationPortDeclaration => ({
    name: "web",
    description: "",
    env: "WEB_PORT",
    arg: null,
    protocol: transport === "udp" ? "udp" : "http",
    transport,
    exposure: "network",
  });
  /** Binds as the kernel does, keeping the socket so a test can make it fail. */
  function capturing() {
    const captured: { socket?: net.Server | dgram.Socket } = {};
    const listen = (socket: net.Server | dgram.Socket) => {
      captured.socket = socket;
      return new Promise<void>((resolve) => {
        if (socket instanceof net.Server) socket.listen({ host: "127.0.0.1", port: 0 }, resolve);
        else socket.bind({ address: "127.0.0.1", port: 0 }, resolve);
      });
    };
    return { captured, listen };
  }
  const refusal = () => Object.assign(new Error("accept EMFILE: too many open files"), { code: "EMFILE" });

  it("is logged naming the port and the OS reason, and closed, without ending the process", async () => {
    const { captured, listen } = capturing();
    const { error, log } = recording();
    const assigned = await assignPortSocket(declaration("tcp"), new HeldListenerTable("kernel", () => {}), log, listen);
    cleanups.push(() => assigned.close());
    expect(() => captured.socket!.emit("error", refusal())).not.toThrow();
    expect(error).toHaveBeenCalledOnce();
    expect(error.mock.calls[0]![0]).toContain("ports.web failed: accept EMFILE: too many open files");
    expect(await connectOutcome(assigned.port)).toBe("ECONNREFUSED");
  });

  it("is logged for a udp socket the same way, on the logger of the generation that carried it last", async () => {
    const { captured, listen } = capturing();
    const first = recording();
    const next = recording();
    const assigned = await assignPortSocket(declaration("udp"), new HeldListenerTable("kernel", () => {}), first.log, listen);
    cleanups.push(() => assigned.close());
    assigned.detach();
    assigned.attach(new HeldListenerTable("kernel", () => {}), next.log);
    expect(() => captured.socket!.emit("error", refusal())).not.toThrow();
    expect(first.error).not.toHaveBeenCalled();
    expect(next.error.mock.calls[0]![0]).toContain("ports.web failed: accept EMFILE: too many open files");
  });

  it("is not handed to the next generation by a carry once it has failed", async () => {
    const { captured, listen } = capturing();
    const { log } = recording();
    const assigned = await assignPortSocket(declaration("tcp"), new HeldListenerTable("kernel", () => {}), log, listen);
    cleanups.push(() => assigned.close());
    const carry = new AssignedPortCarry();
    carry.keep("web", assigned);
    captured.socket!.emit("error", refusal());
    expect(assigned.closed).toBe(true);
    expect(carry.take("web", "tcp")).toBeUndefined();
  });

  it("ends a held connection's inbound with the connection's error, so a reset is not a close", async () => {
    const table = new HeldListenerTable("kernel", () => {});
    const assigned = await assignPortSocket(declaration("tcp"), table, NOOP_LOGGER);
    cleanups.push(() => assigned.close());
    const inbound = new Promise<AsyncIterable<Uint8Array>>((resolve) => {
      table.attach("test").claim(assigned.port, (connection) => resolve(connection.inbound), "test", NOOP_LOGGER);
    });
    const client = net.connect(assigned.port, "127.0.0.1");
    await new Promise((resolve) => client.once("connect", resolve));
    client.resetAndDestroy();
    await expect(
      (async () => {
        for await (const chunk of await inbound) void chunk;
      })(),
    ).rejects.toMatchObject({ code: "ECONNRESET" });
  });
});
