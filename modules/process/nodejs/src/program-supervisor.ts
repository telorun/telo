import {
  createCancellationSource,
  ERR_INVOKE_CANCELLED,
  InvokeError,
  type CancellationSource,
  type InvokeContext,
  type LogOptions,
  type ResourceContext,
} from "@telorun/sdk";
import { acceptsConnections } from "./loopback-port.js";
import { ProgramNotStarted, ProgramRun, programLabel, type ProgramExit, type ProgramSpec } from "./program-run.js";
import { exitsInARow, restartDelay, type RestartDelays } from "./restart-delay.js";

export const ERR_PROCESS_START_FAILED = "ERR_PROCESS_START_FAILED";

/** How often the program's ports are tried until all of them accept. */
const READINESS_INTERVAL_MS = 100;

export interface SupervisedProgram extends ProgramSpec {
  readonly ports: ReadonlyMap<string, number>;
  readonly restart: RestartDelays;
}

export interface ProgramStatus {
  pid: number | null;
  state: "starting" | "ready" | "exited";
  restarts: number;
}

/**
 * Keeps one program running: started and awaited until it is ready by {@link start}, then
 * started again after every exit until {@link stop}. A program that ends before it was first
 * ready is a failed start and is never started again.
 */
export class ProgramSupervisor {
  private readonly label: string;
  private run: ProgramRun | undefined;
  private supervising: Promise<void> | undefined;
  private restarts = 0;
  private readonly stopRequest: CancellationSource;

  constructor(
    private readonly program: SupervisedProgram,
    private readonly describe: string,
    private readonly ctx: ResourceContext,
  ) {
    this.label = programLabel(program.program);
    this.stopRequest = createCancellationSource(ctx.clock);
  }

  private get stopping(): boolean {
    return this.stopRequest.token.isCancelled;
  }

  async start(runCtx: InvokeContext | undefined): Promise<void> {
    // A stop arriving while the program is still starting has no inverse to run yet.
    const unlink = runCtx?.cancellation.onCancelled(() => this.stopRequest.cancel());
    try {
      await this.launch();
    } finally {
      unlink?.();
    }
    if (this.stopping) {
      // A stop that came after the last check inside launch() has no inverse to end the run.
      await this.run?.stop();
      throw new InvokeError(ERR_INVOKE_CANCELLED, `${this.describe} was stopped while ${this.label} was starting.`);
    }
    this.supervising = this.supervise(this.run!);
  }

  async stop(): Promise<void> {
    this.stopRequest.cancel();
    await this.run?.stop();
    await this.supervising;
  }

  /** Starts the program and waits until it is ready. Resolves with nothing left running once a stop is requested. */
  private async launch(): Promise<void> {
    await this.refuseServedPorts();
    if (this.stopping) return;
    let run: ProgramRun;
    try {
      run = await ProgramRun.start(this.program, this.ctx);
    } catch (error) {
      if (!(error instanceof ProgramNotStarted)) throw error;
      throw this.startFailed(`${this.label} could not be started: ${error.message}`, {}, error);
    }
    this.run = run;
    await this.report({ pid: run.pid, state: "starting" });
    const ready = await this.untilPortsAccept(run);
    if (this.stopping) {
      await run.stop();
      return;
    }
    if (!ready) {
      const exit = await run.exited;
      await this.report({ pid: null, state: "exited" });
      throw this.startFailed(
        `${this.label} exited with ${exitText(exit)} before it was ready${exit.lastErrorLine === undefined ? "" : `: ${exit.lastErrorLine}`}`,
        {
          exitCode: exit.code,
          signal: exit.signal,
          ...(exit.lastErrorLine === undefined ? {} : { lastErrorLine: exit.lastErrorLine }),
        },
      );
    }
    await this.report({ pid: run.pid, state: "ready" });
  }

  /** Never rejects: a failed start here is an exit like any other. */
  private async supervise(first: ProgramRun): Promise<void> {
    let run: ProgramRun | undefined = first;
    let failure: unknown;
    let readyAt = this.ctx.clock.monotonicNow();
    let failures = 0;
    while (true) {
      let ended: string;
      let attributes: Record<string, string | number> = {};
      let cause: LogOptions = {};
      if (run) {
        const exit = await run.exited;
        if (this.stopping) return;
        failures = exitsInARow(this.program.restart, failures, exit.at - readyAt);
        ended = `${this.label} exited with ${exitText(exit)}`;
        attributes = exitAttributes(run.pid, exit);
        await this.report({ pid: null, state: "exited" });
      } else {
        ended = failure instanceof Error ? failure.message : String(failure);
        cause = { error: failure };
      }
      const delay = restartDelay(this.program.restart, failures);
      failures += 1;
      this.ctx.log.warn(`${ended}; it is started again in ${delay / 1_000}s`, attributes, cause);
      if (!(await this.pause(delay))) return;
      this.restarts += 1;
      run = undefined;
      try {
        await this.launch();
        if (this.stopping) return;
        run = this.run;
        readyAt = this.ctx.clock.monotonicNow();
      } catch (error) {
        if (this.stopping) return;
        failure = error;
      }
    }
  }

  /** Whether the whole delay passed, rather than a stop. */
  private pause(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let unlink: (() => void) | undefined;
      const disarm = this.ctx.clock.schedule(ms, () => {
        unlink?.();
        resolve(true);
      });
      unlink = this.stopRequest.token.onCancelled(() => {
        disarm();
        resolve(false);
      });
    });
  }

  /** Whether every port came to accept while the program still ran, rather than it ending or a stop. */
  private async untilPortsAccept(run: ProgramRun): Promise<boolean> {
    for (const port of this.program.ports.values()) {
      while (!(await acceptsConnections(port, this.ctx.clock))) {
        if (run.hasExited || !(await this.pause(READINESS_INTERVAL_MS))) return false;
      }
    }
    return !run.hasExited;
  }

  /** A port something serves already would make the program look ready before it is. */
  private async refuseServedPorts(): Promise<void> {
    for (const [name, port] of this.program.ports) {
      if (!(await acceptsConnections(port, this.ctx.clock))) continue;
      throw this.startFailed(
        `Port ${port} (${name}) is already served by another program, so ${this.label} was not started`,
        { port },
      );
    }
  }

  private startFailed(message: string, data: Record<string, unknown>, cause?: unknown): InvokeError {
    return new InvokeError(
      ERR_PROCESS_START_FAILED,
      message,
      { program: this.program.program, ...data },
      cause === undefined ? undefined : { cause },
    );
  }

  private async report(status: Omit<ProgramStatus, "restarts">): Promise<void> {
    if (this.stopping) return;
    try {
      await this.ctx.setStatus({ ...status, restarts: this.restarts });
    } catch (error) {
      // A resource being torn down takes no reading any more.
      if (!this.stopping) this.ctx.log.error("The program's state could not be reported", {}, { error });
    }
  }
}

function exitText(exit: ProgramExit): string {
  return exit.signal === null ? `status ${exit.code}` : `signal ${exit.signal}`;
}

function exitAttributes(pid: number, exit: ProgramExit): Record<string, string | number> {
  return {
    "process.pid": pid,
    ...(exit.signal === null ? { "process.exit.code": exit.code ?? 0 } : { "process.exit.signal": exit.signal }),
  };
}
