import * as dgram from "node:dgram";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A Rust controller built on the Rust SDK's napi backend serves the sockets a
 * kernel assigned for ports supplied `0`, through `RunContext::claim_listener` /
 * `claim_datagram_listener`: its kinds are `Telo.Service`s typing `listen` as
 * `Telo.ListenAddress`, and each places its claim's release in the chain `run`
 * returns.
 */
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "rust-held-listener");

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

/** What a connection to `port` receives for `text`, once it has answered. */
function tcpExchange(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let received = "";
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      received += String(chunk);
      if (received.length >= text.length + "kernel:".length) socket.end();
    });
    socket.on("close", () => resolve(received));
    socket.write(text);
  });
}

function udpExchange(port: number, text: string): Promise<string> {
  const client = dgram.createSocket("udp4");
  return new Promise<string>((resolve, reject) => {
    client.once("error", reject);
    client.once("message", (answer) => resolve(String(answer)));
    client.send(text, port, "127.0.0.1", (error) => error && reject(error));
  }).finally(() => client.close());
}

describe("a Rust controller serving held sockets", () => {
  it("echoes over the tcp and udp sockets the kernel assigned, and releases both at teardown", async () => {
    const stderr: string[] = [];
    const kernel = new Kernel({
      sources: [new LocalFileSource()],
      env: { TCP_ECHO_PORT: "0", UDP_ECHO_PORT: "0" },
      stderr: { write: (chunk: string) => void stderr.push(String(chunk)) } as never,
    });
    kernels.push(kernel);
    await kernel.load(FIXTURE);
    await kernel.boot();
    await kernel.runTargets();
    const ports = Object.fromEntries(kernel.getResolvedPorts().map((port) => [port.name, port]));
    expect(ports.tcpEcho).toMatchObject({ transport: "tcp", suppliedBy: "kernel", address: "127.0.0.1" });
    expect(ports.udpEcho).toMatchObject({ transport: "udp", suppliedBy: "kernel", address: "127.0.0.1" });

    expect(await tcpExchange(ports.tcpEcho!.port, "ping")).toBe("kernel:ping");
    expect(await tcpExchange(ports.tcpEcho!.port, "again")).toBe("kernel:again");
    expect(await udpExchange(ports.udpEcho!.port, "ping")).toBe("kernel:ping");
    expect(await udpExchange(ports.udpEcho!.port, "again")).toBe("kernel:again");

    // Idle once both holds are released, which only the chains `run` returned do;
    // their claims' releases unwind first, and a refused inverse fails teardown.
    const idle = kernel.waitForIdle();
    kernels.splice(0);
    await kernel.teardown();
    await idle;
    expect(stderr.join("")).not.toMatch(/EADDRINUSE/);
  }, 600_000);
});
