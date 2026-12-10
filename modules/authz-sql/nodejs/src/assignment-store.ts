import type {
  Actor,
  AssignmentFilter,
  AssignmentStore as AssignmentStoreContract,
  StoredAssignment,
} from "@telorun/authz";
import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { SqlFragments } from "@telorun/sql";
import { actorOf } from "./actor-columns.js";
import { decodeAssignmentTail, encodeAssignmentTail } from "./assignment-tail.js";
import { Storage, type Row, type StoreManifest } from "./storage.js";

const COLUMNS = [
  "issuer",
  "subject",
  "role",
  "created_at",
  "created_by_issuer",
  "created_by_subject",
] as const;

type AssignmentColumn = (typeof COLUMNS)[number];

/** A null issuer is stored as the empty string: a unique index treats NULLs as distinct. */
function storedIssuer(issuer: string | null | undefined, describe: string): string {
  if (issuer === null || issuer === undefined) return "";
  if (issuer === "") {
    throw new Error(`${describe}: an empty issuer cannot be told from this application's own callers (a null issuer).`);
  }
  return issuer;
}

/**
 * AuthzSql assignment store — one row per (issuer, subject, role). Assign and unassign
 * are each one conditional statement, so racing replicas answer the way a serial order
 * would, and nothing is cached.
 */
export class SqlAssignmentStore implements ResourceInstance, AssignmentStoreContract {
  constructor(private readonly storage: Storage<AssignmentColumn>) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async rolesOf(subject: { issuer: string | null; subject: string }, ctx?: InvokeContext) {
    const { c, table, describe } = this.storage;
    const statement = new SqlFragments()
      .text(`SELECT ${c.role} FROM ${table} WHERE ${c.issuer} = `)
      .value(storedIssuer(subject.issuer, describe))
      .text(` AND ${c.subject} = `)
      .value(subject.subject);
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    return { outcome: "answered", roles: rows.map((row) => this.storage.text(row, "role")) } as const;
  }

  async assign(
    request: { issuer: string | null; subject: string; role: string; by: Actor },
    ctx?: InvokeContext,
  ) {
    const { c, table, schema, describe } = this.storage;
    const statement = new SqlFragments()
      .text(
        `INSERT INTO ${table} (${c.issuer}, ${c.subject}, ${c.role}, ${c.created_at}, ` +
          `${c.created_by_issuer}, ${c.created_by_subject}) VALUES (`,
      )
      .value(storedIssuer(request.issuer, describe))
      .text(", ")
      .value(request.subject)
      .text(", ")
      .value(request.role)
      .text(`, ${schema.currentInstant()}, `)
      .value(request.by.issuer)
      .text(", ")
      .value(request.by.subject)
      .text(`) ON CONFLICT (${c.issuer}, ${c.subject}, ${c.role}) DO NOTHING RETURNING ${c.role}`);
    const rows = (await this.storage.execute(statement, ctx)).rows;
    return rows.length > 0 ? ({ outcome: "assigned" } as const) : ({ outcome: "held" } as const);
  }

  async unassign(request: { issuer: string | null; subject: string; role: string }, ctx?: InvokeContext) {
    const { c, table, describe } = this.storage;
    const statement = new SqlFragments()
      .text(`DELETE FROM ${table} WHERE ${c.issuer} = `)
      .value(storedIssuer(request.issuer, describe))
      .text(` AND ${c.subject} = `)
      .value(request.subject)
      .text(` AND ${c.role} = `)
      .value(request.role)
      .text(` RETURNING ${c.role}`);
    const rows = (await this.storage.execute(statement, ctx)).rows;
    return rows.length > 0 ? ({ outcome: "unassigned" } as const) : ({ outcome: "absent" } as const);
  }

  async listAssignments(
    request: { filter: AssignmentFilter; limit: number; after?: string },
    ctx?: InvokeContext,
  ) {
    const tail = request.after === undefined ? undefined : decodeAssignmentTail(request.after);
    if (request.after !== undefined && !tail) return { outcome: "cursorInvalid" } as const;
    const { c, table, describe } = this.storage;
    const { filter } = request;
    const where = new SqlFragments();
    const conditions: SqlFragments[] = [];
    if (filter.issuer !== undefined) {
      conditions.push(new SqlFragments().text(`${c.issuer} = `).value(storedIssuer(filter.issuer, describe)));
    }
    if (filter.subject !== undefined) conditions.push(new SqlFragments().text(`${c.subject} = `).value(filter.subject));
    if (filter.role !== undefined) conditions.push(new SqlFragments().text(`${c.role} = `).value(filter.role));
    if (tail) {
      // Strictly after the tail in (issuer, subject, role) order, each side a bound value.
      const issuer = storedIssuer(tail.issuer, describe);
      const after = (column: string, value: string) => new SqlFragments().text(`${column} > `).value(value);
      const same = (column: string, value: string) => new SqlFragments().text(`${column} = `).value(value);
      conditions.push(
        new SqlFragments()
          .text("(")
          .append(after(c.issuer, issuer))
          .text(" OR (")
          .append(same(c.issuer, issuer))
          .text(" AND (")
          .append(after(c.subject, tail.subject))
          .text(" OR (")
          .append(same(c.subject, tail.subject))
          .text(" AND ")
          .append(after(c.role, tail.role))
          .text("))))"),
      );
    }
    conditions.forEach((condition, index) => where.text(index === 0 ? " WHERE " : " AND ").append(condition));
    const statement = new SqlFragments()
      .text(`SELECT ${[c.issuer, c.subject, c.role, c.created_at, c.created_by_issuer, c.created_by_subject].join(", ")} FROM ${table}`)
      .append(where)
      .text(` ORDER BY ${c.issuer}, ${c.subject}, ${c.role} LIMIT `)
      .value(request.limit + 1);
    const rows = (await this.storage.execute(statement, ctx)).rows as Row[];
    const page = rows.slice(0, request.limit).map((row) => this.storedAssignment(row));
    const last = page[page.length - 1];
    return {
      outcome: "page",
      assignments: page,
      ...(rows.length > request.limit && last
        ? { next: encodeAssignmentTail({ issuer: last.issuer, subject: last.subject, role: last.role }) }
        : {}),
    } as const;
  }

  private storedAssignment(row: Row): StoredAssignment {
    const issuer = this.storage.text(row, "issuer");
    return {
      issuer: issuer === "" ? null : issuer,
      subject: this.storage.text(row, "subject"),
      role: this.storage.text(row, "role"),
      createdAt: this.storage.instant(row, "created_at"),
      createdBy: actorOf(this.storage, row, "created_by_issuer", "created_by_subject"),
    };
  }
}

export function register(): void {}

export async function create(resource: StoreManifest, ctx: ResourceContext): Promise<SqlAssignmentStore> {
  return new SqlAssignmentStore(Storage.resolve(resource, ctx, COLUMNS));
}
