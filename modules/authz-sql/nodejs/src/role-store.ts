import {
  isPermissionCatalog,
  type Actor,
  type RoleStore as RoleStoreContract,
  type StoredRole,
} from "@telorun/authz";
import { timestampNanos, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { SqlFragments } from "@telorun/sql";
import { actorOf } from "./actor-columns.js";
import { newInternalId } from "./internal-id.js";
import { Storage, type Row, type StoreManifest } from "./storage.js";

const COLUMNS = [
  "id",
  "name",
  "description",
  "permissions",
  "created_at",
  "updated_at",
  "created_by_issuer",
  "created_by_subject",
  "updated_by_issuer",
  "updated_by_subject",
] as const;

type RoleColumn = (typeof COLUMNS)[number];

const MAX_NAME_LENGTH = 128;

/**
 * AuthzSql role store — the roles of one table, one row each, read and written in one
 * statement. Nothing is cached, so a change holds on every replica at the next decision.
 * Instants are the database's clock, written by the engine schema's own expression.
 */
export class SqlRoleStore implements ResourceInstance, RoleStoreContract {
  constructor(
    private readonly storage: Storage<RoleColumn>,
    private readonly catalog: readonly string[],
    private readonly now: () => number,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  permissionNames(): readonly string[] {
    return this.catalog;
  }

  async permissionsOfRoles(names: readonly string[], ctx?: InvokeContext) {
    const wanted = [...new Set(names)];
    if (wanted.length === 0) return { outcome: "answered", roles: [] } as const;
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`SELECT ${c.name}, ${c.permissions} FROM ${table} WHERE ${c.name} IN (`)
      .valueList(wanted, ", ")
      .text(")");
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    return {
      outcome: "answered",
      roles: rows.map((row) => ({ name: this.storage.text(row, "name"), permissions: this.permissionsOf(row) })),
    } as const;
  }

  async createRole(
    request: { name: string; permissions: readonly string[]; description: string | null; by: Actor },
    ctx?: InvokeContext,
  ) {
    const { c, table, schema } = this.storage;
    const now = schema.currentInstant();
    const statement = new SqlFragments()
      .text(
        `INSERT INTO ${table} (${c.id}, ${c.name}, ${c.description}, ${c.permissions}, ${c.created_at}, ` +
          `${c.updated_at}, ${c.created_by_issuer}, ${c.created_by_subject}, ${c.updated_by_issuer}, ` +
          `${c.updated_by_subject}) VALUES (`,
      )
      .value(newInternalId(this.now()))
      .text(", ")
      .value(request.name)
      .text(", ")
      .value(request.description)
      .text(", ")
      .value(JSON.stringify(request.permissions))
      .text(`, ${now}, ${now}, `)
      .valueList([request.by.issuer, request.by.subject, request.by.issuer, request.by.subject], ", ")
      .text(`) ON CONFLICT (${c.name}) DO NOTHING RETURNING ${this.selectList()}`);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row ? ({ outcome: "created", role: this.storedRole(row) } as const) : ({ outcome: "taken" } as const);
  }

  async getRole(name: string, ctx?: InvokeContext) {
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`SELECT ${this.selectList()} FROM ${table} WHERE ${c.name} = `)
      .value(name);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row ? ({ outcome: "found", role: this.storedRole(row) } as const) : ({ outcome: "absent" } as const);
  }

  async updateRole(
    request: { name: string; permissions?: readonly string[]; description?: string | null; by: Actor },
    ctx?: InvokeContext,
  ) {
    const { c, table, schema } = this.storage;
    const statement = new SqlFragments().text(`UPDATE ${table} SET ${c.updated_at} = ${schema.currentInstant()}, ${c.updated_by_issuer} = `)
      .value(request.by.issuer)
      .text(`, ${c.updated_by_subject} = `)
      .value(request.by.subject);
    if (request.permissions !== undefined) {
      statement.text(`, ${c.permissions} = `).value(JSON.stringify(request.permissions));
    }
    if (request.description !== undefined) {
      statement.text(`, ${c.description} = `).value(request.description);
    }
    statement.text(` WHERE ${c.name} = `).value(request.name).text(` RETURNING ${this.selectList()}`);
    const [row] = (await this.storage.execute(statement, ctx)).rows as Row[];
    return row ? ({ outcome: "updated", role: this.storedRole(row) } as const) : ({ outcome: "absent" } as const);
  }

  async deleteRole(name: string, ctx?: InvokeContext) {
    const { c, table } = this.storage;
    const statement = new SqlFragments()
      .text(`DELETE FROM ${table} WHERE ${c.name} = `)
      .value(name)
      .text(` RETURNING ${c.name}`);
    const rows = (await this.storage.execute(statement, ctx)).rows;
    return rows.length > 0 ? ({ outcome: "deleted" } as const) : ({ outcome: "absent" } as const);
  }

  async listRoles(request: { limit: number; after?: string }, ctx?: InvokeContext) {
    // The tail is the last name; one that cannot be a name is not this store's.
    if (request.after !== undefined && (request.after.length === 0 || request.after.length > MAX_NAME_LENGTH)) {
      return { outcome: "cursorInvalid" } as const;
    }
    const { c, table } = this.storage;
    const statement = new SqlFragments().text(`SELECT ${this.selectList()} FROM ${table}`);
    if (request.after !== undefined) statement.text(` WHERE ${c.name} > `).value(request.after);
    statement.text(` ORDER BY ${c.name} LIMIT `).value(request.limit + 1);
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    const page = rows.slice(0, request.limit).map((row) => this.storedRole(row));
    const last = page[page.length - 1];
    return {
      outcome: "page",
      roles: page,
      ...(rows.length > request.limit && last ? { next: last.name } : {}),
    } as const;
  }

  private selectList(): string {
    const { c } = this.storage;
    return [
      c.name,
      c.description,
      c.permissions,
      c.created_at,
      c.updated_at,
      c.created_by_issuer,
      c.created_by_subject,
      c.updated_by_issuer,
      c.updated_by_subject,
    ].join(", ");
  }

  private permissionsOf(row: Row): string[] {
    const parsed: unknown = JSON.parse(this.storage.text(row, "permissions"));
    if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) {
      throw new Error(`${this.storage.describe}: role '${String(row.name)}' holds permissions that are no list of names.`);
    }
    return parsed;
  }

  private storedRole(row: Row): StoredRole {
    return {
      name: this.storage.text(row, "name"),
      permissions: this.permissionsOf(row),
      description: this.storage.optionalText(row, "description"),
      createdAt: this.storage.instant(row, "created_at"),
      updatedAt: this.storage.instant(row, "updated_at"),
      createdBy: actorOf(this.storage, row, "created_by_issuer", "created_by_subject"),
      updatedBy: actorOf(this.storage, row, "updated_by_issuer", "updated_by_subject"),
    };
  }
}

export function register(): void {}

export async function create(resource: StoreManifest, ctx: ResourceContext): Promise<SqlRoleStore> {
  const storage = Storage.resolve(resource, ctx, COLUMNS);
  const catalog = ctx.resolveRef(
    resource.permissions,
    isPermissionCatalog,
    () => `${storage.describe}: 'permissions'`,
    "Authz.Permissions",
  );
  return new SqlRoleStore(storage, [...catalog.permissionNames()], () => Number(timestampNanos(ctx.now()) / 1_000_000n));
}
