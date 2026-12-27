import {
  type Clock,
  type InvokeContext,
  InvokeError,
  type Logger,
  durationMs,
  isInvokeError,
  isUrlValue,
  toPlainJson,
} from "@telorun/sdk";
import {
  DEFAULT_MAX_BYTES,
  type OperationInputs,
  type OperationName,
  type OperationOutput,
  type TabEntry,
  operationEntry,
} from "../operation-contract.js";
import {
  ERR_PLAYWRIGHT_SESSION_DIVERGED,
  browserUnavailable,
  causeLine,
  contentTooLarge,
  egressDenied,
  journalUnavailable,
  operationFailed,
  originRefused,
  outcomeUnknown,
  sessionConflict,
  sessionDiverged,
  sessionLimit,
  sessionLost,
  sessionMisdirected,
  sessionNotFound,
  sessionOverloaded,
  sessionReleased,
  snapshotRefStale,
} from "../playwright-error.js";
import { sessionDigest } from "../session-id.js";
import { type BrowserContext, type BrowserDriver, type DriverCall, type DriverInputs, isBrowserFailure } from "./browser-driver.js";
import { armBackground } from "./clock-timer.js";
import type { ReplayOutcome, SessionTelemetry } from "./session-telemetry.js";
import { type RecordedStep, type SessionHistory, uploadBytesOf } from "./session-history.js";
import type { SessionJournal } from "./session-journal.js";
import { SessionKeyLost, SessionLog, isKeyRefusal } from "./session-log.js";
import { type ResolvedSessionOptions, sameSessionOptions } from "./session-options.js";

/** The longest address a navigation takes; a longer one is refused before it is recorded. */
const MAX_URL_LENGTH = 8192;

export interface SessionLimits {
  idleTimeoutMs: number;
  absoluteLifetimeMs: number;
  maxQueued: number;
  maxSteps: number;
  maxUploadBytes: number;
  timeoutMs: number;
}

/** What a session asks of the host holding it. */
export interface SessionHost {
  /** The host's declared name, recorded with a session. */
  readonly name: string;
  readonly driver: BrowserDriver;
  readonly limits: SessionLimits;
  readonly journal: SessionJournal | undefined;
  readonly clock: Clock;
  readonly log: Logger;
  readonly telemetry: SessionTelemetry;
  /** Count the session against `maxSessions`; throws `ERR_PLAYWRIGHT_HOST_OVERLOADED`. */
  occupy(session: BrowserSession): void;
  vacate(session: BrowserSession): void;
  /** Remember that an unjournaled session ended, so its id is not opened again. */
  retire(id: string): void;
  /** The session holds nothing any more. */
  forget(session: BrowserSession): void;
}

interface Call {
  /** Set on an open: what the session is to be opened with. */
  open?: ResolvedSessionOptions;
  /** The call writes to the journal, so an unsettled write must be settled first. */
  appends: boolean;
  run(signal: AbortSignal): Promise<unknown>;
  resolve(value: unknown): void;
  reject(err: unknown): void;
  invocation: InvokeContext;
  started: boolean;
}

/** Why the session's browser context went. */
type Loss = "crashed" | "lapsed" | "keyLost" | "ended" | "over" | "diverged";

/** Why a stopping host leaves nothing of the session to be replayed. */
const NOT_HANDED_OVER = {
  ended: "A browser session had already ended when its host stopped; it is not replayed.",
  takenOver: "Another process had taken a browser session over when its host stopped; it goes on there.",
} as const;

const NOT_GIVEN_UP =
  "The journal key of a browser session that failed to open could not be released; it is held until the journal's writerTimeout.";
const NOT_RELEASED = "A browser session's journal key could not be released; it is replayed after the journal's writerTimeout.";
const NOT_REMOVED =
  "An ended browser session's journal key could not be removed when its host stopped; a call naming the session may replay it.";

/** The call did not act and is to be judged again from the head of the queue. */
class CallRequeued extends Error {}

/**
 * One browser session in this process: its queue of calls, run one at a time; its
 * browser context, opened or replayed under the session's own lifetime; and, when it
 * is journaled, its {@link SessionLog}. Normative: `modules/playwright/docs/replay.md`.
 */
export class BrowserSession {
  private readonly digest: string;
  private readonly queue: Call[] = [];
  private pumping: Promise<void> | undefined;
  private context: BrowserContext | undefined;
  /** Aborted when {@link context} goes. */
  private contextAbort = new AbortController();
  private loss: Loss = "ended";
  /** Aborted when the context being opened is no longer wanted. */
  private opening = new AbortController();
  private log: SessionLog | undefined;
  private options: ResolvedSessionOptions | undefined;
  private steps = 0;
  private uploadBytes = 0;
  /** A state-changing step is in the browser, or a replay is. */
  private acting = false;
  /** The key is to be put right now, by the next call or, with none waiting, without one:
   *  a write left something a replay must not perform, or the session is {@link over}. */
  private settleAtOnce = false;
  /** The session ended while its key could not be, or is yet to be, removed. The log
   *  removes it, at a call or a heartbeat, unless another process holds it by then. */
  private over = false;
  /** Every later call is answered with this. */
  private terminal: InvokeError | undefined;
  private ended: "closed" | "stopping" | undefined;
  private closing: Promise<boolean> | undefined;
  private disarmIdle = (): void => {};
  private disarmLifetime = (): void => {};

  constructor(
    readonly id: string,
    private readonly host: SessionHost,
  ) {
    this.digest = sessionDigest(id);
  }

  /** The session is this process's, with a live browser or without. */
  private get isHeld(): boolean {
    return this.options !== undefined || this.terminal !== undefined;
  }

  open(options: ResolvedSessionOptions, invocation: InvokeContext): Promise<{ tabs: TabEntry[] }> {
    return this.submit(invocation, { open: options, appends: false }, async () => {
      if (!sameSessionOptions(options, this.options!)) throw sessionConflict(this.id, "options");
      return { tabs: await this.openedTabs(options) };
    });
  }

  /** The tabs an open answers; the browser may go while they are named. */
  private async openedTabs(options: ResolvedSessionOptions): Promise<TabEntry[]> {
    const context = this.context!;
    try {
      return await context.tabs();
    } catch (err) {
      if (isBrowserGone(err)) this.crashed(context);
      if (this.context !== context) throw this.ended ? this.endedError({ open: options }) : this.cutShort();
      throw operationFailed({ session: this.id, tab: null, operation: "open-session" }, "other", messageOf(err), err);
    }
  }

  perform<O extends OperationName>(
    operation: O,
    inputs: OperationInputs<O>,
    replay: boolean,
    invocation: InvokeContext,
  ): Promise<OperationOutput<O>> {
    const appends = replay && operationEntry(operation)!.journaled;
    return this.submit(invocation, { appends }, (signal) => this.act(operation, inputs, replay, signal, invocation));
  }

  /** End the session for good: waiting calls are refused, the call in progress and a
   *  replay are cut short, the browser context is closed and the journal key removed.
   *  Answers whether the session was this process's. */
  close(): Promise<boolean> {
    this.closing ??= this.closeNow().finally(() => (this.closing = undefined));
    return this.closing;
  }

  /** Only a caller's close removes the key whoever holds it. */
  private async closeNow(): Promise<boolean> {
    await this.end("closed");
    const { log } = this;
    if (!log) {
      const { isHeld } = this;
      if (isHeld) this.host.retire(this.id);
      this.host.forget(this);
      return isHeld;
    }
    log.condemn();
    try {
      await this.host.journal!.remove(this.id);
    } catch (err) {
      this.over = true;
      if (this.ended === "closed") this.ended = undefined;
      throw err;
    }
    this.disown();
    this.host.forget(this);
    return true;
  }

  /** The host stops: end the session here and leave its key to be replayed at once, or
   *  removed when the session is over. */
  async release(): Promise<void> {
    await this.end("stopping");
    // Its failure is its caller's answer, and leaves the session over.
    await this.closing?.catch(() => undefined);
    try {
      await this.log?.release(sessionReleased());
    } catch (err) {
      const attributes = { "playwright.session.digest": this.digest };
      const fate = err instanceof SessionKeyLost ? err.fate : undefined;
      if (fate) this.host.log.info(NOT_HANDED_OVER[fate], attributes);
      else this.host.log.warn(this.over ? NOT_REMOVED : NOT_RELEASED, attributes, { error: err });
    } finally {
      this.host.forget(this);
    }
  }

  private async end(reason: "closed" | "stopping"): Promise<void> {
    if (this.ended !== "stopping") this.ended = reason;
    this.disarmIdle();
    this.opening.abort();
    for (const call of this.queue.splice(0)) call.reject(this.endedError(call));
    await this.drop("ended");
    await this.pumping;
    // A context that was being opened meanwhile, and a lifetime that began.
    await this.drop("ended");
    this.disarmLifetime();
    this.host.vacate(this);
  }

  /** A lifetime of the session ran out. What is waiting is judged once the key is gone. */
  private expire(): void {
    if (this.ended || this.over) return;
    if (!this.log) {
      // Nothing of it is outside this process, so nothing of this fails.
      void this.close();
      return;
    }
    this.log.condemn();
    this.over = true;
    this.settleAtOnce = true;
    this.terminal = undefined;
    this.disarmIdle();
    this.disarmLifetime();
    this.opening.abort();
    void this.drop("over");
    this.host.vacate(this);
    this.pumping ??= this.pump();
  }

  private endedError(call: Pick<Call, "open"> = {}): InvokeError {
    if (this.ended === "stopping") return browserUnavailable("The browser host is stopping.");
    return call.open ? sessionConflict(this.id, "ended") : sessionNotFound(this.id);
  }

  private submit<T>(
    invocation: InvokeContext,
    wants: Pick<Call, "open" | "appends">,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { cancellation } = invocation;
    cancellation.throwIfCancelled();
    if (this.ended) throw this.endedError(wants);
    if (this.pumping && this.queue.length >= this.host.limits.maxQueued) {
      throw sessionOverloaded(this.id, this.host.limits.maxQueued);
    }
    return new Promise<T>((resolve, reject) => {
      let unlink = (): void => {};
      const call: Call = {
        ...wants,
        run,
        invocation,
        started: false,
        resolve: (value) => {
          unlink();
          resolve(value as T);
        },
        reject: (err) => {
          unlink();
          reject(err);
        },
      };
      this.queue.push(call);
      unlink = cancellation.onCancelled(() => {
        if (!call.started) this.dropCancelled(call);
      });
      this.pumping ??= this.pump();
    });
  }

  private dropCancelled(call: Call): void {
    const at = this.queue.indexOf(call);
    if (at !== -1) this.queue.splice(at, 1);
    try {
      call.invocation.cancellation.throwIfCancelled();
    } catch (err) {
      call.reject(err);
    }
  }

  /** Runs the queue until it is empty and nothing is left to settle. A failure to get the
   *  session ready is the waiting calls' answer; nothing escapes. */
  private async pump(): Promise<void> {
    this.disarmIdle();
    // The submitter's `pumping` is set before anything below can finish.
    await undefined;
    do {
      while (this.queue.length > 0) await this.serve(this.queue[0]!);
      await this.settleUnasked();
    } while (this.queue.length > 0);
    this.pumping = undefined;
    if (this.ended) return;
    if (!this.isHeld) this.host.forget(this);
    else if (!this.over) this.armIdle();
  }

  private async serve(head: Call): Promise<void> {
    try {
      await this.ready(head);
    } catch (err) {
      if (err instanceof CallRequeued) return;
      const headAlone = this.over || (this.context && !this.log?.lapsed);
      for (const call of headAlone ? this.queue.filter((waiting) => waiting === head) : [...this.queue]) {
        this.queue.splice(this.queue.indexOf(call), 1);
        call.reject(ownError(err));
      }
      return;
    }
    if (this.queue[0] !== head) return;
    this.queue.shift();
    await this.run(head);
  }

  /** What must not wait for a call that may never come. */
  private async settleUnasked(): Promise<void> {
    const { log } = this;
    if (!log || this.ended) return;
    if (this.settleAtOnce && !log.isLost) {
      this.settleAtOnce = false;
      try {
        await (this.over ? log.remove() : log.settle());
      } catch (err) {
        if (!(err instanceof SessionKeyLost)) this.warnUnreachable(err);
      }
    }
    if (this.log === log && log.isLost && !this.ended) await this.discard();
  }

  private async run(call: Call): Promise<void> {
    call.started = true;
    const abort = new AbortController();
    const unlink = call.invocation.cancellation.onCancelled((reason) => abort.abort(reason));
    try {
      call.resolve(await call.run(AbortSignal.any([abort.signal, this.contextAbort.signal])));
    } catch (err) {
      if (!(err instanceof CallRequeued)) return call.reject(err);
      call.started = false;
      this.queue.unshift(call);
      if (call.invocation.cancellation.isCancelled) this.dropCancelled(call);
      else if (this.ended) {
        this.queue.shift();
        call.reject(this.endedError(call));
      }
    } finally {
      unlink();
    }
  }

  /** Bring the session to where `head` may run: its key ours and settled, its browser live. */
  private async ready(head: Call): Promise<void> {
    for (;;) {
      if (this.ended) throw this.endedError(head);
      if (this.terminal) throw this.terminal;
      if (this.log?.isLost) await this.discard();
      const log = this.log;
      if (log && this.over) {
        this.settleAtOnce = false;
        try {
          await log.remove();
        } catch (err) {
          if (err instanceof SessionKeyLost) continue;
          this.warnUnreachable(err);
          // Past the lease another process may have taken the session over.
          throw log.lapsed ? journalUnavailable(this.id, err) : this.endedError(head);
        }
        continue;
      }
      if (log && (log.lapsed || (log.inDoubt && (head.appends || this.settleAtOnce || !this.context)))) {
        this.settleAtOnce = false;
        try {
          await log.settle();
        } catch (err) {
          if (err instanceof SessionKeyLost) continue;
          this.warnUnreachable(err);
          if (log.lapsed || head.appends || !this.context) throw journalUnavailable(this.id, err);
        }
        continue;
      }
      if (this.context) return;
      if (log?.hasUnrecordedSuccess) {
        try {
          await log.recordSuccess();
        } catch (err) {
          if (err instanceof SessionKeyLost) continue;
          throw journalUnavailable(this.id, err);
        }
      }
      if (log) await this.rebuild();
      else if (head.open) await this.establish(head.open);
      else await this.takeOver();
    }
  }

  // --- becoming live ---

  private async establish(options: ResolvedSessionOptions): Promise<void> {
    const { journal, driver, name } = this.host;
    if (!journal || !options.replay) {
      this.host.occupy(this);
      await this.enter(options);
      this.adopt(options, this.host.clock.now());
      return;
    }
    const judged = await journal.judge(this.id);
    if (judged.state === "removed") throw sessionConflict(this.id, "ended");
    if (judged.state !== "unknown" && judged.history) {
      const { open } = judged.history;
      const same = open.host === name && open.engine === driver.engine && sameSessionOptions(open.options, options);
      if (!same) throw sessionConflict(this.id, "options");
    }
    if (judged.state === "ended") throw judged.error;
    if (judged.state === "held") throw sessionMisdirected(this.id, journal.writerTimeoutMs);
    if (judged.state === "abandoned" && judged.history) {
      if (await this.expired(judged.history, judged)) throw sessionConflict(this.id, "ended");
      return this.claimAndReplay(judged.version, judged.history);
    }
    // The browser is opened first: a host that cannot open one leaves no key behind.
    this.host.occupy(this);
    await this.enter(options);
    const openedAt = this.host.clock.now();
    const log =
      judged.state === "unknown"
        ? await this.claim(0, () => journal.journal.claim(this.digest))
        : await this.claim(judged.lastId, () => journal.journal.claimAt(this.digest, judged.version));
    // Another replica moved the key first.
    if (!log) return this.abandon("keyLost");
    try {
      await log.append({ type: "open", options, openedAt, host: name, engine: driver.engine });
    } catch (err) {
      await this.abandon("keyLost");
      // Tried once: the log has stopped its heartbeat.
      void log.release(sessionReleased()).catch((failure: unknown) => {
        if (!(failure instanceof SessionKeyLost)) {
          this.host.log.warn(NOT_GIVEN_UP, { "playwright.session.digest": this.digest }, { error: failure });
        }
      });
      if (err instanceof SessionKeyLost) return;
      throw journalUnavailable(this.id, err);
    }
    this.log = log;
    this.adopt(options, openedAt);
  }

  /** Take over a session another process, or an earlier one, held. */
  private async takeOver(): Promise<void> {
    const { journal, driver, name } = this.host;
    if (!journal) throw sessionNotFound(this.id);
    const judged = await journal.judge(this.id);
    if (judged.state === "unknown" || judged.state === "removed") throw sessionNotFound(this.id);
    if (judged.state === "held" && !judged.readable) throw sessionMisdirected(this.id, journal.writerTimeoutMs);
    const { history } = judged;
    if (!history || history.open.host !== name || history.open.engine !== driver.engine) throw sessionNotFound(this.id);
    if (judged.state === "held") throw sessionMisdirected(this.id, journal.writerTimeoutMs);
    if (judged.state === "ended") throw judged.error;
    if (await this.expired(history, judged)) throw sessionNotFound(this.id);
    await this.claimAndReplay(judged.version, history);
  }

  /** Whether an abandoned session outlived its lifetimes; its key is then removed at the
   *  version that was judged. A key that moved is not expired: it is judged again. */
  private async expired(history: SessionHistory, key: { version: string; silentMs: number }): Promise<boolean> {
    const { idleTimeoutMs, absoluteLifetimeMs } = this.host.limits;
    if (key.silentMs <= idleTimeoutMs && this.host.clock.now() < history.open.openedAt + absoluteLifetimeMs) return false;
    try {
      return (await this.host.journal!.journal.removeAt(this.digest, key.version)) !== "changed";
    } catch (err) {
      throw journalUnavailable(this.id, err);
    }
  }

  private async claimAndReplay(version: string, history: SessionHistory): Promise<void> {
    this.host.occupy(this);
    const log = await this.claim(history.lastId, () => this.host.journal!.journal.claimAt(this.digest, version));
    if (!log) return this.host.vacate(this);
    this.log = log;
    this.adopt(history.open.options, history.open.openedAt);
    await this.replay(history);
  }

  /** The key claimed, or undefined when it moved since it was judged. */
  private async claim(
    lastId: number,
    claim: () => ReturnType<SessionJournal["journal"]["claim"]>,
  ): Promise<SessionLog | undefined> {
    const { clock, journal } = this.host;
    const claimSentAt = clock.monotonicNow();
    try {
      const log: SessionLog = new SessionLog({
        journal: journal!.journal,
        writer: await claim(),
        cipher: journal!.cipher,
        digest: this.digest,
        clock,
        writerTimeoutMs: journal!.writerTimeoutMs,
        lastId,
        claimSentAt,
        events: {
          onLapsed: () => {
            if (this.log === log && this.acting) void this.drop("lapsed");
          },
          onLost: () => {
            if (this.log !== log) return;
            // A call in progress is told first; the end of the queue discards the rest.
            if (this.pumping || this.ended) void this.drop("keyLost");
            else void this.discard();
          },
          onUnreachable: (err) => this.warnUnreachable(err),
          onEnded: () => {
            if (this.log === log) this.disown();
          },
        },
      });
      return log;
    } catch (err) {
      if (isKeyRefusal(err)) return undefined;
      await this.abandon("ended");
      throw journalUnavailable(this.id, err);
    }
  }

  /** Our own session whose browser went: replay it from its key. */
  private async rebuild(): Promise<void> {
    const history = await this.host.journal!.readOwn(this.id);
    if (!history) return this.discard();
    await this.replay(history);
  }

  private adopt(options: ResolvedSessionOptions, openedAt: number): void {
    this.options = options;
    const { clock, limits } = this.host;
    this.disarmLifetime();
    this.disarmLifetime = armBackground(clock, openedAt + limits.absoluteLifetimeMs - clock.now(), () => this.expire());
  }

  private armIdle(): void {
    this.disarmIdle();
    this.disarmIdle = armBackground(this.host.clock, this.host.limits.idleTimeoutMs, () => this.expire());
  }

  private async enter(options: ResolvedSessionOptions): Promise<BrowserContext> {
    let context: BrowserContext;
    if (!this.ended && !this.over) this.opening = new AbortController();
    try {
      this.refuseUnwanted();
      context = await this.host.driver.openContext(options, this.opening.signal);
      if (this.opening.signal.aborted) await this.leave(context);
      this.refuseUnwanted();
    } catch (err) {
      if (!this.log) this.host.vacate(this);
      this.refuseUnwanted();
      throw isInvokeError(err) ? err : browserUnavailable(causeLine(messageOf(err)), isBrowserFailure(err) ? undefined : err);
    }
    this.context = context;
    this.contextAbort = new AbortController();
    this.host.telemetry.sessionLive(1);
    context.onLost(() => this.crashed(context));
    return context;
  }

  /** The session ended before its context was open. */
  private refuseUnwanted(): void {
    if (this.ended) throw this.endedError();
    if (this.opening.signal.aborted) throw new CallRequeued();
  }

  /** The browser of `context` is gone. A session with no journal went with it. */
  private crashed(context: BrowserContext): void {
    if (this.context !== context) return;
    void this.drop("crashed");
    if (this.log || !this.options) return;
    this.terminal = sessionLost(this.id, "its browser ended and the session is not replayed");
    this.host.vacate(this);
  }

  private async replay(history: SessionHistory): Promise<void> {
    const log = this.log!;
    const span = await this.host.telemetry.openReplay(this.digest);
    let replayed = 0;
    let outcome: ReplayOutcome = "failed";
    this.acting = true;
    try {
      const context = await this.enter(history.open.options);
      // Losing the key or the lease before now had no context to close.
      if (log.isLost || log.lapsed) {
        await this.drop(log.isLost ? "keyLost" : "lapsed");
        throw new CallRequeued();
      }
      for (const [index, step] of history.steps.entries()) {
        const failure = await this.replayStep(context, step);
        if (this.context !== context) throw this.cutShort();
        replayed++;
        if (failure === undefined) {
          if (step.interrupted) log.stepSucceeded(step.id);
          continue;
        }
        if (!step.mayFail) {
          outcome = "diverged";
          throw await this.diverge(log, index + 1, step, failure);
        }
        if (!step.interrupted) continue;
        this.host.log.warn(
          "A replayed browser session's last step failed where it may have succeeded before; the session goes on without it.",
          // Never the failure's own text, which may quote the page or what was typed.
          {
            "playwright.session.digest": this.digest,
            "playwright.replay.step": index + 1,
            "playwright.replay.operation": step.record.operation,
            "playwright.replay.reason": reasonOf(failure.error),
          },
        );
        await log.recordOutcome({ type: "outcome", step: step.id, outcome: "failed" });
      }
      this.steps = history.steps.length;
      this.uploadBytes = history.uploadBytes;
      outcome = "completed";
    } finally {
      this.acting = false;
      await span.settle(this.ended || this.over ? "cancelled" : outcome, replayed);
    }
  }

  /** Undefined when the step succeeded, else what it failed with. */
  private async replayStep(context: BrowserContext, { record }: RecordedStep): Promise<{ error: unknown } | undefined> {
    const call = { signal: this.contextAbort.signal, timeoutMs: record.timeoutMs };
    try {
      await context.perform(record.operation, record.inputs as DriverInputs<OperationName>, call);
      return undefined;
    } catch (error) {
      if (isBrowserGone(error)) this.crashed(context);
      return { error };
    }
  }

  private async diverge(log: SessionLog, ordinal: number, step: RecordedStep, failure: { error: unknown }): Promise<InvokeError> {
    const detail = { step: ordinal, operation: step.record.operation, cause: causeLine(messageOf(failure.error)) };
    const diverged = sessionDiverged(this.id, detail);
    this.terminal = diverged;
    await this.drop("diverged");
    this.host.vacate(this);
    await log.end(new InvokeError(ERR_PLAYWRIGHT_SESSION_DIVERGED, "Replaying the browser session diverged."), {
      type: "divergence",
      ...detail,
    });
    return diverged;
  }

  // --- ceasing to be live ---

  private async drop(loss: Loss): Promise<void> {
    const context = this.context;
    if (!context) return;
    this.context = undefined;
    this.loss = loss;
    this.contextAbort.abort();
    this.host.telemetry.sessionLive(-1);
    if (loss !== "crashed") await this.leave(context);
  }

  private async leave(context: BrowserContext): Promise<void> {
    try {
      await context.close();
    } catch (err) {
      this.host.log.error("A browser context failed to close.", { "playwright.session.digest": this.digest }, { error: err });
    }
  }

  /** Undo an open or a claim that did not come through. */
  private async abandon(loss: Loss): Promise<void> {
    await this.drop(loss);
    if (!this.log) this.host.vacate(this);
  }

  /** The key is no longer ours: hold nothing, and judge it as any other process would. */
  private async discard(): Promise<void> {
    const { log } = this;
    await this.drop("keyLost");
    // A call may have claimed the key again meanwhile.
    if (this.log === log) this.disown();
  }

  private disown(): void {
    this.log?.stop();
    this.log = undefined;
    this.options = undefined;
    this.terminal = undefined;
    this.over = false;
    this.settleAtOnce = false;
    this.steps = 0;
    this.uploadBytes = 0;
    this.disarmIdle();
    this.disarmLifetime();
    this.host.vacate(this);
    if (!this.pumping && !this.ended) this.host.forget(this);
  }

  // --- one operation ---

  private async act<O extends OperationName>(
    operation: O,
    inputs: OperationInputs<O>,
    replay: boolean,
    signal: AbortSignal,
    { cancellation }: InvokeContext,
  ): Promise<OperationOutput<O>> {
    const context = this.context!;
    const { timeout, ...rest } = inputs as { timeout?: unknown };
    const plain = plainInputs(rest) as DriverInputs<O>;
    const call: DriverCall = { signal, timeoutMs: durationMs(timeout) ?? this.host.limits.timeoutMs };
    const failed = (err: unknown, acted: boolean): Error => {
      if (isBrowserGone(err)) this.crashed(context);
      if (cancellation.isCancelled) return cancellationError(cancellation);
      if (this.context !== context) return this.cutShort(acted);
      return this.failure(operation, plain, err);
    };
    this.refuseLongUrl(operation, plain);
    let resolved: DriverInputs<O>;
    try {
      resolved = await context.resolve(operation, plain, call);
    } catch (err) {
      throw failed(err, false);
    }
    if (this.context !== context) throw this.cutShort();
    if (this.log?.lapsed) throw journalUnavailable(this.id);
    const changes = operationEntry(operation)!.journaled;
    const step = changes && replay && this.log ? await this.record(operation, resolved, call, context) : undefined;
    if (cancellation.isCancelled) {
      await step?.settle("withdrawn");
      throw cancellationError(cancellation);
    }
    let output: OperationOutput<O>;
    this.acting = changes;
    try {
      output = await context.perform(operation, resolved, call);
    } catch (err) {
      const error = failed(err, changes);
      await step?.settle("failed");
      throw error;
    } finally {
      this.acting = false;
    }
    step?.succeeded();
    return this.answer(operation, plain, output);
  }

  /** Append the step's record, so that nothing acts that a replay would not repeat. */
  private async record<O extends OperationName>(
    operation: O,
    inputs: DriverInputs<O>,
    { timeoutMs }: DriverCall,
    context: BrowserContext,
  ): Promise<{ settle(outcome: "failed" | "withdrawn"): Promise<void>; succeeded(): void }> {
    const { maxSteps, maxUploadBytes } = this.host.limits;
    const log = this.log!;
    const recorded = inputs as Record<string, unknown>;
    const uploadBytes = uploadBytesOf(recorded);
    if (this.steps >= maxSteps) throw sessionLimit(this.id, "maxSteps");
    if (this.uploadBytes + uploadBytes > maxUploadBytes) throw sessionLimit(this.id, "maxUploadBytes");
    let id: number;
    try {
      id = await log.append({ type: "step", operation, inputs: recorded, timeoutMs });
    } catch (err) {
      if (err instanceof SessionKeyLost) throw new CallRequeued();
      this.settleAtOnce = true;
      throw journalUnavailable(this.id, err);
    }
    const settle = async (outcome: "failed" | "withdrawn"): Promise<void> => {
      if (outcome === "withdrawn") {
        this.steps--;
        this.uploadBytes -= uploadBytes;
      }
      await log.recordOutcome({ type: "outcome", step: id, outcome });
      if (outcome === "withdrawn" && log.inDoubt) this.settleAtOnce = true;
    };
    this.steps++;
    this.uploadBytes += uploadBytes;
    // The lease ran out or the browser went while the record was written: it must not act.
    if (log.lapsed || this.context !== context) {
      await settle("withdrawn");
      throw this.context === context || this.loss === "lapsed" ? journalUnavailable(this.id) : this.cutShort();
    }
    return { settle, succeeded: () => log.stepSucceeded(id) };
  }

  /** The answer of a call whose browser context went under it. One that did not act on a
   *  session that ended is judged again, by what became of its key. */
  private cutShort(acted = false): Error {
    if (acted && (this.ended || this.log || this.loss === "over")) return outcomeUnknown(this.id, "the browser went while it ran");
    if (this.ended) return this.endedError();
    if (this.loss === "over") return new CallRequeued();
    if (this.loss === "lapsed" || this.loss === "keyLost") return journalUnavailable(this.id);
    if (!this.log) return this.terminal ?? sessionLost(this.id, "its browser ended and the session is not replayed");
    return browserUnavailable("The browser ended; the session is replayed at its next call.");
  }

  private failure(operation: OperationName, inputs: object, err: unknown): Error {
    if (isInvokeError(err)) return err;
    const tab = (inputs as { tab?: string }).tab ?? null;
    if (!isBrowserFailure(err)) return operationFailed({ session: this.id, tab, operation }, "other", messageOf(err), err);
    const { detail } = err;
    switch (detail.type) {
      case "operation":
        return operationFailed({ session: this.id, tab: detail.tab ?? tab, operation }, detail.reason, err.message);
      case "snapshotRefStale":
        return snapshotRefStale(this.id, detail.target);
      case "originRefused":
        return originRefused(detail.origin);
      case "egressDenied":
        return egressDenied(detail.url);
      case "browserUnavailable":
        return browserUnavailable(causeLine(err.message));
    }
  }

  private refuseLongUrl(operation: OperationName, inputs: object): void {
    const { url, tab = null } = inputs as { url?: string; tab?: string | null };
    if (url === undefined || url.length <= MAX_URL_LENGTH) return;
    throw operationFailed(
      { session: this.id, tab, operation },
      "navigationFailed",
      `The address is longer than ${MAX_URL_LENGTH} characters.`,
    );
  }

  /** Hold an answer to `maxBytes`. A step stands whatever its answer's size. */
  private answer<O extends OperationName>(operation: O, inputs: object, output: OperationOutput<O>): OperationOutput<O> {
    const maxBytes = Number((inputs as { maxBytes?: number }).maxBytes ?? DEFAULT_MAX_BYTES);
    const bounded = (size: number): void => {
      if (size > maxBytes) throw contentTooLarge(this.id, operation, maxBytes);
    };
    const answer = output as Record<string, unknown>;
    switch (operation) {
      case "get-content":
        bounded(Buffer.byteLength(answer.html as string));
        break;
      case "take-snapshot":
        bounded(Buffer.byteLength(answer.snapshot as string));
        break;
      case "get-network-request":
        bounded((answer.requestBody as Uint8Array | null)?.length ?? 0);
        bounded((answer.responseBody as Uint8Array | null)?.length ?? 0);
        break;
      case "evaluate":
      case "run-code": {
        const text = this.jsonText(operation, answer);
        bounded(Buffer.byteLength(text));
        return { ...output, value: JSON.parse(text) as unknown };
      }
    }
    return output;
  }

  private jsonText(operation: OperationName, answer: Record<string, unknown>): string {
    try {
      return JSON.stringify(answer.value) ?? "null";
    } catch (err) {
      const where = { session: this.id, tab: answer.tab as string, operation };
      throw operationFailed(where, "scriptFailed", `The returned value is not JSON: ${messageOf(err)}`);
    }
  }

  private warnUnreachable(err: unknown): void {
    this.host.log.warn(
      "A browser session's journal could not be written; it is tried again.",
      { "playwright.session.digest": this.digest },
      { error: err },
    );
  }
}

function isBrowserGone(err: unknown): boolean {
  return isBrowserFailure(err) && err.detail.type === "browserUnavailable";
}

/** Why a step failed, in the contract's own words. */
function reasonOf(err: unknown): string {
  if (!isBrowserFailure(err)) return "other";
  return err.detail.type === "operation" ? err.detail.reason : err.detail.type;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function cancellationError(cancellation: InvokeContext["cancellation"]): Error {
  try {
    cancellation.throwIfCancelled();
  } catch (err) {
    return err as Error;
  }
  throw new Error("The call is not cancelled.");
}

/** An error of the caller's own: one failure may answer several calls, and what is
 *  attached to an error on its way out belongs to one of them. */
function ownError(err: unknown): unknown {
  return isInvokeError(err) ? new InvokeError(err.code, err.message, err.data, { cause: err.cause }) : err;
}

/** Inputs as plain values: a `Telo.Url` as its text, an int64 as a number. */
function plainInputs(value: unknown): unknown {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(plainInputs);
  if (typeof value !== "object" || value === null) return value;
  if (isUrlValue(value)) return toPlainJson(value);
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, plainInputs(member)]));
}
