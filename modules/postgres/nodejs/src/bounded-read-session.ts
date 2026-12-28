import type { Clock, Logger } from "@telorun/sdk";
import type { BoundedReadLimit, SqlBoundedReadResult } from "@telorun/sql";
import { Client, type ClientConfig, type PoolClient } from "pg";

/** How long past its limit a read waits for a server that says nothing. */
const SILENCE_MS = 1_000;

/** How long a cancellation waits for the server to take it. */
const CANCEL_ANSWER_MS = 5_000;

/** The largest `statement_timeout` the server takes, in milliseconds. */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/** SQLSTATE of a statement ended by its timeout or by a cancellation. */
const QUERY_CANCELED = "57014";

type RunStatement = (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;

/** The connection one bounded read runs on, which can be dropped under it. */
export class BoundedReadSession {
  /** The connection was dropped: every statement on it fails from then on. */
  discarded = false;
  /** Whether the read's settings, and the transaction they open, were asked for. */
  began = false;
  #client: PoolClient | undefined;

  constructor(
    /** What opens the read's transaction, before its settings and in the same message. */
    private readonly open: "" | "BEGIN READ ONLY; ",
    readonly run: RunStatement,
    private readonly log: Logger,
  ) {}

  sentOn(client: PoolClient): void {
    this.#client = client;
  }

  /** Apply the limit and UTC until the transaction or savepoint ends; answers
   *  the server process to cancel. */
  async begin(timeoutMs: number): Promise<number> {
    this.began = true;
    const ms = Math.min(Math.max(Math.ceil(timeoutMs), 1), MAX_STATEMENT_TIMEOUT_MS);
    const { rows } = await this.run(
      `${this.open}SELECT set_config('statement_timeout', '${ms}', true), ` +
        `set_config('TimeZone', 'UTC', true), pg_backend_pid() AS pid`,
      [],
    );
    return (rows as { pid: number }[])[0].pid;
  }

  /** Drop the connection, once a statement of the read has been sent on it. */
  discard(reason: string, error?: unknown): void {
    if (this.discarded || !this.#client) return;
    this.log.warn(`postgres connection discarded: ${reason}`, undefined, error === undefined ? undefined : { error });
    this.discarded = true;
    // With a statement in flight this drops the socket at once and fails the statement.
    void this.#client.end().catch((error: unknown) =>
      this.log.debug("postgres connection of a bounded read failed to close", undefined, { error }),
    );
  }

  /** Drop the connection when the server is still silent well past the limit it
   *  was told to keep. Returns the disarm. */
  discardWhenSilent(clock: Clock, limit: BoundedReadLimit): () => void {
    return clock.schedule(Math.max(limit.remainingMs(), 0) + SILENCE_MS, () =>
      this.discard(`the server was still silent ${SILENCE_MS}ms past the limit of a bounded read`),
    );
  }
}

export interface CancellationAccess {
  readonly clock: Clock;
  readonly log: Logger;
  /** What a client outside the pool connects with. */
  readonly clientConfig: ClientConfig;
}

export async function readWithinSession<T>(
  session: BoundedReadSession,
  limit: BoundedReadLimit,
  sql: string,
  params: unknown[],
  access: CancellationAccess,
): Promise<SqlBoundedReadResult<T>> {
  let result: SqlBoundedReadResult<T> = { timedOut: true };
  let cancelling: Promise<void> | undefined;
  let unsubscribe = () => {};
  try {
    const pid = await session.begin(limit.remainingMs());
    limit.cancellation.throwIfCancelled();
    unsubscribe = limit.cancellation.onCancelled(() => {
      cancelling = cancelBackend(pid, access).catch((error: unknown) => {
        // Unanswered, it may still arrive, and would end whatever runs there next.
        session.discard("a bounded read on it could not be cancelled", error);
      });
    });
    result = { timedOut: false, rows: (await session.run(sql, params)).rows as T[] };
  } catch (error) {
    if (!session.discarded && (error as { code?: unknown } | null)?.code !== QUERY_CANCELED) {
      limit.cancellation.throwIfCancelled();
      throw error;
    }
  } finally {
    unsubscribe();
    // No statement follows on this connection while a cancellation may still reach it.
    await cancelling;
  }
  limit.cancellation.throwIfCancelled();
  return result;
}

/** Ask the server to cancel what `pid` runs, over a connection of its own: the
 *  pool may have none to spare. */
async function cancelBackend(pid: number, access: CancellationAccess): Promise<void> {
  const client = new Client({ ...access.clientConfig, connectionTimeoutMillis: CANCEL_ANSWER_MS });
  client.on("error", (error) =>
    access.log.debug("postgres cancellation connection error", undefined, { error }),
  );
  let disarm = () => {};
  const silence = new Promise<never>((_, reject) => {
    disarm = access.clock.schedule(CANCEL_ANSWER_MS, () =>
      reject(new Error(`the server did not answer the cancellation within ${CANCEL_ANSWER_MS}ms`)),
    );
  });
  const cancelled = (async () => {
    await client.connect();
    await client.query("SELECT pg_cancel_backend($1)", [pid]);
  })();
  try {
    await Promise.race([cancelled, silence]);
  } finally {
    disarm();
    // Reported above, or the consequence of closing the client below.
    cancelled.catch(() => {});
    void client.end().catch((error: unknown) =>
      access.log.debug("postgres cancellation connection failed to close", undefined, { error }),
    );
  }
}
