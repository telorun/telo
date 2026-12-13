import { RuntimeError, type RuntimeCheckOptions, type RuntimeCheckResult } from "@telorun/sdk";
import { randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { CHILD_TEARDOWN_GRACE_MS, ChildProcessLink, type ChildCommand } from "./child-process-run.js";
import type { Kernel } from "./kernel.js";

/** How long a checker process waits for its next check before it ends. */
const CHECKER_IDLE_MS = 30_000;

/** Where a kernel's `Runtime.Check`s are answered: its own checker processes, or its parent. */
export interface ManifestChecker {
  check(source: string, options: RuntimeCheckOptions | undefined, instance: string): Promise<RuntimeCheckResult>;
}

/** One checker process: answers one `Runtime.Check` at a time. */
class Checker {
  readonly process: ChildProcessLink;
  /** Disarms the idle end armed while the checker waits for its next check. */
  disarmIdle: (() => void) | undefined;
  dead = false;

  constructor(
    childCommand: ChildCommand,
    private readonly kernel: Kernel,
  ) {
    this.process = new ChildProcessLink(childCommand, kernel, randomUUID(), {
      notify: (type) => this.process.link.refuse(`the checker sent '${type}', which a check never carries`),
    });
    // A checker's own output is the host's (controller protocol §3.6).
    void this.process.spawned.then((child) => {
      child?.stdout?.on("data", (chunk: Buffer) => kernel.stdout.write(chunk));
      child?.stderr?.on("data", (chunk: Buffer) => kernel.stderr.write(chunk));
    });
    void this.process.exited.then(() => (this.dead = true));
  }

  async check(source: string, options: RuntimeCheckOptions | undefined, instance: string): Promise<RuntimeCheckResult> {
    try {
      await this.process.ready;
      return (await this.process.link.request("Runtime.Check", {
        instance,
        source,
        isolation: "process",
        ...(options?.desugarImports !== undefined ? { desugarImports: options.desugarImports } : {}),
      })) as unknown as RuntimeCheckResult;
    } catch (err) {
      if (!this.dead && (err as { code?: unknown }).code !== "ERR_CHILD_PROCESS_EXITED") throw err;
      const exit = await this.process.exited;
      const how = exit.error
        ? `could not be started (${exit.error.message})`
        : exit.signal
          ? `was ended by ${exit.signal}`
          : `exited with code ${exit.code}`;
      throw new RuntimeError("ERR_CHILD_PROCESS_EXITED", `The process checking '${source}' ${how} before answering.`);
    }
  }

  /** Ends the checker: its link closes, and it is killed if it has not ended within the grace. */
  async end(): Promise<void> {
    this.disarmIdle?.();
    // An idle checker holds nothing open; whoever waits for it to end must hold the host until it has.
    this.process.hold(true);
    await this.process.link.close();
    const disarmGrace = this.kernel.clock.source.schedule(CHILD_TEARDOWN_GRACE_MS, () => this.process.kill());
    await this.process.exited;
    disarmGrace();
  }
}

/**
 * The processes a `ctx.runtime.check` under `isolation: process` runs in
 * (`kernel/specs/runtime-seam.md`), kept by the root kernel alone — a child
 * kernel hands its process checks to its parent —
 * so a whole application tree runs at most one per available core: reused from
 * check to check, started only while checks are waiting, each ended after 30 s
 * idle or at the kernel's teardown. An idle checker holds nothing open, so it
 * never keeps the host alive.
 */
export class RuntimeCheckers implements ManifestChecker {
  private readonly idle: Checker[] = [];
  private readonly all = new Set<Checker>();
  private readonly waiting: Array<{ source: string; resolve(checker: Checker): void; reject(error: Error): void }> = [];
  private readonly limit = Math.max(1, availableParallelism());
  private closed = false;

  constructor(
    private readonly childCommand: ChildCommand,
    private readonly kernel: Kernel,
  ) {}

  async check(source: string, options: RuntimeCheckOptions | undefined, instance: string): Promise<RuntimeCheckResult> {
    if (this.closed) throw this.tornDown(source);
    const checker = await this.acquire(source);
    try {
      return await checker.check(source, options, instance);
    } finally {
      this.release(checker);
    }
  }

  private async acquire(source: string): Promise<Checker> {
    for (let checker = this.idle.pop(); checker; checker = this.idle.pop()) {
      if (checker.dead) {
        this.all.delete(checker);
        continue;
      }
      checker.disarmIdle?.();
      checker.process.hold(true);
      return checker;
    }
    if (this.all.size < this.limit) {
      const checker = new Checker(this.childCommand, this.kernel);
      this.all.add(checker);
      void checker.process.exited.then(() => this.all.delete(checker));
      return checker;
    }
    return new Promise<Checker>((resolve, reject) => this.waiting.push({ source, resolve, reject }));
  }

  private tornDown(source: string): RuntimeError {
    return new RuntimeError("ERR_KERNEL_STATE_INVALID", `Cannot check '${source}': the kernel has been torn down.`);
  }

  private release(checker: Checker): void {
    if (checker.dead || this.closed) {
      this.all.delete(checker);
      const next = this.waiting.shift();
      if (next) {
        if (this.closed) next.reject(this.tornDown(next.source));
        else void this.acquire(next.source).then(next.resolve, next.reject);
      }
      return;
    }
    const next = this.waiting.shift();
    if (next) {
      next.resolve(checker);
      return;
    }
    checker.process.hold(false);
    // Background: nothing awaits an idle checker's end.
    checker.disarmIdle = this.kernel.clock.source.schedule(
      CHECKER_IDLE_MS,
      () => {
        const at = this.idle.indexOf(checker);
        if (at !== -1) this.idle.splice(at, 1);
        this.all.delete(checker);
        void checker.end();
      },
      { background: true },
    );
    this.idle.push(checker);
  }

  /** Ends every checker; a check asked afterwards is refused. */
  async close(): Promise<void> {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) waiter.reject(this.tornDown(waiter.source));
    const checkers = [...this.all];
    this.all.clear();
    this.idle.splice(0);
    await Promise.all(checkers.map((checker) => checker.end()));
  }
}
