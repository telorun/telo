import {
  SEVERITY,
  type Clock,
  type InvokeContext,
  type Logger,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve as resolvePath } from "node:path";
import type {
  BufferedResult,
  CommandSpec,
  ExecutionHandle,
  RunOptions,
  ShellHost,
  StreamPart,
} from "./shell-host.js";

interface SpawnSpec {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  stdin?: string;
  command: string;
  /** The kernel's clock, which the timeout is armed on. */
  clock: Clock;
}

interface LocalHostManifest {
  metadata: { name: string; module: string };
  cwd?: string;
  shell?: string;
  env?: Record<string, string | null>;
}

/** Filter the kernel-sanctioned host env (`ctx.env`) down to defined entries. */
function toEnvRecord(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** Layer env overlays over a base, where a `null` value **unsets** a key —
 *  letting a caller drop an inherited variable (e.g. a secret) from the child,
 *  which a plain string override cannot do. */
function mergeEnv(
  base: Record<string, string>,
  ...overlays: Array<Record<string, string | null> | undefined>
): Record<string, string> {
  const out: Record<string, string> = { ...base };
  for (const overlay of overlays) {
    if (!overlay) continue;
    for (const [key, value] of Object.entries(overlay)) {
      if (value === null) delete out[key];
      else out[key] = value;
    }
  }
  return out;
}

function defaultShell(hostEnv: Record<string, string>): string {
  if (process.platform === "win32") return hostEnv.ComSpec ?? "cmd.exe";
  return "/bin/sh";
}

function shellInvocation(shell: string, command: string): { file: string; args: string[] } {
  if (process.platform === "win32") return { file: shell, args: ["/d", "/s", "/c", command] };
  return { file: shell, args: ["-c", command] };
}

/** Resolve a `CommandSpec` into the program + args to spawn, plus a display
 *  label for errors. `args` execs directly (no shell); `command` goes through
 *  `<shell> -c`. */
function resolveInvocation(
  shell: string,
  spec: CommandSpec,
): { file: string; args: string[]; label: string } {
  if ("args" in spec) {
    const [file, ...rest] = spec.args;
    return { file, args: rest, label: spec.args.join(" ") };
  }
  const { file, args } = shellInvocation(shell, spec.command);
  return { file, args, label: spec.command };
}

/** Spawn the shell as its own process-group leader (POSIX) so the whole tree
 *  can be torn down together. Without this, killing the shell orphans any
 *  grandchild it spawned (a `sleep`, a dev server), which also keeps the stdout
 *  pipe open so `close` never fires. */
function spawnChild(spec: SpawnSpec): ChildProcess {
  return spawn(spec.file, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    detached: process.platform !== "win32",
  });
}

/** Kill the child's entire process group (POSIX) / process (Windows). No-op if
 *  it has already exited. */
function killChild(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // ESRCH — the process group is already gone.
  }
}

function writeStdin(child: ChildProcess, stdin?: string): void {
  if (!child.stdin) return;
  // A child that doesn't read stdin (or exits early) makes writes/`end()` emit
  // EPIPE on the writable; with no listener Node escalates to an
  // uncaughtException and tears the kernel down. EPIPE here is benign — the
  // command's outcome is decided by its exit code — so absorb stdin errors.
  child.stdin.on("error", () => {});
  if (stdin !== undefined) child.stdin.write(stdin);
  child.stdin.end();
}

function spawnError(err: NodeJS.ErrnoException, spec: SpawnSpec): Error {
  if (err.code === "ENOENT") return new Error(`Shell: interpreter not found: ${spec.file}`);
  return new Error(`Shell: failed to run command (${err.code ?? err.message}): ${spec.command}`);
}

function runBuffered(spec: SpawnSpec): Promise<BufferedResult> {
  return new Promise<BufferedResult>((resolve, reject) => {
    const child = spawnChild(spec);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    // Background: the child process keeps the process up while it runs.
    const disarm = spec.timeoutMs
      ? spec.clock.schedule(
          spec.timeoutMs,
          () => {
            timedOut = true;
            killChild(child);
          },
          { background: true },
        )
      : undefined;
    const onAbort = () => {
      cancelled = true;
      killChild(child);
    };
    if (spec.signal?.aborted) onAbort();
    else spec.signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      disarm?.();
      spec.signal?.removeEventListener("abort", onAbort);
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdout += d;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      stderr += d;
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      cleanup();
      reject(spawnError(err, spec));
    });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      if (timedOut) {
        reject(new Error(`Shell command timed out after ${spec.timeoutMs}ms: ${spec.command}`));
        return;
      }
      if (cancelled) {
        reject(new Error(`Shell command cancelled: ${spec.command}`));
        return;
      }
      if (signal) {
        reject(new Error(`Shell command terminated by signal ${signal}: ${spec.command}`));
        return;
      }
      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });
    writeStdin(child, spec.stdin);
  });
}

function runStream(spec: SpawnSpec): AsyncIterable<StreamPart> {
  return {
    async *[Symbol.asyncIterator]() {
      const child = spawnChild(spec);
      const queue: StreamPart[] = [];
      let finished = false;
      let wake: (() => void) | null = null;
      const wakeUp = () => {
        if (wake) {
          const w = wake;
          wake = null;
          w();
        }
      };
      const push = (part: StreamPart) => {
        queue.push(part);
        // Backpressure: pause the source streams while output is buffered; the
        // consumer resumes them after it drains the queue, bounding memory.
        child.stdout?.pause();
        child.stderr?.pause();
        wakeUp();
      };
      let timedOut = false;
      let cancelled = false;
      // Background: the child process keeps the process up while it runs.
      const disarm = spec.timeoutMs
        ? spec.clock.schedule(
            spec.timeoutMs,
            () => {
              timedOut = true;
              killChild(child);
            },
            { background: true },
          )
        : undefined;
      const onAbort = () => {
        cancelled = true;
        killChild(child);
      };
      if (spec.signal?.aborted) onAbort();
      else spec.signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => push({ type: "stdout", chunk: d }));
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (d: string) => push({ type: "stderr", chunk: d }));
      child.on("error", (err: NodeJS.ErrnoException) => {
        push({ type: "error", error: { message: err.message, code: err.code } });
        finished = true;
        wakeUp();
      });
      child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
        if (timedOut) {
          push({ type: "error", error: { message: `Shell command timed out after ${spec.timeoutMs}ms`, code: "ETIMEDOUT" } });
        } else if (cancelled) {
          push({ type: "error", error: { message: "Shell command cancelled", code: "ECANCELLED" } });
        } else {
          push({ type: "exit", exitCode: code ?? 0, signal: signal ?? null });
        }
        finished = true;
        wakeUp();
      });
      writeStdin(child, spec.stdin);
      try {
        while (true) {
          while (queue.length) yield queue.shift() as StreamPart;
          if (finished) return;
          // Drained — resume the source and wait for the next record.
          child.stdout?.resume();
          child.stderr?.resume();
          await new Promise<void>((r) => {
            wake = r;
          });
        }
      } finally {
        // Early termination (consumer break/return, a downstream throw, the
        // enclosing sequence failing) lands here without `close` having fired —
        // tear down the whole process group and clear timer/abort listener.
        disarm?.();
        spec.signal?.removeEventListener("abort", onAbort);
        killChild(child);
      }
    },
  };
}

class LocalShellHost implements ShellHost, ResourceInstance {
  constructor(
    private readonly cwd: string,
    private readonly shell: string,
    private readonly baseEnv: Record<string, string | null>,
    private readonly hostEnv: Record<string, string>,
    private readonly log: Logger,
    private readonly clock: Clock,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  exec(commandSpec: CommandSpec, options: RunOptions, ctx?: InvokeContext): ExecutionHandle {
    const { file, args, label } = resolveInvocation(this.shell, commandSpec);
    const cwd = options.cwd === undefined ? this.cwd : resolvePath(this.cwd, options.cwd);
    const spec: SpawnSpec = {
      file,
      args,
      cwd,
      env: mergeEnv(this.hostEnv, this.baseEnv, options.env),
      signal: ctx?.cancellation.signal,
      timeoutMs: options.timeoutMs,
      stdin: options.stdin,
      command: label,
      clock: this.clock,
    };
    if (this.log.enabled(SEVERITY.debug)) {
      this.log.debug("Running command", {
        "process.command_line": label,
        "process.executable.name": file,
        "process.working_directory": cwd,
      });
    }
    return {
      buffered: async () => {
        const result = await runBuffered(spec);
        this.reportExit(label, result.exitCode);
        return result;
      },
      stream: () => this.watchExit(label, runStream(spec)),
    };
  }

  /**
   * A non-zero exit RESOLVES — the caller receives `exitCode` and is free to
   * ignore it — so a command that failed is otherwise indistinguishable from one
   * that succeeded unless something reads the field. Every OTHER failure mode
   * (spawn error, timeout, cancellation, termination by signal) rejects and
   * reaches the caller as an error, so none of them is reported here.
   */
  private reportExit(command: string, exitCode: number): void {
    if (exitCode === 0) {
      if (this.log.enabled(SEVERITY.debug)) {
        this.log.debug("Command exited", {
          "process.command_line": command,
          "process.exit.code": 0,
        });
      }
      return;
    }
    this.log.info("Command exited non-zero", {
      "process.command_line": command,
      "process.exit.code": exitCode,
    });
  }

  /** The streaming form reports its exit as a part rather than a return value,
   *  so the same report is made by observing the stream rather than awaiting it. */
  private watchExit(command: string, parts: AsyncIterable<StreamPart>): AsyncIterable<StreamPart> {
    const report = (code: number) => this.reportExit(command, code);
    return {
      async *[Symbol.asyncIterator]() {
        for await (const part of parts) {
          if (part.type === "exit") report(part.exitCode);
          yield part;
        }
      },
    };
  }
}

export function register(): void {}

export async function create(
  resource: LocalHostManifest,
  ctx: ResourceContext,
): Promise<LocalShellHost> {
  const hostEnv = toEnvRecord(ctx.env);
  return new LocalShellHost(
    resource.cwd ?? ".",
    resource.shell ?? defaultShell(hostEnv),
    resource.env ?? {},
    hostEnv,
    ctx.log,
    ctx.clock,
  );
}
