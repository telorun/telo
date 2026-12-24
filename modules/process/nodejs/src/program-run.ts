import type { ResourceContext } from "@telorun/sdk";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { sep } from "node:path";
import { readLines } from "./output-lines.js";
import { ProcessTreeGuard } from "./process-tree-guard.js";
import { SecretRedaction } from "./secret-redaction.js";

export type StopSignal = "TERM" | "INT" | "QUIT" | "KILL";

export interface ProgramSpec {
  readonly program: string;
  readonly args: readonly string[];
  /** The program's whole environment. */
  readonly env: Record<string, string>;
  readonly cwd: string | undefined;
  readonly stop: { readonly signal: StopSignal; readonly graceMs: number };
  /** The path of the script that ends its process tree. */
  readonly guardScript: string;
}

export interface ProgramExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** When it ended, on the clock's monotonic timeline. */
  readonly at: number;
  /** The last line of its standard error that is not blank. */
  readonly lastErrorLine: string | undefined;
}

/** The program could not be started. */
export class ProgramNotStarted extends Error {}

/** How long a process that left the tree may hold the program's output open once the tree has ended. */
const OUTPUT_DRAIN_MS = 5_000;

type RunContext = Pick<ResourceContext, "clock" | "env" | "log" | "moduleContext">;

/** One start of the program: its process tree, its output as log records, and its end. */
export class ProgramRun {
  /** Settles once the program has ended, nothing it started is left and its output is read; never rejects. */
  readonly exited: Promise<ProgramExit>;
  hasExited = false;
  private lastErrorLine: string | undefined;
  private ending: Promise<void> | undefined;
  /** Why the program's process could be neither asked nor forced to end, once it could not. */
  private unreachable: string | undefined;

  private constructor(
    private readonly spec: ProgramSpec,
    private readonly ctx: RunContext,
    private readonly guard: ProcessTreeGuard,
    private readonly child: ChildProcess,
  ) {
    const redaction = SecretRedaction.of(ctx);
    readLines(child.stdout!, redaction, (line) => ctx.log.info(line, { stream: "stdout" }));
    readLines(child.stderr!, redaction, (line) => {
      if (line.trim() !== "") this.lastErrorLine = line;
      ctx.log.info(line, { stream: "stderr" });
    });
    // A signal the program's process refuses (it changed its user) is an `error` event, which ends the application unheard.
    child.on("error", (error) => {
      ctx.log.error("The program's process could not be signalled", { "process.pid": child.pid ?? null }, { error });
    });
    this.exited = this.untilExited();
  }

  get pid(): number {
    return this.child.pid!;
  }

  static async start(spec: ProgramSpec, ctx: RunContext): Promise<ProgramRun> {
    let run: ProgramRun | undefined;
    let lost = false;
    const guard = new ProcessTreeGuard({
      script: spec.guardScript,
      env: ctx.env,
      lost: () => {
        lost = true;
        ctx.log.warn("What contains the program's processes ended by itself, so the program is ended", {
          "process.pid": run?.pid ?? null,
        });
        void run?.end();
      },
    });
    try {
      await guard.arm();
    } catch (error) {
      throw new ProgramNotStarted((error as Error).message, { cause: error });
    }
    let child: ChildProcess;
    try {
      child = await spawnProgram(spec, guard.marker);
    } catch (error) {
      // Nothing started, so the guard has only to end itself.
      await guard.end().catch((failure: unknown) =>
        ctx.log.error("What would have contained the program's processes did not end cleanly", {}, { error: failure }),
      );
      throw error;
    }
    run = new ProgramRun(spec, ctx, guard, child);
    if (lost) void run.end();
    try {
      await guard.adopt(run.pid);
    } catch (error) {
      await run.end();
      await run.exited;
      throw new ProgramNotStarted((error as Error).message, { cause: error });
    }
    return run;
  }

  /** Asks the program to stop, ends what is left of its tree once it has or its grace is over,
   *  and resolves when nothing is. */
  async stop(): Promise<void> {
    if (!this.hasExited && this.spec.stop.signal !== "KILL") {
      await this.requestStop();
      await this.exitedWithin(this.spec.stop.graceMs);
    }
    await this.end();
    if (this.unreachable !== undefined && !this.hasExited) {
      throw new Error(`The program's process ${this.pid} is still running: ${this.unreachable}`);
    }
    await this.exited;
  }

  /** Ends the whole tree at once. Never rejects: what could not be ended is logged. */
  private end(): Promise<void> {
    return (this.ending ??= this.endTree());
  }

  private async endTree(): Promise<void> {
    try {
      await this.guard.end();
    } catch (error) {
      this.ctx.log.error("Processes the program started could not be ended", { "process.pid": this.pid }, { error });
      // The tree is out of reach; the program itself is still this process's child.
      if (!this.hasExited && !this.child.kill("SIGKILL")) {
        this.unreachable = `it could not be ended, and ${(error as Error).message}`;
        // Nothing will end it now: let the process go and stop holding its pipes, which keep the event loop alive.
        this.child.unref();
        this.child.stdout!.destroy();
        this.child.stderr!.destroy();
      }
    }
  }

  private async requestStop(): Promise<void> {
    if (process.platform !== "win32") {
      this.child.kill(`SIG${this.spec.stop.signal}`);
      return;
    }
    const refused = await this.guard.sendBreak();
    if (refused !== undefined) {
      this.ctx.log.warn(`The program could not be asked to stop and is ended once its grace is over: ${refused}`, {
        "process.pid": this.pid,
      });
    }
  }

  private exitedWithin(ms: number): Promise<void> {
    if (this.hasExited) return Promise.resolve();
    return new Promise((resolve) => {
      const settle = () => {
        disarm();
        resolve();
      };
      const disarm = this.ctx.clock.schedule(ms, settle);
      this.child.once("exit", settle);
    });
  }

  private async untilExited(): Promise<ProgramExit> {
    const closed = new Promise<void>((resolve) => this.child.once("close", () => resolve()));
    const { code, signal } = await new Promise<Pick<ProgramExit, "code" | "signal">>((resolve) =>
      this.child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    this.hasExited = true;
    const at = this.ctx.clock.monotonicNow();
    this.guard.programExited();
    await this.end();
    const cut = this.ctx.clock.schedule(OUTPUT_DRAIN_MS, () => {
      this.child.stdout!.destroy();
      this.child.stderr!.destroy();
    });
    await closed;
    cut();
    return { code, signal, at, lastErrorLine: this.lastErrorLine };
  }
}

/** The program as messages name it: its file and the directory holding it (`bin/postgres`). */
export function programLabel(program: string): string {
  return program.split(sep).filter(Boolean).slice(-2).join("/");
}

async function spawnProgram(spec: ProgramSpec, marker: string): Promise<ChildProcess> {
  let child: ChildProcess;
  try {
    child = spawn(spec.program, [...spec.args], {
      cwd: spec.cwd,
      env: { ...spec.env, [marker]: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      // The leader of a session of its own; on Windows a hidden console of its own instead.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
  } catch (error) {
    throw new ProgramNotStarted(startFailure(spec, error as NodeJS.ErrnoException), { cause: error });
  }
  if (child.pid !== undefined) return child;
  const error = await new Promise<NodeJS.ErrnoException>((resolve) => child.once("error", resolve));
  throw new ProgramNotStarted(startFailure(spec, error), { cause: error });
}

function startFailure(spec: ProgramSpec, error: NodeJS.ErrnoException): string {
  if (error.code === "ENOENT") {
    if (spec.cwd !== undefined && !existsSync(spec.cwd)) return `its working directory ${spec.cwd} does not exist`;
    if (!existsSync(spec.program)) return `${spec.program} does not exist`;
    return `the interpreter ${spec.program} names does not exist`;
  }
  if (error.code === "EACCES") return `${spec.program} may not be executed`;
  return error.message;
}
