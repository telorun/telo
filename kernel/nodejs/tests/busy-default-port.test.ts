import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import type { ApplicationInputResolver, UnresolvedApplicationInput } from "../src/unresolved-inputs.js";

/**
 * A port whose value is its `default:`, asked about only where a person can
 * answer: in use, it reaches the resolver as a refused input, and the answer
 * `0` has the kernel assign a free port.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, "__fixtures__", "assigned-port", "web");
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Holds a port, and an application whose `port` entry defaults to it. */
async function occupied(): Promise<{ port: number; manifest: string }> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  const { port } = server.address() as net.AddressInfo;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-busy-default-"));
  cleanups.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, "telo.yaml");
  fs.mkdirSync(path.join(dir, "nodejs"));
  fs.copyFileSync(path.join(WEB, "nodejs", "web.mjs"), path.join(dir, "nodejs", "web.mjs"));
  // The fixture's own manifest, its port defaulting to the one held.
  const written = fs
    .readFileSync(path.join(WEB, "telo.yaml"), "utf8")
    .replace("env: WEB_PORT, protocol: http", `env: BUSY_PORT, protocol: http, default: ${port}`);
  fs.writeFileSync(manifest, written);
  return { port, manifest };
}

async function load(manifest: string, resolver?: ApplicationInputResolver, env: Record<string, string> = {}) {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env });
  cleanups.push(() => kernel.teardown());
  await kernel.load(manifest, resolver ? { inputResolver: resolver } : undefined);
  return kernel;
}

describe("a default port in use", () => {
  it("reaches the resolver as a refused input, and the answer 0 boots on a free port", async () => {
    const { port, manifest } = await occupied();
    const asked: UnresolvedApplicationInput[][] = [];
    const kernel = await load(manifest, async (unresolved) => {
      asked.push([...unresolved]);
      return new Map(unresolved.map((input) => [input.id, "0"]));
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual([expect.objectContaining({ id: "ports.http", block: "ports", env: "BUSY_PORT", refusal: `port ${port} is in use` })]);
    const resolved = kernel.getResolvedPorts()[0]!;
    expect(resolved.suppliedBy).toBe("kernel");
    expect(resolved.port).not.toBe(port);
  });

  it("is kept when the person declines", async () => {
    const { port, manifest } = await occupied();
    const kernel = await load(manifest, async () => undefined);
    expect(kernel.getResolvedPorts()[0]!.port).toBe(port);
  });

  it("is not asked about without a resolver", async () => {
    const { port, manifest } = await occupied();
    const kernel = await load(manifest);
    expect(kernel.getResolvedPorts()[0]!.port).toBe(port);
  });

  it("is not asked about when the environment supplies the port", async () => {
    const { manifest } = await occupied();
    let asked = false;
    const kernel = await load(
      manifest,
      async () => {
        asked = true;
        return undefined;
      },
      { BUSY_PORT: "0" },
    );
    expect(asked).toBe(false);
    expect(kernel.getResolvedPorts()[0]!.suppliedBy).toBe("kernel");
  });
});
