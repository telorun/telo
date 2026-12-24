import { Kernel, LocalFileSource } from "@telorun/kernel";
import { ManualClock } from "@telorun/sdk";
import { execFileSync } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * What a manifest cannot show: the delays, which only a clock the test moves tells from any
 * other wait, and the end of the script that contains the program.
 */

const fixture = (name: string) => fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface Status {
  pid: number | null;
  state: string;
  restarts: number;
}

class Supervised {
  readonly clock = new ManualClock(Date.UTC(2030, 0, 1));
  readonly messages: string[] = [];
  private readonly kernel: Kernel;
  private written = "";

  constructor(behaviour: "obeys" | "ignores" | "floods" | "fails", ports: Record<string, number> = {}) {
    this.kernel = new Kernel({
      sources: [new LocalFileSource()],
      env: {
        ...process.env,
        SUPERVISED_NODE: process.execPath,
        SUPERVISED_SCRIPT: fixture("program.mjs"),
        SUPERVISED_BEHAVIOUR: behaviour,
        SUPERVISED_PORTS: JSON.stringify(ports),
      },
      clock: this.clock,
      stderr: { write: (chunk: unknown) => (this.read(String(chunk)), true) } as never,
    });
  }

  private read(text: string): void {
    this.written += text;
    const lines = this.written.split("\n");
    this.written = lines.pop()!;
    for (const line of lines) if (line.startsWith("{")) this.messages.push((JSON.parse(line) as { msg: string }).msg);
  }

  async load(): Promise<void> {
    await this.kernel.load(fixture("supervised.yaml"));
    await this.kernel.boot();
  }

  start(): Promise<void> {
    return this.kernel.runTargets();
  }

  stop(): Promise<void> {
    return this.kernel.teardown();
  }

  /** What an interrupt at the terminal does. */
  cancel(): void {
    this.kernel.cancel("interrupted");
  }

  async status(): Promise<Status> {
    const { pid, state, restarts } = (await this.kernel.invoke("Telo.Value.status", {})) as Record<keyof Status, unknown>;
    return { pid: pid === null ? null : Number(pid), state: String(state), restarts: Number(restarts) };
  }

  /** The status once the program is ready after `restarts` restarts. */
  async ready(restarts: number): Promise<Status & { pid: number }> {
    for (;;) {
      const status = await this.status();
      if (status.state === "ready" && status.restarts === restarts) return status as Status & { pid: number };
      await tick();
    }
  }

  async logged(text: string, times = 1): Promise<void> {
    while (this.messages.filter((message) => message.includes(text)).length < times) await tick();
  }
}

const running: Supervised[] = [];
afterEach(async () => {
  for (const each of running.splice(0)) await each.stop();
});

async function supervised(...options: ConstructorParameters<typeof Supervised>): Promise<Supervised> {
  const started = new Supervised(...options);
  running.push(started);
  await started.load();
  return started;
}

const exists = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A port nothing serves. */
async function freePort(): Promise<number> {
  const holder = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => holder.once("listening", resolve));
  const { port } = holder.address() as AddressInfo;
  await new Promise((resolve) => holder.close(resolve));
  return port;
}

describe("a supervised program", () => {
  it("is started again after a delay that doubles to the longest, and starts over once it stayed ready that long", async () => {
    const app = await supervised("obeys");
    await app.start();
    const delays = [1, 2, 4, 4];
    for (const [restarts, seconds] of delays.entries()) {
      process.kill((await app.ready(restarts)).pid, "SIGKILL");
      await app.logged("it is started again in", restarts + 1);
      expect(app.messages.at(-1)).toContain(`it is started again in ${seconds}s`);
      app.clock.advance(seconds * 1_000 - 1);
      await tick();
      expect(await app.status()).toEqual({ pid: null, state: "exited", restarts });
      app.clock.advance(1);
    }
    const { pid } = await app.ready(delays.length);
    app.clock.advance(4_000);
    process.kill(pid, "SIGKILL");
    await app.logged("it is started again in", delays.length + 1);
    expect(app.messages.at(-1)).toContain("it is started again in 1s");
  }, 120_000);

  it("is not started again when the application stops during the delay", async () => {
    const app = await supervised("obeys");
    await app.start();
    process.kill((await app.ready(0)).pid, "SIGKILL");
    await app.logged("it is started again in");
    await app.stop();
    expect(app.clock.timerCount()).toBe(0);
  }, 120_000);

  it("is not started again when it ends before it was ready", async () => {
    const app = await supervised("fails", { http: await freePort() });
    let failure: unknown;
    const start = app.start().catch((error: unknown) => (failure = error));
    while (failure === undefined) {
      app.clock.advance(100);
      await tick();
    }
    await start;
    expect(String((failure as Error).message)).toContain("exited with status 3 before it was ready: no such account");
    await app.stop();
    expect(app.clock.timerCount()).toBe(0);
  }, 120_000);

  it("is stopped when the application is interrupted while it is starting", async () => {
    const app = await supervised("obeys", { http: await freePort() });
    const start = app.start().catch((error: unknown) => error);
    await app.logged("started");
    const { pid, state } = await app.status();
    expect(state).toBe("starting");
    app.cancel();
    await start;
    expect(exists(pid!)).toBe(false);
    await app.stop();
    expect(app.clock.timerCount()).toBe(0);
  }, 120_000);

  it("has a line of any length logged in pieces, a secret in it redacted wherever it is cut", async () => {
    const app = await supervised("floods");
    await app.start();
    await app.logged("xxx");
    await app.stop();
    const written = app.messages.filter((message) => /^[xy]|redacted/.test(message));
    expect(written.length).toBeGreaterThan(1);
    expect(written.join("")).toBe(`${"x".repeat(65_530)}[redacted]${"y".repeat(4_000)}asked to stop, floods`);
  }, 120_000);

  it("is asked to stop, and awaited until it has", async () => {
    const app = await supervised("obeys");
    await app.start();
    const { pid } = await app.ready(0);
    await app.logged("started");
    await app.stop();
    expect(app.messages).toContain("asked to stop, obeys");
    expect(exists(pid)).toBe(false);
  }, 120_000);

  it("is ended once its grace is over when it ignores the request", async () => {
    const app = await supervised("ignores");
    await app.start();
    const { pid } = await app.ready(0);
    await app.logged("started");
    const stopped = app.stop();
    await app.logged("asked to stop, ignores");
    app.clock.advance(20_000 - 1);
    await tick();
    expect(exists(pid)).toBe(true);
    app.clock.advance(1);
    await stopped;
    expect(exists(pid)).toBe(false);
  }, 120_000);

  // A process table naming each parent is read with `ps`, which Windows lacks.
  it.skipIf(process.platform === "win32")("is ended and started again when what contains its processes ends", async () => {
    const app = await supervised("obeys");
    await app.start();
    const { pid } = await app.ready(0);
    const guards = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(([, parent, ...command]) => Number(parent) === process.pid && command.join(" ").includes("guards/posix.sh"));
    expect(guards).toHaveLength(1);
    process.kill(Number(guards[0]![0]), "SIGKILL");
    await app.logged("it is started again in");
    expect(exists(pid)).toBe(false);
    app.clock.advance(1_000);
    await app.ready(1);
  }, 120_000);
});
