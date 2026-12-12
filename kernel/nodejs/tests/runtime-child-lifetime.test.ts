import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openLinkListener } from "../src/child-link-listener.js";
import { CHILD_TEARDOWN_GRACE_MS } from "../src/child-process-run.js";
import { CHILD_LINK_ADDRESS_ENV, CHILD_LINK_TOKEN_ENV } from "../src/runtime-link-address.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";
import { alive, childProcessesOf, pidIn, until } from "./process-observation.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";

/**
 * A child process never outlives the process that started it, and never stays
 * a zombie (`kernel/specs/runtime-seam.md`, "Process lifetime"). Each effect
 * here is only data — a process id that exists or not, a state in `/proc` — so
 * it is polled until a deadline.
 */
const FIXTURES = fileURLToPath(new URL("./__fixtures__/runtime-child/", import.meta.url));
const PID_HOLDER = join(FIXTURES, "pid-holder.yaml");

/** A process ends promptly after a graceful teardown; one stuck on its thread within the grace. */
const GRACEFUL_BOUND_MS = 15_000;
const GRACE_BOUND_MS = CHILD_TEARDOWN_GRACE_MS + 10_000;

let scratch: string;
const parents: ChildProcess[] = [];
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "telo-child-lifetime-"));
});
afterEach(() => {
  for (const parent of parents.splice(0)) parent.kill("SIGKILL");
  rmSync(scratch, { recursive: true, force: true });
});

const gone = (pid: number) => () => (alive(pid) ? undefined : true);

/** A parent process running `manifest` once per inputs object, until it is told to end or killed. */
function startParent(manifest: string, ...inputs: object[]): ChildProcess {
  const parent = spawn(
    process.execPath,
    [join(FIXTURES, "parent.mjs"), manifest, ...inputs.map((value) => JSON.stringify(value))],
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  parents.push(parent);
  return parent;
}

const zombies = () => childProcessesOf(process.pid).filter((child) => child.state === "Z");

describe("a child process whose parent's process ends", () => {
  it.each([
    ["is killed", (parent: ChildProcess) => parent.kill("SIGKILL")],
    ["exits", (parent: ChildProcess) => parent.stdin!.write("exit\n")],
    ["crashes", (parent: ChildProcess) => parent.stdin!.write("throw\n")],
  ])("ends with it when the parent %s", async (how, end) => {
    const pidFile = join(scratch, "child.pid");
    const parent = startParent(PID_HOLDER, { variables: { pidFile } });
    const pid = await until(pidIn(pidFile), 60_000, "the child's process id");
    end(parent);
    await until(gone(pid), GRACEFUL_BOUND_MS, `child ${pid} to end`);
  }, 90_000);

  it("ends with it, beside a sibling that ends too", async () => {
    const pidFiles = [join(scratch, "first.pid"), join(scratch, "second.pid")];
    const parent = startParent(PID_HOLDER, ...pidFiles.map((pidFile) => ({ variables: { pidFile } })));
    const pids = await Promise.all(pidFiles.map((file) => until(pidIn(file), 60_000, `${file}'s process id`)));
    parent.kill("SIGKILL");
    for (const pid of pids) await until(gone(pid), GRACEFUL_BOUND_MS, `child ${pid} to end`);
  }, 90_000);

  // Real time: the watchdog runs on the child's link thread, which must not depend on the
  // child's own event loop, so no time source the parent is given reaches it.
  it("is killed within the grace when its own thread is stuck", async () => {
    const pidFile = join(scratch, "child.pid");
    const parent = startParent(PID_HOLDER, { variables: { pidFile, spin: true } });
    const pid = await until(pidIn(pidFile), 60_000, "the child's process id");
    parent.kill("SIGKILL");
    await until(gone(pid), GRACE_BOUND_MS, `stuck child ${pid} to be killed`);
  }, 120_000);

  it("takes its own child with it when it is killed", async () => {
    const pidFile = join(scratch, "middle.pid");
    const grandchildPidFile = join(scratch, "grandchild.pid");
    const seam = new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} }));
    const run = await seam.run(join(FIXTURES, "middle.yaml"), { isolation: "process", inputs: { variables: { pidFile, grandchildPidFile } } });
    const middle = await until(pidIn(pidFile), 60_000, "the middle child's process id");
    const grandchild = await until(pidIn(grandchildPidFile), 60_000, "the grandchild's process id");
    process.kill(middle, "SIGKILL");
    expect((await run.failure)?.code).toBe("ERR_CHILD_PROCESS_EXITED");
    await until(gone(grandchild), GRACEFUL_BOUND_MS, `grandchild ${grandchild} to end`);
  }, 90_000);
});

// `/proc` is how a test reads a process's state; the reaping it pins is the same on every platform.
describe.skipIf(process.platform !== "linux")("a child process that has ended", () => {
  const seam = () =>
    new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} }));

  it("is reaped by its parent, however it ended", async () => {
    const crashed = await seam().run(join(FIXTURES, "crash.yaml"), { isolation: "process" });
    await crashed.exitCode;

    const pidFile = join(scratch, "killed.pid");
    const killed = await seam().run(PID_HOLDER, { isolation: "process", inputs: { variables: { pidFile } } });
    process.kill(await until(pidIn(pidFile), 60_000, "the child's process id"), "SIGKILL");
    await killed.exitCode;

    const cancelled = await seam().run(PID_HOLDER, { isolation: "process", inputs: { variables: { pidFile: join(scratch, "cancelled.pid") } } });
    await cancelled.started;
    await cancelled.cancel();

    // A program that never speaks the link: it ends before its Session.Hello.
    const silent = new KernelRuntimeSeam(
      new Kernel({ childCommand: { command: process.execPath, args: ["-e", "process.exit(3)"] }, sources: [], env: {} }),
    );
    expect(await (await silent.run("memory://app", { isolation: "process" })).exitCode).toBe(3);

    expect(zombies()).toEqual([]);
  }, 120_000);

  it("is ended, with the checker processes, by its parent kernel's teardown", async () => {
    const memory = new MemorySource();
    memory.set("app", "kind: Telo.Application\nmetadata: { name: App }\n");
    const kernel = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource(), memory], env: {} });
    await kernel.load("memory://app");
    const seam = new KernelRuntimeSeam(kernel);
    const pidFile = join(scratch, "child.pid");
    const run = await seam.run(PID_HOLDER, { isolation: "process", inputs: { variables: { pidFile } } });
    const pid = await until(pidIn(pidFile), 60_000, "the child's process id");
    const before = new Set(childProcessesOf(process.pid).map((child) => child.pid));
    await seam.check("memory://app", { isolation: "process" });
    const checkers = childProcessesOf(process.pid).filter((child) => !before.has(child.pid)).map((child) => child.pid);
    expect(checkers).toHaveLength(1);

    await kernel.teardown();

    await run.exitCode;
    expect([pid, ...checkers].filter(alive)).toEqual([]);
  }, 90_000);
});

describe("a kernel's teardown", () => {
  it("ends its idle checkers in a host nothing else keeps running", async () => {
    const host = spawn(process.execPath, [join(FIXTURES, "check-then-teardown.mjs")], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    host.stdout!.on("data", (chunk) => (stdout += chunk));
    const code = await new Promise<number | null>((resolve) => host.on("close", resolve));
    expect({ code, stdout }).toEqual({ code: 0, stdout: "torn down" });
  }, 60_000);
});

describe("a child process whose parent closes its runtime link", () => {
  it("before answering anything ends cleanly, writing nothing", async () => {
    // Started as a kernel starts a child: its link's listener open first, its address and token in the environment.
    // The child's hello is never answered: the link ends, as a checker's does when its parent ends it.
    const troubles: string[] = [];
    const listener = await openLinkListener({
      verified: (socket) => socket.end(),
      refused: (reason) => troubles.push(reason),
      failed: (error) => troubles.push(error.message),
    });
    const child = spawn(CHILD_COMMAND.command, [...CHILD_COMMAND.args], {
      env: { ...process.env, [CHILD_LINK_ADDRESS_ENV]: listener.address, [CHILD_LINK_TOKEN_ENV]: listener.token },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    child.stdout!.on("data", (chunk) => (output += chunk));
    child.stderr!.on("data", (chunk) => (output += chunk));
    const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.on("close", (code, signal) => resolve({ code, signal })),
    );
    expect({ ...ended, output, troubles }).toEqual({ code: 0, signal: null, output: "", troubles: [] });
  }, 60_000);
});

describe("a child process that cannot open its runtime link", () => {
  it("says so on its stderr and exits 1", async () => {
    // An address no listener holds any more: the one a closed listener had.
    const listener = await openLinkListener({ verified: () => undefined, refused: () => undefined, failed: () => undefined });
    listener.close();
    const child = spawn(CHILD_COMMAND.command, [...CHILD_COMMAND.args], {
      env: { ...process.env, [CHILD_LINK_ADDRESS_ENV]: listener.address, [CHILD_LINK_TOKEN_ENV]: listener.token },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (chunk) => (stdout += chunk));
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    const escaped = listener.address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    expect(stderr).toMatch(new RegExp(`^The runtime link at ${escaped} could not be opened: connect E[A-Z]+\\.\\n$`));
  }, 60_000);
});
