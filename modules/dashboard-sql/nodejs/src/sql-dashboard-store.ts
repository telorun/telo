import type {
  Actor,
  DashboardStore,
  ReadDashboardOutcome,
  RemoveDashboardOutcome,
  RemoveDashboardRequest,
  SaveVersionOutcome,
  SaveVersionRequest,
  StoredDashboard,
  StoredVersion,
} from "@telorun/dashboard";
import type { InvokeContext, ResourceContext, ResourceInstance, ZoneEntry } from "@telorun/sdk";
import { readInt64Column, SqlFragments } from "@telorun/sql";
import { randomBytes } from "node:crypto";
import { resolveTables, type DashboardTables, type StoreManifest } from "./storage-tables.js";

type Row = Record<string, unknown>;

/** A dashboard's row as a save or a removal holds it, a removed one's included. */
interface LockedRow {
  readonly id: string;
  readonly version: number;
  readonly digest: string | null;
  readonly live: boolean;
}

/**
 * The `Dashboards.Store` contract over two tables of the application's own
 * database, written against the Sql contracts so no statement names an engine.
 *
 * A change is one transaction, a savepoint of the caller's where one is open.
 * The dashboard's row is read `FOR UPDATE` where the engine locks rows; an
 * engine with one writer takes its write lock before it reads, since a
 * transaction that read first would be refused once another writer got in.
 */
class SqlDashboardStore implements DashboardStore, ResourceInstance {
  constructor(
    private readonly tables: DashboardTables,
    private readonly ctx: ResourceContext,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async readDashboard({ name, version }: { name: string; version?: number }, ctx?: InvokeContext): Promise<ReadDashboardOutcome> {
    const { dashboards: d, versions: v } = this.tables;
    const statement = new SqlFragments()
      .text(`SELECT ${dashboardFields(d.c, "d.")}, v.${v.c.version} AS saved_version, v.${v.c.digest} AS saved_digest, v.${v.c.saved_at} AS saved_at, v.${v.c.actor} AS actor`)
      .text(` FROM ${d.name} d LEFT JOIN ${v.name} v ON v.${v.c.dashboard_id} = d.${d.c.id} AND v.${v.c.version} = `);
    if (version === undefined) statement.text(`d.${d.c.version}`);
    else statement.value(version);
    statement.text(` WHERE d.${d.c.removed_at} IS NULL AND d.${d.c.name} = `).value(name);
    const [row] = await this.rows(statement, ctx);
    if (!row) return { outcome: "absent" };
    return { outcome: "found", dashboard: dashboardFrom(row), version: row.saved_version == null ? null : versionFrom(row) };
  }

  async readDocument({ name, version }: { name: string; version: number }, ctx?: InvokeContext) {
    const { dashboards: d, versions: v } = this.tables;
    const statement = new SqlFragments()
      .text(`SELECT v.${v.c.document} AS document FROM ${v.name} v JOIN ${d.name} d ON d.${d.c.id} = v.${v.c.dashboard_id}`)
      .text(` WHERE d.${d.c.removed_at} IS NULL AND d.${d.c.name} = `)
      .value(name)
      .text(` AND v.${v.c.version} = `)
      .value(version);
    const [row] = await this.rows(statement, ctx);
    return row ? ({ outcome: "found", document: textOf(row, "document") } as const) : ({ outcome: "absent" } as const);
  }

  async listDashboards({ after, limit }: { after?: string; limit: number }, ctx?: InvokeContext) {
    const { dashboards: d } = this.tables;
    const statement = new SqlFragments().text(`SELECT ${dashboardFields(d.c)} FROM ${d.name} WHERE ${d.c.removed_at} IS NULL`);
    if (after !== undefined) statement.text(` AND ${d.c.name} > `).value(after);
    statement.text(` ORDER BY ${d.c.name} LIMIT `).value(limit + 1);
    const rows = await this.rows(statement, ctx);
    return { dashboards: rows.slice(0, limit).map(dashboardFrom), more: rows.length > limit };
  }

  async listVersions({ name, before, limit }: { name: string; before?: number; limit: number }, ctx?: InvokeContext) {
    const { dashboards: d, versions: v } = this.tables;
    const statement = new SqlFragments()
      .text(`SELECT v.${v.c.version} AS saved_version, v.${v.c.digest} AS saved_digest, v.${v.c.saved_at} AS saved_at, v.${v.c.actor} AS actor`)
      .text(` FROM ${v.name} v JOIN ${d.name} d ON d.${d.c.id} = v.${v.c.dashboard_id} WHERE d.${d.c.removed_at} IS NULL AND d.${d.c.name} = `)
      .value(name);
    if (before !== undefined) statement.text(` AND v.${v.c.version} < `).value(before);
    statement.text(` ORDER BY v.${v.c.version} DESC LIMIT `).value(limit + 1);
    const rows = await this.rows(statement, ctx);
    return { versions: rows.slice(0, limit).map(versionFrom), more: rows.length > limit };
  }

  saveVersion(request: SaveVersionRequest, ctx?: InvokeContext): Promise<SaveVersionOutcome> {
    const { name, expectedVersion, digest } = request;
    return this.change(ctx, async (zone) => {
      let row = await this.lockRow(name, zone, ctx);
      if (!row && expectedVersion === null) {
        const id = await this.insertDashboard(request, zone, ctx);
        if (id !== undefined) {
          await this.insertVersion(id, 1, request, zone, ctx);
          return { outcome: "saved", version: 1 };
        }
        // Another save created it first: an absent row could not be locked, this one can.
        row = await this.lockRow(name, zone, ctx);
      }
      if (row?.live && row.digest === digest) return { outcome: "unchanged", version: row.version };
      const current = row?.live ? row.version : null;
      if (!row || current !== expectedVersion) return { outcome: "conflict", current };
      const version = row.version + 1;
      await this.updateDashboard(row, version, request, zone, ctx);
      await this.insertVersion(row.id, version, request, zone, ctx);
      return { outcome: "saved", version };
    });
  }

  removeDashboard({ name, expectedVersion, actor, at }: RemoveDashboardRequest, ctx?: InvokeContext): Promise<RemoveDashboardOutcome> {
    const { dashboards: d, versions: v } = this.tables;
    return this.change(ctx, async (zone) => {
      const row = await this.lockRow(name, zone, ctx);
      if (!row?.live) return { outcome: "absent" };
      if (row.version !== expectedVersion) return { outcome: "conflict", current: row.version };
      await this.rows(new SqlFragments().text(`DELETE FROM ${v.name} WHERE ${v.c.dashboard_id} = `).value(row.id), ctx, zone);
      const emptied = [d.c.digest, d.c.title, d.c.tags, d.c.owner, d.c.created_at, d.c.created_by, d.c.updated_at, d.c.updated_by];
      const statement = new SqlFragments()
        .text(`UPDATE ${d.name} SET ${emptied.map((column) => `${column} = NULL`).join(", ")}, ${d.c.removed_at} = `)
        .value(at)
        .text(`, ${d.c.removed_by} = `)
        .value(actorText(actor))
        .text(` WHERE ${d.c.id} = `)
        .value(row.id);
      await this.rows(statement, ctx, zone);
      return { outcome: "removed", version: row.version };
    });
  }

  private async lockRow(name: string, zone: ZoneEntry, ctx?: InvokeContext): Promise<LockedRow | undefined> {
    const { dashboards: d, locksRows } = this.tables;
    const statement = new SqlFragments()
      .text(`SELECT ${d.c.id} AS id, ${d.c.version} AS version, ${d.c.digest} AS digest, ${d.c.removed_at} AS removed_at FROM ${d.name} WHERE ${d.c.name} = `)
      .value(name)
      .text(locksRows ? " FOR UPDATE" : "");
    const [row] = await this.rows(statement, ctx, zone);
    return row && { id: textOf(row, "id"), version: integerOf(row, "version"), digest: row.digest == null ? null : textOf(row, "digest"), live: row.removed_at == null };
  }

  /** The new dashboard's id, or nothing where its name is taken. */
  private async insertDashboard({ name, digest, title, tags, actor, at }: SaveVersionRequest, zone: ZoneEntry, ctx?: InvokeContext): Promise<string | undefined> {
    const { dashboards: d } = this.tables;
    const by = actorText(actor);
    const id = newInternalId(at);
    const columns = [d.c.id, d.c.name, d.c.version, d.c.digest, d.c.title, d.c.tags, d.c.owner, d.c.created_at, d.c.created_by, d.c.updated_at, d.c.updated_by];
    const statement = new SqlFragments()
      .text(`INSERT INTO ${d.name} (${columns.join(", ")}) VALUES (`)
      .valueList([id, name, 1, digest, JSON.stringify(title), JSON.stringify(tags), by, at, by, at, by], ", ")
      .text(`) ON CONFLICT (${d.c.name}) DO NOTHING RETURNING ${d.c.id} AS id`);
    return (await this.rows(statement, ctx, zone)).length > 0 ? id : undefined;
  }

  /** Over a removed row the save creates the dashboard anew, its numbers going on. */
  private async updateDashboard({ id, live }: LockedRow, version: number, { digest, title, tags, actor, at }: SaveVersionRequest, zone: ZoneEntry, ctx?: InvokeContext) {
    const { dashboards: d } = this.tables;
    const by = actorText(actor);
    const statement = new SqlFragments().text(`UPDATE ${d.name} SET ${d.c.version} = `).value(version);
    const set: [string, unknown][] = [
      [d.c.digest, digest],
      [d.c.title, JSON.stringify(title)],
      [d.c.tags, JSON.stringify(tags)],
      [d.c.updated_at, at],
      [d.c.updated_by, by],
      ...(live ? [] : ([[d.c.owner, by], [d.c.created_at, at], [d.c.created_by, by], [d.c.removed_at, null], [d.c.removed_by, null]] as [string, unknown][])),
    ];
    for (const [column, value] of set) statement.text(`, ${column} = `).value(value);
    await this.rows(statement.text(` WHERE ${d.c.id} = `).value(id), ctx, zone);
  }

  private async insertVersion(dashboard: string, version: number, { digest, document, actor, at }: SaveVersionRequest, zone: ZoneEntry, ctx?: InvokeContext) {
    const { versions: v } = this.tables;
    const statement = new SqlFragments()
      .text(`INSERT INTO ${v.name} (${[v.c.dashboard_id, v.c.version, v.c.digest, v.c.document, v.c.saved_at, v.c.actor].join(", ")}) VALUES (`)
      .valueList([dashboard, version, digest, document, at, actorText(actor)], ", ")
      .text(")");
    await this.rows(statement, ctx, zone);
  }

  private change<T>(ctx: InvokeContext | undefined, body: (zone: ZoneEntry) => Promise<T>): Promise<T> {
    // An entry per change, so two at once never share a binding.
    const zone: ZoneEntry = { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
    const { connection, dashboards: d, locksRows } = this.tables;
    return connection.runInNestedTransaction(async (bind) => {
      bind(zone);
      // A statement that changes no row still takes the write lock.
      if (!locksRows) await this.rows(new SqlFragments().text(`UPDATE ${d.name} SET ${d.c.id} = ${d.c.id} WHERE 1 = 0`), ctx, zone);
      return body(zone);
    }, ctx);
  }

  private async rows(statement: SqlFragments, ctx?: InvokeContext, zone?: ZoneEntry): Promise<Row[]> {
    return (await this.tables.connection.executeTemplate<Row>(statement.fragments, statement.boundValues, zone, ctx)).rows;
  }
}

const dashboardFields = (c: DashboardTables["dashboards"]["c"], of = "") =>
  [c.name, c.version, c.digest, c.title, c.tags, c.owner].map((column) => `${of}${column} AS ${column}`).join(", ");

const dashboardFrom = (row: Row): StoredDashboard => ({
  name: textOf(row, "name"),
  version: integerOf(row, "version"),
  digest: textOf(row, "digest"),
  title: JSON.parse(textOf(row, "title")) as StoredDashboard["title"],
  tags: JSON.parse(textOf(row, "tags")) as string[],
  owner: actorFrom(row.owner),
});

const versionFrom = (row: Row): StoredVersion => ({
  version: integerOf(row, "saved_version"),
  digest: textOf(row, "saved_digest"),
  savedAt: integerOf(row, "saved_at"),
  actor: actorFrom(row.actor),
});

const actorText = (actor: Actor | null) => (actor === null ? null : JSON.stringify({ kind: actor.kind, issuer: actor.issuer, id: actor.id }));
const actorFrom = (value: unknown): Actor | null => (value == null ? null : (JSON.parse(value as string) as Actor));

const integerOf = (row: Row, column: string) => Number(readInt64Column(row[column]));

function textOf(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`Column '${column}' held ${typeof value}, expected text.`);
  return value;
}

/** A UUIDv7 (RFC 9562): 48 bits of Unix milliseconds, then random bits, so keys index in creation order. */
function newInternalId(nowMs: number): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(nowMs, 0, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export const Store = {
  create: async (resource: StoreManifest, ctx: ResourceContext): Promise<SqlDashboardStore> => new SqlDashboardStore(resolveTables(resource, ctx), ctx),
};
