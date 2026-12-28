import { integerInput, toPlainJson, type Clock, type InvokeContext, type Logger, type ResourceContext } from "@telorun/sdk";
import {
  BoundedReadLimit,
  quoteAnsiIdentifier,
  SqlConnectionBase,
  SqlFragments,
  type SqlBoundedReadConnection,
  type SqlBoundedReadResult,
  type SqlCodePointCollationDialect,
  type SqlTimeBucketDialect,
} from "@telorun/sql";
import { AsyncLocalStorage } from "node:async_hooks";
import { CompiledQuery, Kysely, PostgresDialect } from "kysely";
import { Pool, type ClientConfig, type PoolClient } from "pg";
import { BoundedReadSession, readWithinSession } from "./bounded-read-session.js";
import { NotificationListener, type ListenOptions, type NotificationHandler } from "./notification-listener.js";
import {
  postgresInstantComparison,
  postgresInstantMillis,
  postgresTimeBucket,
} from "./postgres-time-buckets.js";

interface PoolConfig {
  min?: number;
  max?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  maxLifetimeMs?: number;
  healthCheckMs?: number;
}

interface PostgresConnectionManifest {
  metadata: { name: string; module: string };
  pool?: { readonly [field in keyof PoolConfig]?: number | bigint };
}

const POOL_FIELDS = [
  "min",
  "max",
  "idleTimeoutMs",
  "connectionTimeoutMs",
  "maxLifetimeMs",
  "healthCheckMs",
] as const satisfies readonly (keyof PoolConfig)[];

/** A `!cel` integer arrives as an int64 and a literal as a number; the pool and
 *  its timers take a number either way. */
function poolConfigOf(manifest: PostgresConnectionManifest): PoolConfig | undefined {
  if (!manifest.pool) return undefined;
  const config: PoolConfig = {};
  for (const field of POOL_FIELDS) {
    const raw = manifest.pool[field];
    if (raw === undefined) continue;
    const value = integerInput(raw);
    if (value === undefined) {
      throw new Error(
        `Postgres.Connection "${manifest.metadata.name}": 'pool.${field}' must be an integer a number can hold, got ${String(raw)}.`,
      );
    }
    config[field] = value;
  }
  return config;
}

/** The slot holding the database-access fulfilment. */
const ACCESS = "/access";

/** Each feature `DatabaseAccess` lists, by the extension that provides it. */
const FEATURE_EXTENSIONS: Readonly<Record<string, string>> = {
  pgvector: "vector",
  postgis: "postgis",
};

/**
 * `server_version_num` as semver: `MMmmmm` from PostgreSQL 10 on, whose version is
 * major.minor with no third part, and `MMmmpp` before it.
 */
function serverVersionText(versionNum: number): string {
  const major = Math.floor(versionNum / 10_000);
  if (major >= 10) return `${major}.${versionNum % 10_000}.0`;
  return `${major}.${Math.floor((versionNum % 10_000) / 100)}.${versionNum % 100}`;
}

/** The `DatabaseAccess` features the server can provide: an extension that is
 *  available, installed or not, since an application may create it itself. */
function featuresOf(availableExtensions: readonly string[]): string[] {
  return Object.entries(FEATURE_EXTENSIONS)
    .filter(([, extension]) => availableExtensions.includes(extension))
    .map(([feature]) => feature);
}

const DEFAULT_HEALTH_CHECK_MS = 60_000;

type SslOption =
  | false
  | { rejectUnauthorized: boolean; checkServerIdentity?: () => undefined };

function sslFromSslmode(mode: string | null): SslOption {
  switch (mode) {
    case null:
    case "disable":
      return false;
    case "require":
      return { rejectUnauthorized: false };
    case "verify-ca":
      // libpq `verify-ca` validates the CA chain but not the hostname; Node's
      // default `checkServerIdentity` enforces the hostname, so disable it.
      return { rejectUnauthorized: true, checkServerIdentity: () => undefined };
    case "verify-full":
      return { rejectUnauthorized: true };
    default:
      throw new Error(
        `Postgres.Connection: unsupported sslmode '${mode}'. ` +
          `Use 'disable', 'require', 'verify-ca', or 'verify-full'.`,
      );
  }
}

export const postgresDialect: SqlTimeBucketDialect & SqlCodePointCollationDialect = {
  placeholderStyle: "numbered",
  quoteIdentifier: quoteAnsiIdentifier,
  // PostgreSQL binds the whole set as one array parameter, which keeps the
  // statement text stable regardless of how many elements are matched.
  renderIn(column, values, addParam) {
    return `${column} = ANY(${addParam(values)})`;
  },
  // `clock_timestamp()` is the wall clock when evaluated; `now()` would be the
  // transaction's start.
  renderCurrentTimeMillis() {
    return "CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT)";
  },
  // SQLSTATE 23505, unique_violation.
  isUniqueViolation(err) {
    return (err as { code?: unknown } | null | undefined)?.code === "23505";
  },
  // SQLSTATE 42P01, undefined_table.
  isMissingTable(err) {
    return (err as { code?: unknown } | null | undefined)?.code === "42P01";
  },
  renderTimeBucket: postgresTimeBucket,
  renderInstantComparison: postgresInstantComparison,
  renderInstantMillis: postgresInstantMillis,
  // An enum, a uuid and a `citext` take no such collation as they are.
  renderCodePointCollation(expression) {
    return new SqlFragments().text("(CAST(").append(expression).text(' AS text) COLLATE "C")');
  },
};

/**
 * Keeps every error a disconnect can raise off the process's uncaught path.
 *
 * `pg` emits `error` on the pool for a connection that dies while idle, and on
 * the client itself while it is checked out — for that window `pg-pool` detaches
 * its own listener and attaches nothing, so an ordinary disconnect would reach
 * an EventEmitter with no listener and terminate the process. The in-flight query
 * is rejected separately by `pg`, so these paths only report; they never swallow
 * a caller's failure.
 */
function handleDisconnects(pool: Pool, log: Logger): void {
  pool.on("error", (error) => {
    log.debug("postgres connection closed while idle; discarded from pool", undefined, { error });
  });
  pool.on("connect", (client) => {
    client.on("error", (error) => {
      log.debug("postgres connection error", undefined, { error });
    });
  });
}

/**
 * Probes connections on an interval so a peer that vanished without closing the
 * socket — an evicted NAT mapping, a blackholed route, a host that never came
 * back — is discovered here rather than by the next request. A failed probe
 * rejects and `pg-pool` evicts that client.
 *
 * Each sweep probes every idle connection, plus enough extra to bring the pool
 * back up to `min`: `pg-pool` never opens connections on its own, so after a
 * disconnect the pool would otherwise sit below `min` until traffic arrived, and
 * a `min` the author declared for warm capacity would quietly stop holding.
 * Probing what is already checked out is neither possible nor useful — a busy
 * connection is proving itself.
 *
 * Returns the stop function. `0` disables the sweep.
 */
function startHealthCheck(
  clock: Clock,
  pool: Pool,
  intervalMs: number,
  minConnections: number,
  log: Logger,
): () => void {
  if (intervalMs <= 0) {
    return () => {};
  }

  // A probe against a blackholed socket does not fail — it waits out the TCP
  // retransmit window, on the order of minutes. Since the sweep will not start
  // another pass while one is outstanding, an unbounded probe would disable the
  // very mechanism that exists to detect that case, so each probe gets its own
  // deadline and the sweep moves on at the next tick. The abandoned query still
  // settles eventually and releases its connection.
  // Every timer of the sweep is background: it must never be the reason the process stays up.
  const probe = (): Promise<unknown> => {
    let disarmDeadline = () => {};
    const timeout = new Promise((_, reject) => {
      disarmDeadline = clock.schedule(
        intervalMs,
        () => reject(new Error(`liveness probe exceeded ${intervalMs}ms`)),
        { background: true },
      );
    });
    return Promise.race([pool.query("SELECT 1"), timeout]).finally(() => disarmDeadline());
  };

  let sweeping = false;
  let disarm = () => {};
  const arm = () => {
    disarm = clock.schedule(
      intervalMs,
      () => {
        arm();
        sweep();
      },
      { background: true },
    );
  };
  const sweep = () => {
    if (sweeping) return;
    const probeCount = pool.idleCount + Math.max(0, minConnections - pool.totalCount);
    if (probeCount === 0) return;

    sweeping = true;
    void Promise.allSettled(Array.from({ length: probeCount }, probe))
      .then((probes) => {
        for (const outcome of probes) {
          if (outcome.status === "rejected") {
            log.debug("postgres liveness probe failed; connection discarded", undefined, {
              error: outcome.reason,
            });
          }
        }
      })
      .finally(() => {
        sweeping = false;
      });
  };
  arm();

  return () => disarm();
}

/** What `init()` opens from the need: the pool, and the configuration a client
 *  outside it — the notification listener, a cancellation — is opened from. */
interface OpenedAccess {
  pool: Pool;
  clientConfig: ClientConfig;
}

/** Leaves the savepoint of a finished bounded read by rolling it back. */
class BoundedReadEnd {
  /** Set by the savepoint block when the rollback itself failed. */
  rollbackError?: unknown;
}

class PostgresConnection extends SqlConnectionBase implements SqlBoundedReadConnection {
  #listener: NotificationListener | undefined;
  #opened: OpenedAccess | undefined;
  /** Told of each pooled client a statement of the current call chain is sent on. */
  readonly #sentOn = new AsyncLocalStorage<(client: PoolClient) => void>();

  constructor(
    private readonly poolConfig: PoolConfig | undefined,
    ctx: ResourceContext,
  ) {
    // kysely asks for the pool on first use, which is `init()`'s first effect —
    // after `#open` has built it from the need.
    super(
      new Kysely<any>({ dialect: new PostgresDialect({ pool: async () => this.#kyselyPool() }) }),
      postgresDialect,
      ctx,
    );
  }

  /** The pool as kysely drives it, reporting the client each statement is sent on:
   *  kysely hides it, and a bounded read inside a transaction must be able to drop it. */
  #kyselyPool() {
    const { pool } = this.#requireOpened();
    return {
      options: pool.options,
      connect: async () => {
        const client = await pool.connect();
        return {
          query: ((sql: string, params: readonly unknown[]) => {
            this.#sentOn.getStore()?.(client);
            return client.query(sql, params as unknown[]);
          }) as PoolClient["query"],
          release: (discard?: boolean) => client.release(discard),
        };
      },
      end: () => pool.end(),
    };
  }

  #requireOpened(): OpenedAccess {
    if (!this.#opened) {
      throw new Error("Postgres.Connection: the pool is opened by init(), which has not run");
    }
    return this.#opened;
  }

  /**
   * The pool, built from the database-access fulfilment — which is opened from
   * `init()` on, never in `create()`. Building it reaches nothing: `pg` connects
   * when the base's first effect asks for a connection.
   */
  #open(ctx: ResourceContext): OpenedAccess {
    if (this.#opened) return this.#opened;
    // The address is a URL value; its text is what `pg` reads, every member escaped
    // by the value's own encoding.
    const url = new URL(toPlainJson(ctx.resolveNeed(ACCESS).fields.url) as string);
    const ssl = sslFromSslmode(url.searchParams.get("sslmode"));
    url.searchParams.delete("sslmode");

    const maxLifetimeMs = this.poolConfig?.maxLifetimeMs;
    const pool = new Pool({
      connectionString: url.toString(),
      ssl,
      min: this.poolConfig?.min ?? 1,
      max: this.poolConfig?.max ?? 10,
      idleTimeoutMillis: this.poolConfig?.idleTimeoutMs,
      connectionTimeoutMillis: this.poolConfig?.connectionTimeoutMs,
      maxLifetimeSeconds: maxLifetimeMs !== undefined ? maxLifetimeMs / 1000 : undefined,
    });
    handleDisconnects(pool, ctx.log);

    // The listener opens its own client from the same configuration — one
    // `access` on the manifest, both halves behind it.
    this.#opened = { pool, clientConfig: { connectionString: url.toString(), ssl } };
    return this.#opened;
  }

  /**
   * Subscribe to a `NOTIFY` channel; returns the unsubscribe.
   *
   * Postgres-only, so it lives HERE rather than on `Sql.Connection` — that
   * contract is what every backend implements, and a method only one of them can
   * answer would be a contract satisfied by throwing. A consumer reaches it the
   * way `Ai.Model`'s `invoke` / `stream` and a connection's own `query()` are
   * already reached: structurally, testing for the method rather than for a
   * nominal type.
   *
   * The listener is built on first use, because a subscription is the only
   * reason to hold a second connection open and most applications never take
   * one.
   */
  async listen(
    channel: string,
    onNotify: NotificationHandler,
    options?: ListenOptions,
  ): Promise<() => Promise<void>> {
    if (!this.#listener) {
      // Registered at the moment it is created, not reserved as a slot in
      // `init()`: an inverse pairs with a forward action that HAPPENED, and an
      // inverse waiting for a field to be filled later is a placeholder, not a
      // pair. Performed rather than returned, because this is reached from
      // ordinary method calls — it lands on the connection's own frame and
      // closes when the connection unwinds.
      const listener = new NotificationListener(this.#requireOpened().clientConfig, this.ctx.log, this.ctx.clock);
      await this.ctx
        .effect("notification listener", async () => {
          this.#listener = listener;
          return { result: listener, inverse: () => listener.close() };
        })
        .perform();
    }
    return this.#listener!.listen(channel, onNotify, options);
  }

  /** Send a notification. A no-op statement away from `execute`, named here so a
   *  caller does not have to know the function's name to use the channel it
   *  already subscribed to. */
  async notify(channel: string, payload?: string): Promise<void> {
    await this.execute("SELECT pg_notify($1, $2)", [channel, payload ?? ""]);
  }

  /**
   * A read the server itself ends at the limit (`statement_timeout`), under
   * settings that last only for it: in a read-only transaction of its own, or, inside the
   * caller's, in a savepoint that is always rolled back, since releasing one keeps
   * its settings.
   */
  async executeBoundedRead<T = Record<string, unknown>>(
    statement: SqlFragments,
    timeoutMs: number,
    ctx?: InvokeContext,
  ): Promise<SqlBoundedReadResult<T>> {
    const limit = new BoundedReadLimit(this.ctx.clock, timeoutMs, ctx);
    const sql = this.statementText(statement.fragments);
    const params = statement.boundValues;
    const joins = this.resolveExecutor(undefined, ctx) !== this.db;
    return limit.run<BoundedReadSession, T>(
      joins ? (use) => this.#inSavepoint(limit, use, ctx) : (use) => this.#inOwnTransaction(limit, use),
      (session) =>
        readWithinSession<T>(session, limit, sql, params, {
          clock: this.ctx.clock,
          log: this.ctx.log,
          clientConfig: this.#requireOpened().clientConfig,
        }),
      (error) => this.ctx.log.debug("Bounded read gave up waiting; what it waited for failed later", undefined, { error }),
    );
  }

  async #inOwnTransaction(
    limit: BoundedReadLimit,
    use: (session: BoundedReadSession) => Promise<void>,
  ): Promise<void> {
    const client = await this.#requireOpened().pool.connect();
    const session = new BoundedReadSession(
      "BEGIN READ ONLY; ",
      (sql, params) =>
        this.instrument(sql, async () => {
          const answer: unknown = await client.query(sql, params);
          // The driver answers several statements in one message with a list.
          return (Array.isArray(answer) ? answer.at(-1) : answer) as { rows: unknown[] };
        }),
      this.ctx.log,
    );
    session.sentOn(client);
    const disarm = session.discardWhenSilent(this.ctx.clock, limit);
    try {
      await use(session);
    } finally {
      const reusable = !session.began || (await this.#rolledBack(client, session));
      disarm();
      client.release(!reusable);
    }
  }

  async #rolledBack(client: PoolClient, session: BoundedReadSession): Promise<boolean> {
    if (session.discarded) return false;
    try {
      await client.query("ROLLBACK");
      return true;
    } catch (error) {
      // How the read ended is already known, and the server rolls back what a closed connection left.
      this.ctx.log.warn("postgres connection could not end a bounded read; discarded from pool", undefined, { error });
      return false;
    }
  }

  async #inSavepoint(
    limit: BoundedReadLimit,
    use: (session: BoundedReadSession) => Promise<void>,
    ctx: InvokeContext | undefined,
  ): Promise<void> {
    const session = new BoundedReadSession(
      "",
      (sql, params) => this.execute(sql, params, undefined, ctx),
      this.ctx.log,
    );
    const disarm = session.discardWhenSilent(this.ctx.clock, limit);
    try {
      await this.#sentOn.run(
        (client) => session.sentOn(client),
        () =>
          this.runInNestedTransaction(async () => {
            await use(session);
            throw new BoundedReadEnd();
          }, ctx),
      );
    } catch (error) {
      if (!(error instanceof BoundedReadEnd)) throw error;
      // A dropped connection has nothing left to roll back.
      if (error.rollbackError !== undefined && !session.discarded) throw error.rollbackError;
    } finally {
      disarm();
    }
  }

  /**
   * The base's pool, then what the server is, then the liveness sweep on top — so
   * unwinding stops the sweep before destroying the pool it probes, without either
   * half stating that order. The sweep starts only once the connection has proved
   * itself: a recurring probe is a side effect, and starting it in `create()` would
   * leave a timer nobody owns. (The notification listener registers its own effect
   * when `listen()` first builds it.)
   *
   * The server's version and available extensions are reported before `init()`
   * returns, over the pool the base just proved; the kernel compares them with the
   * need, and a mismatch fails this `init()`, which destroys the pool.
   */
  override init(ctx: ResourceContext) {
    const { pool } = this.#open(ctx);
    return super
      .init(ctx)
      .effect("server observation", async () => {
        const result = await this.db.executeQuery<{ versionNum: string; extensions: string[] }>(
          CompiledQuery.raw(
            "SELECT current_setting('server_version_num') AS \"versionNum\", " +
              "ARRAY(SELECT name::text FROM pg_available_extensions WHERE name = ANY($1)) AS extensions",
            [Object.values(FEATURE_EXTENSIONS)],
          ),
        );
        const [row] = result.rows;
        ctx.verifyNeed(ACCESS, {
          version: serverVersionText(Number(row!.versionNum)),
          features: featuresOf(row!.extensions),
        });
        return { result: undefined };
      })
      .effect("health check", async () => ({
        result: undefined,
        inverse: startHealthCheck(
          ctx.clock,
          pool,
          // `pool` present but `healthCheckMs` omitted takes the schema default;
          // `pool` omitted entirely never reaches AJV's property defaults, so the
          // fallback has to exist here too.
          this.poolConfig?.healthCheckMs ?? DEFAULT_HEALTH_CHECK_MS,
          this.poolConfig?.min ?? 1,
          ctx.log,
        ),
      }));
  }
}

export function register(): void {}

export async function create(
  resource: PostgresConnectionManifest,
  ctx: ResourceContext,
): Promise<PostgresConnection> {
  return new PostgresConnection(poolConfigOf(resource), ctx);
}
