import {
  InvokeError,
  SEVERITY,
  type InvokeContext,
  type ResourceContext,
  type ZoneEntry,
} from "@telorun/sdk";
import { AsyncLocalStorage } from "node:async_hooks";
import { CompiledQuery, type Kysely, type QueryResult, type Transaction } from "kysely";
import type { SqlConnection, SqlDialect } from "./sql-connection.js";

/** One open transaction executor's users: plain statements share it, a nested
 *  block holds it alone from its SAVEPOINT to its RELEASE, in arrival order. */
interface ExecutorTurns {
  /** Settles once every turn queued so far has started (a statement) or ended (a block). */
  tail: Promise<void>;
  /** Blocks queued or running. */
  blocks: number;
  /** Statements running outside any block. */
  running: number;
  /** Wakes the block waiting for the running statements to finish. */
  drained: (() => void) | undefined;
}

/**
 * The dialect-neutral half of a connection: statement execution, transaction
 * scoping, template binding and row-count normalization over a kysely instance.
 *
 * Backends extend it, supply their {@link SqlDialect}, and override only what is
 * genuinely theirs — extending `init`'s effect chain for resources kysely does
 * not own, `executeScript` where the driver has a native multi-statement path.
 */
export abstract class SqlConnectionBase implements SqlConnection {
  protected readonly db: Kysely<any>;

  /** Executors for transaction zones open on THIS connection. An instance
   *  field, never a module global: the transaction controller and this base are
   *  delivered as different bundles, each inlining its own copy of a shared
   *  source file, so module scope would be one map per bundle and every lookup
   *  a miss (the payload rule, kernel/specs/execution-zones.md §8). */
  readonly #executors = new WeakMap<ZoneEntry, Kysely<any>>();

  #savepoints = 0;

  /** Who may use each open transaction executor right now. */
  readonly #turns = new WeakMap<Kysely<any>, ExecutorTurns>();
  /** Executors whose nested block the current async call chain is inside. */
  readonly #holding = new AsyncLocalStorage<Set<Kysely<any>>>();

  constructor(
    db: Kysely<any>,
    readonly dialect: SqlDialect,
    protected readonly ctx: ResourceContext,
  ) {
    this.db = db;
  }

  get kysely(): Kysely<any> {
    return this.db;
  }

  /** The pool, and what destroys it. A backend that allocates more extends this
   *  chain rather than overriding a separate teardown — so the two halves cannot
   *  drift out of order. */
  init(ctx: ResourceContext) {
    return ctx.effect("connection pool", async () => {
      await this.db.connection().execute(async () => {
        // just checking
      });
      return { result: undefined, inverse: () => this.db.destroy() };
    });
  }

  async runInTransaction<T>(
    body: (bind: (entry: ZoneEntry) => void) => Promise<T>,
  ): Promise<T> {
    this.ctx.log.debug("Transaction started");
    try {
      const result = await this.db
        .transaction()
        .execute((trx: Transaction<any>) => body((entry) => this.#executors.set(entry, trx)));
      this.ctx.log.debug("Transaction committed");
      return result;
    } catch (err) {
      // The error reaches the caller, but the ROLLBACK does not: a caller that
      // maps the failure to a response sees nothing saying its writes were
      // discarded, and that is the fact worth reconstructing afterwards.
      this.ctx.log.debug("Transaction rolled back", undefined, { error: err });
      throw err;
    }
  }

  async runInNestedTransaction<T>(
    body: (bind: (entry: ZoneEntry) => void) => Promise<T>,
    ctx?: InvokeContext,
  ): Promise<T> {
    const open = this.ctx
      .zonesFor(this, ctx)
      .map((entry) => this.#executors.get(entry))
      .find((executor) => executor !== undefined);
    if (!open) return this.runInTransaction(body);

    // A block inside this executor's own running block nests as usual; every
    // other block holds the executor alone, in arrival order, since anything
    // run between its SAVEPOINT and ROLLBACK TO would be discarded with it.
    if (this.#holding.getStore()?.has(open)) return this.#savepointBlock(open, body);
    const turns = this.#turnsOf(open);
    turns.blocks++;
    const previous = turns.tail;
    let release!: () => void;
    const ended = new Promise<void>((resolve) => (release = resolve));
    turns.tail = previous.then(() => ended);
    try {
      await previous;
      // Statements that started before this block reached the head finish first.
      if (turns.running > 0) await new Promise<void>((resolve) => (turns.drained = resolve));
      return await this.#holding.run(new Set([...(this.#holding.getStore() ?? []), open]), () =>
        this.#savepointBlock(open, body),
      );
    } finally {
      turns.blocks--;
      release();
    }
  }

  /**
   * Run a statement on an open transaction executor outside any block of it,
   * so that it runs wholly before or wholly after each block, never inside one's
   * savepoint. Statements share the executor with each other; with no block
   * queued or running they start at once.
   */
  async #shared<T>(executor: Kysely<any>, run: () => Promise<T>): Promise<T> {
    const turns = this.#turnsOf(executor);
    if (turns.blocks > 0) {
      // Behind every block queued so far; a block queued later waits for this
      // statement to start, then for it to finish.
      const previous = turns.tail;
      let started!: () => void;
      const start = new Promise<void>((resolve) => (started = resolve));
      turns.tail = previous.then(() => start);
      await previous;
      turns.running++;
      started();
    } else {
      turns.running++;
    }
    try {
      return await run();
    } finally {
      if (--turns.running === 0 && turns.drained) {
        const drained = turns.drained;
        turns.drained = undefined;
        drained();
      }
    }
  }

  #turnsOf(executor: Kysely<any>): ExecutorTurns {
    let turns = this.#turns.get(executor);
    if (!turns) {
      turns = { tail: Promise.resolve(), blocks: 0, running: 0, drained: undefined };
      this.#turns.set(executor, turns);
    }
    return turns;
  }

  async #savepointBlock<T>(
    open: Kysely<any>,
    body: (bind: (entry: ZoneEntry) => void) => Promise<T>,
  ): Promise<T> {
    // Unique for the connection's life, so nested blocks never share a name.
    const name = `telo_sp_${++this.#savepoints}`;
    const statement = async (sql: string) => {
      await this.instrument(sql, () => open.executeQuery(CompiledQuery.raw(sql)));
    };
    await statement(`SAVEPOINT ${name}`);
    let result: T;
    try {
      result = await body((entry) => this.#executors.set(entry, open));
    } catch (err) {
      try {
        await statement(`ROLLBACK TO SAVEPOINT ${name}`);
        await statement(`RELEASE SAVEPOINT ${name}`);
      } catch (rollbackErr) {
        // The original error stays the one thrown, so a cancellation or a
        // durable suspension keeps its identity; the rollback failure rides on it.
        this.ctx.log.error("Savepoint rollback failed", undefined, { error: rollbackErr });
        if (typeof err === "object" && err !== null) {
          Object.defineProperty(err, "rollbackError", {
            value: rollbackErr,
            configurable: true,
            writable: true,
          });
        }
        throw err;
      }
      this.ctx.log.debug("Savepoint rolled back", undefined, { error: err });
      throw err;
    }
    await statement(`RELEASE SAVEPOINT ${name}`);
    return result;
  }

  hasOpenTransaction(ctx?: InvokeContext): boolean {
    return this.ctx.zonesFor(this, ctx).some((entry) => this.#executors.has(entry));
  }

  bindsZone(zone: ZoneEntry): boolean {
    return this.#executors.has(zone);
  }

  /**
   * Every statement this connection runs funnels through here — `executeTemplate`
   * and `executeScript` both delegate — so it is the single instrumentation point.
   *
   * `db.query.text` is the statement, never the parameters: the values ARE the
   * data, and a record carrying them would put row contents in the log. The
   * statement itself is safe for a parameterized query (it is the template), and
   * is `debug`-only regardless, because `Sql.Command` can carry inline literals.
   *
   * The disabled path allocates nothing and takes no clock reading — a query is
   * the hottest thing this module does.
   */
  async execute<T>(
    sql: string,
    params: unknown[] = [],
    zone?: ZoneEntry,
    ctx?: InvokeContext,
  ): Promise<QueryResult<T>> {
    return this.onExecutor(
      (executor) =>
        this.instrument(sql, () => executor.executeQuery<T>(CompiledQuery.raw(sql, params))),
      zone,
      ctx,
    );
  }

  /** Run on the executor a statement of this caller belongs to: its open
   *  transaction's, in its turn beside the nested blocks of that transaction, or
   *  the connection itself. */
  protected async onExecutor<T>(
    run: (executor: Kysely<any>) => Promise<T>,
    zone?: ZoneEntry,
    ctx?: InvokeContext,
  ): Promise<T> {
    const executor = this.resolveExecutor(zone, ctx);
    if (executor === this.db || this.#holding.getStore()?.has(executor)) return run(executor);
    return this.#shared(executor, () => run(executor));
  }

  /** The single instrumentation point, shared by every path that runs a
   *  statement. The disabled branch allocates nothing and takes no clock
   *  reading — a query is the hottest thing this module does. */
  protected async instrument<R extends { readonly rows: readonly unknown[] }>(
    sql: string,
    run: () => Promise<R>,
  ): Promise<R> {
    if (!this.ctx.log.enabled(SEVERITY.debug)) return run();
    const startedAt = Date.now();
    const result = await run();
    this.ctx.log.debug("Statement executed", {
      "db.query.text": sql,
      "db.response.returned_rows": result.rows.length,
      // OTel's own name for this quantity, in OTel's own unit: SECONDS, as a
      // double. Metric names and attribute keys are separate namespaces, so
      // reusing the name is safe — what would not be safe is the name with the
      // wrong magnitude, which is why this is not milliseconds. Units live in
      // the convention, never in the key.
      "db.client.operation.duration": (Date.now() - startedAt) / 1000,
    });
    return result;
  }

  /**
   * Run a statement on the CONNECTION, never on an ambient transaction.
   *
   * The complement of {@link resolveExecutor}, and it exists because "joins
   * whatever transaction is open" is the right default and the wrong one for a
   * particular class of write: a record ABOUT the work rather than part of it.
   * A durable journal settling a run is the case that forced it — a settlement
   * discarded by the caller's rollback leaves a run recorded as still executing
   * while its effects are gone, and a claim that rolls back releases a run
   * another poller may already hold.
   *
   * On the contract rather than left to each caller to reach for `kysely`,
   * because the escape hatch is the same for everyone and a caller that reaches
   * past `execute` also loses its instrumentation — this keeps both.
   */
  async executeUncommitted<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.instrument(sql, () => this.db.executeQuery<T>(CompiledQuery.raw(sql, params)));
  }

  async executeTemplate<T>(
    fragments: string[],
    values: unknown[],
    zone?: ZoneEntry,
    ctx?: InvokeContext,
  ): Promise<QueryResult<T>> {
    return this.execute<T>(this.statementText(fragments), values, zone, ctx);
  }

  /** The statement `fragments` spell, with this dialect's placeholder in each gap. */
  protected statementText(fragments: readonly string[]): string {
    let sql = fragments[0] ?? "";
    for (let i = 1; i < fragments.length; i++) {
      sql += this.placeholder(i) + fragments[i];
    }
    return sql;
  }

  /** Hand the whole script to the driver as one statement. Backends whose driver
   *  needs a dedicated multi-statement entry point override this. */
  async executeScript(sql: string): Promise<void> {
    await this.execute(sql);
  }

  toRowCount(result: QueryResult<unknown>): number {
    if (result.numAffectedRows !== undefined) {
      return Number(result.numAffectedRows);
    }

    return result.rows.length;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private placeholder(index: number): string {
    return this.dialect.placeholderStyle === "numbered" ? `$${index}` : "?";
  }

  protected resolveExecutor(zone?: ZoneEntry, ctx?: InvokeContext): Kysely<any> {
    if (zone && !this.#executors.has(zone)) {
      // A zone this connection did not open cannot be silently ignored: the
      // caller declared a requirement, and `?? this.db` here would execute it
      // outside the transaction it asked for — silent non-transactional writes
      // instead of a loud failure.
      throw new InvokeError(
        "ERR_SQL_ZONE_FOREIGN",
        `Sql: the ${zone.kind} zone provided by '${zone.provider.ref.name}' was not opened on ` +
          `this connection — the statement would execute outside the transaction it names`,
      );
    }
    if (zone) return this.#executors.get(zone)!;
    const zones = this.ctx.zonesFor(this, ctx);
    if (zones.length === 0) return this.db;
    const entry = zones.find((e) => this.#executors.has(e));
    // An atomic zone keyed on this connection that never bound it promises its
    // contents commit together; running the statement on the pool would break
    // that promise silently, so it is refused like an explicit foreign zone.
    const foreign = this.ctx
      .zoneAttributes(ctx)
      .find((open) => open.attributes.atomic !== undefined && zones.includes(open.entry) && !this.#executors.has(open.entry));
    if (foreign) {
      throw new InvokeError(
        "ERR_SQL_ZONE_FOREIGN",
        `Sql: the ${foreign.kind} zone provided by '${foreign.entry.provider.ref.name}' is keyed on ` +
          `this connection and declares atomic, but no transaction of it was opened on this ` +
          `connection — the statement would execute outside it`,
      );
    }
    return (entry && this.#executors.get(entry)) ?? this.db;
  }
}
