import type {
  CreateUserRequest,
  ListUsersRequest,
  LookedUpUser,
  StoredUser,
  UpdateUserRequest,
  UserStore as UserStoreContract,
} from "@telorun/identity";
import {
  timestampNanos,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ZoneEntry,
} from "@telorun/sdk";
import { isUniqueViolation, SqlFragments } from "@telorun/sql";
import { newInternalId } from "./internal-id.js";
import { UserStorage, type Row, type UserStoreManifest } from "./user-storage.js";

/**
 * IdentitySql user store — the users of one table, one row each. Every method is one
 * statement except the two that must survive a failed statement inside the caller's
 * transaction: a rename and a re-hash each run in a savepoint. Nothing is cached, so a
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
        `INSERT INTO ${table} (${c.id}, ${c.subject}, ${c.identifier}, ${c.password_hash}, ${c.claims}, ` +
          `${c.disabled_at}, ${c.created_at}, ${c.updated_at}) VALUES (`,
      )
      .value(newInternalId(this.nowMillis()))
      .text(", ")
      .value(request.subject)
      .text(", ")
      .value(request.identifier)
      .text(", ")
      .value(request.passwordHash)
      .text(", ")
      .value(JSON.stringify(request.claims))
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

  async listUsers(request: ListUsersRequest, ctx?: InvokeContext) {
    // The tail is the last stored identifier, only ever bound as a value; an empty one is not this store's.
    if (request.after !== undefined && request.after.length === 0) return { outcome: "cursorInvalid" } as const;
    const { c, table } = this.storage;
    const statement = new SqlFragments().text(`SELECT ${this.selectList()} FROM ${table}`);
    if (request.after !== undefined) statement.text(` WHERE ${c.identifier} > `).value(request.after);
    statement.text(` ORDER BY ${c.identifier} LIMIT `).value(request.limit + 1);
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    const page = rows.slice(0, request.limit).map((row) => this.storedUser(row));
    const last = page[page.length - 1];
    return {
      outcome: "page",
      users: page,
      ...(rows.length > request.limit && last ? { next: last.identifier } : {}),
    } as const;
  }

  /** A rename that meets a taken identifier is rolled back to its savepoint and answered as taken; the caller's transaction continues. */
  async updateUser(request: UpdateUserRequest, ctx?: InvokeContext) {
    const { c, table, schema } = this.storage;
    const statement = new SqlFragments().text(`UPDATE ${table} SET ${c.updated_at} = ${schema.currentInstant()}`);
    if (request.identifier !== undefined) statement.text(`, ${c.identifier} = `).value(request.identifier);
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

  private nowMillis(): number {
    return Number(timestampNanos(this.ctx.now()) / 1_000_000n);
  }

  private selectList(): string {
    const { c } = this.storage;
    return [c.subject, c.identifier, c.password_hash, c.claims, c.disabled_at, c.created_at, c.updated_at].join(", ");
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
