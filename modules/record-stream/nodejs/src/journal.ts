/**
 * The journal protocol — written once, over any {@link JournalStore}. Claims,
 * heartbeats, terminal states, removal markers, expiry, the stale-writer rule
 * and every state a reader is told live here and nowhere else; a store holds
 * opaque headers and records and knows none of them.
 */
import { randomUUID } from "node:crypto";
import {
  type CancellationSource,
  type CancellationToken,
  type Clock,
  ERR_INVOKE_CANCELLED,
  InvokeError,
  createCancellationSource,
  decodeTypedFrame,
  encodeTypedFrame,
  isInvokeError,
  withoutAbsentMembers,
} from "@telorun/sdk";
import type { JournalHeader, JournalPage, JournalStore, JournalStoreEntry } from "./journal-store-contract.js";
import { type RecordedError, recordedError } from "./recorded-error.js";

export const ERR_JOURNAL_KEY_BUSY = "ERR_JOURNAL_KEY_BUSY";
export const ERR_JOURNAL_KEY_REMOVED = "ERR_JOURNAL_KEY_REMOVED";
export const ERR_JOURNAL_WRITER_LOST = "ERR_JOURNAL_WRITER_LOST";
export const ERR_JOURNAL_CANCELLED = "ERR_JOURNAL_CANCELLED";

/** Entries fetched per store read by a reader. */
const PAGE_SIZE = 256;
/** Headers fetched per expiry scan call. */
const SCAN_SIZE = 256;

/** One journaled record: its 1-based, gap-free id and its data. */
export interface JournalEntry {
  id: number;
  data: unknown;
}

/** A key's state as a snapshot read reports it. */
export type JournalKeyState = "unknown" | "open" | "finished" | "failed" | "removed";

/** One snapshot of a key: its state, the recorded error of a failed key, the id
 *  of its last record, and the entries the read asked for. */
export interface JournalSnapshot {
  state: JournalKeyState;
  /** Opaque: the key's version at this snapshot, for {@link Journal.claimAt} and
   *  {@link Journal.removeAt}. Null for an unknown key. */
  version: string | null;
  /** Milliseconds, on the store's clock, since the key's writer was last heard
   *  from or the key ended; the same whoever noticed a lost writer. 0 for an
   *  unknown key. */
  silentMs: number;
  error: RecordedError | null;
  lastId: number;
  entries: JournalEntry[];
}

/**
 * The header the protocol keeps per key, typed-frame encoded in the store.
 * `holder` is the writer token (a caller's `writer`, or one minted per claim);
 * `drain` is the identity of the one drain writing under it, minted per drain
 * and never named in a manifest — absent on a key claimed ahead by
 * `JournalClaim` until a drain adopts it. `silentMs` is how long a lost writer
 * had been silent when its key was failed.
 */
type KeyState =
  | { state: "open"; holder: string; drain?: string; timeoutMs: number; cancel?: true }
  | { state: "finished"; holder: string; drain?: string }
  | { state: "failed"; holder: string; drain?: string; error: RecordedError; writerLost: boolean; silentMs?: number }
  | { state: "removed" };

/** Where a claim leaves a key: its version, the id of its log's last entry, and
 *  the recorded error of the failed key it took over or returned as it ended —
 *  null when it created the key or found it open. */
export interface Claimed {
  version: string;
  lastId: number;
  error: RecordedError | null;
}

/** A claim as the protocol sees it: also the header value it left the key with. */
interface Acquired extends Claimed {
  open: string;
}

function encodeState(state: KeyState): string {
  return encodeTypedFrame(state);
}

function decodeState(header: JournalHeader): KeyState {
  return decodeTypedFrame(header.value) as KeyState;
}

function decodeEntry(entry: JournalStoreEntry): JournalEntry {
  return { id: entry.id, data: decodeTypedFrame(entry.record) };
}

/** The recorded error as a reader receives it: coded when it was recorded with a
 *  code, so a replay after a restart still carries it. */
function replayError(error: RecordedError): Error {
  return error.code === undefined ? new Error(error.message) : new InvokeError(error.code, error.message, error.data);
}

function lost(key: string): InvokeError {
  return new InvokeError(
    ERR_JOURNAL_WRITER_LOST,
    `RecordStream.Journal: the writer of key '${key}' stopped sending heartbeats within its timeout, so the key was failed.`,
    { key },
  );
}

function removed(key: string): InvokeError {
  return new InvokeError(ERR_JOURNAL_KEY_REMOVED, `RecordStream.Journal: key '${key}' was removed.`, { key });
}

/** The failure a key abandoned by its writer records. */
function lostError(key: string): RecordedError {
  return { code: ERR_JOURNAL_WRITER_LOST, message: lost(key).message, data: { key } };
}

function cancelled(key: string): InvokeError {
  return new InvokeError(
    ERR_JOURNAL_CANCELLED,
    `RecordStream.Journal: the writer of key '${key}' was asked to stop, so the key was failed as cancelled.`,
    { key },
  );
}

function busy(key: string): InvokeError {
  return new InvokeError(
    ERR_JOURNAL_KEY_BUSY,
    `RecordStream.Journal: key '${key}' is already held by another writer or drain.`,
    { key },
  );
}

/** What a removal at a version found: the key is a marker now or already was, was
 *  never there, or moved since that version. */
export type JournalRemovalOutcome = "removed" | "unknown" | "changed";

/** What a cancel request found: asked of the open key's writer, or nothing to ask. */
export type JournalCancelOutcome = "requested" | "ended" | "unknown" | "removed";

export interface JournalSettings {
  /** How long an ended key is kept; absent, it is kept until removed. */
  retentionMs?: number;
  /** How long a removal marker is kept. */
  markerRetentionMs: number;
  writerTimeoutMs: number;
}

export abstract class Journal {
  constructor(readonly settings: JournalSettings) {}

  /** The store this journal runs over. */
  protected abstract get store(): JournalStore;

  private async header(key: string): Promise<JournalHeader | null> {
    return (await this.store.read(key, 0, 0)).header;
  }

  /**
   * Claim `key` ahead of any drain, for the named `writer`: the key is open
   * under that writer with no drain recorded, and nothing heartbeats it until a
   * drain adopts it. A key already open under the same writer, heartbeat within
   * its timeout, is returned as it is — adopted or not — and nothing is written;
   * so is a key a drain under the same writer already finished or failed, whose
   * ending (and recorded error) stays, `resume` or not, and one that drain left
   * open with a stale heartbeat, which is failed as lost first. Otherwise as
   * {@link claim}. Reports the recorded error of the failed key it took over or
   * returned, at the version it acted on.
   */
  async reserve(key: string, options: { resume?: boolean; writer: string }): Promise<Claimed> {
    const open = encodeState({ state: "open", holder: options.writer, timeoutMs: this.settings.writerTimeoutMs });
    const { version, lastId, error } = await this.acquire(key, open, options.writer, undefined, options.resume === true);
    return { version, lastId, error };
  }

  /**
   * Claim `key` for one drain, under `writer` (a fresh token when omitted). An
   * existing key is refused — removed for a marker, busy otherwise — with two
   * exceptions. A key open under the same `writer`, heartbeat within its
   * timeout and no drain recorded (a reserved key) is adopted: this drain's
   * identity is recorded at the version that was read, which is also its first
   * heartbeat, so exactly one drain adopts it. With `resume`, a failed key, or an
   * open one whose writer went stale (failed as lost first, at the version that
   * was read), is taken over. A takeover keeps the log, so appends continue from
   * its last id; a live writer's key and a finished key stay busy.
   */
  async claim(key: string, options: { resume?: boolean; writer?: string } = {}): Promise<JournalWriter> {
    const holder = options.writer ?? randomUUID();
    const drain = randomUUID();
    const open = encodeState({ state: "open", holder, drain, timeoutMs: this.settings.writerTimeoutMs });
    const claimed = await this.acquire(key, open, holder, drain, options.resume === true);
    return new JournalWriter(this.store, key, holder, drain, claimed.open, claimed.version, claimed.lastId);
  }

  /** The claim protocol, for a drain (`drain` set) or a reservation (unset);
   *  `open` is the header it writes. */
  private async acquire(
    key: string,
    open: string,
    holder: string,
    drain: string | undefined,
    resume: boolean,
  ): Promise<Acquired> {
    while (true) {
      const version = await this.store.putIfAbsent(key, open);
      if (version !== null) return { open, version, lastId: 0, error: null };
      const header = await this.header(key);
      // Deleted between the two calls: the key is free again.
      if (!header) continue;
      const state = decodeState(header);
      if (state.state === "removed") throw removed(key);
      const live = state.state === "open" && header.ageMs <= state.timeoutMs;
      // A reservation whose writer's drain already ran to an ending — or died,
      // which is failed as lost first: that attempt is over, and taking it over
      // again would overwrite how it ended.
      if (drain === undefined && state.holder === holder && state.drain !== undefined && !live) {
        if (state.state !== "open") {
          return {
            open,
            version: header.version,
            lastId: header.lastId,
            error: state.state === "failed" ? state.error : null,
          };
        }
        const failedAt = await this.failLost(key, header, state);
        // The writer moved in the meantime: judge the key again.
        if (failedAt === null) continue;
        return { open, version: failedAt, lastId: header.lastId, error: lostError(key) };
      }
      if (live && state.holder === holder) {
        if (drain === undefined) return { open, version: header.version, lastId: header.lastId, error: null };
        if (state.drain !== undefined) throw busy(key);
        // A cancel requested before the drain adopted the key stays requested.
        const adoptedValue =
          state.state === "open" && state.cancel
            ? encodeState({ state: "open", holder, drain, timeoutMs: this.settings.writerTimeoutMs, cancel: true })
            : open;
        const adopted = await this.store.compareAndSet(key, header.version, adoptedValue);
        // The key moved since it was read: judge it again.
        if (adopted === null) continue;
        return { open: adoptedValue, version: adopted, lastId: header.lastId, error: null };
      }
      if (!resume || state.state === "finished" || live) throw busy(key);
      let failedAt: string | null = header.version;
      const error = state.state === "failed" ? state.error : lostError(key);
      if (state.state === "open") {
        failedAt = await this.failLost(key, header, state);
        // The writer moved in the meantime: judge the key again.
        if (failedAt === null) continue;
      }
      const taken = await this.store.compareAndSet(key, failedAt, open);
      if (taken !== null) return { open, version: taken, lastId: header.lastId, error };
    }
  }

  /**
   * Take over a failed key only while it is still at `version`, the one a
   * {@link read} judged: its log is kept and appends continue from its last id.
   * A key that moved since, or is open or finished, is `ERR_JOURNAL_KEY_BUSY`; a
   * missing or removed one `ERR_JOURNAL_KEY_REMOVED`.
   */
  async claimAt(key: string, version: string, options: { writer?: string } = {}): Promise<JournalWriter> {
    const holder = options.writer ?? randomUUID();
    const drain = randomUUID();
    const open = encodeState({ state: "open", holder, drain, timeoutMs: this.settings.writerTimeoutMs });
    while (true) {
      const header = await this.header(key);
      const state = header && decodeState(header);
      if (!header || !state || state.state === "removed") throw removed(key);
      if (header.version !== version || state.state !== "failed") throw busy(key);
      const taken = await this.store.compareAndSet(key, version, open);
      // The key moved since it was read: the next round names what it is now.
      if (taken !== null) return new JournalWriter(this.store, key, holder, drain, open, taken, header.lastId);
    }
  }

  /** Fail an open key as abandoned by its writer and drain, at the version of
   *  `header`, recording how long the writer had been silent. Null when the key
   *  moved since that header was read. */
  private failLost(
    key: string,
    header: JournalHeader,
    open: { holder: string; drain?: string },
  ): Promise<string | null> {
    const failed: KeyState = {
      state: "failed",
      holder: open.holder,
      ...(open.drain === undefined ? {} : { drain: open.drain }),
      error: lostError(key),
      writerLost: true,
      silentMs: header.ageMs,
    };
    return this.store.compareAndSet(key, header.version, encodeState(failed));
  }

  /**
   * Fail an open key whose writer's heartbeat is older than the timeout the
   * writer recorded, at the version that was read — so a live writer's touch or
   * append in the meantime makes this lose. Returns the milliseconds until the
   * key could next go stale, or 0 when it is not open (or just stopped being).
   */
  private async checkStale(key: string, header: JournalHeader, state: KeyState): Promise<number> {
    if (state.state !== "open") return 0;
    if (header.ageMs <= state.timeoutMs) return state.timeoutMs - header.ageMs;
    await this.failLost(key, header, state);
    return 0;
  }

  /**
   * Open `key` for reading from `fromId`. A key removed at open is refused here,
   * before any stream exists, so a caller's catch list can map it. The stream
   * ends when its consumer stops, and raises `ERR_INVOKE_CANCELLED` when
   * `cancellation` — the producing invocation's — is cancelled. The reader's own
   * cancellation runs on `clock`, the caller's `ctx.clock`.
   */
  async open(key: string, fromId: number, cancellation: CancellationToken, clock: Clock): Promise<JournalReader> {
    const first = await this.store.read(key, fromId, PAGE_SIZE);
    if (first.header && decodeState(first.header).state === "removed") throw removed(key);
    return new JournalReader(
      {
        store: this.store,
        writerTimeoutMs: this.settings.writerTimeoutMs,
        checkStale: (header, state) => this.checkStale(key, header, state),
      },
      key,
      fromId,
      first,
      cancellation,
      clock,
    );
  }

  /**
   * One snapshot of `key`: its state and the entries after `fromId`, at most
   * `limit` of them (all of them when omitted; 0 reads the state alone). Never
   * waits and never raises for the key's state. An open key whose writer's
   * heartbeat is older than its timeout reads as failed with
   * `ERR_JOURNAL_WRITER_LOST`, and is failed at the version that was read — so
   * a live writer's touch in the meantime makes that write lose, and the key is
   * read again.
   */
  async read(key: string, fromId: number, limit?: number): Promise<JournalSnapshot> {
    const count = limit ?? Number.MAX_SAFE_INTEGER - fromId;
    while (true) {
      const page = await this.store.read(key, fromId, count);
      const header = page.header;
      if (!header) return { state: "unknown", version: null, silentMs: 0, error: null, lastId: 0, entries: [] };
      const state = decodeState(header);
      const silentMs = header.ageMs + (state.state === "failed" ? (state.silentMs ?? 0) : 0);
      const snapshot = (
        reported: JournalKeyState,
        error: RecordedError | null,
        version = header.version,
      ): JournalSnapshot => ({
        state: reported,
        version,
        silentMs,
        error,
        lastId: header.lastId,
        entries: page.entries.map(decodeEntry),
      });
      switch (state.state) {
        case "removed":
          return { ...snapshot("removed", null), entries: [] };
        case "finished":
          return snapshot("finished", null);
        case "failed":
          return snapshot("failed", state.error);
        case "open":
          if (header.ageMs <= state.timeoutMs) return snapshot("open", null);
          const failedAt = await this.failLost(key, header, state);
          if (failedAt !== null) return snapshot("failed", lostError(key), failedAt);
      }
    }
  }

  /**
   * Ask the writer of `key` to stop. A stale writer is failed as lost first, so
   * a cancel never keeps a dead writer alive, and that key has `ended`. An open
   * key is marked with the request at the version that was read — which makes
   * the writer's next append or heartbeat refused, and wakes its wait on the key
   * — and the request is `requested` (again, if already marked).
   */
  async cancel(key: string): Promise<JournalCancelOutcome> {
    while (true) {
      const header = await this.header(key);
      if (!header) return "unknown";
      const state = decodeState(header);
      if (state.state === "removed") return "removed";
      if (state.state !== "open") return "ended";
      if (header.ageMs > state.timeoutMs) {
        // The writer moved in the meantime: judge the key again.
        if ((await this.failLost(key, header, state)) === null) continue;
        return "ended";
      }
      if (state.cancel) return "requested";
      const marked = await this.store.compareAndSet(key, header.version, encodeState({ ...state, cancel: true }));
      if (marked !== null) return "requested";
    }
  }

  /** Remove `key`: its records are dropped and a marker left, so it reads as
   *  removed rather than unknown. */
  async remove(key: string): Promise<"removed" | "unknown"> {
    while (true) {
      const header = await this.header(key);
      if (!header) return "unknown";
      if (decodeState(header).state === "removed") return "removed";
      const marker: KeyState = { state: "removed" };
      if ((await this.store.compareAndTruncate(key, header.version, encodeState(marker))) !== null) {
        return "removed";
      }
    }
  }

  /** {@link remove} `key` only while it is still at `version`, the one a
   *  {@link read} judged; `changed` when it moved since. */
  async removeAt(key: string, version: string): Promise<JournalRemovalOutcome> {
    while (true) {
      const header = await this.header(key);
      if (!header) return "unknown";
      if (decodeState(header).state === "removed") return "removed";
      if (header.version !== version) return "changed";
      const marker: KeyState = { state: "removed" };
      if ((await this.store.compareAndTruncate(key, version, encodeState(marker))) !== null) return "removed";
    }
  }

  /**
   * One expiry pass: dead writers' keys are failed, finished and failed keys
   * past retention become markers (never, when the journal sets no retention),
   * and markers past the marker retention are deleted. Returns how many
   * terminal keys had their records removed.
   */
  async expire(): Promise<number> {
    const { retentionMs, markerRetentionMs, writerTimeoutMs } = this.settings;
    const marker = encodeState({ state: "removed" });
    const minAgeMs = Math.min(retentionMs ?? Number.POSITIVE_INFINITY, markerRetentionMs, writerTimeoutMs);
    let count = 0;
    let cursor: string | null = null;
    do {
      const scan = await this.store.scan(minAgeMs, cursor, SCAN_SIZE);
      for (const header of scan.headers) {
        const state = decodeState(header);
        if (state.state === "open") {
          await this.checkStale(header.key, header, state);
        } else if (state.state === "removed") {
          if (header.ageMs >= markerRetentionMs) await this.store.compareAndDelete(header.key, header.version);
        } else if (retentionMs !== undefined && header.ageMs >= retentionMs) {
          if ((await this.store.compareAndTruncate(header.key, header.version, marker)) !== null) count++;
        }
      }
      cursor = scan.cursor;
    } while (cursor !== null);
    return count;
  }
}

/**
 * A claimed key. Every write presents the version the previous one returned, so
 * the caller must not run two of them at once.
 */
export class JournalWriter {
  constructor(
    private readonly store: JournalStore,
    readonly key: string,
    private readonly holder: string,
    private readonly drain: string,
    private readonly openValue: string,
    private version: string,
    /** Id of the log's last entry when the key was claimed. */
    readonly lastId: number,
  ) {}

  /** Why a write at our version was refused: the key's holder and drain against ours. */
  private async refusal(): Promise<Error> {
    const header = (await this.store.read(this.key, 0, 0)).header;
    if (!header) return removed(this.key);
    const state = decodeState(header);
    if (state.state === "removed") return removed(this.key);
    if (state.holder !== this.holder || state.drain !== this.drain) return busy(this.key);
    if (state.state === "failed" && state.writerLost) return lost(this.key);
    if (state.state === "open" && state.cancel) return cancelled(this.key);
    return new Error(
      `RecordStream.Journal: the store refused a write to key '${this.key}' by its own holder while the key is ${state.state}; the store reported a conflict no other writer caused.`,
    );
  }

  /**
   * Reject with `ERR_JOURNAL_CANCELLED` once a cancel request marks this drain's
   * key; resolve when `cancellation` is cancelled first, or when the key ended.
   * Waits on the key through the store, so a request is seen within its wake-up
   * latency; `timeoutMs` bounds one wait.
   */
  async watchForCancel(timeoutMs: number, cancellation: CancellationToken): Promise<void> {
    while (!cancellation.isCancelled) {
      const header = (await this.store.read(this.key, 0, 0)).header;
      if (!header) throw removed(this.key);
      const state = decodeState(header);
      if (state.state === "removed") throw removed(this.key);
      if (state.holder !== this.holder || state.drain !== this.drain) throw busy(this.key);
      if (state.state !== "open") return;
      if (state.cancel) throw cancelled(this.key);
      await this.store.wait(this.key, header.version, timeoutMs, cancellation);
    }
  }

  /** Fail the key as cancelled, at the version the request left it. */
  async failCancelled(): Promise<void> {
    const header = (await this.store.read(this.key, 0, 0)).header;
    const state = header && decodeState(header);
    if (!header || !state || state.state !== "open" || !state.cancel || state.holder !== this.holder || state.drain !== this.drain) {
      throw await this.refusal();
    }
    this.version = header.version;
    await this.fail(cancelled(this.key));
  }

  async append(data: unknown): Promise<number> {
    const record = encodeTypedFrame(withoutAbsentMembers(data));
    const result = await this.store.compareAndAppend(this.key, this.version, record);
    if (!result) throw await this.refusal();
    this.version = result.version;
    return result.id;
  }

  /** The heartbeat: rewrite the same header, so its age restarts. */
  async touch(): Promise<void> {
    const version = await this.store.compareAndSet(this.key, this.version, this.openValue);
    if (version === null) throw await this.refusal();
    this.version = version;
  }

  /**
   * Regain the key after a write whose outcome is unknown, and return the id of
   * its log's last entry — past the last id this writer was told, when the write
   * landed. The open header is rewritten at the version that was read, repeating
   * a lost race, so once this returns no earlier write of this writer can land.
   * A key failed as lost under this drain and not taken since is reopened;
   * otherwise raises as a refused write does.
   */
  async resync(): Promise<number> {
    while (true) {
      const header = (await this.store.read(this.key, 0, 0)).header;
      const state = header && decodeState(header);
      if (!header || !state || state.state === "removed") throw removed(this.key);
      if (state.holder !== this.holder || state.drain !== this.drain) throw busy(this.key);
      if (state.state === "open" && state.cancel) throw cancelled(this.key);
      if (state.state !== "open" && !(state.state === "failed" && state.writerLost)) throw busy(this.key);
      const version = await this.store.compareAndSet(this.key, header.version, this.openValue);
      if (version === null) continue;
      this.version = version;
      return header.lastId;
    }
  }

  async finish(): Promise<void> {
    await this.settle({ state: "finished", holder: this.holder, drain: this.drain });
  }

  /**
   * Record the drain's failure. An error whose `data` is outside the CEL value
   * domain is recorded with its code and message only; the returned note says so,
   * for the caller to report.
   */
  async fail(err: unknown): Promise<{ dataNotRecorded?: string }> {
    const error = recordedError(err);
    const failed = (recorded: RecordedError): KeyState => ({
      state: "failed",
      holder: this.holder,
      drain: this.drain,
      error: recorded,
      writerLost: false,
    });
    let state = failed(error);
    let note: { dataNotRecorded?: string } = {};
    if (error.data !== undefined) {
      try {
        encodeState(state);
      } catch (encodeErr) {
        if (!isInvokeError(encodeErr) || encodeErr.code !== "ERR_TYPED_FRAME_UNENCODABLE") throw encodeErr;
        const { data, ...withoutData } = error;
        state = failed(withoutData);
        note = { dataNotRecorded: encodeErr.message };
      }
    }
    await this.settle(state);
    return note;
  }

  private async settle(state: KeyState): Promise<void> {
    const version = await this.store.compareAndSet(this.key, this.version, encodeState(state));
    if (version === null) throw await this.refusal();
    this.version = version;
  }
}

interface ReaderAccess {
  store: JournalStore;
  writerTimeoutMs: number;
  checkStale(header: JournalHeader, state: KeyState): Promise<number>;
}

const DONE: IteratorResult<JournalEntry> = { value: undefined, done: true };

/**
 * One reader of one key: replays from an offset, then does what the key's
 * state says. An iterator rather than an async generator, because a generator's
 * `return()` waits for a pending `next()` — here `return()` ends the reader at
 * once, even while it waits on the store, and that pending `next()` ends too
 * without another store call. Its own cancellation is tripped by the consumer
 * stopping and by the producing invocation's cancellation.
 */
export class JournalReader implements AsyncIterableIterator<JournalEntry> {
  private readonly source: CancellationSource;
  private readonly unlink: () => void;
  private invocationCancelled: string | undefined;
  private ended = false;
  private queue: Promise<unknown> = Promise.resolve();
  private cursor: number;
  private seen = false;
  private buffered: JournalStoreEntry[] = [];
  /** What follows the buffered entries: a fresh page, the end, a failure, or a tail. */
  private after:
    | { kind: "page"; page: JournalPage | null }
    | { kind: "end" }
    | { kind: "raise"; error: Error }
    | { kind: "tail"; header: JournalHeader; state: KeyState };

  constructor(
    private readonly access: ReaderAccess,
    private readonly key: string,
    fromId: number,
    first: JournalPage,
    invocation: CancellationToken,
    clock: Clock,
  ) {
    this.source = createCancellationSource(clock);
    this.cursor = fromId;
    this.after = { kind: "page", page: first };
    this.unlink = invocation.onCancelled((reason) => {
      this.invocationCancelled = reason ?? "Invoke cancelled";
      this.source.cancel(reason);
    });
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  next(): Promise<IteratorResult<JournalEntry>> {
    const step = this.queue.then(() => this.step());
    this.queue = step.then(
      () => undefined,
      () => undefined,
    );
    return step;
  }

  /** The consumer stopped: end now, whatever is pending. */
  async return(): Promise<IteratorResult<JournalEntry>> {
    // Cancel before ending: ending disposes the source, dropping its listeners.
    this.source.cancel("the stream's consumer stopped");
    this.end();
    return DONE;
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    this.unlink();
    this.source.dispose();
  }

  /** Throws when the producing invocation was cancelled; true when the reader ended. */
  private stopped(): boolean {
    if (this.invocationCancelled !== undefined && !this.ended) {
      const reason = this.invocationCancelled;
      this.end();
      throw new InvokeError(ERR_INVOKE_CANCELLED, `RecordStream.Journal: reading key '${this.key}' was cancelled (${reason}).`, {
        key: this.key,
      });
    }
    return this.ended;
  }

  private async step(): Promise<IteratorResult<JournalEntry>> {
    const { store } = this.access;
    const token = this.source.token;
    try {
      while (true) {
        if (this.stopped()) return DONE;
        const entry = this.buffered.shift();
        if (entry) {
          this.cursor = entry.id;
          return { value: decodeEntry(entry), done: false };
        }
        const after = this.after;
        if (after.kind === "end") {
          this.end();
          return DONE;
        }
        if (after.kind === "raise") throw after.error;
        if (after.kind === "tail") {
          const remainingMs = await this.access.checkStale(after.header, after.state);
          if (this.stopped()) return DONE;
          if (remainingMs > 0) await store.wait(this.key, after.header.version, remainingMs, token);
          this.after = { kind: "page", page: null };
          continue;
        }
        const page = after.page ?? (await store.read(this.key, this.cursor, PAGE_SIZE));
        if (this.stopped()) return DONE;
        this.accept(page);
        if (this.after.kind === "page" && this.after.page === null && !page.header) {
          await store.wait(this.key, null, this.access.writerTimeoutMs, token);
        }
      }
    } catch (err) {
      this.end();
      throw err;
    }
  }

  /** Take one page: buffer its entries and decide what follows them. */
  private accept(page: JournalPage): void {
    const header = page.header;
    if (!header) {
      // Once a key has been seen, reading it as unknown means it was expired
      // under the reader — never a short replay presented as finished.
      if (this.seen) throw removed(this.key);
      this.after = { kind: "page", page: null };
      return;
    }
    this.seen = true;
    const state = decodeState(header);
    if (state.state === "removed") throw removed(this.key);
    this.buffered = page.entries;
    if (page.entries.length === PAGE_SIZE) this.after = { kind: "page", page: null };
    else if (state.state === "finished") this.after = { kind: "end" };
    else if (state.state === "failed") this.after = { kind: "raise", error: replayError(state.error) };
    else this.after = { kind: "tail", header, state };
  }
}

/** Duck-typed: a journal handed across a module boundary is still a journal. */
export function isJournal(value: unknown): value is Journal {
  const j = value as Partial<Journal> | undefined;
  return (
    typeof j?.claim === "function" &&
    typeof j.reserve === "function" &&
    typeof j.read === "function" &&
    typeof j.open === "function" &&
    typeof j.remove === "function" &&
    typeof j.cancel === "function" &&
    typeof j.expire === "function"
  );
}

/** A journal whose reads answer `version` and `silentMs`, with the takeover and
 *  removal that act only at a version a read judged. */
export function isVersionedJournal(value: unknown): value is Journal {
  const j = value as Partial<Journal> | undefined;
  return isJournal(value) && typeof j?.claimAt === "function" && typeof j.removeAt === "function";
}
