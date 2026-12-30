import type { Clock } from "@telorun/sdk";
import type { DropCause } from "./log-sink.js";

/**
 * Drop accounting — `kernel/specs/logging.md` §10.4.
 *
 * A runtime maintains a monotonic counter of records dropped per sink, per
 * cause. When drops occur and then cease, it emits exactly one `warn` record
 * reporting the count and the cause. **Dropping without accounting is
 * non-conformant** — "nothing is silently lost" is a design principle, not a
 * nice-to-have, so every drop, truncation, and sink failure is counted and
 * surfaced.
 */

/** Sampling drops happen before fan-out, so they are not attributable to any one
 *  sink and are counted against the pipeline itself. */
export const PIPELINE_SINK_ID = "<pipeline>";

/** How long a cause must go quiet, on the kernel's clock, before its recovery warning is emitted. */
const QUIESCE_MS = 1000;

interface Counter {
  readonly cause: DropCause;
  /** Monotonic across the process lifetime; never reset. */
  total: number;
  /** Total as of the last emitted recovery warning. */
  reported: number;
  /** A loss its sink's own drop reports do not explain happened since the last one. */
  owed: boolean;
  /** Every loss since the last one may be a drop report's: counted, and reported only once
   *  the sink is handed another record, detaches, or the pipeline closes. */
  heldBack: boolean;
  disarm: (() => void) | undefined;
}

/** What the registry knows of one sink. */
export interface SinkAccount {
  readonly sinkId: string;
  readonly counters: Map<DropCause, Counter>;
  /** Drop reports handed to the sink since the last other record, less the losses already
   *  set against them. */
  reports: number;
  /** Whether the next ordinary record the sink is handed changes this account, which is all
   *  the hot path reads. */
  unsettled: boolean;
}

export interface DropReport {
  sinkId: string;
  cause: DropCause;
  /** Records dropped since the previous report. */
  count: number;
  /** Monotonic lifetime total for this (sink, cause) pair. */
  total: number;
}

export class DropRegistry {
  readonly #accounts = new Map<string, SinkAccount>();
  readonly #clock: Clock;
  readonly #onRecovered: (report: DropReport) => void;

  constructor(clock: Clock, onRecovered: (report: DropReport) => void) {
    this.#clock = clock;
    this.#onRecovered = onRecovered;
  }

  account(sinkId: string): SinkAccount {
    let account = this.#accounts.get(sinkId);
    if (!account) {
      account = { sinkId, counters: new Map(), reports: 0, unsettled: false };
      this.#accounts.set(sinkId, account);
    }
    return account;
  }

  /** A sink is about to be handed a record: one of this registry's own reports, or any
   *  other, which ends what its reports explain and starts what was held back. */
  handed(sinkId: string, isReport: boolean): void {
    const account = this.account(sinkId);
    if (isReport) {
      account.reports += 1;
      account.unsettled = true;
      return;
    }
    account.reports = 0;
    account.unsettled = false;
    for (const counter of account.counters.values()) {
      if (counter.heldBack) this.#owe(account, counter);
    }
  }

  /**
   * Count `count` records `sinkId` lost. A sink loses a drop report as it loses any record
   * and never says which, so a loss no larger than the reports it was handed is held back:
   * a sink that stays broken would otherwise report to itself forever.
   */
  record(sinkId: string, cause: DropCause, count = 1): void {
    if (count <= 0) return;
    const account = this.account(sinkId);
    let counter = account.counters.get(cause);
    if (!counter) {
      counter = { cause, total: 0, reported: 0, owed: false, heldBack: false, disarm: undefined };
      account.counters.set(cause, counter);
    }
    counter.total += count;
    const explained = Math.min(count, account.reports);
    account.reports -= explained;
    if (count > explained) this.#owe(account, counter);
    else if (!counter.owed) {
      counter.heldBack = true;
      account.unsettled = true;
    }
  }

  /** Lifetime total for a (sink, cause) pair. */
  total(sinkId: string, cause: DropCause): number {
    return this.#accounts.get(sinkId)?.counters.get(cause)?.total ?? 0;
  }

  /** Emit every report owed immediately, and the ones held back of the `detaching` sinks,
   *  so a run that ends while still dropping does not lose its final accounting. */
  reportPending(...detaching: string[]): void {
    // Read before any is written: writing one can hold back another, which is not due.
    const due = [...this.#accounts.values()].flatMap((account) =>
      [...account.counters.values()]
        .filter((counter) => counter.owed || (counter.heldBack && detaching.includes(account.sinkId)))
        .map((counter) => ({ account, counter })),
    );
    for (const { account, counter } of due) this.#report(account, counter);
  }

  dispose(): void {
    for (const account of this.#accounts.values()) {
      for (const counter of account.counters.values()) {
        counter.disarm?.();
        counter.disarm = undefined;
      }
    }
  }

  #owe(account: SinkAccount, counter: Counter): void {
    counter.owed = true;
    counter.heldBack = false;
    counter.disarm?.();
    counter.disarm = this.#clock.schedule(QUIESCE_MS, () => this.#report(account, counter), { background: true });
  }

  #report(account: SinkAccount, counter: Counter): void {
    counter.disarm?.();
    counter.disarm = undefined;
    counter.owed = false;
    counter.heldBack = false;
    const count = counter.total - counter.reported;
    counter.reported = counter.total;
    this.#onRecovered({ sinkId: account.sinkId, cause: counter.cause, count, total: counter.total });
  }
}
