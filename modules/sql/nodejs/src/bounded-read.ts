import {
  ERR_INVOKE_CANCELLED,
  InvokeError,
  NEVER_CANCELLED,
  type CancellationToken,
  type Clock,
  type InvokeContext,
} from "@telorun/sdk";
import type { SqlConnection } from "./sql-connection.js";
import { isSqlConnection } from "./sql-connection-ref.js";
import type { SqlFragments } from "./sql-fragments.js";

/** How a bounded read ended: with its rows, or at its limit. */
export type SqlBoundedReadResult<T> =
  | { readonly timedOut: false; readonly rows: T[] }
  | { readonly timedOut: true };

/**
 * A connection that can end a read: at a time limit, or when its caller leaves.
 * Optional, because an engine may have no way to stop a running statement; a
 * consumer that needs it tests with {@link boundsReads} when it is created and
 * refuses a connection without it, never running unbounded instead.
 */
export interface SqlBoundedReadConnection extends SqlConnection {
  /**
   * Run one statement that reads, for at most `timeoutMs` milliseconds. Waiting
   * for a connection, a lock or the caller's open transaction counts toward the
   * limit. The read joins the caller's open transaction and leaves it usable
   * however the read ends; a write the statement makes never lasts. Text holding
   * an instant with no offset is read as UTC.
   *
   * Throws `ERR_INVOKE_CANCELLED` when the caller's token cancelled, and the
   * engine's own error when the statement fails.
   */
  executeBoundedRead<T = Record<string, unknown>>(
    statement: SqlFragments,
    timeoutMs: number,
    ctx?: InvokeContext,
  ): Promise<SqlBoundedReadResult<T>>;
}

/** True for a connection that can end a read at a limit. */
export function boundsReads(value: unknown): value is SqlBoundedReadConnection {
  return (
    isSqlConnection(value) &&
    typeof (value as Partial<SqlBoundedReadConnection>).executeBoundedRead === "function"
  );
}

/**
 * The time one bounded read has left and the token of its caller — for a
 * backend implementing {@link SqlBoundedReadConnection}.
 */
export class BoundedReadLimit {
  readonly cancellation: CancellationToken;
  readonly #clock: Clock;
  readonly #endsAt: number;

  constructor(clock: Clock, timeoutMs: number, ctx?: InvokeContext) {
    if (!Number.isFinite(timeoutMs)) {
      throw new RangeError(`executeBoundedRead: timeoutMs must be a finite number, got ${timeoutMs}.`);
    }
    this.cancellation = ctx?.cancellation ?? NEVER_CANCELLED;
    this.#clock = clock;
    this.#endsAt = clock.monotonicNow() + timeoutMs;
  }

  /** Milliseconds left; zero or less once the limit has passed. */
  remainingMs(): number {
    return this.#endsAt - this.#clock.monotonicNow();
  }

  /**
   * Read through what `hold` acquires. `hold` hands it to `use`, waits for that,
   * and gives it back. The limit and a cancellation end the wait for it at once:
   * what arrives later is given back unused, and `failedLate` is told when
   * acquiring it failed after all. Once `read` has begun, ending it is the
   * engine's part.
   */
  run<H, T>(
    hold: (use: (held: H) => Promise<void>) => Promise<void>,
    read: (held: H) => Promise<SqlBoundedReadResult<T>>,
    failedLate: (error: unknown) => void,
  ): Promise<SqlBoundedReadResult<T>> {
    return new Promise((resolve, reject) => {
      if (this.cancellation.isCancelled) return reject(this.#cancelled());
      if (this.remainingMs() <= 0) return resolve({ timedOut: true });

      let waiting = true;
      let answered = false;
      const stopWaiting = () => {
        waiting = false;
        disarm();
        unsubscribe();
      };
      const giveUp = (answer: () => void) => {
        if (!waiting) return;
        stopWaiting();
        answered = true;
        answer();
      };
      const disarm = this.#clock.schedule(this.remainingMs(), () =>
        giveUp(() => resolve({ timedOut: true })),
      );
      const unsubscribe = this.cancellation.onCancelled(() =>
        giveUp(() => reject(this.#cancelled())),
      );

      let result: SqlBoundedReadResult<T> = { timedOut: true };
      hold(async (held) => {
        if (!waiting) return;
        stopWaiting();
        result = await read(held);
      }).then(
        () => resolve(result),
        (error: unknown) => {
          if (answered) return failedLate(error);
          stopWaiting();
          reject(error);
        },
      );
    });
  }

  #cancelled(): InvokeError {
    return new InvokeError(ERR_INVOKE_CANCELLED, this.cancellation.reason ?? "Invoke cancelled");
  }
}
