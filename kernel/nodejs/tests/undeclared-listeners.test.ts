import * as dgram from "node:dgram";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import { reserveFreePortNumber } from "../src/assigned-ports.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { undeclaredListenerRefusal } from "../src/undeclared-listeners.js";

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "undeclared-listener", "telo.yaml");

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

describe("a port no listen endpoint reads", () => {
  it("is given a free number nothing holds when supplied 0, left for whoever reads it to bind", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { PORT: "0" } });
    kernels.push(kernel);
    await kernel.load(ENTRY);
    const [port] = kernel.getResolvedPorts();
    expect(port?.name).toBe("http");
    expect(port?.port).toBeGreaterThan(0);
    expect(port?.suppliedBy).toBeUndefined();
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port!.port, "127.0.0.1", resolve));
    server.close();
  });

  it("counts a listener declared in a scope of a sequence written inline in a step", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { PORT: "0" } });
    kernels.push(kernel);
    await kernel.load(path.join(path.dirname(ENTRY), "inline-step.yaml"));
    expect(kernel.getResolvedPorts().map((port) => port.name)).toEqual(["http"]);
  });
});

describe("a free number", () => {
  it.each([
    ["tcp", net.Server],
    ["udp", dgram.Socket],
  ] as const)("is asked of a %s socket", async (transport, socketType) => {
    const asked: unknown[] = [];
    const reserved = await reserveFreePortNumber({ name: "p", transport } as ApplicationPortDeclaration, async (socket) => {
      asked.push(socket);
      if (socket instanceof net.Server) await new Promise<void>((resolve) => socket.listen({ host: "127.0.0.1", port: 0 }, resolve));
      else await new Promise<void>((resolve) => socket.bind({ address: "127.0.0.1", port: 0 }, resolve));
    });
    await reserved.release();
    expect(reserved.port).toBeGreaterThan(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeInstanceOf(socketType);
  });

  it("gives two ports no one number while the first is still reserved, and frees it when released", async () => {
    const declaration = { name: "p", transport: "tcp" } as ApplicationPortDeclaration;
    const first = await reserveFreePortNumber(declaration);
    const second = await reserveFreePortNumber(declaration);
    expect(second.port).not.toBe(first.port);
    await second.release();
    await first.release();
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(first.port, "127.0.0.1", resolve));
    server.close();
  });
});

describe("a socket held for a port no listen endpoint reads", () => {
  const declarations = new Map([["http", { name: "http", env: "PORT" } as ApplicationPortDeclaration]]);
  const marked = new Set(["http"]);

  it("is refused when the host holds it, naming the entry and its env var", () => {
    const refusal = undeclaredListenerRefusal([{ name: "http", suppliedBy: "host" }], marked, declarations);
    expect(refusal?.code).toBe("ERR_PORT_LISTENER_UNDECLARED");
    expect(refusal?.message).toContain("ports.http (PORT) is served from a socket the host holds");
  });

  it("is refused when a parent holds it, saying to supply 0 to this application and read status.ports", () => {
    const refusal = undeclaredListenerRefusal([{ name: "http", suppliedBy: "kernel" }], marked, declarations);
    expect(refusal?.message).toContain("a socket a parent application holds");
    expect(refusal?.message).toContain("supply 0 to this application itself");
    expect(refusal?.message).toContain("status.ports");
  });
});
