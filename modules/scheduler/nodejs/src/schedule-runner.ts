import {
  outcomeOf,
  SEVERITY,
  resolveInvocableDispatcher,
  type ResourceContext,
  type SpanOutcome,
} from "@telorun/sdk";

export interface ScheduleResource {
  metadata: { name: string; module?: string };
  invoke?: unknown;
  inputs?: Record<string, unknown>;
  when?: unknown;
}

/** Milliseconds until the next fire, measured from now. `null` ends the schedule
 *  (a cron expression with no further occurrences). */
export type NextDelay = () => number | null;

const TICK_MESSAGES: Record<SpanOutcome, string> = {
  ok: "Tick completed",
  rejected: "Tick failed",
  failed: "Tick failed",
  cancelled: "Tick cancelled",
  parked: "Tick parked",
};

/**
 * The shared body of both schedule kinds: arm a one-shot timer on the kernel's
 * clock, fire, re-arm. The next fire is pending work, so it keeps the process up.
 *
 * A repeating interval is deliberately not used. Re-arming only after a
 * tick settles means a body slower than the period can never stack up an
 * unbounded queue of overlapping runs, and it is the only shape a cron schedule
 * (whose gaps are irregular) can use at all — so both kinds share one path.
 *
 * Lifecycle mirrors the other inbound sources (`Http.Server`, `Mcp.StdioServer`):
 * `init()` prepares and arms nothing, `run()` starts ticking from the app's
 * `targets` and returns the effect that disarms and drains. Starting in `init()` would fire
 * inside the multi-pass init loop — before resources this schedule holds no
 * `!ref` edge to exist — and would leave an author no way to order a schedule
 * after a migration target.
 */
export class ScheduleRunner {
  private disarmTimer: (() => void) | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = false;
  private releaseHold: (() => void) | undefined;

  constructor(
    private readonly resource: ScheduleResource,
    private readonly ctx: ResourceContext,
    private readonly label: string,
    private readonly nextDelay: NextDelay,
    /** The kind a tick's span is attributed to. */
    private readonly kind: "Scheduler.Interval" | "Scheduler.Cron",
  ) {}

  // Nothing is armed in `init()` on purpose — see the class docstring.

  /**
   * Two effects, in the order they must unwind in reverse.
   *
   * The hold says the application is not finished between ticks: `waitForIdle()`
   * resolves at zero holds, so without one an app whose only work is scheduled
   * would finish before its first tick. The armed timer is what keeps the process
   * up meanwhile. A schedule is an inbound trigger like a listening socket, and
   * the two say so the same way.
   *
   * Taken here rather than in `init()` because a schedule that is never started
   * must not keep the process up, and released by the run frame — so arming and
   * holding unwind together, drain first (LIFO), then release.
   */
  run() {
    return this.ctx
      .effect("kernel hold", async () => {
        this.releaseHold = this.ctx.acquireHold(`schedule ${this.label}`);
        return { result: undefined, inverse: () => this.release() };
      })
      .effect("armed schedule", async () => {
        this.arm();
        return { result: undefined, inverse: () => this.disarm() };
      });
  }

  /** Idempotent: `acquireHold` hands back a closure that ignores a second call,
   *  so an ended schedule releasing early and teardown releasing again is one
   *  release. */
  private release(): void {
    this.releaseHold?.();
  }

  /** Disarm and drain: the inverse of arming. An occurrence already in flight is
   *  awaited rather than abandoned, so a schedule cannot be torn down mid-run. */
  private async disarm(): Promise<void> {
    this.stopped = true;
    this.disarmTimer?.();
    this.disarmTimer = undefined;
    await this.inFlight;
  }

  private arm(): void {
    if (this.stopped) return;
    const delay = this.nextDelay();
    if (delay === null) {
      this.ctx.log.info("No further occurrences; the schedule has ended");
      // Nothing further will fire, so this schedule is no longer a reason for
      // the application to stay up. Holding until teardown would leave an app
      // whose only work has finished waiting for a signal that never comes.
      this.release();
      return;
    }
    if (this.ctx.log.enabled(SEVERITY.debug)) {
      this.ctx.log.debug("Armed for the next occurrence", { "schedule.delay_ms": delay });
    }
    this.disarmTimer = this.ctx.clock.schedule(delay, () => {
      this.disarmTimer = undefined;
      this.inFlight = this.tick().finally(() => {
        this.inFlight = undefined;
        this.arm();
      });
    });
  }

  /** One tick. Never throws: a failing body must not kill the schedule, but the
   *  failure is reported in full rather than dropped. A due tick its gate lets
   *  through is one unit of work, writing its `scheduler.tick` record. */
  private async tick(): Promise<void> {
    let gate: "open" | "closed" | "invalid";
    try {
      gate = this.gate();
    } catch (err) {
      this.ctx.log.error("Tick failed", undefined, { error: err });
      return;
    }
    // A skipped tick is indistinguishable from one that never came due — the
    // schedule just goes quiet — so the gate's verdict is only visible here.
    // An invalid gate has already reported itself at `error`.
    if (gate === "closed") {
      this.ctx.log.debug("Tick skipped: the `when` gate is closed");
      return;
    }
    if (gate === "invalid") return;
    const { name } = this.resource.metadata;
    const unit = await this.ctx.openUnit({ ref: { kind: this.kind, name }, label: `${name} tick` });
    let outcome: SpanOutcome = "ok";
    let failure: unknown;
    try {
      const inputs = (this.ctx.expandValue(this.resource.inputs ?? {}, {}) ??
        {}) as Record<string, unknown>;
      const dispatch = resolveInvocableDispatcher(
        this.resource.invoke,
        this.ctx,
        () => this.label,
      );
      this.ctx.log.debug("Tick firing", undefined, { context: unit.context });
      await dispatch(inputs, unit.context);
    } catch (err) {
      outcome = outcomeOf(err);
      failure = err;
    }
    await unit.settle(outcome, {
      error: failure,
      completionRecord: {
        severity: outcome === "rejected" || outcome === "failed" ? SEVERITY.error : SEVERITY.debug,
        message: TICK_MESSAGES[outcome],
        eventName: "scheduler.tick",
      },
    });
  }

  /** A `when` that isn't a boolean is an authoring error, not a silent skip —
   *  reported, and the tick is skipped so a bad gate can't fire the body. The
   *  three verdicts stay distinct because they are reported differently: a closed
   *  gate is routine, an invalid one is a defect. */
  private gate(): "open" | "closed" | "invalid" {
    if (this.resource.when === undefined) return "open";
    const verdict = this.ctx.expandValue(this.resource.when, {});
    if (typeof verdict !== "boolean") {
      this.ctx.log.error(
        `\`when\` evaluated to ${typeof verdict}, expected a boolean — tick skipped`,
      );
      return "invalid";
    }
    return verdict ? "open" : "closed";
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}
