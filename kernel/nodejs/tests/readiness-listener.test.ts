import * as fs from "fs/promises";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { KERNEL_HOST_VALUES, withoutHostValues } from "../src/host-values.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { parseHealthAddress } from "../src/readiness-listener.js";

/**
 * `TELO_HOST_HEALTH_LISTEN`: the root kernel answers `GET /readyz` from before
 * load — 503 while starting or stopping, 200 once its boot targets have run.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.resolve(here, "__fixtures__/readiness");
const g = globalThis as Record<string, unknown>;

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  delete g.__readinessGate;
  delete g.__readinessDrain;
});

async function writeApp(body: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-readiness-")));
  dirs.push(dir);
  await fs.cp(LIB_DIR, path.join(dir, "lib"), { recursive: true });
  const appPath = path.join(dir, "telo.yaml");
  await fs.writeFile(
    appPath,
    `kind: Telo.Application\nmetadata: { name: ReadinessApp, version: 1.0.0 }\nimports: { Probe: ./lib/telo.yaml }\n${body}`,
  );
  return appPath;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const status = async (port: number, method = "GET", url = "/readyz") =>
  (await fetch(`http://127.0.0.1:${port}${url}`, { method })).status;

const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("condition never held");
};

function gated(): { open: () => void } {
  let open!: () => void;
  g.__readinessGate = new Promise<void>((r) => (open = r));
  return { open };
}

describe("the readiness listener", () => {
  it("answers 503 during a slow boot target, 200 once it has run, and 503 while stopping", async () => {
    const appPath = await writeApp(`targets: [!ref slow, !ref drain]
---
kind: Probe.Gate
metadata: { name: slow }
---
kind: Probe.Drain
metadata: { name: drain }
`);
    const { open } = gated();
    let drained!: () => void;
    g.__readinessDrain = new Promise<void>((r) => (drained = r));
    const port = await freePort();
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { TELO_HOST_HEALTH_LISTEN: `127.0.0.1:${port}` } });
    await kernel.load(appPath);
    await kernel.boot();
    const started = kernel.runTargets();
    await until(async () => (await status(port)) === 503);
    expect(await status(port, "HEAD")).toBe(503);
    open();
    await started;
    expect(await status(port)).toBe(200);
    expect(await status(port, "GET", "/other")).toBe(404);
    expect(await status(port, "POST")).toBe(405);
    const stopped = kernel.teardown();
    await until(async () => (await status(port)) === 503);
    drained();
    await stopped;
    await expect(status(port)).rejects.toThrow();
  }, 30_000);

  it("makes a portless application with no targets ready once it has started", async () => {
    const appPath = await writeApp("");
    const port = await freePort();
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { TELO_HOST_HEALTH_LISTEN: `127.0.0.1:${port}` } });
    await kernel.load(appPath);
    await kernel.boot();
    await kernel.runTargets();
    expect(await status(port)).toBe(200);
    await kernel.teardown();
  }, 30_000);

  it("is refused before anything runs when the value is invalid or the address is taken", async () => {
    const appPath = await writeApp("");
    for (const bad of ["8080", ":0", ":70000", ":", "0.0.0.0:0", "0.0.0.0:70000", "::1:8080", "[::1]", "a b:80"]) {
      const kernel = new Kernel({ sources: [new LocalFileSource()], env: { TELO_HOST_HEALTH_LISTEN: bad } });
      await expect(kernel.load(appPath)).rejects.toMatchObject({
        code: "ERR_HEALTH_LISTEN_INVALID",
        message: expect.stringContaining(`TELO_HOST_HEALTH_LISTEN is ${JSON.stringify(bad)}`),
      });
    }
    const taken = net.createServer();
    await new Promise<void>((r) => taken.listen(0, "127.0.0.1", r));
    const { port } = taken.address() as net.AddressInfo;
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { TELO_HOST_HEALTH_LISTEN: `127.0.0.1:${port}` } });
    await expect(kernel.load(appPath)).rejects.toMatchObject({
      code: "ERR_HEALTH_LISTEN_UNAVAILABLE",
      message: expect.stringContaining(`"127.0.0.1:${port}"`),
    });
    taken.close();
  });

  it("reads any host, an IPv6 one bracketed", () => {
    expect(parseHealthAddress("0.0.0.0:8080")).toEqual({ host: "0.0.0.0", port: 8080 });
    expect(parseHealthAddress("localhost:1")).toEqual({ host: "localhost", port: 1 });
    expect(parseHealthAddress("[::1]:8080")).toEqual({ host: "::1", port: 8080 });
    expect(parseHealthAddress(":8080")).toEqual({ port: 8080 });
  });

  it("answers on a host-less :<port>", async () => {
    const appPath = await writeApp("");
    const port = await freePort();
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { TELO_HOST_HEALTH_LISTEN: `:${port}` } });
    await kernel.load(appPath);
    expect(await status(port)).toBe(503);
    await kernel.boot();
    await kernel.runTargets();
    expect(await status(port)).toBe(200);
    await kernel.teardown();
  }, 30_000);

  it("is hidden from controllers and never handed to a child application", () => {
    expect(KERNEL_HOST_VALUES).toContain("TELO_HOST_HEALTH_LISTEN");
    expect(withoutHostValues({ TELO_HOST_HEALTH_LISTEN: "0.0.0.0:8080", KEEP: "1" })).toEqual({ KEEP: "1" });
  });
});
