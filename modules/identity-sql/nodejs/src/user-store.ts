import {
  foldForSearch,
  USER_STORE_ABI,
  type CreateUserRequest,
  type ListUsersRequest,
  type LookedUpUser,
  type StoredUser,
  type UpdateUserRequest,
  type UserSort,
  type UserStore as UserStoreContract,
} from "@telorun/identity";
import {
  timestampNanos,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ZoneEntry,
} from "@telorun/sdk";
import { isUniqueViolation, SqlFragments } from "@telorun/sql";
import { newInternalId } from "./internal-id.js";
import { isInstantText } from "./instant-text.js";
import { CONTROL, followingCondition, searchCondition, where } from "./keyset.js";
import { UserStorage, type Row, type UserStoreManifest } from "./user-storage.js";

/** Where a listing stopped: the sort key of its last row (null for no name) and that row's identifier. */
type Tail = readonly [key: string | null, identifier: string];

/** How many rows one statement of the fold's fill writes. */
const FILL_BATCH = 500;

/** The position a tail of this store names, or undefined for one it did not write. */
function readTail(tail: string, by: UserSort["by"]): Tail | undefined {
  if (tail.length === 0) return undefined;
  if (by === "identifier") return CONTROL.test(tail) ? undefined : [tail, tail];
  let parsed: unknown;
  try {
    parsed = JSON.parse(tail);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return undefined;
  const [key, identifier] = parsed as [unknown, unknown];
  if (typeof identifier !== "string" || identifier.length === 0 || CONTROL.test(identifier)) return undefined;
  if (key === null) return by === "name" ? [null, identifier] : undefined;
  if (typeof key !== "string" || CONTROL.test(key)) return undefined;
  if (by === "createdAt" && !isInstantText(key)) return undefined;
  return [key, identifier];
}

/**
 * IdentitySql user store — the users of one table, one row each. Every method is one
 * statement except a listing, which also counts (and, for a search, first folds rows that
 * have no folded identifier), and the two that must survive a failed
 * statement inside the caller's transaction: a rename and a re-hash each run in a savepoint. Nothing is cached, so a
 * disable or a delete holds on every replica at the next login. Instants are the
 * database's clock, written by the engine schema's own expression.
 */
export class SqlUserStore implements ResourceInstance, UserStoreContract {
  constructor(
    private readonly storage: UserStorage,
    private readonly ctx: ResourceContext,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  abi(): string {
    return USER_STORE_ABI;
  }

  async findUser(identifier: string, ctx?: InvokeContext) {
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`SELECT ${c.subject}, ${c.password_hash}, ${c.claims}, ${c.disabled_at} FROM ${table} WHERE ${c.identifier} = `)
      .value(identifier);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    if (!row) return { outcome: "absent" } as const;
    const user: LookedUpUser = {
      subject: this.storage.text(row, "subject"),
      passwordHash: this.storage.optionalText(row, "password_hash"),
      disabled: row.disabled_at !== null && row.disabled_at !== undefined,
      claims: this.claimsOf(row),
    };
    return { outcome: "found", user } as const;
  }

  /** One conditional update on the old hash, in a savepoint so its failure never aborts the caller's transaction. */
  async replacePasswordHash(subject: string, request: { from: string; to: string }, ctx?: InvokeContext) {
    const { c, table } = this.storage;
    return this.nested(ctx, async (zone) => {
      const update = new SqlFragments()
        .text(`UPDATE ${table} SET ${c.password_hash} = `)
        .value(request.to)
        .text(` WHERE ${c.subject} = `)
        .value(subject)
        .text(` AND ${c.password_hash} = `)
        .value(request.from)
        .text(` RETURNING ${c.subject}`);
      if ((await this.storage.execute(update, ctx, zone)).rows.length > 0) return { outcome: "replaced" } as const;
      const existing = new SqlFragments().text(`SELECT ${c.subject} FROM ${table} WHERE ${c.subject} = `).value(subject);
      const held = (await this.storage.execute(existing, ctx, zone)).rows.length > 0;
      return held ? ({ outcome: "changed" } as const) : ({ outcome: "absent" } as const);
    });
  }

  async createUser(request: CreateUserRequest, ctx?: InvokeContext) {
    const { c, table, schema } = this.storage;
    const now = schema.currentInstant();
    const statement = new SqlFragments()
      .text(
        `INSERT INTO ${table} (${c.id}, ${c.subject}, ${c.identifier}, ${c.folded_identifier}, ${c.name}, ` +
          `${c.folded_name}, ${c.password_hash}, ${c.claims}, ${c.email_verified_at}, ${c.disabled_at}, ${c.created_at}, ` +
          `${c.updated_at}) VALUES (`,
      )
      .value(newInternalId(this.nowMillis()))
      .text(", ")
      .value(request.subject)
      .text(", ")
      .value(request.identifier)
      .text(", ")
      .value(request.foldedIdentifier)
      .text(", ")
      .value(request.name)
      .text(", ")
      .value(request.foldedName)
      .text(", ")
      .value(request.passwordHash)
      .text(", ")
      .value(JSON.stringify(request.claims))
      .text(", ")
      .append(this.instantOrNull(request.emailVerifiedAt))
      .text(`, NULL, ${now}, ${now}) ON CONFLICT (${c.identifier}) DO NOTHING RETURNING ${this.selectList()}`);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row ? ({ outcome: "created", user: this.storedUser(row) } as const) : ({ outcome: "taken" } as const);
  }

  async getUser(subject: string, ctx?: InvokeContext) {
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`SELECT ${this.selectList()} FROM ${table} WHERE ${c.subject} = `)
      .value(subject);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row ? ({ outcome: "found", user: this.storedUser(row) } as const) : ({ outcome: "absent" } as const);
  }

  /** One page by keyset and one count over the same filters. Order and comparisons are the columns' own, so they agree. */
  async listUsers(request: ListUsersRequest, ctx?: InvokeContext) {
    const after = request.after === undefined ? undefined : readTail(request.after, request.sort.by);
    // A tail is client-supplied: one this store cannot read never reaches a statement.
    if (request.after !== undefined && after === undefined) return { outcome: "cursorInvalid" } as const;
    const { c, table } = this.storage;
    const conditions = this.filters(request);
    // Rows a published store wrote hold no folded identifier, so a search fills them first.
    if (request.search !== undefined) await this.fillFoldedIdentifiers(ctx);

    const count = new SqlFragments().text(`SELECT COUNT(*) AS total FROM ${table}`);
    where(count, conditions);
    const [counted] = (await this.storage.execute(count, ctx)).rows as Row[];
    const total = Number(counted?.total);

    const statement = new SqlFragments().text(
      `SELECT ${this.selectList()}, ${c.folded_name}, CAST(${c.created_at} AS text) AS created_at_text FROM ${table}`,
    );
    where(statement, after === undefined ? conditions : [...conditions, this.following(request.sort, after)]);
    const direction = request.sort.direction === "ascending" ? "ASC" : "DESC";
    const order = [`${c.identifier} ${direction}`];
    if (request.sort.by === "createdAt") order.unshift(`${c.created_at} ${direction}`);
    // The first key puts nameless rows after every named one, whatever the direction.
    if (request.sort.by === "name") {
      order.unshift(`(${c.folded_name} IS NULL)`, `${c.folded_name} ${direction}`);
    }
    statement.text(` ORDER BY ${order.join(", ")} LIMIT `).value(request.limit + 1);
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    const page = rows.slice(0, request.limit);
    const last = page[page.length - 1];
    return {
      outcome: "page",
      users: page.map((row) => this.storedUser(row)),
      total,
      ...(rows.length > request.limit && last ? { next: this.tailOf(last, request.sort.by) } : {}),
    } as const;
  }

  /**
   * Folds the identifiers of rows that have none, a batch a statement, on the
   * caller's transaction or each committing on its own. Asked on every search,
   * since a replica of an earlier version may still be writing such rows. The
   * write is keyed by the identifier read and only where the fold is still null,
   * so a row renamed meanwhile and a second replica filling are both harmless;
   * `updated_at` stays, the user being unchanged.
   */
  private async fillFoldedIdentifiers(ctx: InvokeContext | undefined): Promise<void> {
    const { c, table } = this.storage;
    let after: string | undefined;
    let more = true;
    while (more) {
      const read = new SqlFragments().text(`SELECT ${c.identifier} FROM ${table} WHERE ${c.folded_identifier} IS NULL`);
      if (after !== undefined) read.text(` AND ${c.identifier} > `).value(after);
      read.text(` ORDER BY ${c.identifier} LIMIT `).value(FILL_BATCH);
      const identifiers = ((await this.storage.execute(read, ctx)).rows as Row[]).map((row) =>
        this.storage.text(row, "identifier"),
      );
      if (identifiers.length === 0) return;

      const write = new SqlFragments().text(`UPDATE ${table} SET ${c.folded_identifier} = CASE ${c.identifier}`);
      for (const identifier of identifiers) {
        write.text(" WHEN ").value(identifier).text(" THEN ").value(foldForSearch(identifier));
      }
      write
        .text(` END WHERE ${c.folded_identifier} IS NULL AND ${c.identifier} IN (`)
        .valueList(identifiers, ", ")
        .text(")");
      await this.storage.execute(write, ctx);

      after = identifiers[identifiers.length - 1];
      more = identifiers.length === FILL_BATCH;
    }
  }

  private filters(request: ListUsersRequest): SqlFragments[] {
    const { c } = this.storage;
    const conditions: SqlFragments[] = [];
    if (request.disabled !== undefined) {
      conditions.push(new SqlFragments().text(`${c.disabled_at} IS ${request.disabled ? "NOT NULL" : "NULL"}`));
    }
    if (request.search !== undefined) {
      conditions.push(searchCondition(c.folded_identifier, c.folded_name, request.search));
    }
    return conditions;
  }

  /** The rows after `tail` in the sort's order. */
  private following(sort: UserSort, [key, identifier]: Tail): SqlFragments {
    const { c } = this.storage;
    const ascending = sort.direction === "ascending";
    if (sort.by === "identifier") {
      return new SqlFragments().text(`${c.identifier} ${ascending ? ">" : "<"} `).value(identifier);
    }
    const column = sort.by === "name" ? c.folded_name : c.created_at;
    return followingCondition({ column, tie: c.identifier, ascending, nullable: sort.by === "name" }, [key, identifier]);
  }

  private tailOf(row: Row, by: UserSort["by"]): string {
    const identifier = this.storage.text(row, "identifier");
    if (by === "identifier") return identifier;
    // The instant as the database writes it: a round trip through a date would drop microseconds.
    const key =
      by === "name" ? this.storage.optionalText(row, "folded_name") : this.storage.text(row, "created_at_text");
    return JSON.stringify([key, identifier]);
  }

  /** A rename that meets a taken identifier is rolled back to its savepoint and answered as taken; the caller's transaction continues. */
  async updateUser(request: UpdateUserRequest, ctx?: InvokeContext) {
    const { c, table, schema } = this.storage;
    const statement = new SqlFragments().text(`UPDATE ${table} SET ${c.updated_at} = ${schema.currentInstant()}`);
    if (request.identifier !== undefined) {
      statement
        .text(`, ${c.identifier} = `)
        .value(request.identifier)
        .text(`, ${c.folded_identifier} = `)
        .value(request.foldedIdentifier);
    }
    if (request.name !== undefined) {
      statement.text(`, ${c.name} = `).value(request.name).text(`, ${c.folded_name} = `).value(request.foldedName ?? null);
    }
    if (request.emailVerifiedAt !== undefined) {
      statement.text(`, ${c.email_verified_at} = `).append(this.instantOrNull(request.emailVerifiedAt));
    } else if (request.identifier !== undefined) {
      // The right-hand sides read the row as it was, so this compares the identifier being replaced.
      statement
        .text(`, ${c.email_verified_at} = CASE WHEN ${c.identifier} = `)
        .value(request.identifier)
        .text(` THEN ${c.email_verified_at} ELSE NULL END`);
    }
    if (request.claims !== undefined) statement.text(`, ${c.claims} = `).value(JSON.stringify(request.claims));
    if (request.disabled === true) statement.text(`, ${c.disabled_at} = COALESCE(${c.disabled_at}, ${schema.currentInstant()})`);
    if (request.disabled === false) statement.text(`, ${c.disabled_at} = NULL`);
    statement.text(` WHERE ${c.subject} = `).value(request.subject).text(` RETURNING ${this.selectList()}`);

    let rows: Row[];
    if (request.identifier === undefined) {
      rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    } else {
      try {
        rows = await this.nested(ctx, async (zone) => (await this.storage.execute(statement, ctx, zone)).rows as Row[]);
      } catch (err) {
        if (isUniqueViolation(this.storage.connection, err)) return { outcome: "taken" } as const;
        throw err;
      }
    }
    const [row] = rows;
    return row ? ({ outcome: "updated", user: this.storedUser(row) } as const) : ({ outcome: "absent" } as const);
  }

  async setPasswordHash(subject: string, passwordHash: string | null, ctx?: InvokeContext) {
    const { c, table, schema } = this.storage;
    const statement = new SqlFragments()
      .text(`UPDATE ${table} SET ${c.password_hash} = `)
      .value(passwordHash)
      .text(`, ${c.updated_at} = ${schema.currentInstant()} WHERE ${c.subject} = `)
      .value(subject)
      .text(` RETURNING ${this.selectList()}`);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row ? ({ outcome: "updated", user: this.storedUser(row) } as const) : ({ outcome: "absent" } as const);
  }

  async deleteUser(subject: string, ctx?: InvokeContext) {
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`DELETE FROM ${table} WHERE ${c.subject} = `)
      .value(subject)
      .text(` RETURNING ${c.subject}`);
    const rows = (await this.storage.execute(statement, ctx)).rows;
    return rows.length > 0 ? ({ outcome: "deleted" } as const) : ({ outcome: "absent" } as const);
  }

  /** The body's statements run in a savepoint of the caller's transaction, or in one of their own. A zone entry per call, so concurrent calls never share a binding. */
  private nested<T>(ctx: InvokeContext | undefined, body: (zone: ZoneEntry) => Promise<T>): Promise<T> {
    const zone: ZoneEntry = { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
    return this.storage.connection.runInNestedTransaction(async (bind) => {
      bind(zone);
      return body(zone);
    }, ctx);
  }

  private instantOrNull(instant: CelTimestamp | null): SqlFragments {
    return instant === null ? new SqlFragments().text("NULL") : this.storage.schema.instantParameter(instant);
  }

  private nowMillis(): number {
    return Number(timestampNanos(this.ctx.now()) / 1_000_000n);
  }

  private selectList(): string {
    const { c } = this.storage;
    return [
      c.subject,
      c.identifier,
      c.name,
      c.email_verified_at,
      c.password_hash,
      c.claims,
      c.disabled_at,
      c.created_at,
      c.updated_at,
    ].join(", ");
  }

  /** The stored claims as they parse; a value that is no object goes on as it is, for the contract's reader to refuse. */
  private claimsOf(row: Row): Record<string, unknown> {
    const text = this.storage.text(row, "claims");
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof SyntaxError) return text as unknown as Record<string, unknown>;
      throw err;
    }
  }

  private storedUser(row: Row): StoredUser {
    return {
      subject: this.storage.text(row, "subject"),
      identifier: this.storage.text(row, "identifier"),
      name: this.storage.optionalText(row, "name"),
      emailVerifiedAt: this.storage.optionalInstant(row, "email_verified_at"),
      passwordHash: this.storage.optionalText(row, "password_hash"),
      claims: this.claimsOf(row),
      disabledAt: this.storage.optionalInstant(row, "disabled_at"),
      createdAt: this.storage.instant(row, "created_at"),
      updatedAt: this.storage.instant(row, "updated_at"),
    };
  }
}

export function register(): void {}

export async function create(resource: UserStoreManifest, ctx: ResourceContext): Promise<SqlUserStore> {
  return new SqlUserStore(UserStorage.resolve(resource, ctx), ctx);
}
