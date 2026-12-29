import { Settling, type ChangeKind } from "./typing-pause.js";
import { equal, validate, type JsonSchema } from "./validation.js";

type Record_ = Record<string, unknown>;

/** What a form's `autosave` is doing: `submitting` while a write is in flight or held behind one, `error` after a failure until the next change or retry, and after a refusal for as long as a save would overwrite a change. */
export type AutosaveState = "idle" | "submitting" | "error";

/** How a write ended: stored; refused with a 412 over a change to the record its form reads; or any other failure, one dropped unsent included. */
export type WriteAnswer = "acknowledged" | "refused" | "failed";

/** What a read again of the form's record says: the record its inputs would bind over it, `null` where they cannot be read, and whether saving what the form holds would overwrite a change the form was refused for. */
export interface ReadAgain {
  read: Record_ | null;
  overwrites: boolean;
}

/** What sends a write and hears of every change to the writes. */
export interface AutosaveHost {
  /**
   * Send one write of `first`, the record it was made with, its record taken
   * by `take` as the request starts — a write held behind another first is
   * sent with the newest record by then. Never rejects.
   */
  send(first: Record_, take: () => Record_): Promise<WriteAnswer>;
  /** What was read since the form was refused, where that read came before these writes heard of the refusal; nothing until one does. */
  readSince(): ReadAgain | undefined;
  /** A failure ended with nothing left to send: what is drawn of it goes. */
  settled(): void;
  /** Something the form draws of its writes changed. */
  changed(): void;
}

/** A refusal that stands: nothing is sent but by a press. */
interface Refusal {
  /** The newest record goes by itself once nothing would be overwritten: not after a write that went by itself, nor one a submit waited for. */
  resends: boolean;
  /** A submit waited for the refused write, so the refusal stays drawn until the next press. */
  flushed: boolean;
}

/**
 * The writes of one form's `autosave`, as a renderer-neutral rule. A record is
 * sent when it is valid against the mutation's input model, differs from the
 * baseline and is not the record in flight. The baseline is the newest record
 * acknowledged — the stored record at first, or the record read again with
 * no write pending — and a failure clears it, since the outcome is unknown. A choice sends at once, typed text after `debounce`,
 * the page becoming hidden sends what waits. A change made while a write is
 * pending is held, the newest replacing older, and sent when the pending write
 * answers: a write is never aborted and never reordered, and nothing is
 * retried but by `retry` or a submit flushing it, a write dropped unsent
 * included. A write held behind another to start takes every change made
 * meanwhile, so it goes as one. A refused write drops what was held, and while
 * a save would overwrite the change it was refused for nothing goes but by
 * `retry` or a submit; once none would, the newest record goes by itself,
 * once. Held to `conformance/form-writes.json`.
 */
export class AutosaveWrites {
  private baseline: Record_ | null;
  private current: Record_;
  private inFlight?: Record_;
  /** The write in flight is held behind another and has not started: it takes the newest record when it does. */
  private queued = false;
  /** The write in flight went by itself, after a refusal. */
  private byItself = false;
  private held?: Record_;
  /** What is held came of a read again alone, so a failure drops it: the viewer changed nothing since. */
  private heldByRead = false;
  /** The viewer changed something that could not be sent, so a read again is not quiet about it. */
  private blocked = false;
  /** No write acknowledged since the last failure. */
  private failed = false;
  /** The last failure is drawn, until a change or a retry. */
  private failing = false;
  private refusal?: Refusal;
  private readonly settling: Settling;
  private readonly idle: ((acknowledged: boolean) => void)[] = [];

  constructor(
    private readonly schema: JsonSchema,
    stored: Record_ | null,
    debounce: number,
    private readonly host: AutosaveHost,
    /** What the form holds as it starts, where that is not what is stored: unsaved, and sent by nothing but a change, a retry or a submit. */
    start: Record_ = stored ?? {},
  ) {
    this.baseline = stored;
    this.current = start;
    this.settling = new Settling(() => this.offer(this.current), debounce);
  }

  get state(): AutosaveState {
    if (this.pending) return "submitting";
    return this.failing || this.refusal !== undefined ? "error" : "idle";
  }

  /** Whether the form holds what is not saved: a record other than the baseline, a write waiting or in flight, a refusal that stands, or a failure with none acknowledged since. */
  get unsaved(): boolean {
    return this.failed || this.refusal !== undefined || !this.saved || this.settling.waiting || this.pending;
  }

  /** The record the inputs bind now changed, by a choice or by typing; `overwrites` says whether saving it would overwrite a change the form was refused for. */
  change(record: Record_, kind: ChangeKind, overwrites = false): void {
    this.apply(record, kind, overwrites, true);
  }

  private apply(record: Record_, kind: ChangeKind, overwrites: boolean, byViewer: boolean): void {
    this.current = record;
    const invalid = validate(this.schema, record).length > 0;
    if (byViewer && invalid) this.blocked = true;
    else if (equal(record, this.inFlight ?? this.baseline)) this.blocked = false;
    if (this.refusal !== undefined) {
      if (overwrites) return this.host.changed();
      this.refusal = undefined;
      if (this.saved && !this.pending) return this.clean();
    }
    this.failing = false;
    if (invalid) this.drop(byViewer);
    else if (!this.sendable(record)) {
      this.settling.cancel();
      this.held = undefined;
    } else if (this.inFlight !== undefined) {
      // Taken by the write waiting to start, or held at once to be sent when the pending write answers.
      this.settling.cancel();
      this.offer(record);
    } else this.settling.change(kind);
    this.heldByRead = false;
    this.host.changed();
  }

  /**
   * The record was read again, not changed by the viewer, and the inputs bind
   * `holds` since — nothing where that is not known yet. With no write
   * pending, what was read is the baseline, so only what the viewer changed is
   * sent. After an ordinary failure nothing is sent until the viewer changes a
   * value or retries; after a refusal, see {@link Refusal}. Where `holds`
   * differs from what was read by the page's address alone (`addressed`) and
   * the viewer has no change waiting to be sent, or one that could not be, it
   * is held unsaved and not sent.
   */
  reread({ read, overwrites }: ReadAgain, holds?: Record_, addressed = false): void {
    if (this.refusal !== undefined) return this.readRefused(read, overwrites, holds);
    if (!this.pending && read !== null) {
      this.baseline = read;
      this.failed = false;
    }
    if (holds !== undefined && equal(holds, this.baseline)) this.blocked = false;
    const quiet = addressed && !this.pending && !this.settling.waiting && !this.blocked;
    if (holds !== undefined && (this.failing || quiet || equal(holds, this.current))) this.current = holds;
    else if (holds !== undefined) {
      const viewers = this.held !== undefined && !this.heldByRead;
      this.apply(holds, "choice", false, false);
      this.heldByRead = this.held !== undefined && !viewers;
      return;
    }
    this.host.changed();
  }

  /** The input the record is bound from cannot be read: nothing is sent until it can. */
  unreadable(byRead = false): void {
    this.drop(!byRead);
    this.failing = false;
    this.host.changed();
  }

  /** Another write of the form was refused over a change to the record it reads: the refusal is the form's, so it holds these writes too. */
  refused(): void {
    this.settling.cancel();
    this.held = undefined;
    this.baseline = null;
    this.failed = true;
    this.failing = true;
    this.refusal = { resends: true, flushed: false };
    this.host.changed();
  }

  /** A commit of typed text: what waits is sent now. */
  commit(): void {
    if (this.settling.waiting) this.settling.now();
  }

  /** The page became hidden: what waits is sent now. */
  hidden(): void {
    this.commit();
  }

  /** The retry button: the record held now is sent, whatever was sent before. */
  retry(): void {
    this.press();
    this.host.changed();
  }

  /** Drop what waits to be sent; a write in flight still answers. */
  discard(): void {
    this.settling.cancel();
    this.held = undefined;
    this.blocked = false;
    this.host.changed();
  }

  /** Send what the server lacks — what waits, or the record held where it differs from the baseline or a refusal stands — and wait for every write: resolves with whether the last write answered was acknowledged, true when none was needed. */
  flush(): Promise<boolean> {
    this.commit();
    if (!this.pending) this.press();
    if (!this.pending) return Promise.resolve(!this.failed && this.refusal === undefined);
    return new Promise((resolve) => this.idle.push(resolve));
  }

  dispose(): void {
    this.settling.cancel();
  }

  private get pending(): boolean {
    return this.inFlight !== undefined || this.held !== undefined;
  }

  private get saved(): boolean {
    return this.baseline !== null && equal(this.current, this.baseline);
  }

  private sendable(record: Record_): boolean {
    if (validate(this.schema, record).length > 0) return false;
    if (this.inFlight !== undefined) return !equal(record, this.inFlight);
    return this.baseline === null || !equal(record, this.baseline);
  }

  /** Nothing of what waits can be sent: a change of the viewer's among it, or `byViewer`, is remembered. */
  private drop(byViewer: boolean): void {
    if (byViewer || this.settling.waiting || (this.held !== undefined && !this.heldByRead)) this.blocked = true;
    this.settling.cancel();
    this.held = undefined;
  }

  private offer(record: Record_): void {
    if (!this.sendable(record)) return;
    this.blocked = false;
    if (this.queued) this.inFlight = record;
    else if (this.inFlight !== undefined) this.held = record;
    else this.start(record);
  }

  /** A press sends the record held now, over what the form was refused for. */
  private press(): void {
    if (this.saved) return this.failed || this.failing || this.refusal !== undefined ? this.clean() : undefined;
    if (this.sendable(this.current)) this.start(this.current);
    else if (this.refusal === undefined) this.failing = false;
  }

  /** Nothing is left to send: the last failure is over. */
  private clean(): void {
    this.settling.cancel();
    this.refusal = undefined;
    this.failed = false;
    this.failing = false;
    this.blocked = false;
    this.host.settled();
    this.host.changed();
  }

  /** The record was read again while a refusal stands: it ends once nothing would be overwritten. */
  private readRefused(read: Record_ | null, overwrites: boolean, holds: Record_ | undefined): void {
    if (holds !== undefined) this.current = holds;
    // A write held behind the refused one is dropped yet: its answer takes the read up.
    if (!this.pending) {
      this.baseline = read;
      if (!overwrites) {
        const { resends, flushed } = this.refusal!;
        if (this.saved && !flushed) return this.clean();
        this.refusal = undefined;
        this.failed = !this.saved;
        if (resends && this.sendable(this.current)) this.start(this.current, true);
      }
    }
    this.host.changed();
  }

  private start(first: Record_, byItself = false): void {
    this.inFlight = first;
    this.queued = true;
    this.blocked = false;
    this.byItself = byItself;
    this.failing = false;
    this.refusal = undefined;
    this.host.changed();
    const take = (): Record_ => {
      this.queued = false;
      return this.inFlight ?? first;
    };
    void this.host.send(first, take).then((answer) => this.answered(answer, this.inFlight ?? first));
  }

  private answered(answer: WriteAnswer, record: Record_): void {
    const acknowledged = answer === "acknowledged";
    this.inFlight = undefined;
    // A write dropped unsent was never started, so it took no record.
    this.queued = false;
    if (answer === "refused") this.refusal = { resends: !this.byItself && this.idle.length === 0, flushed: this.idle.length > 0 };
    if (acknowledged) this.refusal = undefined;
    this.baseline = acknowledged ? record : null;
    this.failed = this.failing = !acknowledged;
    const next = this.refusal === undefined && (acknowledged || !this.heldByRead) ? this.held : undefined;
    this.held = undefined;
    if (next !== undefined) this.offer(next);
    if (this.inFlight === undefined) for (const resolve of this.idle.splice(0)) resolve(acknowledged);
    const since = this.refusal === undefined ? undefined : this.host.readSince();
    if (since !== undefined) return this.reread(since);
    this.host.changed();
  }
}
