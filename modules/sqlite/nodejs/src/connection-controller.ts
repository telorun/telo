import type { InvokeContext, ResourceContext } from "@telorun/sdk";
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
import { Kysely, SqliteAdapter, SqliteDialect, type Driver } from "kysely";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase as openBunDatabase } from "./sqlite-driver-bun.js";
import type { SqliteDb } from "./sqlite-driver-interface.js";
import { openDatabase as openNodeDatabase } from "./sqlite-driver-node.js";
import { isDatabaseBusy, LOCK_WAIT_MS, LockWaitingSqliteDriver } from "./sqlite-lock-wait.js";
import { isInterrupted, loadReadLimit, readWithin } from "./sqlite-read-limit.js";
import {
  defineTimeBucketFunctions,
  sqliteInstantComparison,
  sqliteInstantMillis,
  sqliteTimeBucket,
} from "./sqlite-time-buckets.js";

interface SqliteConnectionManifest {
  metadata: { name: string; module: string };
  /** File path, or omitted / `:memory:` for an in-memory database. */
  file?: string;
}

export const sqliteDialect: SqlTimeBucketDialect & SqlCodePointCollationDialect = {
  placeholderStyle: "qmark",
  quoteIdentifier: quoteAnsiIdentifier,
  // SQLite has no array type, so set membership expands to one placeholder per
  // element.
  renderIn(column, values, addParam) {
    return `${column} IN (${values.map((value) => addParam(value)).join(", ")})`;
  },
  // Julian day number of the Unix epoch, scaled to milliseconds.
  renderCurrentTimeMillis() {
    return "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
  },
  // The result codes either SQLite driver reports for a unique index or a primary key.
  isUniqueViolation(err) {
    const code = (err as { code?: unknown } | null | undefined)?.code;
    return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY";
  },
  // SQLite reports a missing table with the generic SQLITE_ERROR, so the message tells it apart.
  isMissingTable(err) {
    const failure = err as { code?: unknown; message?: unknown } | null | undefined;
    return failure?.code === "SQLITE_ERROR" && typeof failure.message === "string" && failure.message.startsWith("no such table: ");
  },
  renderTimeBucket: sqliteTimeBucket,
  renderInstantComparison: sqliteInstantComparison,
  renderInstantMillis: sqliteInstantMillis,
  renderCodePointCollation(expression) {
    return new SqlFragments().text("((").append(expression).text(") COLLATE BINARY)");
  },
};

class SqliteConnection extends SqlConnectionBase {
  constructor(
    db: Kysely<any>,
    protected readonly sqlite: SqliteDb,
    ctx: ResourceContext,
  ) {
    super(db, sqliteDialect, ctx);
  }

  /** The driver's native multi-statement entry point — kysely binds one
   *  statement per call. */
  override async executeScript(sql: string): Promise<void> {
    // A script cannot be retried half-way, so it waits natively, blocking.
    this.sqlite.busyTimeout(LOCK_WAIT_MS);
    try {
      this.sqlite.exec(sql);
    } finally {
      this.sqlite.busyTimeout(0);
    }
  }
}

/** How often a bounded read tries again while another connection holds the lock. */
const LOCK_RETRY_MS = 10;

/** A connection whose host has the extension that ends a running statement. */
class BoundedReadSqliteConnection extends SqliteConnection implements SqlBoundedReadConnection {
  /** Holds the thread while the statement runs, so a cancellation is only seen before it starts. */
  async executeBoundedRead<T = Record<string, unknown>>(
    statement: SqlFragments,
    timeoutMs: number,
    ctx?: InvokeContext,
  ): Promise<SqlBoundedReadResult<T>> {
    const limit = new BoundedReadLimit(this.ctx.clock, timeoutMs, ctx);
    const sql = this.statementText(statement.fragments);
    return limit.run<void, T>(
      (use) =>
        this.onExecutor(
          (executor) => (executor === this.db ? this.db.connection().execute(() => use()) : use()),
          undefined,
          ctx,
        ),
      () => this.#read<T>(sql, statement.boundValues, limit),
      (error) => this.ctx.log.debug("Bounded read gave up waiting; what it waited for failed later", undefined, { error }),
    );
  }

  async #read<T>(sql: string, params: unknown[], limit: BoundedReadLimit): Promise<SqlBoundedReadResult<T>> {
    // What is already due, a cancellation among it, runs before the thread is taken.
    await new Promise((resolve) => setImmediate(resolve));
    const lockFailsAt = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      limit.cancellation.throwIfCancelled();
      const left = limit.remainingMs();
      if (left <= 0) return { timedOut: true };
      try {
        const { rows } = await this.instrument(sql, async () => ({ rows: readWithin(this.sqlite, sql, params, left) }));
        return { timedOut: false, rows: rows as T[] };
      } catch (error) {
        if (isInterrupted(error)) return { timedOut: true };
        if (!isDatabaseBusy(error) || Date.now() >= lockFailsAt) throw error;
      }
      // Real time, as every other wait for a lock here.
      await new Promise((resolve) => setTimeout(resolve, Math.min(LOCK_RETRY_MS, left)));
    }
  }
}

// Kysely's stock SQLite adapter reports `supportsTransactionalDdl = false`, so
// its Migrator runs migrations without a transaction. SQLite does support
// transactional DDL, so we flip the flag — letting the Migrator wrap the whole
// migration batch in a single transaction, matching PostgreSQL.
class TransactionalSqliteAdapter extends SqliteAdapter {
  override get supportsTransactionalDdl(): boolean {
    return true;
  }
}

class TransactionalSqliteDialect extends SqliteDialect {
  readonly #database: SqliteDb;

  constructor(database: SqliteDb) {
    super({ database: database });
    this.#database = database;
  }

  override createAdapter(): SqliteAdapter {
    return new TransactionalSqliteAdapter();
  }

  override createDriver(): Driver {
    return new LockWaitingSqliteDriver({ database: this.#database });
  }
}

async function openSqliteDatabase(file: string, ctx: ResourceContext): Promise<SqliteDb> {
  // Auto-create the parent directory for file-backed databases. SQLite
  // drivers fail-fast when the directory doesn't exist; mirroring `mkdir
  // -p` here lets manifests use paths like `./tmp/foo.sqlite` without a
  // separate filesystem-prep step. `:memory:` skips filesystem entirely.
  if (file !== ":memory:") {
    const dir = dirname(file);
    if (dir && dir !== "." && dir !== "/") {
      await mkdir(dir, { recursive: true });
    }
  }

  if (process.versions.bun) {
    return openBunDatabase(file);
  }
  // The addon is the module's own `native:` file for this host, never one
  // better-sqlite3 would search for beside itself — a bundle has no package
  // directory to search.
  const addon = fileURLToPath(await ctx.resolveNativeFile("better-sqlite3"));
  return openNodeDatabase(file, addon);
}

// Declared foreign keys are part of the connection's contract, so a driver that
// did not switch enforcement on is a failed connection, not a weaker one.
function assertForeignKeysEnforced(sqlite: SqliteDb, name: string): void {
  const rows = sqlite.prepare("PRAGMA foreign_keys").all([]) as Array<{ foreign_keys?: unknown }>;
  const enabled = rows.length === 1 && Number(rows[0].foreign_keys) === 1;
  if (enabled) return;
  const driver = process.versions.bun ? "bun:sqlite" : "better-sqlite3";
  sqlite.close();
  throw new Error(
    `SQLite.Connection "${name}": the ${driver} driver did not enable foreign-key enforcement ` +
      `(PRAGMA foreign_keys reads ${rows.length === 0 ? "nothing" : String(rows[0].foreign_keys)}). ` +
      `The SQLite library this host loads was built without foreign-key support; ` +
      `run on a SQLite build that supports it.`,
  );
}

export function register(): void {}

export async function create(
  resource: SqliteConnectionManifest,
  ctx: ResourceContext,
): Promise<SqliteConnection> {
  const sqlite = await openSqliteDatabase(resource.file ?? ":memory:", ctx);
  assertForeignKeysEnforced(sqlite, resource.metadata.name);
  defineTimeBucketFunctions(sqlite);
  const boundsReads = await loadReadLimit(sqlite, ctx);
  const db = new Kysely<any>({
    dialect: new TransactionalSqliteDialect(sqlite),
  });
  return new (boundsReads ? BoundedReadSqliteConnection : SqliteConnection)(db, sqlite, ctx);
}
