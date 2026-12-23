import { BrowserFailure, type DriverCall, type OperationFailureReason } from "@telorun/playwright";
import type { Clock } from "@telorun/sdk";

/** The longest delay a host timer honours; a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The time one call has. {@link signal} aborts when it is up, when nobody waits for the
 * call any more or when the browser context goes, and holds the failure to raise.
 */
export class Deadline {
  private readonly abort = new AbortController();
  private readonly endsAt: number;
  private disarm: (() => void) | undefined;
  private readonly unlink: Array<() => void> = [];
  /** What an overrun means now. */
  private overrun: { reason: OperationFailureReason; message: string } = {
    reason: "timeout",
    message: "It did not finish in time.",
  };

  constructor(
    private readonly clock: Clock,
    call: DriverCall,
    contextEnd: AbortSignal,
  ) {
    this.endsAt = clock.monotonicNow() + call.timeoutMs;
    this.arm();
    this.follow(contextEnd, () => contextEnd.reason as Error);
    this.follow(call.signal, () => new BrowserFailure({ type: "operation", reason: "other", tab: null }, "The call was stopped."));
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  /** What is left of the call's time. */
  get leftMs(): number {
    return Math.max(0, this.endsAt - this.clock.monotonicNow());
  }

  /** `work`, or the failure as soon as {@link signal} aborts; the work is given the
   *  signal too and stops by itself. */
  within<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const stop = (): void => reject(this.signal.reason as Error);
      if (this.signal.aborted) stop();
      this.signal.addEventListener("abort", stop, { once: true });
      void work.then(resolve, reject).then(() => this.signal.removeEventListener("abort", stop));
    });
  }

  /** {@link within}, an overrun during it being `reason` rather than `timeout`. */
  async awaiting<T>(reason: OperationFailureReason, message: string, work: Promise<T>): Promise<T> {
    const before = this.overrun;
    this.overrun = { reason, message };
    try {
      return await this.within(work);
    } finally {
      if (!this.signal.aborted) this.overrun = before;
    }
  }

  /** Hold the call to its time, from the start or again after {@link met}. */
  arm(): void {
    this.disarm ??= this.clock.schedule(Math.min(this.leftMs, MAX_TIMER_MS), () => {
      this.abort.abort(new BrowserFailure({ type: "operation", reason: this.overrun.reason, tab: null }, this.overrun.message));
    });
  }

  /** The call did what it was for so far: it can be stopped, and no longer overrun. */
  met(): void {
    this.disarm?.();
    this.disarm = undefined;
  }

  dispose(): void {
    this.met();
    for (const unlink of this.unlink) unlink();
  }

  private follow(signal: AbortSignal, failure: () => Error): void {
    const stop = (): void => this.abort.abort(failure());
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    this.unlink.push(() => signal.removeEventListener("abort", stop));
  }
}
