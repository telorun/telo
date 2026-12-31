import * as dgram from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatRuntimeFailure, ManualClock, type RuntimeRun } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { HostListeners } from "../src/host-listeners.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { CHILD_EXIT_GRACE_MS, CHILD_OUTPUT_DRAIN_MS, CHILD_TEARDOWN_GRACE_MS } from "../src/child-process-run.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";
import { alive, killUnlessGone, pidIn, until } from "./process-observation.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";

/**
 * `ctx.runtime.run` with `isolation: process` runs the child in a process of its
 * own (`kernel/specs/runtime-seam.md`), so a child cannot stall its parent or a
 * sibling, and one that dies is reported rather than taking the parent along.
 * What a child sees whichever isolation it runs under is pinned for both.
 */
const FIXTURES = fileURLToPath(new URL("./__fixtures__/runtime-child/", import.meta.url));
const fixture = (name: string) => join(FIXTURES, name);

function seamOver(...sources: ConstructorParameters<typeof Kernel>[0]["sources"]): KernelRuntimeSeam {
  return new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources, env: {} }));
}

/** A seam whose kernel reads `time`, so a test moves the parent's grace and drain bounds itself. */
function seamTimedBy(time: ManualClock, ...sources: ConstructorParameters<typeof Kernel>[0]["sources"]): KernelRuntimeSeam {
  return new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources, env: {}, clock: time }));
}

/** What every child here asks for: the behaviours below are a process's. */
const PROCESS = { isolation: "process" } as const;

/** Raised above the runner's default: each poll of a child process waits up to 60 s, naming what it awaited. */
const POLLING_TEST_MS = 90_000;

/** A process id no process holds any more: the parent has reaped it, and with that seen it exit. */
const gone = (pid: number) => () => (alive(pid) ? undefined : true);

async function drained(stream: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}

describe("a child application in a process of its own", () => {
  it("runs beside a sibling that holds its own thread", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-child-spin-"));
    try {
      const marker = join(scratch, "go");
      const memory = new MemorySource();
      memory.set("quick", "kind: Telo.Application\nmetadata: { name: Quick }\n");
      const seam = seamOver(new LocalFileSource(), memory);
      const spinning = await seam.run(fixture("busy-wait.yaml"), { isolation: "process", inputs: { variables: { marker } } });
      try {
        const quick = await seam.run("memory://quick", PROCESS);
        const quickStderr = drained(quick.stderr);
        // In one process the spinning child would hold the thread, and the sibling never start.
        await quick.started;
        expect(await quick.exitCode, await quickStderr).toBe(0);
      } finally {
        // Released whatever happened, so a failure leaves no process spinning into the next test.
        writeFileSync(marker, "");
      }
      expect(await spinning.exitCode).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, POLLING_TEST_MS);

  it("whose process dies without a word fails with ERR_CHILD_PROCESS_EXITED, rendered on its stderr", async () => {
    const run = await seamOver(new LocalFileSource()).run(fixture("crash.yaml"), PROCESS);
    const stderr = drained(run.stderr);
    const failure = await run.failure;
    // Windows has no signals: a process killed outright exits with code 1.
    const ended = process.platform === "win32" ? "exited with code 1" : "was ended by SIGKILL";
    expect(failure).toEqual({
      code: "ERR_CHILD_PROCESS_EXITED",
      message: `The child application's process ${ended} before reporting how it ended.`,
    });
    expect(await run.exitCode).toBe(1);
    expect((await stderr).endsWith(formatRuntimeFailure(failure!, (source) => source))).toBe(true);
  });

  it("reads manifests a host holds in memory through the parent", async () => {
    const memory = new MemorySource();
    // A module is a directory: `app`'s relative files sit beneath it.
    memory.set("app/lib", "kind: Telo.Library\nmetadata: { name: Lib, version: 1.0.0 }\nexports: { resources: [answer] }\n---\nkind: Telo.Value\nmetadata: { name: answer }\nvalue: 42\n");
    memory.set(
      "app",
      "kind: Telo.Application\nmetadata: { name: App, version: 1.0.0 }\nimports: { Lib: ./lib }\ninclude: [./part]\ntargets: [!ref main]\n",
    );
    memory.set(
      "app/part",
      "kind: Telo.Sequence\nmetadata: { name: main }\nsteps:\n  - name: read\n    invoke: !ref Lib.answer\n",
    );
    const run = await seamOver(memory).run("memory://app", PROCESS);
    const stderr = drained(run.stderr);
    expect(await run.exitCode).toBe(0);
    expect(await run.failure).toBeUndefined();
    expect(await stderr).toBe("");
  });

  it("serves the host's held tcp and udp sockets through its parent", async () => {
    const udp = dgram.createSocket("udp4");
    await new Promise<void>((resolve) => udp.bind(0, "127.0.0.1", resolve));
    // Half-open, so the echo can answer a client that has ended its side.
    const tcp = net.createServer({ allowHalfOpen: true });
    await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    const udpPort = udp.address().port;
    const tcpPort = (tcp.address() as net.AddressInfo).port;
    const host = new HostListeners({
      ports: [
        { port: tcpPort, address: "127.0.0.1" },
        {
          port: udpPort,
          address: "127.0.0.1",
          transport: "udp",
          send: (data, peer) => {
            const at = peer.lastIndexOf(":");
            return new Promise<void>((resolve, reject) =>
              udp.send(data, Number(peer.slice(at + 1)), peer.slice(0, at), (error) => (error ? reject(error) : resolve())),
            );
          },
        },
      ],
      unavailable: () => ({ contentType: "text/plain", body: "unavailable" }),
    });
    udp.on("message", (data, from) => host.admitDatagram(udpPort, { peer: `${from.address}:${from.port}`, data }));
    tcp.on("connection", (socket) => host.admit(tcpPort, { socket, peer: `${socket.remoteAddress}:${socket.remotePort}` }));
    let run: RuntimeRun | undefined;
    try {
      const kernel = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {}, listeners: host });
      run = await new KernelRuntimeSeam(kernel).run(fixture("servers.yaml"), {
        isolation: "process",
        inputs: { ports: { tcp: tcpPort, udp: udpPort } },
      });
      await run.started;

      const client = dgram.createSocket("udp4");
      try {
        const echoed = await new Promise<string>((resolve, reject) => {
          client.once("message", (data) => resolve(String(data)));
          client.send("datagram", udpPort, "127.0.0.1", (error) => error && reject(error));
        });
        expect(echoed).toBe("datagram");
      } finally {
        client.close();
      }

      const echoed = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(tcpPort, "127.0.0.1", () => socket.end("connection"));
        let text = "";
        socket.on("data", (chunk) => (text += chunk));
        socket.on("end", () => resolve(text));
        socket.on("error", reject);
      });
      expect(echoed).toBe("connection");
    } finally {
      await run?.cancel();
      udp.close();
      tcp.close();
    }
  });

  it("builds a cold cache beside a sibling, neither reading the other's half-written entry", async () => {
    const root = mkdtempSync(join(tmpdir(), "telo-child-cache-"));
    try {
      const memory = new MemorySource();
      memory.set("parent", "kind: Telo.Application\nmetadata: { name: Parent }\n");
      const parent = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource(), memory], env: {} });
      await parent.load("memory://parent", { cacheDir: root, writeCache: true });
      const seam = new KernelRuntimeSeam(parent);
      const exitRequest = fileURLToPath(new URL("./__fixtures__/child-exit-request", import.meta.url));
      const runs = await Promise.all([seam.run(exitRequest, PROCESS), seam.run(exitRequest, PROCESS)]);
      const outcomes = await Promise.all(
        runs.map(async (run) => ({ stderr: await drained(run.stderr), exitCode: await run.exitCode })),
      );
      expect(outcomes).toEqual([
        { stderr: "", exitCode: 3 },
        { stderr: "", exitCode: 3 },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["before it reported how it ended, fails with the refusal", "before-exited", 1, true],
    ["after it reported how it ended, keeps its report, the refusal appended", "after-exited", 0, false],
  ] as const)("whose frame the parent refused %s", async (title, when, exitCode, fails) => {
    const rogue = { command: process.execPath, args: [fixture("rogue-child.mjs"), when] };
    const run = await new KernelRuntimeSeam(new Kernel({ childCommand: rogue, sources: [new MemorySource()], env: {} })).run(
      "memory://app",
      PROCESS,
    );
    const stderr = drained(run.stderr);
    const refusal = {
      code: "ERR_CONTROLLER_PROTOCOL_VIOLATION",
      message: "The runtime link refused a frame from the child: session 's9' is not the link's",
    };
    expect(await run.failure).toEqual(fails ? refusal : undefined);
    expect(await run.exitCode).toBe(exitCode);
    expect(await stderr).toBe(formatRuntimeFailure(refusal, (source) => source));
  });

  it("that reported how it ended but never exits is killed, and keeps its report", async () => {
    const time = new ManualClock(Date.now());
    const childCommand = { command: process.execPath, args: [fixture("rogue-child.mjs"), "never-exits"] };
    const run = await new KernelRuntimeSeam(
      new Kernel({ childCommand, sources: [new MemorySource()], env: {}, clock: time }),
    ).run("memory://app", PROCESS);
    const stderr = drained(run.stderr);
    await until(() => (time.timerCount() > 0 ? true : undefined), 60_000, "the parent to bound the child's exit");
    time.advance(CHILD_EXIT_GRACE_MS);
    expect(await run.exitCode).toBe(0);
    expect(await run.failure).toBeUndefined();
    expect(await stderr).toBe("");
  }, POLLING_TEST_MS);

  it("that does not finish its teardown is killed once the 30 s grace has passed", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-child-grace-"));
    try {
      const time = new ManualClock(Date.now());
      const teardownFile = join(scratch, "teardown");
      const run = await seamTimedBy(time, new LocalFileSource()).run(fixture("stubborn.yaml"), {
        isolation: "process",
        inputs: { variables: { teardownFile } },
      });
      await run.started;
      const cancelled = run.cancel();
      await until(() => (existsSync(teardownFile) ? true : undefined), 60_000, "the child to begin its teardown");
      time.advance(CHILD_TEARDOWN_GRACE_MS);
      await cancelled;
      expect(await run.failure).toEqual({
        code: "ERR_CHILD_PROCESS_EXITED",
        message: "The child application did not finish its teardown within 30 s of being cancelled, and its process was killed.",
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, POLLING_TEST_MS);
});

describe.each(["none", "process"] as const)("a child's boot run under isolation: %s", (isolation) => {
  async function spansOf(fixtureName: string) {
    let written = "";
    const stdout = { write: (chunk: string) => void (written += chunk) } as unknown as NodeJS.WritableStream;
    const kernel = new Kernel({
      childCommand: CHILD_COMMAND,
      sources: [new LocalFileSource()],
      env: { ISOLATION: isolation },
      stdout,
    });
    await kernel.load(fixture(fixtureName));
    await kernel.start();
    return written
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { msg: string; trace_id?: string; span_id?: string; attributes?: Record<string, unknown> });
  }

  it("continues the span of the resource that started it", async () => {
    const spans = await spansOf("traced-parent.yaml");
    const runner = spans.find((span) => span.msg === "run runner")!;
    const child = spans.find((span) => span.msg === "run TracedChild")!;
    expect({ trace: child.trace_id, parent: child.attributes?.["telo.span.parent_span_id"] }).toEqual({
      trace: runner.trace_id,
      parent: runner.span_id,
    });
  });

  it("continues the run span of a Service that started it from run()", async () => {
    const spans = await spansOf("service-parent.yaml");
    const runner = spans.find((span) => span.msg === "run runner")!;
    const child = spans.find((span) => span.msg === "run TracedChild")!;
    expect({ trace: child.trace_id, parent: child.attributes?.["telo.span.parent_span_id"] }).toEqual({
      trace: runner.trace_id,
      parent: runner.span_id,
    });
  });

  it("continues the span a Service passes for work it registered, not its boot run", async () => {
    const spans = await spansOf("request-parent.yaml");
    const request = spans.find((span) => span.msg === "request")!;
    const child = spans.find((span) => span.msg === "run TracedChild")!;
    expect({ trace: child.trace_id, parent: child.attributes?.["telo.span.parent_span_id"] }).toEqual({
      trace: request.trace_id,
      parent: request.span_id,
    });
  });

  it("roots the child's trace when the parent traces nothing", async () => {
    const spans = await spansOf("untraced-service-parent.yaml");
    const child = spans.find((span) => span.msg === "run TracedChild")!;
    expect(child.attributes?.["telo.span.parent_span_id"]).toBeUndefined();
  });
});

/** Reads `stream` a line at a time. */
function linesOf(stream: AsyncIterable<string>): () => Promise<string> {
  const iterator = stream[Symbol.asyncIterator]();
  let buffered = "";
  return async () => {
    for (;;) {
      const at = buffered.indexOf("\n");
      if (at !== -1) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        return line;
      }
      const { value, done } = await iterator.next();
      if (done) throw new Error(`the child's output ended before a whole line, holding ${JSON.stringify(buffered)}`);
      buffered += value;
    }
  };
}

/** A clock probe's requests: each written to its stdin, answered by its next line. */
function probeOf(run: RuntimeRun): (command: string) => Promise<string> {
  const next = linesOf(run.stdout);
  return async (command) => {
    await run.stdin.write(`${command}\n`);
    return next();
  };
}

describe("a child's clock under a parent whose clock is not the host's", () => {
  const START = Date.parse("2031-01-01T00:00:00Z");

  it.each([
    ["a child", "clock-probe.yaml", "none"],
    ["a child", "clock-probe.yaml", "process"],
    ["a grandchild", "clock-relay.yaml", "none"],
    ["a grandchild", "clock-relay.yaml", "process"],
  ] as const)("is the parent's, read by %s (%s) after each move with no timer armed (isolation: %s)", async (who, manifest, isolation) => {
    const time = new ManualClock(START);
    const run = await seamTimedBy(time, new LocalFileSource()).run(fixture(manifest), {
      isolation,
      ...(manifest === "clock-relay.yaml" ? { inputs: { variables: { isolation } } } : {}),
    });
    const stderr = drained(run.stderr);
    const ask = probeOf(run);
    try {
      expect(await ask("now")).toBe(`now ${START}`);
      time.advance(60_000);
      // The move crosses the link, the request stdin: the answer follows once it has arrived.
      const moved = `now ${START + 60_000}`;
      const deadline = Date.now() + 60_000;
      for (let last = await ask("now"); last !== moved; last = await ask("now")) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${who} to read ${moved}; it last read ${last}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await run.stdin.write("end\n");
      expect(await run.exitCode, await stderr).toBe(0);
    }
  }, POLLING_TEST_MS);

  it("leaves none of a child's timers armed on the parent's clock once it has ended", async () => {
    const time = new ManualClock(START);
    const before = time.timerCount();
    const run = await new KernelRuntimeSeam(
      new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {}, clock: time }),
    ).run(fixture("clock-probe.yaml"), PROCESS);
    const stderr = drained(run.stderr);
    const ask = probeOf(run);
    expect(await ask("arm 3600000")).toBe("armed");
    await until(
      () => (time.timerCount() > before ? true : undefined),
      60_000,
      "the child's timer to be armed on the parent's clock",
    );
    await run.stdin.write("end\n");
    expect(await run.exitCode, await stderr).toBe(0);
    expect(time.timerCount()).toBe(before);
  }, POLLING_TEST_MS);
});

describe("a child's output once its process has ended", () => {
  const HELD_OPEN =
    "The child application's process ended, but a program it started still held its stdout and stderr open " +
    "30 s later, so the parent stopped reading them.\n";

  /** A child of `seam` leaving a program running with its standard streams, and the two process ids. */
  async function orphanHolder(seam: KernelRuntimeSeam, scratch: string) {
    const pidFile = join(scratch, "child.pid");
    const orphanPidFile = join(scratch, "orphan.pid");
    const run = await seam.run(fixture("orphan-holder.yaml"), { isolation: "process", inputs: { variables: { pidFile, orphanPidFile } } });
    const stderr = drained(run.stderr);
    void drained(run.stdout);
    const child = await until(pidIn(pidFile), 60_000, "the child's process id");
    return { run, stderr, child, orphan: pidIn(orphanPidFile)()! };
  }

  // On Windows a program a process started without detaching it is killed with that process, so none outlives the child.
  it.skipIf(process.platform === "win32")("held open by a program the child started is cut 30 s after the child was killed, and the run says so", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-child-drain-"));
    let orphan: number | undefined;
    try {
      const time = new ManualClock(Date.now());
      const held = await orphanHolder(seamTimedBy(time, new LocalFileSource()), scratch);
      orphan = held.orphan;
      process.kill(held.child, "SIGKILL");
      await until(gone(held.child), 60_000, "the child's process to end");
      time.advance(CHILD_OUTPUT_DRAIN_MS);
      const failure = await held.run.failure;
      expect(failure).toEqual({
        code: "ERR_CHILD_PROCESS_EXITED",
        message: "The child application's process was ended by SIGKILL before reporting how it ended.",
      });
      expect(await held.run.exitCode).toBe(1);
      expect((await held.stderr).endsWith(HELD_OPEN + formatRuntimeFailure(failure!, (source) => source))).toBe(true);
    } finally {
      if (orphan !== undefined) killUnlessGone(orphan);
      rmSync(scratch, { recursive: true, force: true });
    }
  }, POLLING_TEST_MS);

  // As above: on Windows no program the child started outlives it.
  it.skipIf(process.platform === "win32")("held open by a program the child started does not hold its parent kernel's teardown", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-child-drain-"));
    let orphan: number | undefined;
    try {
      const time = new ManualClock(Date.now());
      const memory = new MemorySource();
      memory.set("app", "kind: Telo.Application\nmetadata: { name: App }\n");
      const kernel = new Kernel({
        childCommand: CHILD_COMMAND,
        sources: [new LocalFileSource(), memory],
        env: {},
        clock: time,
      });
      await kernel.load("memory://app");
      const held = await orphanHolder(new KernelRuntimeSeam(kernel), scratch);
      orphan = held.orphan;
      const tornDown = kernel.teardown();
      await until(gone(held.child), 60_000, "the child's process to end");
      time.advance(CHILD_OUTPUT_DRAIN_MS);
      await tornDown;
      // The child finished its teardown: the run settles as it reported, with the parent's line after.
      expect(await held.run.exitCode).toBe(0);
      expect(await held.run.failure).toBeUndefined();
      expect((await held.stderr).endsWith(HELD_OPEN)).toBe(true);
    } finally {
      if (orphan !== undefined) killUnlessGone(orphan);
      rmSync(scratch, { recursive: true, force: true });
    }
  }, POLLING_TEST_MS);

  // On Windows a full stdout pipe blocks the program's whole thread, so it cannot log that it is blocked.
  it.skipIf(process.platform === "win32")("cannot be made to buffer beyond its bound by a program the child started, while the reader is behind", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-child-flood-"));
    let orphan: number | undefined;
    try {
      const pidFile = join(scratch, "child.pid");
      const orphanPidFile = join(scratch, "orphan.pid");
      const logFile = join(scratch, "flood.log");
      const logLines = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean) : []);
      const time = new ManualClock(Date.now());
      const run = await seamTimedBy(time, new LocalFileSource()).run(fixture("orphan-flood.yaml"), {
        isolation: "process",
        inputs: { variables: { pidFile, orphanPidFile, logFile } },
      });
      // Nobody reads stdout: the program fills what the parent holds and blocks on its writes.
      void drained(run.stderr);
      const child = await until(pidIn(pidFile), 60_000, "the child's process id");
      orphan = pidIn(orphanPidFile)()!;
      const blocked = await until(() => logLines().find((line) => line.startsWith("stuck:")), 60_000, "the program to block");
      process.kill(child, "SIGKILL");
      await until(gone(child), 60_000, "the child's process to end");
      // The program's heartbeat, twice more: with the process gone, it is still blocked at the same place.
      const seen = logLines().length;
      await until(() => (logLines().length >= seen + 2 ? true : undefined), 60_000, "the program's heartbeat");
      expect(new Set(logLines().slice(seen - 1))).toEqual(new Set([blocked]));
    } finally {
      if (orphan !== undefined) killUnlessGone(orphan);
      rmSync(scratch, { recursive: true, force: true });
    }
  }, POLLING_TEST_MS);

  it("read long after the process ended loses nothing", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "telo-child-drain-"));
    try {
      // More pieces than the parent's bound of unread chunks, the rest few enough for the
      // pipe to hold, so the child ends with its output unread.
      const pieces = 300;
      const size = 1024;
      const pidFile = join(scratch, "writer.pid");
      const time = new ManualClock(Date.now());
      const run = await seamTimedBy(time, new LocalFileSource()).run(fixture("write-output.yaml"), {
        isolation: "process",
        inputs: { variables: { pidFile, pieces, size } },
      });
      const child = await until(pidIn(pidFile), 60_000, "the child's process id");
      await until(gone(child), 60_000, "the child's process to end");
      // The reader comes back twice the drain bound later: what the parent held for it is never cut.
      time.advance(2 * CHILD_OUTPUT_DRAIN_MS);
      const [stdout, stderr] = await Promise.all([drained(run.stdout), drained(run.stderr)]);
      expect(await run.exitCode).toBe(0);
      expect(stderr).toBe("");
      expect(stdout.length).toBe(pieces * size);
      expect(stdout === Array.from({ length: pieces }, (_, piece) => String(piece % 10).repeat(size)).join("")).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, POLLING_TEST_MS);
});
