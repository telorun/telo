import {
  ERR_JOURNAL_CANCELLED,
  ERR_JOURNAL_KEY_BUSY,
  ERR_JOURNAL_KEY_REMOVED,
  type Journal,
  type JournalWriter,
} from "@telorun/record-stream";
import { type Clock, InvokeError, isInvokeError } from "@telorun/sdk";
import { armBackground } from "./clock-timer.js";
import type { OutcomeRecord, RecordCipher, SessionRecord } from "./session-record.js";

/** The key is another writer's, removed, or its writer was asked to stop: the browser
 *  this process holds for it must go. */
export class SessionKeyLost extends Error {
  constructor(options: { cause: unknown }) {
    super("The browser session's journal key is no longer this process's.", options);
    this.name = "SessionKeyLost";
  }

  /** What became of the session: it ended, or another process writes its key. Undefined
   *  when the journal said neither. */
  get fate(): "ended" | "takenOver" | undefined {
    const code = isInvokeError(this.cause) ? this.cause.code : undefined;
    if (code === ERR_JOURNAL_KEY_REMOVED) return "ended";
    return code === ERR_JOURNAL_KEY_BUSY ? "takenOver" : undefined;
  }
}

const LOST_CODES = new Set([ERR_JOURNAL_KEY_BUSY, ERR_JOURNAL_KEY_REMOVED, ERR_JOURNAL_CANCELLED]);

/** The journal answered that the key is not the caller's, rather than failing. */
export function isKeyRefusal(err: unknown): boolean {
  return isInvokeError(err) && LOST_CODES.has(err.code);
}

export interface SessionLogEvents {
  /** The lease ran out: another replica may take the session over from now on. */
  onLapsed(): void;
  /** A heartbeat found the key gone. */
  onLost(): void;
  /** The store failed a write nobody waited for; it is tried again. */
  onUnreachable(err: unknown): void;
  /** What {@link SessionLog.end} or {@link SessionLog.condemn} asked for is done, or the
   *  key is no longer this writer's to end. */
  onEnded(): void;
}

/** How a key is to end: failed with an error, or removed. */
type Ending = InvokeError | "removed";

export interface SessionLogSettings {
  journal: Journal;
  writer: JournalWriter;
  cipher: RecordCipher;
  digest: string;
  clock: Clock;
  writerTimeoutMs: number;
  /** The log's last id, and the monotonic instant the claim was sent. */
  lastId: number;
  claimSentAt: number;
  events: SessionLogEvents;
}

/**
 * The writing half of one session's journal key: one write at a time, the heartbeat
 * and its lease, and what a write whose outcome is unknown left to settle. A write
 * that throws may have landed, so nothing is appended after it before `resync` says.
 */
export class SessionLog {
  private lastId: number;
  private leaseFrom: number;
  /** The last write may or may not have landed; `record` is what it was to append. */
  private doubt: { record?: SessionRecord } | undefined;
  /** Appended before anything else. */
  private readonly owed: SessionRecord[] = [];
  /** The step whose record is the log's last and which succeeded, while nothing in the
   *  log says so. Any later record would, so it is forgotten once one lands. */
  private succeeded: number | undefined;
  private ending: Ending | undefined;
  private lost = false;
  private stopped = false;
  private writes: Promise<unknown> = Promise.resolve();
  private disarmBeat = (): void => {};
  private disarmLapse = (): void => {};

  constructor(private readonly settings: SessionLogSettings) {
    this.lastId = settings.lastId;
    this.leaseFrom = settings.claimSentAt;
    this.armBeat();
    this.armLapse();
  }

  /** The key was found to be no longer ours. */
  get isLost(): boolean {
    return this.lost;
  }

  /** Another replica may hold the key by now: nothing may act until {@link settle}. */
  get lapsed(): boolean {
    return this.settings.clock.monotonicNow() - this.leaseFrom >= this.settings.writerTimeoutMs;
  }

  /** A success a replay would not know of. */
  get hasUnrecordedSuccess(): boolean {
    return this.succeeded !== undefined;
  }

  /** Something is to be put right before the next append. */
  get inDoubt(): boolean {
    return this.doubt !== undefined || this.owed.length > 0;
  }

  /** Append, answering the entry's id. Throws {@link SessionKeyLost}, or the store's
   *  error, which leaves the record in doubt. */
  append(record: SessionRecord): Promise<number> {
    return this.exclusively(async () => {
      if (this.inDoubt) await this.settleNow();
      return this.write(record);
    });
  }

  /** Record how a step ended. What the store fails is left to {@link settle}. */
  async recordOutcome(outcome: OutcomeRecord): Promise<void> {
    this.owed.push(outcome);
    if (this.lapsed) return;
    try {
      await this.settle();
    } catch (err) {
      if (!(err instanceof SessionKeyLost)) this.settings.events.onUnreachable(err);
    }
  }

  /** The step recorded last succeeded: recorded with the next heartbeat, unless the next
   *  step's record says it first. */
  stepSucceeded(step: number): void {
    this.succeeded = step;
  }

  /** Record a success now. Throws as {@link append} does, keeping it to be recorded. */
  recordSuccess(): Promise<void> {
    return this.exclusively(() => this.writeSuccess());
  }

  /** Regain the key and put right what the last failed write left: a step that landed
   *  without acting is withdrawn, an outcome that did not land is appended again. */
  settle(): Promise<void> {
    return this.exclusively(() => this.settleNow());
  }

  /** End the key as failed with `error`, after `record`. A store failure is retried at
   *  every heartbeat; {@link SessionLogEvents.onEnded} follows. */
  async end(error: InvokeError, record: SessionRecord): Promise<void> {
    // A condemned key is removed instead.
    if (this.ending !== "removed") {
      this.owed.push(record);
      this.ending = error;
    }
    try {
      await this.exclusively(() => this.endNow());
    } catch (err) {
      if (err instanceof SessionKeyLost) this.settings.events.onEnded();
      else this.settings.events.onUnreachable(err);
    }
  }

  /** The session is over: from now on every heartbeat removes the key, if it is still
   *  this writer's, until it is done; {@link SessionLogEvents.onEnded} follows. */
  condemn(): void {
    this.ending = "removed";
    this.owed.length = 0;
  }

  /** Remove a condemned key now. Throws {@link SessionKeyLost}, or the store's error. */
  remove(): Promise<void> {
    return this.exclusively(async () => {
      if (!this.lost) await this.endNow();
    });
  }

  /** Stop the heartbeat, record a success and end the key: as it was already to end, else
   *  failed with `error`. Tried once; throws when the store does. A success that cannot be
   *  written does not hold up the rest. */
  release(error: InvokeError): Promise<void> {
    this.stop();
    return this.exclusively(async () => {
      if (this.lost) return;
      if (!this.ending) {
        await this.settleNow();
        try {
          await this.writeSuccess();
        } catch (err) {
          if (err instanceof SessionKeyLost) throw err;
          this.settings.events.onUnreachable(err);
        }
        this.ending = error;
      }
      await this.endNow();
    });
  }

  /** Stop the heartbeat. */
  stop(): void {
    this.stopped = true;
    this.disarmBeat();
    this.disarmLapse();
  }

  private exclusively<T>(write: () => Promise<T>): Promise<T> {
    const turn = this.writes.then(write);
    this.writes = turn.catch(() => undefined);
    return turn;
  }

  /** Run a write of the journal's, telling a lost key from a store failure. */
  private async guarded<T>(write: () => Promise<T>, doubt: { record?: SessionRecord } = {}): Promise<T> {
    if (this.lost) throw new SessionKeyLost({ cause: undefined });
    try {
      return await write();
    } catch (err) {
      if (isKeyRefusal(err)) {
        this.lost = true;
        this.stop();
        throw new SessionKeyLost({ cause: err });
      }
      this.doubt = doubt;
      throw err;
    }
  }

  private async write(record: SessionRecord): Promise<number> {
    const { writer, cipher, digest } = this.settings;
    this.lastId = await this.guarded(() => writer.append(cipher.seal(digest, record)), { record });
    this.succeeded = undefined;
    return this.lastId;
  }

  private async writeSuccess(): Promise<void> {
    if (this.inDoubt || this.lapsed) await this.settleNow();
    if (this.succeeded === undefined) return;
    await this.write({ type: "outcome", step: this.succeeded, outcome: "succeeded" });
  }

  private async settleNow(): Promise<void> {
    if (this.doubt || this.lapsed) {
      const sentAt = this.settings.clock.monotonicNow();
      const last = await this.guarded(() => this.settings.writer.resync(), this.doubt);
      this.renewLease(sentAt);
      const record = this.doubt?.record;
      const landed = last > this.lastId;
      this.lastId = last;
      this.doubt = undefined;
      if (landed) this.succeeded = undefined;
      if (record?.type === "step" && landed) this.owed.unshift({ type: "outcome", step: last, outcome: "withdrawn" });
      // A step that did not land never happened, and an open is its caller's to repeat.
      else if (!landed && owesAgain(record)) this.owed.unshift(record);
    }
    for (let record = this.owed.shift(); record; record = this.owed.shift()) await this.write(record);
  }

  private async endNow(): Promise<void> {
    const ending = this.ending!;
    if (ending === "removed") await this.removeNow();
    else {
      await this.settleNow();
      await this.guarded(() => this.settings.writer.fail(ending));
    }
    this.lost = true;
    this.stop();
    this.settings.events.onEnded();
  }

  /** Remove the key at a version no other writer can have made: one read while the lease
   *  runs is this writer's own. */
  private async removeNow(): Promise<void> {
    const { journal, writer } = this.settings;
    for (;;) {
      await this.settleNow();
      const { version } = await this.guarded(() => journal.read(writer.key, 0, 0));
      if (this.lapsed) continue;
      if (version === null || (await this.guarded(() => journal.removeAt(writer.key, version))) !== "changed") return;
      this.doubt = {};
    }
  }

  private async beat(): Promise<void> {
    if (this.stopped) return;
    if (this.ending) return this.endNow();
    if (this.inDoubt || this.lapsed) await this.settleNow();
    else {
      const sentAt = this.settings.clock.monotonicNow();
      await this.guarded(() => this.settings.writer.touch());
      this.renewLease(sentAt);
    }
    await this.writeSuccess();
  }

  private armBeat(): void {
    if (this.stopped) return;
    const { clock, writerTimeoutMs, events } = this.settings;
    this.disarmBeat = armBackground(clock, writerTimeoutMs / 3, () => {
      void this.exclusively(() => this.beat())
        .catch((err: unknown) => {
          if (!(err instanceof SessionKeyLost)) events.onUnreachable(err);
          else if (this.ending) events.onEnded();
          else events.onLost();
        })
        .then(() => this.armBeat());
    });
  }

  private renewLease(sentAt: number): void {
    this.leaseFrom = sentAt;
    this.armLapse();
  }

  private armLapse(): void {
    this.disarmLapse();
    if (this.stopped) return;
    const { clock, writerTimeoutMs, events } = this.settings;
    const left = this.leaseFrom + writerTimeoutMs - clock.monotonicNow();
    this.disarmLapse = armBackground(clock, left, () => events.onLapsed());
  }
}

/** Whether a record that did not land is still to be appended. A success is not: it is
 *  kept apart, since the next step's record may make it needless. */
function owesAgain(record: SessionRecord | undefined): record is SessionRecord {
  return record?.type === "divergence" || (record?.type === "outcome" && record.outcome !== "succeeded");
}
