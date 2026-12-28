import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/** A real `telo run --watch` process over real files, read through what it prints and its `--debug` stream. */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULES = path.resolve(HERE, "../../../modules");

// `bun` runs the sources; without it the built CLI is run, which a source checkout builds with `tsc`.
const BUN = spawnSync("bun", ["--version"], { stdio: "ignore" }).status === 0;
const COMMAND = BUN
  ? ["bun", path.resolve(HERE, "../bin/telo.ts")]
  : ["node", path.resolve(HERE, "../bin/telo.mjs")];

export const moduleSource = (dir: string, name: string): string =>
  path.relative(dir, path.join(MODULES, name)).split(path.sep).join("/");

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

type Frame = { kind: string; event?: string; payload?: any; line?: string };

export class WatchSession {
  private output = "";
  private constructor(
    readonly dir: string,
    private readonly child: ChildProcess,
  ) {
    child.stdout!.on("data", (chunk) => (this.output += chunk));
    child.stderr!.on("data", (chunk) => (this.output += chunk));
  }

  /** Starts `telo run --watch --debug <target>` in `dir`. The session is its own process group, which `stop` ends whole. */
  static start(dir: string, cache: string, env: Record<string, string> = {}, target = "telo.yaml"): WatchSession {
    const child = spawn(COMMAND[0]!, [COMMAND[1]!, "run", "--watch", "--debug", "--no-input", target], {
      cwd: dir,
      env: { ...process.env, ...env, TELO_CACHE_DIR: cache },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    return new WatchSession(dir, child);
  }

  /** What the session printed, one line each. */
  get lines(): string[] {
    return this.output.split("\n");
  }

  /** The `[watch]` lines, without the path a change names. */
  get watchLines(): string[] {
    return this.lines.filter((line) => line.startsWith("[watch]") && !line.startsWith("[watch] change detected"));
  }

  get frames(): Frame[] {
    const file = path.join(this.dir, ".telo.debug.jsonl");
    if (!fs.existsSync(file)) return [];
    // The session is still appending: the text after the last newline may be half a frame.
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.pop();
    return lines.filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as Frame);
  }

  events(name: string): Frame[] {
    return this.frames.filter((frame) => frame.kind === "event" && frame.event === name);
  }

  write(manifest: string): void {
    fs.writeFileSync(path.join(this.dir, "telo.yaml"), manifest);
  }

  /** How many times a change was detected. */
  get changes(): number {
    return this.lines.filter((line) => line.startsWith("[watch] change detected")).length;
  }

  /** Waits for `done`; a generation's boot is a full load and analysis, which a contended runner stretches. */
  async until(what: string, done: () => boolean, timeoutMs = 170_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!done()) {
      if (this.child.exitCode !== null) throw new Error(`the session ended while waiting for ${what}:\n${this.output}`);
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}:\n${this.output}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Waits until a `[watch]` line has been printed `count` times. */
  async untilPrinted(line: string | RegExp, count = 1): Promise<void> {
    const matches = (each: string) => (typeof line === "string" ? each === line : line.test(each));
    await this.until(`${String(line)} (${count}x)`, () => this.watchLines.filter(matches).length >= count);
  }

  /** Waits until `count` reconciles are in the `--debug` file, which is written apart from the printed line. */
  async untilReconciled(count: number): Promise<void> {
    await this.until(`${count} reconcile event(s)`, () => this.events("Kernel.Reconciled").length >= count);
  }

  alive(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  async stop(): Promise<void> {
    const pid = this.child.pid;
    if (pid === undefined || !groupAlive(pid)) return;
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
}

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
