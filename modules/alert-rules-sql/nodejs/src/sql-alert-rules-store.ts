import type { InvokeContext, ResourceContext, ResourceInstance, ZoneEntry } from "@telorun/sdk";
import { SqlFragments, readInt64Column, type SqlConnection, type SqlLockSchema, type SqlTextListSchema } from "@telorun/sql";
import type { AlertRulesStore, AlertRulesTransaction, GroupQuery, GroupVersion, LeaseRequest, SeriesKey, SeriesState, StoredGroup } from "@telorun/alert-rules";
import { groupFromRow, groupValues, seriesFromRow, seriesId, seriesValues, versionFromRow, versionValues } from "./record-codec.js";
import { chunked, ID_CHUNK, RowWriter, StatementRunner } from "./sql-statements.js";
import { GROUP_COLUMNS, STATE_COLUMNS, quotedColumns, type DeclaredTableHolder } from "./storage-tables.js";

export type StoreSchema = SqlLockSchema & SqlTextListSchema;

/** One table of the store: its qualified name and quoted columns, with a SELECT list over the raw ones. */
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

  writer(rule: ConstructorParameters<typeof RowWriter>[4]): RowWriter {
    return new RowWriter(this.name, Object.values(this.columns), "id", this.quote, rule);
  }
}

/**
 * The rule store over two tables of the application's own database — the
 * `AlertRules.Store` contract of `modules/alert-rules`, written against the Sql
 * contracts so no statement names an engine.
 *
 * A transaction is one database transaction bound to the zone the caller opened
 * around a change, so a handler announced from inside it runs its statements in
 * the same one; a call made inside such a zone joins it. A row read with `lock`
 * is read `FOR UPDATE` where the engine has row locks, and an engine with one
 * writer takes its write lock when the transaction opens.
 */
export class SqlAlertRulesStore implements AlertRulesStore, ResourceInstance {
  private readonly groups: TableLayout;
  private readonly state: TableLayout;
  private readonly lockClause: string;
  private readonly bound = new Map<ZoneEntry, SqlTransaction>();

  constructor(
    readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly connection: SqlConnection,
    private readonly schema: StoreSchema,
    groups: DeclaredTableHolder,
    state: DeclaredTableHolder,
  ) {
    const dialect = connection.dialect;
    const own = "the engine module's own rule store table kinds";
    quotedColumns(describe, "groups", groups.declaration, dialect, GROUP_COLUMNS, own);
    quotedColumns(describe, "state", state.declaration, dialect, STATE_COLUMNS, own);
    const quote = (name: string) => dialect.quoteIdentifier(name);
    this.groups = new TableLayout(schema.qualifiedTableName(groups.declaration), GROUP_COLUMNS, quote);
    this.state = new TableLayout(schema.qualifiedTableName(state.declaration), STATE_COLUMNS, quote);
    this.lockClause = schema.skipLockedClause() === "" ? "" : "FOR UPDATE";
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  async transaction<T>(zone: ZoneEntry | undefined, body: (tx: AlertRulesTransaction) => Promise<T>, invokeCtx?: InvokeContext): Promise<T> {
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
      const tx = new SqlTransaction(this.groups, this.state, this.lockClause, new StatementRunner(this.connection, entry), this.schema);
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

class SqlTransaction implements AlertRulesTransaction {
  private readonly groupWriter: RowWriter;
  private readonly insertWriter: RowWriter;
  private readonly versionWriter: RowWriter;
  private readonly seriesWriter: RowWriter;

  constructor(
    private readonly groupsT: TableLayout,
    private readonly stateT: TableLayout,
    private readonly lockClause: string,
    private readonly runner: StatementRunner,
    private readonly schema: StoreSchema,
  ) {
    // The token of a lease outlives the lease, so the next one is always higher.
    this.groupWriter = groupsT.writer({ onConflict: "replace", keepWhenNull: [GROUP_COLUMNS.leaseToken] });
    this.insertWriter = groupsT.writer({ onConflict: "keep" });
    this.versionWriter = groupsT.writer({ onConflict: "keep" });
    this.seriesWriter = stateT.writer({ onConflict: "replace" });
  }

  /** A statement that changes no row still takes the write lock of an engine with one writer. */
  async takeWriteLock(): Promise<void> {
    const t = this.groupsT;
    await this.runner.run(new SqlFragments().text(`UPDATE ${t.name} SET ${t.q("id")} = ${t.q("id")} WHERE 1 = 0`));
  }

  async groups(query: GroupQuery): Promise<StoredGroup[]> {
    const t = this.groupsT;
    const statement = new SqlFragments().text(`SELECT ${t.select} FROM ${t.name} WHERE ${t.q("row_kind")} = 'group'`);
    if (query.ids) statement.text(` AND ${t.q("id")} IN (`).valueList(query.ids.length > 0 ? query.ids : [""], ", ").text(")");
    if (query.names) statement.text(` AND ${t.q("name")} IN (`).valueList(query.names.length > 0 ? query.names : [""], ", ").text(")");
    statement.text(` ORDER BY ${t.q("id")}`);
    if (query.lock && this.lockClause !== "") statement.text(` ${this.lockClause}`);
    return (await this.runner.run(statement)).rows.map(groupFromRow);
  }

  async putGroups(groups: StoredGroup[]): Promise<void> {
    await this.groupWriter.write(this.runner, groups, (g) => g.id, groupValues);
  }

  async insertGroups(groups: StoredGroup[]): Promise<void> {
    await this.insertWriter.write(this.runner, groups, (g) => g.id, groupValues);
  }

  async deleteGroups(ids: string[]): Promise<void> {
    for (const chunk of chunked([...new Set(ids)], ID_CHUNK)) {
      // A group's row and its versions share the group id.
      const g = this.groupsT;
      await this.runner.run(new SqlFragments().text(`DELETE FROM ${g.name} WHERE ${g.q("group_id")} IN (`).valueList(chunk, ", ").text(")"));
      const s = this.stateT;
      await this.runner.run(new SqlFragments().text(`DELETE FROM ${s.name} WHERE ${s.q("group_id")} IN (`).valueList(chunk, ", ").text(")"));
    }
  }

  /**
   * Whether a group row may be leased by a caller declaring `declaredNames`: a saved
   * row (the contract makes `version` non-null exactly for one) or a declared row of
   * a name in the list, the list bound as one value whatever its length.
   */
  private eligible(declaredNames: readonly string[]): SqlFragments {
    const t = this.groupsT;
    return new SqlFragments().text(`(${t.q("version")} IS NOT NULL OR `).append(this.schema.textInList(t.q("name"), declaredNames)).text(")");
  }

  /** One statement: the eligible groups due and unleased are fenced with a new token and answered as leased. */
  async leaseGroups(request: LeaseRequest): Promise<StoredGroup[]> {
    const t = this.groupsT;
    const statement = new SqlFragments()
      .text(`UPDATE ${t.name} SET ${t.q("lease_owner")} = `)
      .value(request.owner)
      .text(`, ${t.q("lease_token")} = COALESCE(${t.q("lease_token")}, 0) + 1, ${t.q("lease_expires_at")} = `)
      .value(request.now + request.leaseMs)
      .text(` WHERE ${t.q("id")} IN (SELECT ${t.q("id")} FROM ${t.name} WHERE ${t.q("row_kind")} = 'group' AND `)
      .append(this.eligible(request.declaredNames))
      .text(` AND ${t.q("due_at")} <= `)
      .value(request.now)
      .text(` AND (${t.q("lease_owner")} IS NULL OR ${t.q("lease_expires_at")} <= `)
      .value(request.now)
      .text(`) ORDER BY ${t.q("due_at")}, ${t.q("id")} LIMIT `)
      .value(request.limit)
      .text(` ${this.schema.skipLockedClause()}) RETURNING ${t.select}`);
    const rows = (await this.runner.run(statement)).rows.map(groupFromRow);
    return rows.sort((a, b) => a.dueAt - b.dueAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async nextDueAt(request: { declaredNames: string[] }): Promise<number | undefined> {
    const t = this.groupsT;
    const statement = new SqlFragments()
      .text(
        `SELECT MIN(CASE WHEN ${t.q("lease_owner")} IS NOT NULL AND ${t.q("lease_expires_at")} > ${t.q("due_at")} ` +
          `THEN ${t.q("lease_expires_at")} ELSE ${t.q("due_at")} END) AS at FROM ${t.name} WHERE ${t.q("row_kind")} = 'group' AND `,
      )
      .append(this.eligible(request.declaredNames));
    const at = (await this.runner.run<{ at: unknown }>(statement)).rows[0]?.at;
    return at === null || at === undefined ? undefined : Number(readInt64Column(at));
  }

  async groupVersions(query: { group: string; versions?: number[] }): Promise<GroupVersion[]> {
    const t = this.groupsT;
    const statement = new SqlFragments().text(`SELECT ${t.select} FROM ${t.name} WHERE ${t.q("row_kind")} = 'version' AND ${t.q("group_id")} = `).value(query.group);
    if (query.versions) statement.text(` AND ${t.q("version")} IN (`).valueList(query.versions.length > 0 ? query.versions : [-1], ", ").text(")");
    statement.text(` ORDER BY ${t.q("version")}`);
    return (await this.runner.run(statement)).rows.map(versionFromRow);
  }

  async putGroupVersions(versions: GroupVersion[]): Promise<void> {
    await this.versionWriter.write(this.runner, versions, (v) => `${v.group}@${v.version}`, versionValues);
  }

  async series(query: { group: string; rules?: string[] }): Promise<SeriesState[]> {
    const t = this.stateT;
    const statement = new SqlFragments().text(`SELECT ${t.select} FROM ${t.name} WHERE ${t.q("group_id")} = `).value(query.group);
    if (query.rules) statement.text(` AND ${t.q("rule")} IN (`).valueList(query.rules.length > 0 ? query.rules : [""], ", ").text(")");
    statement.text(` ORDER BY ${t.q("id")}`);
    return (await this.runner.run(statement)).rows.map(seriesFromRow);
  }

  async putSeries(series: SeriesState[]): Promise<void> {
    await this.seriesWriter.write(this.runner, series, seriesId, seriesValues);
  }

  async deleteSeries(keys: SeriesKey[]): Promise<void> {
    const t = this.stateT;
    for (const chunk of chunked([...new Set(keys.map(seriesId))], ID_CHUNK)) {
      await this.runner.run(new SqlFragments().text(`DELETE FROM ${t.name} WHERE ${t.q("id")} IN (`).valueList(chunk, ", ").text(")"));
    }
  }
}
