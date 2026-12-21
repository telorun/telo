import {
  celTimestamp,
  durationNanos,
  isCelTimestamp,
  timestampMillis,
  timestampNanos,
  celDurationFromNanos,
  isCelDuration,
  type CelDuration,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ZoneEntry,
} from "@telorun/sdk";
import {
  isMissingTable,
  readTimestampColumn,
  SqlFragments,
  type SqlConnection,
  type SqlInstantArithmeticSchema,
  type SqlLockSchema,
  type SqlTextListSchema,
} from "@telorun/sql";
import {
  FAILURE_EXAMPLE_LIMIT,
  FAILURE_GROUP_LIMIT,
  SiteStoreTableMissing,
  type CatalogPublication,
  type CrawlSiteStore,
  type DeclaredClaim,
  type DeclaredClaimRequest,
  type DueClaimRequest,
  type EntrySettlement,
  type FileFilter,
  type FilePage,
  type FileSighting,
  type FileUpsert,
  type FinishRequest,
  type FinishRun,
  type NewRequest,
  type NewRevision,
  type NewRun,
  type NewSite,
  type ProbeRequest,
  type RequestClaimRequest,
  type RequestInsert,
  type RequestKind,
  type RequestPage,
  type RevisionQuery,
  type RunCounts,
  type RunFailure,
  type RunOutcome,
  type RunPage,
  type RunRecord,
  type SiteExpectation,
  type SitePage,
  type SiteQuery,
  type SiteStoreTransaction,
  type SiteUpdate,
  type StoredCatalog,
  type StoredFile,
  type StoredRequest,
  type StoredRevision,
  type StoredSite,
} from "@telorun/crawl";
import { compareGroups, placeFailures, placement, subjectOf, type CountedGroup, type PlacedFailure, type RankedExample } from "./failure-groups.js";
import { newInternalId } from "./internal-id.js";
import {
  catalogFromRow,
  COUNT_COLUMNS,
  fileFromRow,
  instant,
  integer,
  integerOrNull,
  json,
  requestFromRow,
  revisionFromRow,
  runFromRow,
  siteFromRow,
  text,
  textOrNull,
  type Row,
} from "./row-codec.js";
import { COLUMNS, siteTableColumns, type Columns, type DeclaredTableHolder } from "./site-table.js";

export type SiteStoreSchema = SqlInstantArithmeticSchema & SqlLockSchema & SqlTextListSchema;

/** Names one `IN` list binds at most. */
const IN_CHUNK = 100;
/** Finished runs one sweep visits at most. */
const SWEEP_RUNS = 100;

const NANOS_PER_MILLI = 1_000_000n;

/** The row kinds, as SQL literals: every statement names its kind as text, so a partial index matches it. */
const KIND = {
  site: "'site'",
  revision: "'revision'",
  run: "'run'",
  failure: "'failure'",
  entry: "'entry'",
  fetch: "'fetch'",
  file: "'file'",
  catalog: "'catalog'",
  preview: "'preview'",
  proposal: "'proposal'",
} as const;

const OUTCOME_COUNT: Record<string, keyof RunCounts> = {
  handled: "handled",
  unchanged: "unchanged",
  extractionFailed: "extractionFailed",
  identified: "identified",
  redirected: "redirected",
  httpError: "httpError",
  failed: "failed",
  disallowed: "disallowed",
  limited: "limited",
  skipped: "skipped",
  sitemap: "sitemaps",
};

/** The counts an entry row holds beside its outcome. */
const ENTRY_COUNT_KEYS = ["extracted", "filterLimited", "linksFollowed", "filterCalls", "filterCacheHits", "newFiles"] as const;

/**
 * The site store over one table of the application's own database — the
 * `Crawl.SiteStore` contract of `modules/crawl`, written against the Sql
 * contracts so no statement names an engine.
 *
 * Every instant a transaction writes or compares is ONE reading of the
 * database's clock, taken at the transaction's first need and bound as a
 * parameter everywhere after, so two columns written by one call hold the
 * same instant and every replica judges leases on the same clock.
 */
export class SqlSiteStore implements CrawlSiteStore, ResourceInstance {
  private readonly c: Columns;
  private readonly table: string;
  private readonly lockClause: string;

  constructor(
    readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly connection: SqlConnection,
    private readonly schema: SiteStoreSchema,
    table: DeclaredTableHolder,
  ) {
    this.c = siteTableColumns(describe, table.declaration, connection.dialect);
    this.table = schema.qualifiedTableName(table.declaration);
    this.lockClause = schema.skipLockedClause() === "" ? "" : "FOR UPDATE";
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  async transaction<T>(body: (tx: SiteStoreTransaction) => Promise<T>, invokeCtx?: InvokeContext): Promise<T> {
    // A fresh entry each time: the connection keys its open executor on it.
    const zone: ZoneEntry = { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
    try {
      return await this.connection.runInTransaction(async (bind) => {
        bind(zone);
        const tx = new SqlSiteTransaction(this.c, this.table, this.lockClause, this.schema, this.connection, zone, invokeCtx);
        // An engine with one writer has no row lock to take, so the write lock is taken up front: a
        // transaction that read first and wrote later would be refused when another writer got in between.
        if (this.lockClause === "") await tx.takeWriteLock();
        return body(tx);
      }, invokeCtx);
    } catch (err) {
      if (!isMissingTable(this.connection, err)) throw err;
      throw new SiteStoreTableMissing(
        `${this.describe}: the table ${this.table} does not exist; the schema listing it creates it when it runs.`,
        { cause: err },
      );
    }
  }
}

class SqlSiteTransaction implements SiteStoreTransaction {
  private instant: Promise<CelTimestamp> | undefined;
  private readonly all: string;

  constructor(
    private readonly c: Columns,
    private readonly t: string,
    private readonly lockClause: string,
    private readonly schema: SiteStoreSchema,
    private readonly connection: SqlConnection,
    private readonly zone: ZoneEntry,
    private readonly invokeCtx: InvokeContext | undefined,
  ) {
    this.all = Object.values(c).join(", ");
  }

  // ------------------------------------------------------------- plumbing

  async takeWriteLock(): Promise<void> {
    await this.exec(new SqlFragments().text(`UPDATE ${this.t} SET ${this.c.id} = ${this.c.id} WHERE 1 = 0`));
  }

  private exec(statement: SqlFragments) {
    return this.connection.executeTemplate<Row>(statement.fragments, statement.boundValues, this.zone, this.invokeCtx);
  }

  private async rows(statement: SqlFragments): Promise<Row[]> {
    return (await this.exec(statement)).rows;
  }

  now(): Promise<CelTimestamp> {
    this.instant ??= this.readClock();
    return this.instant;
  }

  private async readClock(): Promise<CelTimestamp> {
    const [row] = await this.rows(new SqlFragments().text(`SELECT ${this.schema.currentInstant()} AS now`));
    return instant(row?.now);
  }

  /** The transaction's instant shifted by `span`. */
  private async after(span: CelDuration): Promise<CelTimestamp> {
    const shifted = celTimestamp(0n, timestampNanos(await this.now()) + durationNanos(span));
    if (!isCelTimestamp(shifted)) throw new RangeError(`Shifting the store's instant by a duration leaves a timestamp's range.`);
    return shifted;
  }

  private at(timestamp: CelTimestamp): SqlFragments {
    return this.schema.instantParameter(timestamp);
  }

  private async nowAt(): Promise<SqlFragments> {
    return this.at(await this.now());
  }

  private async newId(): Promise<string> {
    return newInternalId(timestampMillis(await this.now()));
  }

  private lock(): string {
    return this.lockClause === "" ? "" : ` ${this.lockClause}`;
  }

  // ---------------------------------------------------------------- sites

  async site(query: SiteQuery): Promise<StoredSite | undefined> {
    const c = this.c;
    const statement = new SqlFragments().text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `).value(query.crawler);
    if ("id" in query) statement.text(` AND ${c.publicId} = `).value(query.id);
    else statement.text(` AND ${c.name} = `).value(query.name);
    if (query.lock) statement.text(this.lock());
    const [row] = await this.rows(statement);
    return row ? siteFromRow(row, await this.now()) : undefined;
  }

  async sites(query: SitePage): Promise<StoredSite[]> {
    const c = this.c;
    if (query.names && query.names.length === 0) return [];
    const statement = new SqlFragments().text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `).value(query.crawler);
    if (query.names) statement.text(` AND ${c.name} IN (`).valueList([...new Set(query.names)], ", ").text(")");
    if (query.after !== undefined) statement.text(` AND ${c.name} > `).value(query.after);
    statement.text(` ORDER BY ${c.name} LIMIT `).value(query.limit);
    const now = await this.now();
    return (await this.rows(statement)).map((row) => siteFromRow(row, now));
  }

  async countSites(query: { crawler: string; names?: readonly string[] }): Promise<number> {
    const c = this.c;
    if (query.names && query.names.length === 0) return 0;
    const statement = new SqlFragments().text(`SELECT COUNT(*) AS n FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `).value(query.crawler);
    if (query.names) statement.text(` AND ${c.name} IN (`).valueList([...new Set(query.names)], ", ").text(")");
    const [row] = await this.rows(statement);
    return integer(row?.n);
  }

  async insertSite(site: NewSite): Promise<StoredSite | undefined> {
    const c = this.c;
    const now = await this.nowAt();
    const statement = new SqlFragments()
      .text(
        `INSERT INTO ${this.t} (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.publicId}, ${c.name}, ${c.enabled}, ` +
          `${c.latestRevision}, ${c.createdAt}, ${c.createdByKind}, ${c.createdById}, ${c.updatedAt}, ${c.updatedByKind}, ${c.updatedById}) VALUES (`,
      )
      .value(await this.newId())
      .text(`, ${KIND.site}, `)
      .value(site.crawler)
      .text(", ")
      .value(site.id)
      .text(", ")
      .value(site.id)
      .text(", ")
      .value(site.name)
      .text(", ")
      .value(site.enabled ? 1 : 0)
      .text(", 0, ")
      .append(now)
      .text(", ")
      .value(site.actor.kind)
      .text(", ")
      .value(site.actor.id)
      .text(", ")
      .append(now)
      .text(", ")
      .value(site.actor.kind)
      .text(", ")
      .value(site.actor.id)
      .text(`) ON CONFLICT (${c.crawler}, ${c.name}) WHERE ${c.rowKind} = ${KIND.site} DO NOTHING RETURNING ${this.all}`);
    const [row] = await this.rows(statement);
    return row ? siteFromRow(row, await this.now()) : undefined;
  }

  /** The conditions an expectation adds, each prefixed ` AND `. */
  private async expectation(expect: SiteExpectation | undefined): Promise<SqlFragments> {
    const c = this.c;
    const out = new SqlFragments();
    if (!expect) return out;
    const now = await this.nowAt();
    if (expect.latestRevision !== undefined) out.text(` AND ${c.latestRevision} = `).value(expect.latestRevision);
    if (expect.activeRevision !== undefined) {
      if (expect.activeRevision === null) out.text(` AND ${c.activeRevision} IS NULL`);
      else out.text(` AND ${c.activeRevision} = `).value(expect.activeRevision);
    }
    if (expect.enabled !== undefined) out.text(` AND ${c.enabled} = `).value(expect.enabled ? 1 : 0);
    if (expect.declared === true) out.text(` AND ${c.declaredUntil} > `).append(now);
    if (expect.declared === false) out.text(` AND (${c.declaredUntil} IS NULL OR ${c.declaredUntil} <= `).append(now).text(")");
    if (expect.claimToken !== undefined) out.text(` AND ${c.claimOwner} IS NOT NULL AND ${c.claimToken} = `).value(expect.claimToken);
    if (expect.claimFree) out.text(` AND (${c.claimOwner} IS NULL OR ${c.claimUntil} <= `).append(now).text(")");
    if (expect.runId !== undefined) {
      if (expect.runId === null) out.text(` AND ${c.runId} IS NULL`);
      else out.text(` AND ${c.runId} = `).value(expect.runId);
    }
    if (expect.runSeeded !== undefined) out.text(` AND ${c.runSeeded} = `).value(expect.runSeeded ? 1 : 0);
    if (expect.runUnprepared === true) out.text(` AND ${c.runUnpreparedAt} IS NOT NULL`);
    if (expect.runUnprepared === false) out.text(` AND ${c.runUnpreparedAt} IS NULL`);
    return out;
  }

  async updateSite(update: SiteUpdate): Promise<StoredSite | undefined> {
    const c = this.c;
    const set = update.set;
    const now = await this.nowAt();
    const statement = new SqlFragments()
      .text(`UPDATE ${this.t} SET ${c.updatedAt} = `)
      .append(now)
      .text(`, ${c.updatedByKind} = `)
      .value(update.actor.kind)
      .text(`, ${c.updatedById} = `)
      .value(update.actor.id);
    if (set.enabled !== undefined) statement.text(`, ${c.enabled} = `).value(set.enabled ? 1 : 0);
    if (set.activeRevision !== undefined) statement.text(`, ${c.activeRevision} = `).value(set.activeRevision);
    if (set.latestRevision !== undefined) statement.text(`, ${c.latestRevision} = `).value(set.latestRevision);
    if (set.dueAt !== undefined) {
      statement.text(`, ${c.dueAt} = `);
      if (set.dueAt === null) statement.text("NULL");
      else if ("at" in set.dueAt) statement.append(this.at(set.dueAt.at));
      else statement.append(this.at(await this.after(set.dueAt.in)));
    }
    // Each column is assigned once (PostgreSQL refuses a second assignment): `claimLease` sets the
    // lapse of the claim `claim` takes, and `runSeeded` / `runUnprepared` the flags of the run `run`
    // sets; beside a release or a cleared run there is nothing for them to change.
    if (set.claim === null) statement.text(`, ${c.claimOwner} = NULL, ${c.claimUntil} = NULL`);
    else if (set.claim !== undefined)
      statement
        .text(`, ${c.claimOwner} = `)
        .value(set.claim.owner)
        .text(`, ${c.claimToken} = COALESCE(${c.claimToken}, 0) + 1, ${c.claimUntil} = `)
        .append(this.at(await this.after(set.claimLease ?? set.claim.lease)));
    else if (set.claimLease !== undefined) statement.text(`, ${c.claimUntil} = `).append(this.at(await this.after(set.claimLease)));
    if (set.run === null) {
      statement.text(
        `, ${c.runId} = NULL, ${c.revision} = NULL, ${c.startedAt} = NULL, ${c.runSeeded} = NULL, ` +
          `${c.runUnpreparedAt} = NULL, ${c.probeUntil} = NULL`,
      );
    } else if (set.run !== undefined) {
      statement
        .text(`, ${c.runId} = `)
        .value(set.run.id)
        .text(`, ${c.revision} = `)
        .value(set.run.revision)
        .text(`, ${c.startedAt} = `)
        .append(this.at(set.run.startedAt))
        .text(`, ${c.runSeeded} = ${set.runSeeded ? 1 : 0}, ${c.runUnpreparedAt} = `)
        .append(set.runUnprepared === true ? now : new SqlFragments().text("NULL"))
        .text(`, ${c.probeUntil} = NULL`);
    } else {
      if (set.runSeeded) statement.text(`, ${c.runSeeded} = 1`);
      if (set.runUnprepared === true) statement.text(`, ${c.runUnpreparedAt} = COALESCE(${c.runUnpreparedAt}, `).append(now).text(")");
      if (set.runUnprepared === false) statement.text(`, ${c.runUnpreparedAt} = NULL`);
    }
    statement
      .text(` WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `)
      .value(update.crawler)
      .text(` AND ${c.publicId} = `)
      .value(update.id)
      .append(await this.expectation(update.expect))
      .text(` RETURNING ${this.all}`);
    const [row] = await this.rows(statement);
    return row ? siteFromRow(row, await this.now()) : undefined;
  }

  async claimDeclared(request: DeclaredClaimRequest): Promise<DeclaredClaim[]> {
    const c = this.c;
    const now = await this.now();
    const until = this.at(await this.after(request.lease));
    const threshold = this.at(await this.after(request.renewBelow));
    const nowAt = this.at(now);
    const wanted = new Map<string, string>();
    for (const site of request.sites) if (!wanted.has(site.name)) wanted.set(site.name, site.id);
    const existing = new Map<string, StoredSite>();
    for (const names of chunked([...wanted.keys()], IN_CHUNK)) {
      for (const site of await this.sites({ crawler: request.crawler, names, limit: names.length })) existing.set(site.name, site);
    }
    const claims: DeclaredClaim[] = [];
    for (const [name, id] of wanted) {
      let site = existing.get(name);
      if (!site) {
        const created = await this.rows(
          new SqlFragments()
            .text(
              `INSERT INTO ${this.t} (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.publicId}, ${c.name}, ${c.enabled}, ` +
                `${c.latestRevision}, ${c.declaredUntil}, ${c.dueAt}, ${c.createdAt}, ${c.createdByKind}, ${c.createdById}, ` +
                `${c.updatedAt}, ${c.updatedByKind}, ${c.updatedById}) VALUES (`,
            )
            .value(await this.newId())
            .text(`, ${KIND.site}, `)
            .value(request.crawler)
            .text(", ")
            .value(id)
            .text(", ")
            .value(id)
            .text(", ")
            .value(name)
            .text(", 1, 0, ")
            .append(until)
            .text(", ")
            .append(nowAt)
            .text(", ")
            .append(nowAt)
            .text(", ")
            .value(request.actor.kind)
            .text(", ")
            .value(request.actor.id)
            .text(", ")
            .append(nowAt)
            .text(", ")
            .value(request.actor.kind)
            .text(", ")
            .value(request.actor.id)
            .text(`) ON CONFLICT (${c.crawler}, ${c.name}) WHERE ${c.rowKind} = ${KIND.site} DO NOTHING RETURNING ${this.all}`),
        );
        if (created[0]) {
          claims.push({ site: siteFromRow(created[0], now), outcome: "created" });
          continue;
        }
        site = await this.site({ crawler: request.crawler, name, lock: true });
        if (!site) throw new Error(`Site '${name}' of crawler '${request.crawler}' was neither created nor found.`);
      }
      const where = new SqlFragments()
        .text(` WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `)
        .value(request.crawler)
        .text(` AND ${c.publicId} = `)
        .value(site.id);
      const actor = new SqlFragments()
        .text(`, ${c.updatedAt} = `)
        .append(nowAt)
        .text(`, ${c.updatedByKind} = `)
        .value(request.actor.kind)
        .text(`, ${c.updatedById} = `)
        .value(request.actor.id);
      if (!site.declared) {
        const [taken] = await this.rows(
          new SqlFragments()
            .text(`UPDATE ${this.t} SET ${c.declaredUntil} = `)
            .append(until)
            .text(`, ${c.activeRevision} = NULL, ${c.dueAt} = `)
            .append(nowAt)
            .append(actor)
            .append(where)
            .text(` AND (${c.declaredUntil} IS NULL OR ${c.declaredUntil} <= `)
            .append(nowAt)
            .text(`) RETURNING ${this.all}`),
        );
        if (taken) {
          claims.push({ site: siteFromRow(taken, now), outcome: "taken" });
          continue;
        }
      } else {
        const [renewed] = await this.rows(
          new SqlFragments()
            .text(`UPDATE ${this.t} SET ${c.declaredUntil} = `)
            .append(until)
            .append(actor)
            .append(where)
            .text(` AND ${c.declaredUntil} > `)
            .append(nowAt)
            .text(` AND ${c.declaredUntil} < `)
            .append(threshold)
            .text(` RETURNING ${this.all}`),
        );
        if (renewed) {
          claims.push({ site: siteFromRow(renewed, now), outcome: "renewed" });
          continue;
        }
      }
      // Live with time enough left, or claimed by another transaction in between.
      const held = await this.site({ crawler: request.crawler, id: site.id });
      if (!held) throw new Error(`Site '${name}' of crawler '${request.crawler}' disappeared while it was claimed.`);
      claims.push({ site: held, outcome: "held" });
    }
    return claims;
  }

  /**
   * Whether this caller can work a site row: a new run of a live declared row
   * only under a name it declares, of any other row only with an active
   * revision; a run in progress pinned to a revision always, pinned to the
   * declaration only under a name it declares.
   */
  private eligible(declaredNames: readonly string[], now: SqlFragments): SqlFragments {
    const c = this.c;
    return new SqlFragments()
      .text(`((${c.runId} IS NULL AND ((${c.declaredUntil} > `)
      .append(now)
      .text(" AND ")
      .append(this.schema.textInList(c.name, declaredNames))
      .text(`) OR ((${c.declaredUntil} IS NULL OR ${c.declaredUntil} <= `)
      .append(now)
      .text(`) AND ${c.activeRevision} IS NOT NULL))) OR (${c.runId} IS NOT NULL AND (${c.revision} IS NOT NULL OR `)
      .append(this.schema.textInList(c.name, declaredNames))
      .text(")))");
  }

  async claimDue(request: DueClaimRequest): Promise<StoredSite[]> {
    const c = this.c;
    const now = await this.nowAt();
    const statement = new SqlFragments()
      .text(`UPDATE ${this.t} SET ${c.claimOwner} = `)
      .value(request.owner)
      .text(`, ${c.claimToken} = COALESCE(${c.claimToken}, 0) + 1, ${c.claimUntil} = `)
      .append(this.at(await this.after(request.lease)))
      .text(` WHERE ${c.id} IN (SELECT ${c.id} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `)
      .value(request.crawler)
      .text(` AND ${c.enabled} = 1 AND (${c.claimOwner} IS NULL OR ${c.claimUntil} <= `)
      .append(now)
      .text(`) AND ((${c.runId} IS NULL AND ${c.dueAt} <= `)
      .append(now)
      .text(`) OR (${c.runId} IS NOT NULL AND ${c.runSeeded} = 0)) AND `)
      .append(this.eligible(request.declaredNames, now))
      .text(` ORDER BY COALESCE(${c.dueAt}, ${c.startedAt}), ${c.id} LIMIT `)
      .value(request.limit)
      .text(` ${this.schema.skipLockedClause()}) RETURNING ${this.all}`);
    const observed = await this.now();
    const sites = (await this.rows(statement)).map((row) => siteFromRow(row, observed));
    const readyAt = (site: StoredSite) => timestampMillis(site.dueAt ?? site.run?.startedAt ?? observed);
    return sites.sort((a, b) => readyAt(a) - readyAt(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async nextDue(request: { crawler: string; declaredNames: readonly string[] }): Promise<CelDuration | undefined> {
    const c = this.c;
    const now = await this.nowAt();
    const ready = new SqlFragments().text(`(CASE WHEN ${c.runId} IS NULL THEN ${c.dueAt} ELSE `).append(now).text(" END)");
    const statement = new SqlFragments()
      .text(`SELECT MIN(CASE WHEN ${c.claimOwner} IS NOT NULL AND ${c.claimUntil} > `)
      .append(ready)
      .text(` THEN ${c.claimUntil} ELSE `)
      .append(ready)
      .text(` END) AS at FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `)
      .value(request.crawler)
      .text(
        ` AND ${c.enabled} = 1 AND ((${c.runId} IS NULL AND ${c.dueAt} IS NOT NULL) OR ` +
          `(${c.runId} IS NOT NULL AND ${c.runSeeded} = 0)) AND `,
      )
      .append(this.eligible(request.declaredNames, now));
    const [row] = await this.rows(statement);
    if (row?.at === null || row?.at === undefined) return undefined;
    const waitMs = Math.max(0, readTimestampColumn(row.at).getTime() - timestampMillis(await this.now()));
    const wait = celDurationFromNanos(BigInt(waitMs) * NANOS_PER_MILLI);
    if (!isCelDuration(wait)) throw new RangeError(`A wait of ${waitMs}ms is outside a duration's range.`);
    return wait;
  }

  async probeRuns(request: ProbeRequest): Promise<StoredSite[]> {
    const c = this.c;
    const now = await this.nowAt();
    const statement = new SqlFragments()
      .text(`UPDATE ${this.t} SET ${c.probeUntil} = `)
      .append(this.at(await this.after(request.interval)))
      .text(` WHERE ${c.id} IN (SELECT ${c.id} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `)
      .value(request.crawler)
      .text(` AND ${c.runId} IS NOT NULL AND ${c.runSeeded} = 1 AND (${c.probeUntil} IS NULL OR ${c.probeUntil} <= `)
      .append(now)
      .text(`) ORDER BY ${c.startedAt}, ${c.id} LIMIT `)
      .value(request.limit)
      .text(` ${this.schema.skipLockedClause()}) RETURNING ${this.all}`);
    const observed = await this.now();
    return (await this.rows(statement)).map((row) => siteFromRow(row, observed)).sort((a, b) => timestampMillis(a.run!.startedAt) - timestampMillis(b.run!.startedAt));
  }

  async deleteSite(request: { crawler: string; id: string; expect?: SiteExpectation }): Promise<boolean> {
    const c = this.c;
    const deleted = await this.rows(
      new SqlFragments()
        .text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${KIND.site} AND ${c.crawler} = `)
        .value(request.crawler)
        .text(` AND ${c.publicId} = `)
        .value(request.id)
        .append(await this.expectation(request.expect))
        .text(` RETURNING ${c.id}`),
    );
    if (deleted.length === 0) return false;
    const runsOfSite = new SqlFragments()
      .text(`(SELECT ${c.publicId} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.run} AND ${c.siteId} = `)
      .value(request.id)
      .text(")");
    for (const kind of [KIND.entry, KIND.fetch, KIND.failure]) {
      await this.exec(new SqlFragments().text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${kind} AND ${c.runId} IN `).append(runsOfSite));
    }
    for (const kind of [KIND.run, KIND.revision, KIND.file]) {
      await this.exec(new SqlFragments().text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${kind} AND ${c.siteId} = `).value(request.id));
    }
    return true;
  }

  // ------------------------------------------------------------ revisions

  async revisions(query: RevisionQuery): Promise<StoredRevision[]> {
    const c = this.c;
    if (query.revisions && query.revisions.length === 0) return [];
    const statement = new SqlFragments()
      .text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.revision} AND ${c.siteId} = `)
      .value(query.site)
      .text(` AND ${c.crawler} = `)
      .value(query.crawler);
    if (query.revisions) statement.text(` AND ${c.revision} IN (`).valueList([...new Set(query.revisions)], ", ").text(")");
    if (query.before !== undefined) statement.text(` AND ${c.revision} < `).value(query.before);
    statement.text(` ORDER BY ${c.revision} DESC`);
    if (query.limit !== undefined) statement.text(" LIMIT ").value(query.limit);
    return (await this.rows(statement)).map(revisionFromRow);
  }

  async insertRevision(revision: NewRevision): Promise<StoredRevision | undefined> {
    const c = this.c;
    const [row] = await this.rows(
      new SqlFragments()
        .text(
          `INSERT INTO ${this.t} (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.revision}, ${c.digest}, ${c.doc}, ` +
            `${c.createdAt}, ${c.createdByKind}, ${c.createdById}) VALUES (`,
        )
        .value(await this.newId())
        .text(`, ${KIND.revision}, `)
        .value(revision.crawler)
        .text(", ")
        .value(revision.site)
        .text(", ")
        .value(revision.revision)
        .text(", ")
        .value(revision.digest)
        .text(", ")
        .value(JSON.stringify(revision.document))
        .text(", ")
        .append(await this.nowAt())
        .text(", ")
        .value(revision.actor.kind)
        .text(", ")
        .value(revision.actor.id)
        .text(`) ON CONFLICT (${c.siteId}, ${c.revision}) WHERE ${c.rowKind} = ${KIND.revision} DO NOTHING RETURNING ${this.all}`),
    );
    return row ? revisionFromRow(row) : undefined;
  }

  // ----------------------------------------------------------------- runs

  async insertRun(run: NewRun): Promise<RunRecord> {
    const c = this.c;
    const now = await this.nowAt();
    const [row] = await this.rows(
      new SqlFragments()
        .text(
          `INSERT INTO ${this.t} (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.publicId}, ${c.runId}, ${c.revision}, ` +
            `${c.state}, ${c.startedAt}, ${c.createdAt}) VALUES (`,
        )
        .value(await this.newId())
        .text(`, ${KIND.run}, `)
        .value(run.crawler)
        .text(", ")
        .value(run.site)
        .text(", ")
        .value(run.id)
        .text(", ")
        .value(run.id)
        .text(", ")
        .value(run.revision)
        .text(", 'running', ")
        .append(now)
        .text(", ")
        .append(now)
        .text(`) RETURNING ${this.all}`),
    );
    if (!row) throw new Error(`Recording run '${run.id}' returned no row.`);
    return runFromRow(row);
  }

  private runRows(crawler: string, site: string): SqlFragments {
    const c = this.c;
    return new SqlFragments()
      .text(`FROM ${this.t} WHERE ${c.rowKind} = ${KIND.run} AND ${c.siteId} = `)
      .value(site)
      .text(` AND ${c.crawler} = `)
      .value(crawler);
  }

  async runs(query: RunPage): Promise<RunRecord[]> {
    const c = this.c;
    const statement = new SqlFragments().text(`SELECT ${this.all} `).append(this.runRows(query.crawler, query.site));
    if (query.before) {
      const startedAt = this.at(query.before.startedAt);
      statement
        .text(` AND (${c.startedAt} < `)
        .append(startedAt)
        .text(` OR (${c.startedAt} = `)
        .append(startedAt)
        .text(` AND ${c.publicId} < `)
        .value(query.before.run)
        .text("))");
    }
    statement.text(` ORDER BY ${c.startedAt} DESC, ${c.publicId} DESC LIMIT `).value(query.limit);
    return (await this.rows(statement)).map(runFromRow);
  }

  async countRuns(query: { crawler: string; site: string }): Promise<number> {
    const [row] = await this.rows(new SqlFragments().text("SELECT COUNT(*) AS n ").append(this.runRows(query.crawler, query.site)));
    return integer(row?.n);
  }

  async run(query: { crawler: string; site: string; run: string }): Promise<RunRecord | undefined> {
    const [row] = await this.rows(
      new SqlFragments().text(`SELECT ${this.all} `).append(this.runRows(query.crawler, query.site)).text(` AND ${this.c.publicId} = `).value(query.run),
    );
    return row ? runFromRow(row) : undefined;
  }

  async lastCompletedRun(query: { crawler: string; site: string; outcomes?: readonly RunOutcome[] }): Promise<RunRecord | undefined> {
    const c = this.c;
    const outcomes = query.outcomes ?? ["completed", "abandoned"];
    if (outcomes.length === 0) return undefined;
    const [row] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${this.all} `)
        .append(this.runRows(query.crawler, query.site))
        .text(` AND ${c.state} <> 'running' AND ${c.outcome} IN (`)
        .valueList([...new Set(outcomes)], ", ")
        .text(`) ORDER BY ${c.startedAt} DESC, ${c.publicId} DESC LIMIT 1`),
    );
    return row ? runFromRow(row) : undefined;
  }

  /** A run's row by id alone, within the crawler. */
  private async runRow(crawler: string, run: string): Promise<Row | undefined> {
    const c = this.c;
    const [row] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.run} AND ${c.publicId} = `)
        .value(run)
        .text(` AND ${c.crawler} = `)
        .value(crawler),
    );
    return row;
  }

  async runTotals(query: { crawler: string; run: string }): Promise<RunCounts | undefined> {
    const row = await this.runRow(query.crawler, query.run);
    if (!row) return undefined;
    const record = runFromRow(row);
    return record.counts ?? (await this.countEntries(query.run));
  }

  /** A run's counts from its entry rows. */
  private async countEntries(run: string): Promise<RunCounts> {
    const c = this.c;
    const sums = ENTRY_COUNT_KEYS.map((key) => `SUM(${c[key]}) AS ${c[key]}`).join(", ");
    const rows = await this.rows(
      new SqlFragments()
        .text(`SELECT ${c.outcome} AS outcome, COUNT(*) AS n, ${sums} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.entry} AND ${c.runId} = `)
        .value(run)
        .text(` GROUP BY ${c.outcome}`),
    );
    const counts = Object.fromEntries(Object.keys(COUNT_COLUMNS).map((name) => [name, 0])) as unknown as RunCounts;
    for (const row of rows) {
      const outcome = text(row.outcome);
      const name = OUTCOME_COUNT[outcome];
      if (!name) throw new Error(`An entry of run '${run}' holds the outcome '${outcome}', which is no entry outcome.`);
      counts[name] += integer(row.n);
      for (const key of ENTRY_COUNT_KEYS) counts[key] += integer(row[COLUMNS[key]] ?? 0);
    }
    return counts;
  }

  async runFailures(query: { crawler: string; run: string; examples: boolean }): Promise<RunFailure[]> {
    const row = await this.runRow(query.crawler, query.run);
    if (!row) return [];
    const placed = text(row[COLUMNS.state]) === "running" ? await this.groupEntries(query.run, query.examples) : await this.recordedFailures(query.run);
    return placed.map((entry) => (query.examples ? entry.failure : { ...entry.failure, examples: [] }));
  }

  /** The failure groups of a run's entry rows, cap and examples applied. */
  private async groupEntries(run: string, examples: boolean): Promise<PlacedFailure[]> {
    const c = this.c;
    const subject = [c.code, c.pageType, c.field, c.handler, c.status, c.reason, c.causeCode].join(", ");
    // One statement, so the groups and their first pages are read from one snapshot.
    const ranked = await this.rows(
      new SqlFragments()
        .text(
          `SELECT * FROM (SELECT ${subject}, ${c.url}, ${c.urlKey}, ${c.referrer}, ${c.linkText}, ${c.message}, ${c.data}, ${c.createdAt}, ` +
            `ROW_NUMBER() OVER (PARTITION BY ${subject} ORDER BY ${c.createdAt}, ${c.urlKey}) AS rn, ` +
            `COUNT(*) OVER (PARTITION BY ${subject}) AS n, MIN(${c.createdAt}) OVER (PARTITION BY ${subject}) AS first_at ` +
            `FROM ${this.t} WHERE ${c.rowKind} = ${KIND.entry} AND ${c.runId} = `,
        )
        .value(run)
        .text(` AND ${c.code} IS NOT NULL) ranked WHERE rn <= `)
        .value(examples ? FAILURE_EXAMPLE_LIMIT : 1),
    );
    const counted = ranked.filter((row) => integer(row.rn) === 1);
    const subjectOfRow = (row: Row) => ({
      pageType: textOrNull(row[COLUMNS.pageType]),
      field: textOrNull(row[COLUMNS.field]),
      handler: textOrNull(row[COLUMNS.handler]),
      status: integerOrNull(row[COLUMNS.status]),
      reason: textOrNull(row[COLUMNS.reason]),
      causeCode: textOrNull(row[COLUMNS.causeCode]),
    });
    const groups: CountedGroup[] = counted.map((row) => ({
      code: text(row[COLUMNS.code]),
      subject: subjectOfRow(row),
      pages: integer(row.n),
      firstAt: readTimestampColumn(row.first_at).getTime(),
    }));
    const firsts: RankedExample[] = ranked.map((row) => ({
      code: text(row[COLUMNS.code]),
      subject: subjectOfRow(row),
      settledAt: readTimestampColumn(row[COLUMNS.createdAt]).getTime(),
      urlKey: text(row[COLUMNS.urlKey]),
      example: {
        url: text(row[COLUMNS.url]),
        referrer: textOrNull(row[COLUMNS.referrer]),
        pageType: textOrNull(row[COLUMNS.pageType]),
        linkText: textOrNull(row[COLUMNS.linkText]),
        displayMessage: textOrNull(row[COLUMNS.message]),
        data: json(row[COLUMNS.data]),
      },
    }));
    return placeFailures(groups, firsts, FAILURE_GROUP_LIMIT, examples ? FAILURE_EXAMPLE_LIMIT : 1);
  }

  private async recordedFailures(run: string): Promise<PlacedFailure[]> {
    const c = this.c;
    const rows = await this.rows(
      new SqlFragments().text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.failure} AND ${c.runId} = `).value(run),
    );
    const placed = rows.map((row) => ({
      firstAt: timestampMillis(instant(row[COLUMNS.createdAt])),
      failure: {
        code: text(row[COLUMNS.code]),
        pageType: textOrNull(row[COLUMNS.pageType]),
        field: textOrNull(row[COLUMNS.field]),
        handler: textOrNull(row[COLUMNS.handler]),
        status: integerOrNull(row[COLUMNS.status]),
        reason: textOrNull(row[COLUMNS.reason]),
        causeCode: textOrNull(row[COLUMNS.causeCode]),
        pages: integer(row[COLUMNS.pages]),
        data: json(row[COLUMNS.data]),
        examples: json(row[COLUMNS.doc]) as unknown as RunFailure["examples"],
      },
    }));
    return placed.sort((a, b) => compareGroups(placement(a), placement(b)));
  }

  async finishRun(request: FinishRun): Promise<RunRecord | undefined> {
    const c = this.c;
    const now = await this.nowAt();
    const [finished] = await this.rows(
      new SqlFragments()
        .text(`UPDATE ${this.t} SET ${c.state} = 'finished', ${c.outcome} = `)
        .value(request.outcome)
        .text(`, ${c.reason} = `)
        .value(request.reason)
        .text(`, ${c.finishedAt} = `)
        .append(now)
        .text(` WHERE ${c.rowKind} = ${KIND.run} AND ${c.publicId} = `)
        .value(request.run)
        .text(` AND ${c.siteId} = `)
        .value(request.site)
        .text(` AND ${c.crawler} = `)
        .value(request.crawler)
        .text(` AND ${c.state} = 'running' RETURNING ${c.id}`),
    );
    if (!finished) return undefined;
    const counts = await this.countEntries(request.run);
    const set = new SqlFragments().text(`UPDATE ${this.t} SET `);
    (Object.keys(COUNT_COLUMNS) as (keyof RunCounts)[]).forEach((name, index) => {
      set.text(`${index > 0 ? ", " : ""}${c[name]} = `).value(counts[name]);
    });
    const [row] = await this.rows(set.text(` WHERE ${c.id} = `).value(finished[COLUMNS.id]).text(` RETURNING ${this.all}`));
    if (!row) throw new Error(`Run '${request.run}' vanished while it was finished.`);
    const groups = await this.groupEntries(request.run, true);
    const finishedAt = await this.now();
    const ofRun = request.failures.map((failure) => ({
      firstAt: timestampMillis(finishedAt),
      failure: {
        code: failure.code,
        pageType: failure.subject?.pageType ?? null,
        field: failure.subject?.field ?? null,
        handler: failure.subject?.handler ?? null,
        status: failure.subject?.status ?? null,
        reason: failure.subject?.reason ?? null,
        causeCode: failure.subject?.causeCode ?? null,
        pages: 0,
        data: failure.data,
        examples: [],
      } satisfies RunFailure,
    }));
    await this.recordFailures(request, [...groups, ...ofRun]);
    return runFromRow(row);
  }

  private async recordFailures(request: FinishRun, failures: readonly PlacedFailure[]): Promise<void> {
    const c = this.c;
    for (const placed of failures) {
      const failure = placed.failure;
      const subject = subjectOf(failure);
      const firstAt = celTimestamp(0n, BigInt(placed.firstAt) * NANOS_PER_MILLI);
      if (!isCelTimestamp(firstAt)) throw new RangeError(`A failure group's first instant is outside a timestamp's range.`);
      await this.exec(
        new SqlFragments()
          .text(
            `INSERT INTO ${this.t} (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.runId}, ${c.code}, ${c.pageType}, ` +
              `${c.field}, ${c.handler}, ${c.status}, ${c.reason}, ${c.causeCode}, ${c.pages}, ${c.data}, ${c.doc}, ${c.createdAt}) VALUES (`,
          )
          .value(await this.newId())
          .text(`, ${KIND.failure}, `)
          .value(request.crawler)
          .text(", ")
          .value(request.site)
          .text(", ")
          .value(request.run)
          .text(", ")
          .value(failure.code)
          .text(", ")
          .value(subject.pageType)
          .text(", ")
          .value(subject.field)
          .text(", ")
          .value(subject.handler)
          .text(", ")
          .value(subject.status)
          .text(", ")
          .value(subject.reason)
          .text(", ")
          .value(subject.causeCode)
          .text(", ")
          .value(failure.pages)
          .text(", ")
          .value(JSON.stringify(failure.data))
          .text(", ")
          .value(JSON.stringify(failure.examples))
          .text(", ")
          .append(this.at(firstAt))
          .text(")"),
      );
    }
  }

  async pruneRuns(request: { crawler: string; site: string; keep: number }): Promise<number> {
    const c = this.c;
    const finished = await this.rows(
      new SqlFragments()
        .text(`SELECT ${c.publicId} AS run `)
        .append(this.runRows(request.crawler, request.site))
        .text(` AND ${c.state} <> 'running' ORDER BY ${c.startedAt} DESC, ${c.publicId} DESC`),
    );
    const pruned = finished.slice(Math.max(0, request.keep)).map((row) => text(row.run));
    for (const runs of chunked(pruned, IN_CHUNK)) {
      for (const kind of [KIND.entry, KIND.fetch, KIND.failure]) {
        await this.exec(new SqlFragments().text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${kind} AND ${c.runId} IN (`).valueList(runs, ", ").text(")"));
      }
      await this.exec(
        new SqlFragments()
          .text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${KIND.file} AND ${c.siteId} = `)
          .value(request.site)
          .text(` AND ${c.runId} IN (`)
          .valueList(runs, ", ")
          .text(")"),
      );
      await this.exec(
        new SqlFragments()
          .text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${KIND.run} AND ${c.siteId} = `)
          .value(request.site)
          .text(` AND ${c.publicId} IN (`)
          .valueList(runs, ", ")
          .text(")"),
      );
    }
    return pruned.length;
  }

  // -------------------------------------------------------------- entries

  async settleEntry(entry: EntrySettlement): Promise<boolean> {
    const c = this.c;
    const failure = entry.failure;
    const now = await this.nowAt();
    const int = (value: number | null) => new SqlFragments().text("CAST(").value(value).text(" AS INTEGER)");
    const columns = [
      c.id, c.rowKind, c.crawler, c.siteId, c.runId, c.urlKey, c.attempt, c.url, c.outcome,
      ...ENTRY_COUNT_KEYS.map((key) => c[key]),
      c.code, c.pageType, c.field, c.handler, c.status, c.reason, c.causeCode, c.referrer, c.linkText, c.message, c.data,
      c.createdAt, c.updatedAt,
    ];
    const statement = new SqlFragments()
      .text(`INSERT INTO ${this.t} AS cur (${columns.join(", ")}) SELECT `)
      .value(await this.newId())
      .text(`, ${KIND.entry}, `)
      .value(entry.crawler)
      .text(", ")
      .value(entry.site)
      .text(", ")
      .value(entry.run)
      .text(", ")
      .value(entry.urlKey)
      .text(", ")
      .append(int(entry.attempt))
      .text(", ")
      .value(entry.url)
      .text(", ")
      .value(entry.outcome);
    for (const key of ENTRY_COUNT_KEYS) statement.text(", ").append(int(entry.counts[key]));
    statement
      .text(", ")
      .value(failure?.code ?? null)
      .text(", ")
      .value(failure?.pageType ?? null)
      .text(", ")
      .value(failure?.field ?? null)
      .text(", ")
      .value(failure?.handler ?? null)
      .text(", ")
      .append(int(failure?.status ?? null))
      .text(", ")
      .value(failure?.reason ?? null)
      .text(", ")
      .value(failure?.causeCode ?? null)
      .text(", ")
      .value(failure?.referrer ?? null)
      .text(", ")
      .value(failure?.linkText ?? null)
      .text(", ")
      .value(failure?.displayMessage ?? null)
      .text(", ")
      .value(failure ? JSON.stringify(failure.data) : null)
      .text(", ")
      .append(now)
      .text(", ")
      .append(now)
      .text(` WHERE EXISTS (SELECT 1 FROM ${this.t} s WHERE s.${c.rowKind} = ${KIND.site} AND s.${c.crawler} = `)
      .value(entry.crawler)
      .text(` AND s.${c.publicId} = `)
      .value(entry.site)
      .text(` AND s.${c.runId} = `)
      .value(entry.run)
      .text(`) ON CONFLICT (${c.runId}, ${c.urlKey}) WHERE ${c.rowKind} = ${KIND.entry} DO UPDATE SET `);
    const replaced = [
      c.attempt, c.url, c.outcome, ...ENTRY_COUNT_KEYS.map((key) => c[key]),
      c.code, c.pageType, c.field, c.handler, c.status, c.reason, c.causeCode, c.referrer, c.linkText, c.message, c.data, c.updatedAt,
    ];
    statement.text(replaced.map((column) => `${column} = excluded.${column}`).join(", "));
    statement.text(` WHERE cur.${c.attempt} <= excluded.${c.attempt} RETURNING ${c.id}`);
    return (await this.rows(statement)).length > 0;
  }

  private int(value: number): SqlFragments {
    return new SqlFragments().text("CAST(").value(value).text(" AS INTEGER)");
  }

  /** The site row still holds `run`: the guard every take and every settlement is written under. */
  private holdsRun(crawler: string, site: string, run: string, alias: string): SqlFragments {
    const c = this.c;
    return new SqlFragments()
      .text(`EXISTS (SELECT 1 FROM ${this.t} ${alias} WHERE ${alias}.${c.rowKind} = ${KIND.site} AND ${alias}.${c.crawler} = `)
      .value(crawler)
      .text(` AND ${alias}.${c.publicId} = `)
      .value(site)
      .text(` AND ${alias}.${c.runId} = `)
      .value(run)
      .text(")");
  }

  /** Counts one more take on the run row while fewer than `max` are taken; whether it did. */
  private async countTake(
    column: string,
    request: { crawler: string; site: string; run: string; max: number },
    extra?: SqlFragments,
  ): Promise<boolean> {
    const c = this.c;
    const statement = new SqlFragments()
      .text(`UPDATE ${this.t} SET ${column} = COALESCE(${column}, 0) + 1 WHERE ${c.rowKind} = ${KIND.run} AND ${c.crawler} = `)
      .value(request.crawler)
      .text(` AND ${c.siteId} = `)
      .value(request.site)
      .text(` AND ${c.publicId} = `)
      .value(request.run)
      .text(` AND COALESCE(${column}, 0) < `)
      .append(this.int(request.max))
      .text(" AND ")
      .append(this.holdsRun(request.crawler, request.site, request.run, "s"));
    if (extra) statement.text(" AND ").append(extra);
    statement.text(` RETURNING ${c.id}`);
    return (await this.rows(statement)).length > 0;
  }

  private async stillHolds(crawler: string, site: string, run: string): Promise<boolean> {
    const rows = await this.rows(new SqlFragments().text("SELECT 1 AS held WHERE ").append(this.holdsRun(crawler, site, run, "s")));
    return rows.length > 0;
  }

  async takeFilterCall(request: { crawler: string; site: string; run: string; max: number }): Promise<boolean | undefined> {
    if (await this.countTake(this.c.filterCallsTaken, request)) return true;
    return (await this.stillHolds(request.crawler, request.site, request.run)) ? false : undefined;
  }

  async takeFetch(request: { crawler: string; site: string; run: string; urlKey: string; attempt: number; max: number }): Promise<boolean | undefined> {
    const c = this.c;
    // The counter is taken before the marker, so a crash between them takes again and under-spends, never over-spends.
    const unmarked = new SqlFragments()
      .text(`NOT EXISTS (SELECT 1 FROM ${this.t} f WHERE f.${c.rowKind} = ${KIND.fetch} AND f.${c.runId} = `)
      .value(request.run)
      .text(` AND f.${c.urlKey} = `)
      .value(request.urlKey)
      .text(` AND f.${c.attempt} >= `)
      .append(this.int(request.attempt))
      .text(")");
    if (await this.countTake(c.fetchesTaken, request, unmarked)) {
      const now = await this.nowAt();
      await this.exec(
        new SqlFragments()
          .text(
            `INSERT INTO ${this.t} AS cur (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.runId}, ${c.urlKey}, ${c.attempt}, ` +
              `${c.createdAt}, ${c.updatedAt}) SELECT `,
          )
          .value(await this.newId())
          .text(`, ${KIND.fetch}, `)
          .value(request.crawler)
          .text(", ")
          .value(request.site)
          .text(", ")
          .value(request.run)
          .text(", ")
          .value(request.urlKey)
          .text(", ")
          .append(this.int(request.attempt))
          .text(", ")
          .append(now)
          .text(", ")
          .append(now)
          .text(" WHERE ")
          .append(this.holdsRun(request.crawler, request.site, request.run, "s"))
          .text(
            ` ON CONFLICT (${c.runId}, ${c.urlKey}) WHERE ${c.rowKind} = ${KIND.fetch} DO UPDATE SET ` +
              `${c.attempt} = excluded.${c.attempt}, ${c.updatedAt} = excluded.${c.updatedAt} WHERE cur.${c.attempt} < excluded.${c.attempt}`,
          ),
      );
      return true;
    }
    const [marker] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${c.attempt} AS attempt FROM ${this.t} WHERE ${c.rowKind} = ${KIND.fetch} AND ${c.runId} = `)
        .value(request.run)
        .text(` AND ${c.urlKey} = `)
        .value(request.urlKey),
    );
    if (marker && integer(marker.attempt) >= request.attempt) return true;
    return (await this.stillHolds(request.crawler, request.site, request.run)) ? false : undefined;
  }

  async sweepEntries(request: { crawler: string; limit: number }): Promise<{ deleted: number; more: boolean }> {
    const c = this.c;
    let remaining = request.limit;
    let deleted = 0;
    for (let visited = 0; visited < SWEEP_RUNS && remaining > 0; visited++) {
      const [next] = await this.rows(
        new SqlFragments()
          .text(`SELECT ${c.publicId} AS run FROM ${this.t} WHERE ${c.rowKind} = ${KIND.run} AND ${c.crawler} = `)
          .value(request.crawler)
          .text(` AND ${c.state} = 'finished' ORDER BY ${c.startedAt} LIMIT 1`),
      );
      if (!next) return { deleted, more: false };
      const run = text(next.run);
      let gone = 0;
      let exhausted = true;
      for (const kind of [KIND.entry, KIND.fetch]) {
        const left = remaining - gone;
        if (left <= 0) {
          exhausted = false;
          break;
        }
        const removed = await this.rows(
          new SqlFragments()
            .text(`DELETE FROM ${this.t} WHERE ${c.id} IN (SELECT ${c.id} FROM ${this.t} WHERE ${c.rowKind} = ${kind} AND ${c.runId} = `)
            .value(run)
            .text(" LIMIT ")
            .value(left)
            .text(` ${this.schema.skipLockedClause()}) RETURNING ${c.id}`),
        );
        gone += removed.length;
        if (removed.length >= left) {
          exhausted = false;
          break;
        }
      }
      deleted += gone;
      if (exhausted) {
        await this.exec(
          new SqlFragments()
            .text(`UPDATE ${this.t} SET ${c.state} = 'swept' WHERE ${c.rowKind} = ${KIND.run} AND ${c.publicId} = `)
            .value(run)
            .text(` AND ${c.state} = 'finished'`),
        );
      }
      remaining -= gone;
    }
    const [left] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${c.publicId} AS run FROM ${this.t} WHERE ${c.rowKind} = ${KIND.run} AND ${c.crawler} = `)
        .value(request.crawler)
        .text(` AND ${c.state} = 'finished' LIMIT 1`),
    );
    return { deleted, more: left !== undefined };
  }

  // ---------------------------------------------------------------- files

  async upsertFile(sighting: FileSighting): Promise<FileUpsert | undefined> {
    const c = this.c;
    const now = await this.nowAt();
    const same = (column: string) => `(cur.${column} = excluded.${column} OR (cur.${column} IS NULL AND excluded.${column} IS NULL))`;
    const statement = new SqlFragments()
      .text(
        `INSERT INTO ${this.t} AS cur (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.siteId}, ${c.urlKey}, ${c.url}, ${c.mediaType}, ` +
          `${c.size}, ${c.fileName}, ${c.lastModified}, ${c.etag}, ${c.referrer}, ${c.doc}, ${c.firstSeenAt}, ${c.lastSeenAt}, ` +
          `${c.runId}, ${c.firstRunId}, ${c.changedAt}, ${c.goneAt}, ${c.createdAt}, ${c.updatedAt}) SELECT `,
      )
      .value(await this.newId())
      .text(`, ${KIND.file}, `)
      .value(sighting.crawler)
      .text(", ")
      .value(sighting.site)
      .text(", ")
      .value(sighting.urlKey)
      .text(", ")
      .value(sighting.url)
      .text(", ")
      .value(sighting.mediaType)
      .text(", ")
      .text("CAST(")
      .value(sighting.size)
      .text(" AS BIGINT), ")
      .value(sighting.fileName)
      .text(", ");
    if (sighting.lastModified === null) statement.text("NULL");
    else statement.append(this.at(sighting.lastModified));
    statement
      .text(", ")
      .value(sighting.etag)
      .text(", ")
      .value(sighting.referrer)
      .text(", ")
      .value(JSON.stringify({ link: sighting.link }))
      .text(", ")
      .append(now)
      .text(", ")
      .append(now)
      .text(", ")
      .value(sighting.run)
      .text(", ")
      .value(sighting.run)
      .text(", ")
      .append(now)
      .text(", ");
    if (sighting.response === "gone") statement.append(now);
    else statement.text("NULL");
    statement
      .text(", ")
      .append(now)
      .text(", ")
      .append(now)
      .text(` WHERE EXISTS (SELECT 1 FROM ${this.t} s WHERE s.${c.rowKind} = ${KIND.site} AND s.${c.crawler} = `)
      .value(sighting.crawler)
      .text(` AND s.${c.publicId} = `)
      .value(sighting.site)
      .text(` AND s.${c.runId} = `)
      .value(sighting.run)
      .text(
        `) ON CONFLICT (${c.siteId}, ${c.urlKey}) WHERE ${c.rowKind} = ${KIND.file} DO UPDATE SET ` +
          `${c.lastSeenAt} = excluded.${c.lastSeenAt}, ${c.runId} = excluded.${c.runId}, ${c.updatedAt} = excluded.${c.updatedAt}`,
      );
    switch (sighting.response) {
      case "fetched": {
        const taken = [c.url, c.mediaType, c.size, c.fileName, c.lastModified, c.etag, c.referrer, c.doc];
        statement.text(
          `, ${taken.map((column) => `${column} = excluded.${column}`).join(", ")}, ${c.goneAt} = NULL, ` +
            `${c.changedAt} = CASE WHEN ${same(c.etag)} AND ${same(c.lastModified)} AND ${same(c.size)} ` +
            `THEN cur.${c.changedAt} ELSE excluded.${c.changedAt} END`,
        );
        break;
      }
      case "notModified":
        statement.text(`, ${c.goneAt} = NULL`);
        break;
      case "gone":
        statement.text(`, ${c.goneAt} = COALESCE(cur.${c.goneAt}, excluded.${c.goneAt})`);
        break;
    }
    statement.text(` RETURNING ${this.all}`);
    const [row] = await this.rows(statement);
    if (!row) return undefined;
    const file = fileFromRow(row);
    return { file, newInRun: file.firstRun === sighting.run };
  }

  private fileFilter(filter: FileFilter): SqlFragments | undefined {
    const c = this.c;
    const statement = new SqlFragments()
      .text(`FROM ${this.t} WHERE ${c.rowKind} = ${KIND.file} AND ${c.siteId} = `)
      .value(filter.site)
      .text(` AND ${c.crawler} = `)
      .value(filter.crawler);
    if (filter.mediaTypes && !filter.mediaTypes.includes("*/*")) {
      if (filter.mediaTypes.length === 0) return undefined;
      const exact = filter.mediaTypes.filter((type) => !type.endsWith("/*"));
      const ranges = filter.mediaTypes.filter((type) => type.endsWith("/*")).map((type) => type.slice(0, -1));
      const terms: SqlFragments[] = [];
      if (exact.length > 0) terms.push(new SqlFragments().text(`${c.mediaType} IN (`).valueList([...new Set(exact)], ", ").text(")"));
      for (const prefix of new Set(ranges)) {
        terms.push(new SqlFragments().text(`SUBSTR(${c.mediaType}, 1, ${[...prefix].length}) = `).value(prefix));
      }
      statement.text(" AND (");
      terms.forEach((term, index) => statement.text(index > 0 ? " OR " : "").append(term));
      statement.text(")");
    }
    if (filter.gone === true) statement.text(` AND ${c.goneAt} IS NOT NULL`);
    if (filter.gone === false) statement.text(` AND ${c.goneAt} IS NULL`);
    return statement;
  }

  // Answering and gone files are two partial indexes, so a page reads each range
  // it needs from its own index; a listing of both merges the two ranges' pages.
  async files(query: FilePage): Promise<StoredFile[]> {
    const c = this.c;
    if (query.gone !== undefined) {
      const range = this.fileRange(query, query.gone);
      return range ? (await this.rows(range)).map(fileFromRow) : [];
    }
    const answering = this.fileRange(query, false);
    const gone = this.fileRange(query, true);
    if (!answering || !gone) return [];
    const statement = new SqlFragments()
      .text("SELECT * FROM (")
      .append(answering)
      .text(") answering UNION ALL SELECT * FROM (")
      .append(gone)
      .text(`) gone ORDER BY ${c.firstSeenAt} DESC, ${c.urlKey} DESC LIMIT `)
      .value(query.limit);
    return (await this.rows(statement)).map(fileFromRow);
  }

  private fileRange(query: FilePage, gone: boolean): SqlFragments | undefined {
    const c = this.c;
    const filter = this.fileFilter({ ...query, gone });
    if (!filter) return undefined;
    const statement = new SqlFragments().text(`SELECT ${this.all} `).append(filter);
    if (query.before) {
      const seen = this.at(query.before.firstSeenAt);
      statement
        .text(` AND (${c.firstSeenAt} < `)
        .append(seen)
        .text(` OR (${c.firstSeenAt} = `)
        .append(seen)
        .text(` AND ${c.urlKey} < `)
        .value(query.before.urlKey)
        .text("))");
    }
    return statement.text(` ORDER BY ${c.firstSeenAt} DESC, ${c.urlKey} DESC LIMIT `).value(query.limit);
  }

  async countFiles(query: FileFilter): Promise<number> {
    const filter = this.fileFilter(query);
    if (!filter) return 0;
    const [row] = await this.rows(new SqlFragments().text("SELECT COUNT(*) AS n ").append(filter));
    return integer(row?.n);
  }

  // ------------------------------------------------------------- catalogs

  async publishCatalog(request: CatalogPublication): Promise<{ catalog: StoredCatalog; written: boolean }> {
    const c = this.c;
    const now = await this.nowAt();
    const [row] = await this.rows(
      new SqlFragments()
        .text(
          `INSERT INTO ${this.t} AS cur (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.digest}, ${c.doc}, ${c.createdAt}, ` +
            `${c.updatedAt}, ${c.expiresAt}) VALUES (`,
        )
        .value(await this.newId())
        .text(`, ${KIND.catalog}, `)
        .value(request.crawler)
        .text(", ")
        .value(request.digest)
        .text(", ")
        .value(JSON.stringify(request.document))
        .text(", ")
        .append(now)
        .text(", ")
        .append(now)
        .text(", ")
        .append(this.at(await this.after(request.lease)))
        .text(
          `) ON CONFLICT (${c.crawler}, ${c.digest}) WHERE ${c.rowKind} = ${KIND.catalog} DO UPDATE SET ` +
            `${c.expiresAt} = excluded.${c.expiresAt}, ${c.updatedAt} = excluded.${c.updatedAt} WHERE cur.${c.expiresAt} < `,
        )
        .append(this.at(await this.after(request.renewBelow)))
        .text(` RETURNING ${this.all}`),
    );
    const observed = await this.now();
    if (row) {
      await this.purgeCatalogs(request.crawler, observed);
      return { catalog: catalogFromRow(row, observed), written: true };
    }
    const [held] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.catalog} AND ${c.crawler} = `)
        .value(request.crawler)
        .text(` AND ${c.digest} = `)
        .value(request.digest),
    );
    if (!held) throw new Error(`Catalog '${request.digest}' of crawler '${request.crawler}' was neither written nor found.`);
    return { catalog: catalogFromRow(held, observed), written: false };
  }

  /**
   * Deletes the crawler's lapsed catalogs last published before its newest live one. With none
   * live nothing is deleted, so the latest published catalog is always kept.
   */
  private async purgeCatalogs(crawler: string, observed: CelTimestamp): Promise<void> {
    const c = this.c;
    const now = this.at(observed);
    await this.exec(
      new SqlFragments()
        .text(`DELETE FROM ${this.t} WHERE ${c.rowKind} = ${KIND.catalog} AND ${c.crawler} = `)
        .value(crawler)
        .text(` AND ${c.expiresAt} <= `)
        .append(now)
        .text(` AND ${c.updatedAt} < (SELECT MAX(${c.updatedAt}) FROM ${this.t} WHERE ${c.rowKind} = ${KIND.catalog} AND ${c.crawler} = `)
        .value(crawler)
        .text(` AND ${c.expiresAt} > `)
        .append(now)
        .text(")"),
    );
  }

  async liveCatalogs(query: { crawler: string }): Promise<StoredCatalog[]> {
    const c = this.c;
    const observed = await this.now();
    const rows = await this.rows(
      new SqlFragments()
        .text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.catalog} AND ${c.crawler} = `)
        .value(query.crawler)
        .text(` AND ${c.expiresAt} > `)
        .append(this.at(observed))
        .text(` ORDER BY ${c.updatedAt} DESC, ${c.digest}`),
    );
    return rows.map((row) => catalogFromRow(row, observed));
  }

  async latestCatalog(query: { crawler: string }): Promise<StoredCatalog | undefined> {
    const c = this.c;
    const [row] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${this.all} FROM ${this.t} WHERE ${c.rowKind} = ${KIND.catalog} AND ${c.crawler} = `)
        .value(query.crawler)
        .text(` ORDER BY ${c.updatedAt} DESC, ${c.digest} LIMIT 1`),
    );
    return row ? catalogFromRow(row, await this.now()) : undefined;
  }

  // ------------------------------------------------------------- requests

  private requestRows(kind: RequestKind, crawler: string): SqlFragments {
    const c = this.c;
    return new SqlFragments().text(`FROM ${this.t} WHERE ${c.rowKind} = ${KIND[kind]} AND ${c.crawler} = `).value(crawler);
  }

  async insertRequest(request: NewRequest): Promise<RequestInsert> {
    const c = this.c;
    const statement = new SqlFragments()
      .text(
        `INSERT INTO ${this.t} (${c.id}, ${c.rowKind}, ${c.crawler}, ${c.publicId}, ${c.name}, ${c.digest}, ${c.doc}, ${c.state}, ` +
          `${c.createdAt}, ${c.createdByKind}, ${c.createdById}) VALUES (`,
      )
      .value(await this.newId())
      .text(`, ${KIND[request.kind]}, `)
      .value(request.crawler)
      .text(", ")
      .value(request.id)
      .text(", ")
      .value(request.name)
      .text(", ")
      .value(request.digest)
      .text(", ")
      .value(JSON.stringify(request.input))
      .text(", 'pending', ")
      .append(await this.nowAt())
      .text(", ")
      .value(request.actor.kind)
      .text(", ")
      .value(request.actor.id)
      .text(")");
    if (request.kind === "proposal") {
      statement.text(` ON CONFLICT (${c.crawler}, ${c.name}) WHERE ${c.rowKind} = ${KIND.proposal} AND ${c.state} IN ('pending', 'running') DO NOTHING`);
    }
    const [row] = await this.rows(statement.text(` RETURNING ${this.all}`));
    if (row) return { status: "created", request: requestFromRow(row) };
    const [running] = await this.rows(
      new SqlFragments()
        .text(`SELECT ${this.all} `)
        .append(this.requestRows(request.kind, request.crawler))
        .text(` AND ${c.name} = `)
        .value(request.name)
        .text(` AND ${c.state} IN ('pending', 'running')`),
    );
    if (!running) throw new Error(`Proposal '${request.id}' was neither stored nor held back by one in progress.`);
    return { status: "inProgress", request: requestFromRow(running) };
  }

  async request(query: { crawler: string; kind: RequestKind; id: string }): Promise<StoredRequest | undefined> {
    const [row] = await this.rows(
      new SqlFragments().text(`SELECT ${this.all} `).append(this.requestRows(query.kind, query.crawler)).text(` AND ${this.c.publicId} = `).value(query.id),
    );
    return row ? requestFromRow(row) : undefined;
  }

  async requests(query: RequestPage): Promise<StoredRequest[]> {
    const c = this.c;
    const statement = new SqlFragments().text(`SELECT ${this.all} `).append(this.requestRows(query.kind, query.crawler));
    if (query.name !== undefined) statement.text(` AND ${c.name} = `).value(query.name);
    if (query.before) {
      const created = this.at(query.before.createdAt);
      statement
        .text(` AND (${c.createdAt} < `)
        .append(created)
        .text(` OR (${c.createdAt} = `)
        .append(created)
        .text(` AND ${c.publicId} < `)
        .value(query.before.id)
        .text("))");
    }
    statement.text(` ORDER BY ${c.createdAt} DESC, ${c.publicId} DESC LIMIT `).value(query.limit);
    return (await this.rows(statement)).map(requestFromRow);
  }

  async countRequests(query: { crawler: string; kind: RequestKind; name?: string }): Promise<number> {
    const statement = new SqlFragments().text("SELECT COUNT(*) AS n ").append(this.requestRows(query.kind, query.crawler));
    if (query.name !== undefined) statement.text(` AND ${this.c.name} = `).value(query.name);
    const [row] = await this.rows(statement);
    return integer(row?.n);
  }

  async claimRequest(request: RequestClaimRequest): Promise<StoredRequest | undefined> {
    const c = this.c;
    const now = await this.nowAt();
    const [row] = await this.rows(
      new SqlFragments()
        .text(`UPDATE ${this.t} SET ${c.state} = 'running', ${c.claimOwner} = `)
        .value(request.owner)
        .text(`, ${c.claimToken} = COALESCE(${c.claimToken}, 0) + 1, ${c.claimUntil} = `)
        .append(this.at(await this.after(request.lease)))
        .text(`, ${c.startedAt} = COALESCE(${c.startedAt}, `)
        .append(now)
        .text(`) WHERE ${c.id} IN (SELECT ${c.id} `)
        .append(this.requestRows(request.kind, request.crawler))
        .text(` AND (${c.state} = 'pending' OR (${c.state} = 'running' AND ${c.claimUntil} <= `)
        .append(now)
        .text(`)) ORDER BY ${c.createdAt}, ${c.publicId} LIMIT 1 ${this.schema.skipLockedClause()}) RETURNING ${this.all}`),
    );
    return row ? requestFromRow(row) : undefined;
  }

  private heldRequest(kind: RequestKind, crawler: string, id: string, token: number): SqlFragments {
    const c = this.c;
    return new SqlFragments()
      .text(` WHERE ${c.rowKind} = ${KIND[kind]} AND ${c.crawler} = `)
      .value(crawler)
      .text(` AND ${c.publicId} = `)
      .value(id)
      .text(` AND ${c.state} = 'running' AND ${c.claimToken} = `)
      .value(token);
  }

  async renewRequest(request: { crawler: string; kind: RequestKind; id: string; token: number; lease: CelDuration }): Promise<boolean> {
    const c = this.c;
    const rows = await this.rows(
      new SqlFragments()
        .text(`UPDATE ${this.t} SET ${c.claimUntil} = `)
        .append(this.at(await this.after(request.lease)))
        .append(this.heldRequest(request.kind, request.crawler, request.id, request.token))
        .text(` RETURNING ${c.id}`),
    );
    return rows.length > 0;
  }

  async finishRequest(request: FinishRequest): Promise<boolean> {
    const c = this.c;
    const rows = await this.rows(
      new SqlFragments()
        .text(`UPDATE ${this.t} SET ${c.state} = `)
        .value(request.state)
        .text(`, ${c.result} = `)
        .value(request.result === null ? null : JSON.stringify(request.result))
        .text(`, ${c.failure} = `)
        .value(request.failure === null ? null : JSON.stringify(request.failure))
        .text(`, ${c.finishedAt} = `)
        .append(await this.nowAt())
        .text(`, ${c.expiresAt} = `)
        .append(this.at(await this.after(request.retention)))
        .text(`, ${c.claimOwner} = NULL, ${c.claimUntil} = NULL`)
        .append(this.heldRequest(request.kind, request.crawler, request.id, request.token))
        .text(` RETURNING ${c.id}`),
    );
    return rows.length > 0;
  }

  async purgeRequests(request: { crawler: string; kind: RequestKind; limit: number }): Promise<number> {
    const c = this.c;
    const rows = await this.rows(
      new SqlFragments()
        .text(`DELETE FROM ${this.t} WHERE ${c.id} IN (SELECT ${c.id} `)
        .append(this.requestRows(request.kind, request.crawler))
        .text(` AND ${c.state} IN ('completed', 'failed') AND ${c.expiresAt} <= `)
        .append(await this.nowAt())
        .text(" LIMIT ")
        .value(request.limit)
        .text(` ${this.schema.skipLockedClause()}) RETURNING ${c.id}`),
    );
    return rows.length;
  }
}

function* chunked<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let index = 0; index < items.length; index += size) yield items.slice(index, index + size);
}
