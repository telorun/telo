import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

/**
 * `telo run --watch` takes no hold of its own: each generation runs as a plain
 * run would, so a one-shot app is torn down when it finishes and reports its
 * exit code, while the session stays up for the next edit; a Service holds the
 * kernel itself and keeps serving.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../bin/telo.ts");
const MODULES = path.resolve(HERE, "../../../modules");

let scratch: string;
let child: ChildProcess | undefined;

beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-watch-")));
  fs.writeFileSync(path.join(scratch, "debug-ui.html"), "<html></html>");
});

// `bun` on PATH is pnpm's shell shim, which runs the real binary as its child:
// signalling only the shim leaves the watch session running. The session gets a
// process group of its own, and the whole group is stopped.
afterEach(async () => {
  if (child?.pid !== undefined) await stopGroup(child.pid);
  child = undefined;
}, 20_000);

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // The group is our own child's, so EPERM means only zombies remain: Darwin
    // answers EPERM, not ESRCH, for a group whose members have all exited.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH" || code === "EPERM") return false;
    throw error;
  }
}

async function stopGroup(pid: number): Promise<void> {
  if (!groupAlive(pid)) return;
  process.kill(-pid, "SIGTERM");
  const deadline = Date.now() + 15_000;
  while (groupAlive(pid)) {
    if (Date.now() > deadline) {
      process.kill(-pid, "SIGKILL");
      throw new Error(`watch session ${pid} did not stop within 15s of SIGTERM`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function appDir(name: string, manifest: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "telo.yaml"), manifest);
  return dir;
}

const moduleSource = (dir: string, name: string) =>
  path.relative(dir, path.join(MODULES, name)).split(path.sep).join("/");

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function watch(dir: string, env: Record<string, string> = {}): Promise<ChildProcess> {
  const inspect = await freePort();
  child = spawn(
    "bun",
    [CLI, "run", "--watch", "--debug", `--inspect=127.0.0.1:${inspect}`, "--no-open", "--no-input", "telo.yaml"],
    {
      cwd: dir,
      env: {
        ...process.env,
        ...env,
        TELO_CACHE_DIR: path.join(scratch, "cache"),
        TELO_DEBUG_UI_PATH: path.join(scratch, "debug-ui.html"),
      },
      stdio: ["ignore", "ignore", "ignore"],
      detached: true,
    },
  );
  return child;
}

type Frame = { kind: string; event?: string; payload?: any; line?: string };

function frames(dir: string): Frame[] {
  const file = path.join(dir, ".telo.debug.jsonl");
  if (!fs.existsSync(file)) return [];
  // The session is still appending: the text after the last newline may be half a frame.
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.pop();
  return lines
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Frame);
}

const events = (dir: string, name: string) => frames(dir).filter((f) => f.kind === "event" && f.event === name);

// A generation's boot is a full load and analysis, which a contended runner can stretch past
// a minute; each wait may take most of the test's 180s, which still bounds the whole test.
async function until(what: string, done: () => boolean, timeoutMs = 170_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

// On Windows `bun` is a `.cmd` shim, reachable only through cmd.exe, which a
// long-lived watched process killed by the test cannot be spawned through.
describe.skipIf(process.platform === "win32")("telo run --watch", () => {
  it("ends a one-shot generation with its exit code, stays up, and starts the next on an edit", async () => {
    const dir = path.join(scratch, "one-shot");
    const manifest = (word: string) => `kind: Telo.Application
metadata:
  name: WatchOneShot
imports:
  Console: ${moduleSource(dir, "console")}
  Run: ${moduleSource(dir, "run")}
targets:
  - !ref main
---
kind: Telo.Sequence
metadata:
  name: main
steps:
  - name: say
    invoke:
      kind: Console.WriteLine
    inputs:
      output: ${word}
`;
    appDir("one-shot", manifest("generation-one"));
    const session = await watch(dir);

    await until("the first generation to stop", () => events(dir, "Kernel.Stopped").length === 1);
    expect(events(dir, "Kernel.Stopped")[0]!.payload).toEqual({ exitCode: 0 });
    expect(events(dir, "Kernel.Stopping")).toHaveLength(1);
    await settle();
    expect(session.exitCode).toBeNull();
    expect(session.signalCode).toBeNull();
    expect(events(dir, "Kernel.Starting")).toHaveLength(1);

    fs.writeFileSync(path.join(dir, "telo.yaml"), manifest("generation-two"));
    await until("the second generation to stop", () => events(dir, "Kernel.Stopped").length === 2);
    expect(events(dir, "Kernel.Starting")).toHaveLength(2);
    expect(frames(dir).some((f) => f.kind === "log" && f.line?.includes("generation-two"))).toBe(true);
    expect(session.exitCode).toBeNull();
  }, 180_000);

  it("keeps a Service serving, since the Service holds the kernel itself", async () => {
    const dir = path.join(scratch, "service");
    appDir(
      "service",
      `kind: Telo.Application
metadata:
  name: WatchService
imports:
  Http: ${moduleSource(dir, "http-server")}
  Run: ${moduleSource(dir, "run")}
targets:
  - !ref server
ports:
  http:
    env: PORT
    protocol: tcp
---
kind: Http.Server
metadata:
  name: server
listen:
  port: !cel "ports.http"
mounts:
  - path: /
    mount: !ref api
---
kind: Http.Api
metadata:
  name: api
routes:
  - request:
      path: /ping
      method: GET
    handler:
      kind: Telo.Value
      value:
        message: pong
    returns:
      - status: 200
        content:
          application/json:
            schema:
              type: object
              properties:
                message: { type: string }
              required: [message]
            body:
              message: !cel "result.message"
`,
    );
    const port = await freePort();
    await watch(dir, { PORT: String(port) });

    await until("the server to start", () => events(dir, "Kernel.Started").length === 1);
    await settle();
    const res = await fetch(`http://127.0.0.1:${port}/ping`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "pong" });
    expect(events(dir, "Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("starts a new generation when a child application's manifest is edited", async () => {
    const dir = path.join(scratch, "parent");
    const manifest = (word: string) => `kind: Telo.Application
metadata:
  name: WatchedChild
imports:
  Console: ${moduleSource(path.join(scratch, "child"), "console")}
  Run: ${moduleSource(path.join(scratch, "child"), "run")}
targets:
  - !ref main
---
kind: Telo.Sequence
metadata:
  name: main
steps:
  - name: say
    invoke:
      kind: Console.WriteLine
    inputs:
      output: ${word}
`;
    appDir("child", manifest("child-one"));
    appDir(
      "parent",
      `kind: Telo.Application
metadata:
  name: WatchedParent
imports:
  App: ${moduleSource(dir, "app")}
targets:
  - !ref child
---
kind: App.Instance
metadata:
  name: child
source: ../child
`,
    );
    await watch(dir);

    await until("the first generation to stop", () => events(dir, "Kernel.Stopped").length === 1);
    await settle();
    expect(events(dir, "Kernel.Starting")).toHaveLength(1);

    fs.writeFileSync(path.join(scratch, "child", "telo.yaml"), manifest("child-two"));
    await until("the second generation to stop", () => events(dir, "Kernel.Stopped").length === 2);
    expect(events(dir, "Kernel.Starting")).toHaveLength(2);
  }, 180_000);

  it("gives each generation's servers its own live-reload generation, tagged into the pages they serve", async () => {
    const dir = path.join(scratch, "live-reload");
    const manifest = (title: string) => `kind: Telo.Application
metadata:
  name: WatchLiveReload
imports:
  Http: ${moduleSource(dir, "http-server")}
targets:
  - !ref server
ports:
  http:
    env: PORT
    protocol: http
---
kind: Http.Server
metadata:
  name: server
listen:
  port: !cel "ports.http"
mounts:
  - path: /
    mount: !ref site
---
kind: Http.Static
metadata:
  name: site
  description: ${title}
root: !module-path ./site
`;
    appDir("live-reload", manifest("one"));
    fs.mkdirSync(path.join(dir, "site"));
    fs.writeFileSync(path.join(dir, "site", "index.html"), "<html><body>hello</body></html>");
    const port = await freePort();
    await watch(dir, { PORT: String(port) });

    const helloOf = async (): Promise<string> => {
      const response = await fetch(`http://127.0.0.1:${port}/_telo/live-reload/events`);
      const reader = response.body!.getReader();
      const text = new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      return JSON.parse(text.split("data: ")[1]!).generation;
    };
    const taggedWith = async () => {
      const page = await (await fetch(`http://127.0.0.1:${port}/`, { headers: { "sec-fetch-dest": "document" } })).text();
      return /data-generation="([^"]+)"/.exec(page)?.[1];
    };

    await until("the first generation to start", () => events(dir, "Kernel.Started").length === 1);
    const first = await helloOf();
    expect(first).not.toBe("");
    expect(await taggedWith()).toBe(first);

    fs.writeFileSync(path.join(dir, "telo.yaml"), manifest("two"));
    await until("the reload", () => events(dir, "Kernel.Reconciled").length === 1);
    const second = await helloOf();
    expect(second).not.toBe(first);
    expect(await taggedWith()).toBe(second);
  }, 180_000);

  it("keeps the number of a port supplied 0 across an edit, so the URL stays", async () => {
    const dir = path.join(scratch, "assigned-port");
    const manifest = (word: string) => `kind: Telo.Application
metadata:
  name: WatchAssigned${word}
imports:
  Http: ${moduleSource(dir, "http-server")}
  Run: ${moduleSource(dir, "run")}
targets:
  - !ref server
ports:
  http:
    env: PORT
    protocol: http
---
kind: Http.Server
metadata:
  name: server
listen:
  port: !cel "ports.http"
mounts:
  - path: /
    mount: !ref api
---
kind: Http.Api
metadata:
  name: api
routes:
  - request:
      path: /ping
      method: GET
    handler:
      kind: Telo.Value
      value:
        message: ${word}
    returns:
      - status: 200
        content:
          application/json:
            schema:
              type: object
              properties:
                message: { type: string }
              required: [message]
            body:
              message: !cel "result.message"
`;
    appDir("assigned-port", manifest("one"));
    await watch(dir, { PORT: "0" });

    const started = () => events(dir, "Kernel.Started").length;
    await until("the first generation to serve", () => started() === 1);
    const portOf = (nth: number) => events(dir, "Kernel.PortsResolved")[nth]!.payload.ports[0].port as number;
    const port = portOf(0);
    expect(port).toBeGreaterThan(0);
    await settle();
    expect(await (await fetch(`http://127.0.0.1:${port}/ping`)).json()).toEqual({ message: "one" });

    // A changed application document is what builds another kernel, which must keep the port.
    fs.writeFileSync(path.join(dir, "telo.yaml"), manifest("two"));
    await until("the second generation to serve", () => started() === 2);
    await settle();
    expect(portOf(1)).toBe(port);
    expect(await (await fetch(`http://127.0.0.1:${port}/ping`)).json()).toEqual({ message: "two" });
  }, 180_000);
});
