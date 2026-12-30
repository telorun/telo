import {
  celDurationFromNanos,
  deriveContext,
  errorTypeOf,
  failsAgain,
  InvokeError,
  isCelDuration,
  isRetryable,
  openAttempt,
  outcomeOf,
  retryBackoffMs,
  SEVERITY,
  type AttemptedCall,
  type CancellationSource,
  type CelDuration,
  type CelTimestamp,
  type Clock,
  type InvokeContext,
  type InvokeStepRetry,
  type Logger,
  type OpenUnit,
  type SpanOutcome,
} from "@telorun/sdk";
import type { DecodedMessage } from "./queue-operation.js";
import type { ClaimedMessage, QueueError, QueueStore, SettleOutcome } from "./queue-store-contract.js";

export const ERR_QUEUE_TIMEOUT = "ERR_QUEUE_TIMEOUT";
export const ERR_QUEUE_LEASE_EXPIRED = "ERR_QUEUE_LEASE_EXPIRED";
export const ERR_QUEUE_DEFER_INVALID = "ERR_QUEUE_DEFER_INVALID";

/** How often an idle worker asks for work: from the first, doubling to the last. */
const IDLE_POLL_MS = { first: 50, max: 1_000 };
/** Idle polls of a drain, each finding work left and nothing claimable, before it says it is waiting. */
const BLOCKED_DRAIN_POLLS = 15;
/** How a worker backs off a store that fails: from the first, doubling to the last. */
const OUTAGE_BACKOFF_MS = { first: 250, max: 30_000 };
/** How long a handler cancelled at shutdown, after its message was handed back,
 *  is waited for before the worker stops without it. */
export const SHUTDOWN_CANCEL_GRACE_MS = 1_000;

/** This delivery of a message, as the handler and the dead-letter handler see it. */
export interface Delivery {
  readonly messageId: string;
  readonly attempt: number;
  readonly enqueuedAt: CelTimestamp;
}

/** The worker's declared configuration, read once at creation. */
export interface WorkerPolicy {
  readonly concurrency: number;
  readonly lease: CelDuration;
  readonly leaseMs: number;
  readonly timeoutMs: number;
  readonly shutdownGraceMs: number;
  readonly retry: InvokeStepRetry & { attempts: number };
}

/** What the loop needs from its runtime. The controller supplies it from the
 *  resource context; the unit tests supply a fake. */
export interface WorkerHost {
  readonly store: QueueStore;
  /** The kernel's clock: every wait, bound and renewal of the loop is armed on it, and a
   *  lease is measured on its monotonic timeline. */
  readonly clock: Clock;
  readonly log: Logger;
  read(message: ClaimedMessage): DecodedMessage;
  createCancellationSource(): CancellationSource;
  /** A root context, cancelled with `cancellation` when one is given. */
  rootContext(cancellation?: CancellationSource): InvokeContext;
  /** The delivery's unit of work, continuing the trace the message was enqueued in;
   *  `cancellation` fires when the delivery is stopped from outside. */
  openUnit(message: ClaimedMessage, cancellation: CancellationSource): Promise<OpenUnit>;
  runHandler(delivery: Delivery, message: unknown, ctx: InvokeContext): Promise<unknown>;
  /** Absent when the worker declares no `onDead`. */
  readonly runOnDead?: (
    delivery: Delivery,
    message: unknown,
    error: QueueError,
    ctx: InvokeContext,
  ) => Promise<unknown>;
  /** How long to defer the delivery after its handler returned `result`, in ms,
   *  or undefined to complete it. Absent when the consumer declares no `defer`.
   *  Throws when the expression yields something else. */
  readonly deferMs?: (delivery: Delivery, message: unknown, result: unknown) => number | undefined;
  /** What the retry policy's `retryAfter` asks to wait after `err`, in ms, or
   *  undefined to keep the computed backoff. */
  retryAfterMs(err: unknown): number | undefined;
  /** In [0, 1): picks a jittered backoff. */
  random(): number;
}

type Ending = "lost" | "cancelled" | "shutdown";

/** What the store confirmed became of a delivered message. */
type Disposition = "completed" | "deferred" | "retried" | "dying" | "dead";

/** How a delivery ended: the facts of its `queue.delivery` record. */
interface Ended {
  readonly outcome: SpanOutcome;
  readonly severity: number;
  readonly message: string;
  /** Absent when the delivery settled nothing. */
  readonly disposition?: Disposition;
  readonly error?: unknown;
}

const STOPPED: Ended = { outcome: "cancelled", severity: SEVERITY.debug, message: "Delivery stopped" };
const WILL_BE_RETRIED = "Attempt failed; it will be retried";
/** The codes a stored failure carries when what was thrown had none of its own. */
const UNCODED = new Set(["ERR_EXECUTION_FAILED", "INTERNAL_ERROR"]);

/** One claimed message while this process holds it. */
class InFlight {
  /** Why the delivery stopped from outside: the lease was lost, the message
   *  was cancelled, or the worker is shutting down. First cause wins. */
  ending: Ending | undefined;
  /** Released at shutdown: nothing more may be settled through the claim. */
  handedBack = false;
  private current: CancellationSource | undefined;
  /** The delivery's own unit, once opened, and the source that stops it. */
  unit: OpenUnit | undefined;
  stopped: CancellationSource | undefined;
  readonly done: Promise<void>;
  private finish!: () => void;

  /** The local instant (monotonic ms) the lease is known held until: the start
   *  of the claim or renewal the store last confirmed, plus the lease. */
  heldUntil: number;

  constructor(
    readonly message: ClaimedMessage,
    claimedAt: number,
    leaseMs: number,
  ) {
    this.heldUntil = claimedAt + leaseMs;
    this.done = new Promise((resolve) => (this.finish = resolve));
  }

  get delivery(): Delivery {
    return {
      messageId: this.message.id,
      attempt: this.message.attempt,
      enqueuedAt: this.message.enqueuedAt,
    };
  }

  stop(reason: Ending): void {
    this.ending ??= reason;
    this.stopped?.cancel(`queue delivery ${reason}`);
    this.current?.cancel(`queue delivery ${reason}`);
  }

  running(source: CancellationSource | undefined): void {
    this.current = source;
    if (source && this.ending) source.cancel(`queue delivery ${this.ending}`);
  }

  settled(): void {
    this.finish();
  }
}

type RunResult = { ok: true; result: unknown } | { ok: false; error: unknown };

/** What a consumer settled, by outcome. */
export interface DeliveryCounts {
  completed: number;
  deferred: number;
  retried: number;
  dead: number;
}

/** What one loop consumes, and for how long. */
export interface Consumption {
  /** Stop claiming and settle `drained` once nothing is in flight here and the
   *  store answers that no message is pending, scheduled or running. */
  readonly untilEmpty?: boolean;
  /** Claim, and ask about, only the messages whose id starts with this. */
  readonly idPrefix?: string;
}

/**
 * Queue.Worker's delivery loop: claims while there is room, runs each
 * message's handler under a renewed lease and a per-attempt timeout, and
 * settles it — completed, re-attempted after a backoff stored as a visibility
 * time, or dead-lettered after `onDead` ran. Each run of either handler is an
 * attempt under a record of its own, and one that failed after a call may have
 * taken effect is not repeated. The record is this process's: a delivery it lost
 * is a redelivery. Every decision is made here, once for every backend; the store
 * only stores.
 */
export class WorkerLoop {
  private readonly inFlight = new Map<string, InFlight>();
  private stopping = false;
  private loopDone: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  private readonly claimSource: CancellationSource;
  readonly counts: DeliveryCounts = { completed: 0, deferred: 0, retried: 0, dead: 0 };
  /** Settles once, when `untilEmpty` and the queue held none of the loop's work. */
  readonly drained: Promise<void>;
  private markDrained!: () => void;

  constructor(
    private readonly label: string,
    private readonly policy: WorkerPolicy,
    private readonly host: WorkerHost,
    private readonly consumption: Consumption = {},
  ) {
    this.claimSource = host.createCancellationSource();
    this.drained = new Promise((resolve) => (this.markDrained = resolve));
  }

  /** Start claiming. */
  start(): void {
    this.loopDone ??= this.loop();
  }

  /**
   * Stop claiming, let what is in flight finish for up to `shutdownGrace`, then
   * cancel what is left and hand each back with its attempt not counted.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.claimSource.cancel("queue worker stopping");
    this.wake?.();
    await this.loopDone;
    const pending = [...this.inFlight.values()];
    if (pending.length === 0) return;
    const finished = Promise.all(pending.map((flight) => flight.done)).then(() => true);
    let disarmGrace = () => {};
    const graceOver = new Promise<false>((resolve) => {
      disarmGrace = this.host.clock.schedule(this.policy.shutdownGraceMs, () => resolve(false));
    });
    const allFinished = await Promise.race([finished, graceOver]);
    disarmGrace();
    if (allFinished) return;
    const leftover = [...this.inFlight.values()];
    await Promise.all(
      leftover.map(async (flight) => {
        flight.stop("shutdown");
        flight.handedBack = true;
        await this.settle(flight, "hand back", (ctx) =>
          this.host.store.release(
            flight.message.claim,
            { visibleAfter: durationOfMs(0), error: null, giveBack: true },
            ctx,
          ),
        );
      }),
    );
    // The handlers were cancelled: wait for them to return, so none keeps
    // running against resources about to be torn down — bounded, since a
    // handler may ignore its cancellation.
    let disarmCancelGrace = () => {};
    const returned = await Promise.race([
      Promise.all(leftover.map((flight) => flight.done)).then(() => true),
      new Promise<false>((resolve) => {
        disarmCancelGrace = this.host.clock.schedule(SHUTDOWN_CANCEL_GRACE_MS, () => resolve(false));
      }),
    ]);
    disarmCancelGrace();
    if (!returned) {
      const still = leftover.filter((flight) => this.inFlight.has(flight.message.claim));
      this.host.log.warn(
        `${this.label}: ${still.length} handler(s) did not return within ${SHUTDOWN_CANCEL_GRACE_MS}ms ` +
          `of being cancelled at shutdown; the worker stops without them. Their messages were ` +
          `handed back and will be delivered again.`,
        { "telo.queue.message.id": still.map((flight) => flight.message.id).join(",") },
      );
      await Promise.all(still.map((flight) => this.end(flight, STOPPED)));
    }
  }

  private async loop(): Promise<void> {
    let idleMs = 0;
    let failures = 0;
    let blockedPolls = 0;
    while (!this.stopping) {
      const room = this.policy.concurrency - this.inFlight.size;
      if (room <= 0) {
        await this.pause();
        continue;
      }
      let claimed: readonly ClaimedMessage[];
      // Taken before the call, so a lease is never thought to last longer than
      // the store granted it.
      const claimedAt = this.host.clock.monotonicNow();
      try {
        const outcome = await this.host.store.claim(
          { limit: room, lease: this.policy.lease, ...this.scope },
          this.host.rootContext(this.claimSource),
        );
        claimed = outcome.messages;
      } catch (err) {
        if (this.stopping) return;
        failures++;
        const backoff = Math.min(OUTAGE_BACKOFF_MS.max, OUTAGE_BACKOFF_MS.first * 2 ** (failures - 1));
        this.host.log.warn(
          `${this.label}: claiming from the queue failed; trying again in ${backoff}ms`,
          { "telo.queue.claim.failures": failures },
          { error: err },
        );
        await this.pause(backoff);
        continue;
      }
      if (failures > 0) {
        this.host.log.info(`${this.label}: claiming from the queue works again`, {
          "telo.queue.claim.failures": failures,
        });
        failures = 0;
      }
      if (claimed.length === 0) {
        if (this.consumption.untilEmpty && this.inFlight.size === 0) {
          if (!(await this.anyWork())) {
            this.markDrained();
            return;
          }
          // Waiting is right (a message scheduled for later, a lease running out
          // elsewhere), but a parked group never ends it, so say so once.
          if (++blockedPolls === BLOCKED_DRAIN_POLLS) this.warnBlocked();
        }
        idleMs = idleMs === 0 ? IDLE_POLL_MS.first : Math.min(IDLE_POLL_MS.max, idleMs * 2);
        await this.pause(idleMs);
        continue;
      }
      idleMs = 0;
      blockedPolls = 0;
      if (this.stopping) {
        // Claimed while the worker was stopping: handed straight back unrun.
        await Promise.all(claimed.map((message) => this.handBackUnrun(message)));
        return;
      }
      for (const message of claimed) this.begin(message, claimedAt);
    }
  }

  /** The id scope as a store request carries it. */
  private get scope(): { idPrefix?: string } {
    const { idPrefix } = this.consumption;
    return idPrefix === undefined ? {} : { idPrefix };
  }

  private warnBlocked(): void {
    this.host.log.warn(
      `${this.label}: the queue still holds work but no message can be claimed, so the drain keeps waiting. ` +
        `A message scheduled for later or leased elsewhere ends it by itself; a dead message in a grouped ` +
        `queue parks its group until it is requeued or cancelled, and so does an older message of the ` +
        `group outside the drain's idPrefix until another consumer takes it.`,
      { "telo.queue.drain.polls": BLOCKED_DRAIN_POLLS },
      { eventName: "queue.drain.blocked" },
    );
  }

  /** Whether the store holds work; a store failure is reported and counts as
   *  work, so a drain never ends on an answer it did not get. */
  private async anyWork(): Promise<boolean> {
    try {
      return await this.host.store.hasWork(this.scope, this.host.rootContext(this.claimSource));
    } catch (err) {
      if (!this.stopping) {
        this.host.log.warn(`${this.label}: asking the queue whether work is left failed`, {}, { error: err });
      }
      return true;
    }
  }

  private async handBackUnrun(message: ClaimedMessage): Promise<void> {
    const flight = new InFlight(message, this.host.clock.monotonicNow(), this.policy.leaseMs);
    flight.handedBack = true;
    await this.settle(flight, "hand back", (ctx) =>
      this.host.store.release(
        message.claim,
        { visibleAfter: durationOfMs(0), error: null, giveBack: true },
        ctx,
      ),
    );
  }

  /** Wait until woken — a delivery finished, or the worker is stopping — or
   *  until `ms` has passed: pending work, which keeps the process up. */
  private pause(ms?: number): Promise<void> {
    return new Promise((resolve) => {
      const disarm = ms === undefined ? undefined : this.host.clock.schedule(ms, done);
      const self = this;
      function done(): void {
        disarm?.();
        if (self.wake === done) self.wake = undefined;
        resolve();
      }
      this.wake = done;
    });
  }

  private begin(message: ClaimedMessage, claimedAt: number): void {
    const flight = new InFlight(message, claimedAt, this.policy.leaseMs);
    this.inFlight.set(message.claim, flight);
    void this.deliver(flight).finally(() => {
      this.inFlight.delete(message.claim);
      flight.settled();
      this.wake?.();
    });
  }

  /** One delivery, one unit of work: opened before anything runs for the message, and
   *  settled with what became of it. */
  private async deliver(flight: InFlight): Promise<void> {
    const renewal = this.renewLease(flight);
    const stopped = this.host.createCancellationSource();
    flight.stopped = stopped;
    if (flight.ending) stopped.cancel(`queue delivery ${flight.ending}`);
    let ended: Ended | undefined;
    try {
      flight.unit = await this.host.openUnit(flight.message, stopped);
      ended = await this.process(flight, flight.unit.context);
    } catch (err) {
      // Every expected failure is settled inside `process`; reaching here is a
      // defect of the loop or the host, and the claim lapses for redelivery.
      const message =
        `${this.label}: delivering a message failed unexpectedly; it will be delivered again ` +
        `once its lease lapses`;
      if (flight.unit) ended = { outcome: outcomeOf(err), severity: SEVERITY.error, message, error: err };
      else this.host.log.error(message, this.attributes(flight), { error: err });
    } finally {
      renewal.stop();
      if (ended) await this.end(flight, ended);
      stopped.dispose();
    }
  }

  /** Settle the delivery's unit, writing its `queue.delivery` record. */
  private async end(flight: InFlight, ended: Ended): Promise<void> {
    await flight.unit?.settle(ended.outcome, {
      error: ended.error,
      ...(ended.disposition
        ? { attributes: { "telo.queue.delivery.disposition": ended.disposition } }
        : {}),
      completionRecord: { severity: ended.severity, message: ended.message, eventName: "queue.delivery" },
    });
  }

  private async process(flight: InFlight, base: InvokeContext): Promise<Ended> {
    const { message } = flight;
    const decoded = this.host.read(message);
    const value = decoded.ok ? decoded.message : null;
    if (message.dying) return this.dead(flight, base, value, message.dying);
    if (!decoded.ok) return this.dead(flight, base, null, decoded.error);
    if (message.lapsed) {
      const lapse: QueueError = {
        code: ERR_QUEUE_LEASE_EXPIRED,
        message: `The lease of attempt ${message.attempt - 1} lapsed before the message was settled.`,
      };
      if (message.attempt - 1 >= this.budget || !isRetryable(lapse, this.policy.retry.nonRetryable)) {
        return this.dead(flight, base, value, lapse);
      }
    }
    const attempt = openAttempt(base);
    const run = await this.runBounded(flight, attempt.context, (ctx) =>
      this.host.runHandler(flight.delivery, value, ctx),
    );
    if (flight.ending) return STOPPED;
    const handled: Ended = { outcome: "ok", severity: SEVERITY.debug, message: "Message handled" };
    let outcome: RunResult = run;
    if (run.ok && this.host.deferMs) {
      try {
        const waitMs = this.host.deferMs(flight.delivery, value, run.result);
        if (waitMs !== undefined) {
          const settled = await this.settle(flight, "defer", (ctx) =>
            this.host.store.release(
              message.claim,
              { visibleAfter: durationOfMs(waitMs), error: null, giveBack: true },
              ctx,
            ),
          );
          if (!settled) return handled;
          this.counts.deferred++;
          return { ...handled, message: "Message deferred", disposition: "deferred" };
        }
      } catch (err) {
        outcome = { ok: false, error: err };
      }
    }
    if (outcome.ok) {
      if (!(await this.settle(flight, "complete", (ctx) => this.host.store.complete(message.claim, ctx)))) {
        return handled;
      }
      this.counts.completed++;
      return { ...handled, disposition: "completed" };
    }
    const failure = outcome.error;
    const error = queueErrorOf(failure);
    if (!isRetryable(failure, this.policy.retry.nonRetryable) || message.attempt >= this.budget) {
      return this.dead(flight, base, value, error, { thrown: failure });
    }
    if (attempt.blockedBy) {
      const left = this.budget - message.attempt;
      this.reportWithheld(flight, `Attempt ${message.attempt}`, `${left} re-attempt${left === 1 ? "" : "s"} left`, failure, attempt.blockedBy, {
        "telo.retry.attempt": message.attempt,
        "telo.retry.attempts": this.policy.retry.attempts,
      });
      return this.dead(flight, base, value, error, { thrown: failure });
    }
    const waitMs = this.retryWaitMs(flight, failure, message.attempt - 1);
    const released = await this.settle(flight, "release", (ctx) =>
      this.host.store.release(
        message.claim,
        { visibleAfter: durationOfMs(waitMs), error, giveBack: false },
        ctx,
      ),
    );
    if (released) this.counts.retried++;
    return {
      outcome: outcomeOf(failure),
      severity: SEVERITY.warn,
      message: WILL_BE_RETRIED,
      ...(released ? { disposition: "retried" } : {}),
      error: failure,
    };
  }

  /** Every attempt the policy allows: the first and its re-attempts. */
  private get budget(): number {
    return 1 + this.policy.retry.attempts;
  }

  /**
   * Dead-letter: `onDead` runs first and the message is marked dead once it
   * returned. One that fails hands the message back with a backoff, marked as
   * dying, so its next claim goes straight to `onDead` again — unless it may have
   * taken effect, or its kind says that another run fails the same way, which marks
   * the message dead without one.
   */
  private async dead(
    flight: InFlight,
    base: InvokeContext,
    value: unknown,
    error: QueueError,
    /** What was thrown, when this delivery saw it; else the stored failure speaks. */
    failure?: { thrown: unknown },
  ): Promise<Ended> {
    const { message } = flight;
    const onDead = this.host.runOnDead;
    if (onDead) {
      const attempt = openAttempt(base);
      const run = await this.runBounded(flight, attempt.context, (ctx) => onDead(flight.delivery, value, error, ctx));
      if (flight.ending) return STOPPED;
      if (!run.ok && failsAgain(run.error)) {
        const errorType = errorTypeOf(run.error);
        this.host.log.warn(
          `${this.label}: the dead-letter handler failed with ${errorType}, which running it again only repeats; ` +
            `the message is marked dead without it`,
          { ...this.attributes(flight), "error.type": errorType },
          { error: run.error, context: flight.unit?.context },
        );
      } else if (!run.ok && attempt.blockedBy) {
        this.reportWithheld(flight, "The dead-letter handler", "it is otherwise run until it succeeds", run.error, attempt.blockedBy, {
          "telo.retry.attempt": message.attempt,
        });
      } else if (!run.ok) {
        const waitMs = this.jittered(retryBackoffMs(this.policy.retry, message.attempt - 1));
        const released = await this.settle(flight, "release", (ctx) =>
          this.host.store.release(
            message.claim,
            { visibleAfter: durationOfMs(waitMs), error, giveBack: false, dying: error },
            ctx,
          ),
        );
        return {
          outcome: outcomeOf(run.error),
          severity: SEVERITY.warn,
          message: "Dead-letter handler failed",
          ...(released ? { disposition: "dying" } : {}),
          error: run.error,
        };
      }
    }
    const settled = await this.settle(flight, "kill", (ctx) => this.host.store.kill(message.claim, error, ctx));
    if (settled) this.counts.dead++;
    const thrown = failure ? failure.thrown : new InvokeError(error.code, error.message, error.data);
    return {
      outcome: !failure && UNCODED.has(error.code) ? "failed" : outcomeOf(thrown),
      severity: SEVERITY.warn,
      // A message that could not be marked dead is delivered again.
      message: settled ? "Message dead-lettered" : WILL_BE_RETRIED,
      ...(settled ? { disposition: "dead" } : {}),
      error: thrown,
    };
  }

  /**
   * Run one handler call bounded by the attempt timeout, cancellable by the
   * delivery being stopped from outside. A timeout is the attempt's failure,
   * `ERR_QUEUE_TIMEOUT`, whether or not the handler honoured the cancellation.
   */
  private async runBounded(
    flight: InFlight,
    base: InvokeContext,
    call: (ctx: InvokeContext) => Promise<unknown>,
  ): Promise<RunResult> {
    const source = this.host.createCancellationSource();
    flight.running(source);
    let timedOut = false;
    const disarmTimeout = this.host.clock.schedule(this.policy.timeoutMs, () => {
      timedOut = true;
      source.cancel("queue attempt timeout");
    });
    try {
      const result = await call(deriveContext(base, { cancellation: source.token }));
      return timedOut && !flight.ending ? { ok: false, error: this.timeoutError(flight) } : { ok: true, result };
    } catch (err) {
      return { ok: false, error: timedOut && !flight.ending ? this.timeoutError(flight) : err };
    } finally {
      disarmTimeout();
      flight.running(undefined);
      source.dispose();
    }
  }

  /** Says that a run which failed is not repeated though it could be, and which
   *  call stopped it. */
  private reportWithheld(
    flight: InFlight,
    what: string,
    left: string,
    failure: unknown,
    blockedBy: AttemptedCall,
    counts: Record<string, number>,
  ): void {
    const errorType = errorTypeOf(failure);
    const why =
      blockedBy.code === undefined
        ? "may have taken effect"
        : `failed with ${blockedBy.code}, which does not say that repeating it is safe`;
    this.host.log.warn(
      `${this.label}: ${what} failed with ${errorType} and is not repeated (${left}): ` +
        `${blockedBy.kind} '${blockedBy.name}' ${why}.`,
      {
        "error.type": errorType,
        "telo.resource.kind": blockedBy.kind,
        "telo.resource.name": blockedBy.name,
        ...counts,
      },
      { eventName: "telo.retry.withheld", error: failure, context: flight.unit?.context },
    );
  }

  private timeoutError(flight: InFlight): InvokeError {
    return new InvokeError(
      ERR_QUEUE_TIMEOUT,
      `${this.label}: attempt ${flight.message.attempt} of message '${flight.message.id}' ran ` +
        `longer than the worker's timeout of ${this.policy.timeoutMs}ms and was cancelled.`,
      { messageId: flight.message.id, attempt: flight.message.attempt },
    );
  }

  /** How long a failed attempt waits: what `retryAfter` asks, else the jittered
   *  backoff. A `retryAfter` that yields something other than a duration or
   *  null is reported and the backoff kept. */
  private retryWaitMs(flight: InFlight, failure: unknown, resend: number): number {
    try {
      const requested = this.host.retryAfterMs(failure);
      if (requested !== undefined) return requested;
    } catch (err) {
      this.host.log.error(
        `${this.label}: 'retry.retryAfter' could not be read; the computed backoff applies`,
        this.attributes(flight),
        { error: err, context: flight.unit?.context },
      );
    }
    return this.jittered(retryBackoffMs(this.policy.retry, resend));
  }

  private jittered(backoffMs: number): number {
    return (this.policy.retry.jitter ?? "full") === "full" ? this.host.random() * backoffMs : backoffMs;
  }

  /**
   * Renew the lease every third of it while the delivery runs, and give the
   * message up locally before the lease could lapse. The lease is known held
   * until the start of the last renewal the store confirmed plus `lease`, on a
   * monotonic local clock; when a third of the lease is all that remains of
   * that — renewals failing, hanging, or the store unreachable — the handler is
   * cancelled as for a lost lease and nothing is settled, so this worker stops
   * before another may claim the message. Each renewal is bounded by the same
   * moment. A lost lease stops the handler; a cancel the store reports stops it
   * too — the store has settled the message `cancelled` already.
   */
  private renewLease(flight: InFlight): { stop(): void } {
    const margin = this.policy.leaseMs / 3;
    const clock = this.host.clock;
    // Background, like every timer of the renewal: the handler's own work keeps the process up.
    let disarmDeadline = () => {};
    const armDeadline = () => {
      disarmDeadline();
      disarmDeadline = clock.schedule(Math.max(0, flight.heldUntil - margin - clock.monotonicNow()), giveUp, {
        background: true,
      });
    };
    const giveUp = () => {
      if (flight.ending || flight.handedBack) return;
      this.host.log.warn(
        `${this.label}: the lease on a message could not be renewed in time; the handler is ` +
          `cancelled before the lease lapses, and another consumer may deliver it`,
        this.attributes(flight),
        { context: flight.unit?.context },
      );
      flight.stop("lost");
    };
    let renewing = false;
    const renew = async () => {
      if (renewing || flight.ending || flight.handedBack) return;
      renewing = true;
      const startedAt = clock.monotonicNow();
      const bound = flight.heldUntil - margin - startedAt;
      const source = this.host.createCancellationSource();
      let disarmBound = () => {};
      try {
        if (bound <= 0) return;
        source.cancelAfter(bound);
        const outcome = await Promise.race([
          this.host.store.renew(flight.message.claim, this.policy.lease, this.host.rootContext(source)),
          new Promise<never>((resolve, reject) => {
            disarmBound = clock.schedule(
              bound,
              () => reject(new Error(`the renewal did not answer within ${Math.round(bound)}ms`)),
              { background: true },
            );
          }),
        ]);
        if (outcome.status === "held") {
          flight.heldUntil = startedAt + this.policy.leaseMs;
          armDeadline();
        } else if (outcome.status === "lost") {
          this.host.log.warn(
            `${this.label}: the lease on a message was lost while its handler ran; the handler is ` +
              `cancelled and another consumer may deliver it`,
            this.attributes(flight),
            { context: flight.unit?.context },
          );
          flight.stop("lost");
        } else if (outcome.status === "cancelled") {
          this.host.log.info(
            `${this.label}: a running message was cancelled; its handler is stopped`,
            this.attributes(flight),
            { context: flight.unit?.context },
          );
          flight.stop("cancelled");
        }
      } catch (err) {
        this.host.log.warn(
          `${this.label}: renewing a message's lease failed; trying again until a third of the ` +
            `lease remains`,
          this.attributes(flight),
          { error: err, context: flight.unit?.context },
        );
      } finally {
        disarmBound();
        source.dispose();
        renewing = false;
      }
    };
    armDeadline();
    let disarmRenewal = () => {};
    const armRenewal = () => {
      disarmRenewal = clock.schedule(
        Math.max(1, this.policy.leaseMs / 3),
        () => {
          armRenewal();
          void renew();
        },
        { background: true },
      );
    };
    armRenewal();
    return {
      stop: () => {
        disarmRenewal();
        disarmDeadline();
      },
    };
  }

  /** Settle through the claim unless it is no longer this delivery's. A store
   *  failure is reported; the lease then lapses and the message is delivered
   *  again. Answers whether the store settled it. */
  private async settle(
    flight: InFlight,
    what: string,
    call: (ctx: InvokeContext) => Promise<SettleOutcome>,
  ): Promise<boolean> {
    if (flight.ending === "lost" || flight.ending === "cancelled") return false;
    if (flight.handedBack && what !== "hand back") return false;
    try {
      const outcome = await call(this.host.rootContext());
      if (outcome.status === "lost") {
        this.host.log.warn(
          `${this.label}: could not ${what} a message — its claim was no longer held`,
          this.attributes(flight),
          { context: flight.unit?.context },
        );
        return false;
      }
      return true;
    } catch (err) {
      this.host.log.error(
        `${this.label}: could not ${what} a message — the store failed; it will be delivered ` +
          `again once its lease lapses`,
        this.attributes(flight),
        { error: err, context: flight.unit?.context },
      );
      return false;
    }
  }

  private attributes(flight: InFlight): Record<string, string | number> {
    return {
      "telo.queue.message.id": flight.message.id,
      "telo.queue.delivery.attempt": flight.message.attempt,
    };
  }
}

/** A failure as it is recorded with a message: its code, message and data. */
export function queueErrorOf(err: unknown): QueueError {
  const failure = err as { code?: unknown; data?: unknown } | null | undefined;
  return {
    code: typeof failure?.code === "string" ? failure.code : "INTERNAL_ERROR",
    message: err instanceof Error ? err.message : String(err),
    ...(failure?.data === undefined || failure.data === null ? {} : { data: failure.data }),
  };
}

/** A wait in milliseconds as a duration. One outside CEL's duration range is
 *  refused: no configuration the module accepts produces one. */
export function durationOfMs(ms: number): CelDuration {
  const duration = celDurationFromNanos(BigInt(Math.max(0, Math.round(ms * 1_000_000))));
  if (!isCelDuration(duration)) {
    throw new RangeError(`A wait of ${ms}ms is outside the range of a duration.`);
  }
  return duration;
}
