import type { InvokeContext, ResourceContext, ResourceInstance, ZoneEntry } from "@telorun/sdk";
import { SqlFragments, type SqlConnection } from "@telorun/sql";
import type {
  AlertingStore,
  AlertingTransaction,
  AlertQuery,
  ClaimedDelivery,
  DeliveryRequest,
  GroupQuery,
  LeaseRequest,
  NotificationQuery,
  PurgeCounts,
  SilenceQuery,
  StoredAlert,
  StoredGroup,
  StoredNotification,
  StoredSilence,
  StoreSettings,
} from "@telorun/alerting";
import { DeliveryQueue, type DeliverySchema } from "./delivery-queue.js";
import {
  alertFromRow,
  alertValues,
  groupFromRow,
  groupValues,
  notificationFromRow,
  notificationValues,
  readMsOrNull,
  silenceFromRow,
  silenceValues,
} from "./record-codec.js";
import { chunked, ID_CHUNK, StatementRunner, UpsertTable } from "./sql-statements.js";
import {
  ALERT_COLUMNS,
  DELIVERY_COLUMNS,
  GROUP_COLUMNS,
  NOTIFICATION_COLUMNS,
  SILENCE_COLUMNS,
  quotedColumns,
  type DeclaredTableHolder,
} from "./storage-tables.js";

const NONE: SqlFragments[] = [];

/** One table of the store: its qualified name and the raw column names, with a SELECT list over them. */
class TableLayout {
  readonly select: string;
  constructor(
    readonly name: string,
    readonly columns: Record<string, string>,
    private readonly quote: (name: string) => string,
  ) {
    this.select = Object.values(columns)
      .map((column) => `${quote(column)} AS ${quote(column)}`)
      .join(", ");
  }

  q(column: string): string {
    return this.quote(column);
  }

  upsert(key: string): UpsertTable {
    return new UpsertTable(this.name, Object.values(this.columns), key, this.quote);
  }
}

export interface StoreTables {
  alerts: DeclaredTableHolder;
  groups: DeclaredTableHolder;
  silences: DeclaredTableHolder;
  notifications: DeclaredTableHolder;
  deliveries: DeclaredTableHolder;
}

/**
 * The alert manager's store over four tables and a queue table of the
 * application's own database — the `Alerting.Store` contract of `modules/alerting`,
 * written against the Sql contracts so no statement names an engine.
 *
 * A transaction is one database transaction bound to the zone the caller opened
 * around a change, so a handler announced from inside it runs its statements in
 * the same one; a call made inside such a zone joins it. A row read with `lock`
 * is read `FOR UPDATE` where the engine has row locks, and an engine with one
 * writer takes its write lock when the transaction opens.
 */
export class SqlAlertingStore implements AlertingStore, ResourceInstance {
  private readonly alerts: TableLayout;
  private readonly groups: TableLayout;
  private readonly silences: TableLayout;
  private readonly notifications: TableLayout;
  private readonly deliveries: DeliveryQueue;
  private readonly lockClause: string;
  private readonly bound = new Map<ZoneEntry, SqlTransaction>();

  constructor(
    readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly connection: SqlConnection,
    private readonly schema: DeliverySchema,
    tables: StoreTables,
    queueName: string,
    private readonly storeSettings: StoreSettings,
  ) {
    const dialect = connection.dialect;
    const named = (holder: DeclaredTableHolder) => schema.qualifiedTableName(holder.declaration);
    const own = "the engine module's own alert store table kinds";
    quotedColumns(describe, "alerts", tables.alerts.declaration, dialect, ALERT_COLUMNS, own);
    quotedColumns(describe, "groups", tables.groups.declaration, dialect, GROUP_COLUMNS, own);
    quotedColumns(describe, "silences", tables.silences.declaration, dialect, SILENCE_COLUMNS, own);
    quotedColumns(describe, "notifications", tables.notifications.declaration, dialect, NOTIFICATION_COLUMNS, own);
    const quote = (name: string) => dialect.quoteIdentifier(name);
    this.alerts = new TableLayout(named(tables.alerts), ALERT_COLUMNS, quote);
    this.groups = new TableLayout(named(tables.groups), GROUP_COLUMNS, quote);
    this.silences = new TableLayout(named(tables.silences), SILENCE_COLUMNS, quote);
    this.notifications = new TableLayout(named(tables.notifications), NOTIFICATION_COLUMNS, quote);
    const queueColumns = quotedColumns(
      describe,
      "deliveries",
      tables.deliveries.declaration,
      dialect,
      DELIVERY_COLUMNS,
      "the engine module's queue table kind",
    );
    this.deliveries = new DeliveryQueue(named(tables.deliveries), queueColumns, schema, queueName);
    this.lockClause = schema.skipLockedClause() === "" ? "" : "FOR UPDATE";
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  settings(): StoreSettings {
    return this.storeSettings;
  }

  async transaction<T>(zone: ZoneEntry | undefined, body: (tx: AlertingTransaction) => Promise<T>, invokeCtx?: InvokeContext): Promise<T> {
    if (invokeCtx) {
      for (const entry of this.ctx.zonesFor(this, invokeCtx)) {
        const joined = this.bound.get(entry);
        if (joined) return body(joined);
      }
    }
    // A zone entry of the connection's own when the caller opened none: the connection keys its executor on it.
    const entry: ZoneEntry = zone ?? { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
    return this.connection.runInTransaction(async (bind) => {
      bind(entry);
      const tx = new SqlTransaction(this.alerts, this.groups, this.silences, this.notifications, this.deliveries, this.lockClause, new StatementRunner(this.connection, entry), this.schema);
      // An engine with one writer has no row lock to take, so the write lock is taken up front: a
      // transaction that read first and wrote later would be refused when another writer got in between.
      if (this.lockClause === "") await tx.takeWriteLock();
      if (zone) this.bound.set(zone, tx);
      try {
        return await body(tx);
      } finally {
        if (zone) this.bound.delete(zone);
      }
    });
  }
}

function idsOf(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

class SqlTransaction implements AlertingTransaction {
  private readonly upsertAlerts: UpsertTable;
  private readonly upsertGroups: UpsertTable;
  private readonly upsertSilences: UpsertTable;
  private readonly upsertNotifications: UpsertTable;

  constructor(
    private readonly alertsT: TableLayout,
    private readonly groupsT: TableLayout,
    private readonly silencesT: TableLayout,
    private readonly notificationsT: TableLayout,
    private readonly deliveries: DeliveryQueue,
    private readonly lockClause: string,
    private readonly runner: StatementRunner,
    private readonly schema: DeliverySchema,
  ) {
    this.upsertAlerts = alertsT.upsert("id");
    this.upsertGroups = groupsT.upsert("id");
    this.upsertSilences = silencesT.upsert("id");
    this.upsertNotifications = notificationsT.upsert("id");
  }

  /** A statement that changes no row still takes the write lock of an engine with one writer. */
  async takeWriteLock(): Promise<void> {
    const t = this.groupsT;
    await this.runner.run(new SqlFragments().text(`UPDATE ${t.name} SET ${t.q("id")} = ${t.q("id")} WHERE 1 = 0`));
  }

  // ------------------------------------------------------------------- reads

  /** Rows of `table` matching `conditions` (and `ids`, in chunks), ordered by `order`. */
  private async select(
    table: TableLayout,
    ids: readonly string[] | undefined,
    conditions: SqlFragments[],
    order: string,
    lock: boolean | undefined,
    limit?: number,
  ): Promise<Record<string, unknown>[]> {
    const lockText = lock && this.lockClause !== "" ? ` ${this.lockClause}` : "";
    const run = async (idChunk: readonly string[] | undefined) => {
      const statement = new SqlFragments().text(`SELECT ${table.select} FROM ${table.name}`);
      const all = [...conditions];
      if (idChunk) all.push(new SqlFragments().text(`${table.q("id")} IN (`).valueList(idChunk, ", ").text(")"));
      all.forEach((condition, index) => statement.text(index === 0 ? " WHERE " : " AND ").append(condition));
      statement.text(` ORDER BY ${order}`);
      if (limit !== undefined) statement.text(" LIMIT ").value(limit);
      statement.text(lockText);
      return (await this.runner.run(statement)).rows;
    };
    if (ids === undefined) return run(undefined);
    const rows: Record<string, unknown>[] = [];
    for (const chunk of chunked(idsOf(ids), ID_CHUNK)) rows.push(...(await run(chunk)));
    return rows;
  }

  async alerts(query: AlertQuery): Promise<StoredAlert[]> {
    const t = this.alertsT;
    const conditions: SqlFragments[] = [];
    if (query.firing !== undefined) conditions.push(new SqlFragments().text(`${t.q("resolved_at")} IS ${query.firing ? "" : "NOT "}NULL`));
    if (query.endedBy !== undefined) {
      conditions.push(new SqlFragments().text(`${t.q("resolved_at")} IS NULL AND ${t.q("ends_at")} <= `).value(query.endedBy));
    }
    if (query.group !== undefined) {
      // Group ids are plain identifiers, so a quoted match narrows the rows and the exact test below decides.
      conditions.push(new SqlFragments().text(`${t.q("group_ids")} LIKE `).value(`%${JSON.stringify(query.group)}%`));
    }
    const rows = await this.select(t, query.ids, conditions, t.q("id"), query.lock);
    const alerts = rows.map(alertFromRow);
    return query.group === undefined ? alerts : alerts.filter((a) => a.groups.includes(query.group!));
  }

  async putAlerts(alerts: readonly StoredAlert[]): Promise<void> {
    await this.upsertAlerts.write(this.runner, alerts, (a) => a.id, alertValues);
  }

  async deleteAlerts(ids: readonly string[]): Promise<void> {
    await this.deleteByIds(this.alertsT, ids);
  }

  async groups(query: GroupQuery): Promise<StoredGroup[]> {
    const t = this.groupsT;
    return (await this.select(t, query.ids, NONE, t.q("id"), query.lock)).map(groupFromRow);
  }

  async putGroups(groups: readonly StoredGroup[]): Promise<void> {
    await this.upsertGroups.write(this.runner, groups, (g) => g.id, groupValues);
  }

  async deleteGroups(ids: readonly string[]): Promise<void> {
    await this.deleteByIds(this.groupsT, ids);
  }

  /** One statement: the groups due and unleased are fenced with a new token and answered as leased. */
  async leaseGroups(request: LeaseRequest): Promise<StoredGroup[]> {
    const t = this.groupsT;
    const statement = new SqlFragments()
      .text(
        `UPDATE ${t.name} SET ${t.q("lease_owner")} = `,
      )
      .value(request.owner)
      .text(`, ${t.q("lease_token")} = COALESCE(${t.q("lease_token")}, 0) + 1, ${t.q("lease_expires_at")} = `)
      .value(request.now + request.leaseMs)
      .text(
        ` WHERE ${t.q("id")} IN (SELECT ${t.q("id")} FROM ${t.name} WHERE ${t.q("due_at")} <= `,
      )
      .value(request.now)
      .text(` AND (${t.q("lease_owner")} IS NULL OR ${t.q("lease_expires_at")} <= `)
      .value(request.now)
      .text(`) ORDER BY ${t.q("due_at")}, ${t.q("id")} LIMIT `)
      .value(request.limit)
      .text(` ${this.schema.skipLockedClause()}) RETURNING ${t.select}`);
    const rows = (await this.runner.run(statement)).rows.map(groupFromRow);
    return rows.sort((a, b) => a.dueAt - b.dueAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async silences(query: SilenceQuery): Promise<StoredSilence[]> {
    const t = this.silencesT;
    const conditions: SqlFragments[] = [];
    if (query.endedUnannouncedBy !== undefined) {
      conditions.push(new SqlFragments().text(`${t.q("end_announced")} = 0 AND ${t.q("ends_at")} <= `).value(query.endedUnannouncedBy));
    }
    return (await this.select(t, query.ids, conditions, t.q("id"), query.lock)).map(silenceFromRow);
  }

  async putSilences(silences: readonly StoredSilence[]): Promise<void> {
    await this.upsertSilences.write(this.runner, silences, (s) => s.id, silenceValues);
  }

  async notifications(query: NotificationQuery): Promise<StoredNotification[]> {
    const t = this.notificationsT;
    const conditions: SqlFragments[] = [];
    if (query.group !== undefined) conditions.push(new SqlFragments().text(`${t.q("group_id")} = `).value(query.group));
    if (query.receiver !== undefined) conditions.push(new SqlFragments().text(`${t.q("receiver")} = `).value(query.receiver));
    if (query.before) {
      conditions.push(
        new SqlFragments()
          .text(`(${t.q("created_at")} < `)
          .value(query.before.createdAt)
          .text(` OR (${t.q("created_at")} = `)
          .value(query.before.createdAt)
          .text(` AND ${t.q("id")} < `)
          .value(query.before.id)
          .text("))"),
      );
    }
    const rows = await this.select(t, query.ids, conditions, `${t.q("created_at")} DESC, ${t.q("id")} DESC`, false, query.limit);
    return rows.map(notificationFromRow);
  }

  async putNotifications(notifications: readonly StoredNotification[]): Promise<void> {
    await this.upsertNotifications.write(this.runner, notifications, (n) => n.id, notificationValues);
  }

  // -------------------------------------------------------------- deliveries

  enqueueDeliveries(items: readonly DeliveryRequest[]): Promise<("stored" | "duplicate")[]> {
    return this.deliveries.enqueue(this.runner, items);
  }

  claimDeliveries(request: LeaseRequest): Promise<ClaimedDelivery[]> {
    return this.deliveries.claim(this.runner, request);
  }

  completeDelivery(claim: string): Promise<"settled" | "lost"> {
    return this.deliveries.settle(this.runner, claim);
  }

  releaseDelivery(claim: string, visibleAt: number): Promise<"settled" | "lost"> {
    return this.deliveries.release(this.runner, claim, visibleAt);
  }

  killDelivery(claim: string): Promise<"settled" | "lost"> {
    return this.deliveries.settle(this.runner, claim);
  }

  // --------------------------------------------------------------- scheduling

  async nextDueAt(): Promise<number | undefined> {
    const g = this.groupsT;
    const a = this.alertsT;
    const s = this.silencesT;
    const due: number[] = [];
    const earliest = async (statement: SqlFragments) => {
      const at = readMsOrNull((await this.runner.run<{ at: unknown }>(statement)).rows[0]?.at);
      if (at !== null) due.push(at);
    };
    await earliest(
      new SqlFragments().text(
        `SELECT MIN(CASE WHEN ${g.q("lease_expires_at")} IS NOT NULL AND ${g.q("lease_expires_at")} > ${g.q("due_at")} ` +
          `THEN ${g.q("lease_expires_at")} ELSE ${g.q("due_at")} END) AS at FROM ${g.name}`,
      ),
    );
    await earliest(new SqlFragments().text(`SELECT MIN(${a.q("ends_at")}) AS at FROM ${a.name} WHERE ${a.q("resolved_at")} IS NULL`));
    await earliest(new SqlFragments().text(`SELECT MIN(${s.q("ends_at")}) AS at FROM ${s.name} WHERE ${s.q("end_announced")} = 0`));
    const delivery = await this.deliveries.nextDueAt(this.runner);
    if (delivery !== undefined) due.push(delivery);
    return due.length > 0 ? Math.min(...due) : undefined;
  }

  // ------------------------------------------------------------------ purge

  async purge(cutoffs: { resolvedAlerts: number; silences: number; notifications: number }): Promise<PurgeCounts> {
    const a = this.alertsT;
    const s = this.silencesT;
    const n = this.notificationsT;
    const removed = async (table: TableLayout, where: SqlFragments) =>
      (await this.runner.run(new SqlFragments().text(`DELETE FROM ${table.name} WHERE `).append(where).text(` RETURNING ${table.q("id")} AS id`))).rows.length;
    return {
      alerts: await removed(
        a,
        new SqlFragments()
          .text(`${a.q("resolved_at")} IS NOT NULL AND ${a.q("resolved_at")} < `)
          .value(cutoffs.resolvedAlerts)
          .text(` AND ${a.q("group_ids")} = '[]'`),
      ),
      silences: await removed(s, new SqlFragments().text(`${s.q("ends_at")} < `).value(cutoffs.silences)),
      notifications: await removed(n, new SqlFragments().text(`${n.q("created_at")} < `).value(cutoffs.notifications)),
    };
  }

  private async deleteByIds(table: TableLayout, ids: readonly string[]): Promise<void> {
    for (const chunk of chunked(idsOf(ids), ID_CHUNK)) {
      await this.runner.run(new SqlFragments().text(`DELETE FROM ${table.name} WHERE ${table.q("id")} IN (`).valueList(chunk, ", ").text(")"));
    }
  }
}

