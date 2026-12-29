import {
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ZoneEntry,
} from "@telorun/sdk";
import { BoundedReadLimit, boundsReads, readInt64Column, SqlFragments, type SqlConnection, type SqlLockSchema } from "@telorun/sql";
import {
  matcherMatches,
  seriesLabelView,
  SCOPE_NAME_LABEL,
  SCOPE_VERSION_LABEL,
  seriesToStore,
  type IngestOutcome,
  type IngestRejection,
  type IngestRequest,
  type ListSeriesRequest,
  type ListSeriesResult,
  type MetricsStore,
  type ReadPointsRequest,
  type ReadPointsResult,
  type SeriesDescriptor,
  type SeriesToStore,
  type SourceLimits,
  type StoredPoint,
  type StoredSeries,
  type StoreSettings,
} from "@telorun/metrics";
import { decodeAttributes, decodePoint, encodeAttributes, encodePoint, type StoredPointBody } from "./point-codec.js";
import { foldPoint } from "./rollup.js";
import {
  nanosFromText,
  nanosText,
  NANOS_PER_MILLI,
  POINT_COLUMNS,
  quotedColumns,
  SERIES_COLUMNS,
  type DeclaredTableHolder,
  type PointColumns,
  type SeriesColumns,
} from "./storage-tables.js";

export type MetricsSchema = SqlLockSchema;

/** Series one lookup names in one `IN (...)`. */
const SERIES_CHUNK = 400;
/** Points one insert writes. */
const INSERT_CHUNK = 100;
/** Series one rollup transaction locks, and raw points it folds. */
const ROLL_SERIES = 100;
const ROLL_POINTS = 2_000;
/** Rows one purge or bit-clearing transaction removes or rewrites. */
const PURGE_BATCH = 500;
/** Transactions one pass runs per tier and step at most; the rest waits for the next pass. */
const BATCHES_PER_PASS = 20;
/** Up to this many tiers, the rows owing a tier are named by their `rolled` values, so a probe seeks rather than scans. */
const ENUMERATED_TIERS = 8;

/** A series is active while it holds a raw point this recent; only active series count against `maxSeriesPerMetric`. */
const ACTIVE_WINDOW_MS = 3_600_000;

const MIN_INTERVAL_MS = 1_000;
const MAX_INTERVAL_MS = 60_000;

/** What one purge transaction removed from one tier, announced as `Metrics.PointsPurged`. */
export interface PurgeReport {
  /** `raw`, or the tier's resolution spelled as a duration (`5m`). */
  tier: string;
  points: number;
  /** The cut-off, in milliseconds since the epoch. */
  beforeMs: number;
}

interface SeriesRow {
  digest: string;
  name: string;
  scope_name: string;
  scope_version: string | null;
  job: string;
  instance: string;
  attributes: string;
  unit: string;
  description: string;
  metric_type: SeriesDescriptor["type"];
  temporality: string | null;
  is_monotonic: unknown;
}

/** Runs one statement of a read. */
type ReadStatement = <T>(statement: SqlFragments) => Promise<T[]>;

/** A statement of a bounded read ran past what was left of the read's time. */
class ReadTimedOut extends Error {}

interface Series {
  digest: string;
  descriptor: SeriesDescriptor;
}

interface Segment {
  tier: number;
  startNanos: bigint;
  endNanos: bigint;
}

/** The raw points of one series falling in one bucket of a tier. */
interface Bucket {
  series: string;
  endMs: number;
  bodies: StoredPointBody[];
}

function bucketKey(series: string, endNanosText: string): string {
  return `${series}\u0000${endNanosText}`;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

function nanosOfMs(ms: number): bigint {
  return BigInt(Math.trunc(ms)) * NANOS_PER_MILLI;
}

/** A duration in whole milliseconds spelled in the largest unit that divides it. */
export function durationLabel(ms: number): string {
  for (const [unit, size] of [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1_000]] as const) {
    if (ms % size === 0) return `${ms / size}${unit}`;
  }
  return `${ms}ms`;
}

/**
 * The metrics store over two tables of the application's own database — the
 * `Metrics.Store` contract of `modules/metrics`, written against the Sql
 * contracts so no statement names an engine. Every instant that decides retention
 * or a rollup is the database's clock.
 *
 * A point is stored as received, in tier 0, keyed by series digest and instant, so
 * a re-sent batch stores nothing twice. Maintenance rolls tier-0 points into the
 * declared coarser tiers and purges what has outlived its retention, in bounded
 * batches of due work found by index, passing over rows another replica holds.
 */
export class SqlMetricsStore implements MetricsStore, ResourceInstance {
  private readonly series: string;
  private readonly points: string;
  private readonly s: SeriesColumns;
  private readonly p: PointColumns;
  private readonly tiers: StoreSettings["downsampling"][number][];
  /** `MetricsBoundedReadSource`, offered only over a connection that can end a read. */
  readonly readPointsWithin?: (request: ReadPointsRequest, timeoutMs: number, ctx?: InvokeContext) => Promise<ReadPointsResult>;
  readonly listSeriesWithin?: (request: ListSeriesRequest, timeoutMs: number, ctx?: InvokeContext) => Promise<ListSeriesResult>;

  constructor(
    readonly describe: string,
    private readonly ctx: ResourceContext,
    private readonly connection: SqlConnection,
    private readonly schema: MetricsSchema,
    seriesTable: DeclaredTableHolder,
    pointTable: DeclaredTableHolder,
    private readonly storeSettings: StoreSettings,
    private readonly sourceLimits: SourceLimits,
  ) {
    const dialect = connection.dialect;
    this.s = quotedColumns(describe, "series", seriesTable.declaration, dialect, SERIES_COLUMNS);
    this.p = quotedColumns(describe, "points", pointTable.declaration, dialect, POINT_COLUMNS);
    this.series = schema.qualifiedTableName(seriesTable.declaration);
    this.points = schema.qualifiedTableName(pointTable.declaration);
    this.tiers = [...storeSettings.downsampling].sort((a, b) => a.resolutionMs - b.resolutionMs);
    const seen = new Set<number>();
    for (const tier of this.tiers) {
      if (seen.has(tier.resolutionMs)) {
        throw new Error(`${describe}: two downsampling tiers share the resolution ${durationLabel(tier.resolutionMs)}.`);
      }
      seen.add(tier.resolutionMs);
    }
    if (this.tiers.length > 30) throw new Error(`${describe}: at most 30 downsampling tiers are supported.`);
    if (!boundsReads(connection)) return;
    const bounded = async <T extends { series: unknown[] }>(
      timeoutMs: number,
      ctx: InvokeContext | undefined,
      read: (run: ReadStatement) => Promise<T>,
    ): Promise<T | { series: never[]; exceeded: "duration" }> => {
      const limit = new BoundedReadLimit(this.ctx.clock, timeoutMs, ctx);
      try {
        return await read(async <R>(statement: SqlFragments) => {
          const result = await connection.executeBoundedRead<R>(statement, limit.remainingMs(), ctx);
          if (result.timedOut) throw new ReadTimedOut();
          return result.rows;
        });
      } catch (error) {
        if (error instanceof ReadTimedOut) return { series: [], exceeded: "duration" };
        throw error;
      }
    };
    this.readPointsWithin = (request, timeoutMs, ctx) => bounded(timeoutMs, ctx, (run) => this.pointsOf(request, run));
    this.listSeriesWithin = (request, timeoutMs, ctx) => bounded(timeoutMs, ctx, (run) => this.seriesOf(request, run));
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  limits(): SourceLimits {
    return this.sourceLimits;
  }

  settings(): StoreSettings {
    return this.storeSettings;
  }

  // ----------------------------------------------------------------- ingest

  async ingest(request: IngestRequest, ctx?: InvokeContext): Promise<IngestOutcome> {
    const pending = seriesToStore(request);
    const outcome: IngestOutcome = { accepted: 0, duplicates: 0, rejected: [] };
    if (pending.length === 0) return outcome;
    const zone = this.ownZone();
    return this.connection.runInTransaction(async (bind) => {
      bind(zone);
      const admitted = await this.admit(pending, outcome.rejected, zone, ctx);
      await this.upsertSeries(admitted, zone, ctx);
      const stored = await this.insertPoints(admitted, zone, ctx);
      outcome.accepted = stored.accepted;
      outcome.duplicates = stored.attempted - stored.accepted;
      return outcome;
    });
  }

  /** The series that fit `maxSeriesPerMetric`; the rest are reported rejected. */
  private async admit(
    pending: SeriesToStore[],
    rejected: IngestRejection[],
    zone: ZoneEntry,
    ctx: InvokeContext | undefined,
  ): Promise<SeriesToStore[]> {
    const limit = this.storeSettings.maxSeriesPerMetric;
    if (limit <= 0) return pending;
    const known = new Set<string>();
    for (const chunk of chunked(pending, SERIES_CHUNK)) {
      const found = await this.statement<{ digest: string }>(
        new SqlFragments()
          .text(`SELECT ${this.s.digest} AS digest FROM ${this.series} WHERE ${this.s.digest} IN (`)
          .valueList(chunk.map((entry) => entry.digest), ", ")
          .text(")"),
        zone,
        ctx,
      );
      for (const row of found.rows) known.add(row.digest);
    }
    const held = new Map<string, number>();
    const admitted: SeriesToStore[] = [];
    for (const entry of pending) {
      if (known.has(entry.digest)) {
        admitted.push(entry);
        continue;
      }
      const name = entry.descriptor.name;
      if (!held.has(name)) held.set(name, await this.activeSeriesOf(name, zone, ctx));
      if (held.get(name)! >= limit) {
        rejected.push({
          name,
          scope: entry.descriptor.scope,
          job: entry.descriptor.job,
          instance: entry.descriptor.instance,
          attributes: entry.descriptor.attributes,
          points: entry.points.length,
          reason: "series_limit",
        });
        continue;
      }
      held.set(name, held.get(name)! + 1);
      admitted.push(entry);
    }
    return admitted;
  }

  /** The series of `name` with a raw point in the last hour, on the database's clock. */
  private async activeSeriesOf(name: string, zone: ZoneEntry, ctx: InvokeContext | undefined): Promise<number> {
    const { s, p } = this;
    const since = (await this.nowMs(zone, ctx)) - ACTIVE_WINDOW_MS;
    const result = await this.statement<{ n: unknown }>(
      new SqlFragments()
        .text(
          `SELECT COUNT(*) AS n FROM ${this.series} AS live WHERE live.${s.name} = `,
        )
        .value(name)
        .text(
          ` AND EXISTS (SELECT 1 FROM ${this.points} AS recent WHERE recent.${p.series} = live.${s.digest} AND recent.${p.tier} = 0 AND recent.${p.timeMs} > `,
        )
        .value(since)
        .text(")"),
      zone,
      ctx,
    );
    return Number(readInt64Column(result.rows[0]?.n ?? 0));
  }

  /**
   * Every admitted series is written or touched, which takes its row lock: a
   * maintenance pass deleting an emptied series and an ingest adding to it
   * therefore meet on the row, and the ingest finds the series gone and writes it
   * again rather than leaving points without one.
   */
  private async upsertSeries(admitted: SeriesToStore[], zone: ZoneEntry, ctx: InvokeContext | undefined): Promise<void> {
    const s = this.s;
    for (const chunk of chunked(admitted, INSERT_CHUNK)) {
      const statement = new SqlFragments().text(
        `INSERT INTO ${this.series} (${s.digest}, ${s.name}, ${s.scopeName}, ${s.scopeVersion}, ${s.job}, ${s.instance}, ${s.attributes}, ` +
          `${s.unit}, ${s.description}, ${s.metricType}, ${s.temporality}, ${s.isMonotonic}, ${s.updatedMs}) VALUES `,
      );
      chunk.forEach((entry, index) => {
        const descriptor = entry.descriptor;
        if (index > 0) statement.text(", ");
        statement
          .text("(")
          .valueList(
            [
              entry.digest,
              descriptor.name,
              descriptor.scope.name,
              descriptor.scope.version ?? null,
              descriptor.job,
              descriptor.instance,
              encodeAttributes(descriptor.attributes),
              descriptor.unit,
              descriptor.description,
              descriptor.type,
              descriptor.temporality ?? null,
              descriptor.isMonotonic === undefined ? null : descriptor.isMonotonic ? 1 : 0,
            ],
            ", ",
          )
          .text(`, ${this.connection.dialect.renderCurrentTimeMillis()})`);
      });
      statement.text(` ON CONFLICT (${s.digest}) DO UPDATE SET ${s.updatedMs} = excluded.${s.updatedMs}`);
      await this.statement(statement, zone, ctx);
    }
  }

  private async insertPoints(
    admitted: SeriesToStore[],
    zone: ZoneEntry,
    ctx: InvokeContext | undefined,
  ): Promise<{ accepted: number; attempted: number }> {
    const p = this.p;
    const rows = admitted.flatMap((entry) => entry.points.map((point) => ({ digest: entry.digest, point })));
    let accepted = 0;
    for (const chunk of chunked(rows, INSERT_CHUNK)) {
      const statement = new SqlFragments().text(
        `INSERT INTO ${this.points} (${p.series}, ${p.tier}, ${p.timeMs}, ${p.timeNanos}, ${p.payload}, ${p.rolled}) VALUES `,
      );
      chunk.forEach(({ digest, point }, index) => {
        if (index > 0) statement.text(", ");
        statement
          .text("(")
          .valueList(
            [
              digest,
              0,
              Number(point.timeUnixNano / NANOS_PER_MILLI),
              nanosText(point.timeUnixNano),
              encodePoint(point),
              0,
            ],
            ", ",
          )
          .text(")");
      });
      statement.text(` ON CONFLICT (${p.series}, ${p.tier}, ${p.timeNanos}) DO NOTHING RETURNING ${p.timeNanos} AS time_nanos`);
      accepted += (await this.statement(statement, zone, ctx)).rows.length;
    }
    return { accepted, attempted: rows.length };
  }

  // ------------------------------------------------------------------ reads

  async readPoints(request: ReadPointsRequest, ctx?: InvokeContext): Promise<ReadPointsResult> {
    return this.pointsOf(request, this.unbounded(ctx));
  }

  private unbounded(ctx: InvokeContext | undefined): ReadStatement {
    return async <T>(statement: SqlFragments) => (await this.statement<T>(statement, undefined, ctx)).rows;
  }

  private async pointsOf(request: ReadPointsRequest, run: ReadStatement): Promise<ReadPointsResult> {
    const matched = await this.matchSeries(request, run);
    const segments = await this.segmentsFor(request, run);
    const found = new Map<string, StoredSeries>();
    let total = 0;
    for (const segment of segments) {
      for (const chunk of chunked(matched, SERIES_CHUNK)) {
        const byDigest = new Map(chunk.map((entry) => [entry.digest, entry]));
        const room = request.maxPoints - total;
        const rows = await run<{ series: string; time_nanos: string; payload: string }>(
          this.windowOf(chunk, segment, true)
            .text(` ORDER BY ${this.p.series}, ${this.p.timeNanos} LIMIT `)
            .value(room + 1),
        );
        if (rows.length > room) return { series: [...found.values()], exceeded: "points" };
        for (const row of rows) {
          let held = found.get(row.series);
          if (!held) {
            if (found.size >= request.maxSeries) return { series: [...found.values()], exceeded: "series" };
            held = { ...byDigest.get(row.series)!.descriptor, points: [] };
            found.set(row.series, held);
          }
          held.points.push(this.pointOf(row, segment.tier, held.attributes));
        }
        total += rows.length;
      }
    }
    return { series: [...found.values()] };
  }

  async listSeries(request: ListSeriesRequest, ctx?: InvokeContext): Promise<ListSeriesResult> {
    return this.seriesOf(request, this.unbounded(ctx));
  }

  private async seriesOf(request: ListSeriesRequest, run: ReadStatement): Promise<ListSeriesResult> {
    const matched = await this.matchSeries(request, run);
    const segments = await this.segmentsFor(request, run);
    const present = new Set<string>();
    for (const segment of segments) {
      for (const chunk of chunked(matched, SERIES_CHUNK)) {
        const rows = await run<{ series: string }>(this.windowOf(chunk, segment, false));
        for (const row of rows) present.add(row.series);
      }
    }
    const series: SeriesDescriptor[] = [];
    for (const entry of matched) {
      if (!present.has(entry.digest)) continue;
      if (series.length >= request.maxSeries) return { series, exceeded: "series" };
      series.push(entry.descriptor);
    }
    return { series };
  }

  /** The select of one tier window over `chunk`'s series: each point's row, or just the series that have one. */
  private windowOf(chunk: Series[], segment: Segment, rows: boolean): SqlFragments {
    const p = this.p;
    const list = rows
      ? `${p.series} AS series, ${p.timeNanos} AS time_nanos, ${p.payload} AS payload`
      : `DISTINCT ${p.series} AS series`;
    return new SqlFragments()
      .text(`SELECT ${list} FROM ${this.points} WHERE ${p.tier} = `)
      .value(segment.tier)
      .text(` AND ${p.series} IN (`)
      .valueList(chunk.map((entry) => entry.digest), ", ")
      .text(`) AND ${p.timeNanos} > `)
      .value(nanosText(segment.startNanos))
      .text(` AND ${p.timeNanos} <= `)
      .value(nanosText(segment.endNanos));
  }

  private pointOf(row: { time_nanos: string; payload: string }, tier: number, attributes: SeriesDescriptor["attributes"]): StoredPoint {
    const body = decodePoint(row.payload);
    delete body.lastTimeUnixNano;
    // A rolled point sits at the end of its bucket, which is the row's own instant.
    if (tier !== 0) body.timeUnixNano = nanosFromText(row.time_nanos);
    return { ...body, attributes } as StoredPoint;
  }

  /** The series a selection names — metrics by name, then the matchers over their label view. */
  private async matchSeries(selection: Pick<ReadPointsRequest, "names" | "matchers">, run: ReadStatement): Promise<Series[]> {
    const s = this.s;
    const out: Series[] = [];
    const names = selection.names;
    if (names && names.length === 0) return out;
    const statement = new SqlFragments().text(
      `SELECT ${s.digest} AS digest, ${s.name} AS name, ${s.scopeName} AS scope_name, ${s.scopeVersion} AS scope_version, ` +
        `${s.job} AS job, ${s.instance} AS instance, ${s.attributes} AS attributes, ${s.unit} AS unit, ${s.description} AS description, ` +
        `${s.metricType} AS metric_type, ${s.temporality} AS temporality, ${s.isMonotonic} AS is_monotonic FROM ${this.series}`,
    );
    const conditions: SqlFragments[] = [];
    if (names) conditions.push(new SqlFragments().text(`${s.name} IN (`).valueList(names, ", ").text(")"));
    // An equality on a label a column holds narrows in SQL; the column's label wins over an
    // attribute of the same name only when set, so an empty column stays a candidate.
    const columns: Record<string, string> = { job: s.job, instance: s.instance, [SCOPE_NAME_LABEL]: s.scopeName, [SCOPE_VERSION_LABEL]: s.scopeVersion };
    for (const matcher of selection.matchers) {
      const column = columns[matcher.label];
      if (matcher.op !== "=" || matcher.value === "" || column === undefined) continue;
      conditions.push(new SqlFragments().text(`(${column} = `).value(matcher.value).text(` OR ${column} = '' OR ${column} IS NULL)`));
    }
    conditions.forEach((condition, index) => statement.text(index === 0 ? " WHERE " : " AND ").append(condition));
    for (const row of await run<SeriesRow>(statement)) {
      const descriptor = this.descriptorOf(row);
      const labels = seriesLabelView(descriptor);
      if (selection.matchers.every((matcher) => matcherMatches(matcher, labels[matcher.label] ?? ""))) {
        out.push({ digest: row.digest, descriptor });
      }
    }
    return out;
  }

  private descriptorOf(row: SeriesRow): SeriesDescriptor {
    const descriptor: SeriesDescriptor = {
      name: row.name,
      scope: { name: row.scope_name, ...(row.scope_version === null ? {} : { version: row.scope_version }) },
      job: row.job,
      instance: row.instance,
      attributes: decodeAttributes(row.attributes),
      unit: row.unit,
      description: row.description,
      type: row.metric_type,
    };
    if (row.temporality === "cumulative" || row.temporality === "delta") descriptor.temporality = row.temporality;
    if (row.is_monotonic !== null && row.is_monotonic !== undefined) {
      descriptor.isMonotonic = Number(readInt64Column(row.is_monotonic)) === 1;
    }
    return descriptor;
  }

  /**
   * The windows of one read, oldest first: raw points where raw retention reaches,
   * and for what is older the finest tier that still holds it — each tier serving
   * the newer part of the rest, the next coarser one what lies beyond its retention.
   */
  private async segmentsFor(
    selection: Pick<ReadPointsRequest, "startUnixNano" | "endUnixNano">,
    run: ReadStatement,
  ): Promise<Segment[]> {
    const [clock] = await run<{ now_ms: unknown }>(this.nowStatement());
    const now = Number(readInt64Column(clock?.now_ms));
    const start = selection.startUnixNano;
    const end = selection.endUnixNano;
    const segments: Segment[] = [];
    const rawLow = nanosOfMs(now - this.storeSettings.retentionMs);
    const rawStart = start > rawLow ? start : rawLow;
    if (end > rawStart) segments.push({ tier: 0, startNanos: rawStart, endNanos: end });
    let remainingEnd = end < rawLow ? end : rawLow;
    for (const tier of this.tiers) {
      if (remainingEnd <= start) break;
      const low = nanosOfMs(now - tier.retentionMs);
      const from = start > low ? start : low;
      if (remainingEnd > from) {
        segments.push({ tier: tier.resolutionMs, startNanos: from, endNanos: remainingEnd });
        remainingEnd = from;
      }
    }
    return segments.reverse();
  }

  // ------------------------------------------------------------ maintenance

  /** How often a pass runs: as often as the shortest window it keeps, within a second to a minute. */
  maintenanceIntervalMs(): number {
    const shortest = Math.min(this.storeSettings.retentionMs, ...this.tiers.map((tier) => tier.resolutionMs));
    return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, shortest));
  }

  /**
   * One maintenance pass, on the database's clock: bits of tiers no longer declared
   * are cleared, each tier rolls the raw points aged into it, then raw points and
   * each tier's points past retention are purged. Due work is found by index probes
   * outside any transaction, so a pass with nothing due writes nothing; each batch
   * is one transaction bound to `zone`, passing over rows another replica holds.
   * `announce` runs inside each purge transaction that removed points, once, and a
   * failure rolls that batch back.
   */
  async maintain(zone: ZoneEntry, announce: (report: PurgeReport) => Promise<void>): Promise<void> {
    // The clock and the probes run outside every transaction, so they must not
    // join the zone the caller holds open around the pass.
    const outside = this.ctx.rootContext();
    const now = await this.nowMs(undefined, outside);
    const full = this.fullMask();
    await this.clearUndeclaredBits(full, zone, outside);
    for (const [index, tier] of this.tiers.entries()) {
      const boundary = Math.floor((now - tier.afterMs) / tier.resolutionMs) * tier.resolutionMs;
      await this.rollTier(index, tier.resolutionMs, boundary, zone, outside);
    }
    await this.purgeTier("raw", 0, full, now - this.storeSettings.retentionMs, zone, outside, announce);
    for (const tier of this.tiers) {
      const cut = now - tier.retentionMs;
      await this.purgeTier(durationLabel(tier.resolutionMs), tier.resolutionMs, 0, cut, zone, outside, announce);
    }
  }

  /** Every declared tier's bit: a raw point holding all of them has been rolled everywhere. */
  private fullMask(): number {
    return 2 ** this.tiers.length - 1;
  }

  /** True when a point row matches `condition`: one bounded index probe, outside any transaction. */
  private async anyRow(condition: SqlFragments, outside: InvokeContext): Promise<boolean> {
    const result = await this.statement(
      new SqlFragments().text(`SELECT ${this.p.seq} AS seq FROM ${this.points} WHERE `).append(condition).text(" LIMIT 1"),
      undefined,
      outside,
    );
    return result.rows.length > 0;
  }

  /** Raw rows holding a bit above `full`, of a tier no longer declared. */
  private undeclaredBits(full: number): SqlFragments {
    return new SqlFragments().text(`${this.p.tier} = 0 AND ${this.p.rolled} > `).value(full);
  }

  private async clearUndeclaredBits(full: number, zone: ZoneEntry, outside: InvokeContext): Promise<void> {
    const p = this.p;
    for (let batch = 0; batch < BATCHES_PER_PASS; batch++) {
      if (!(await this.anyRow(this.undeclaredBits(full), outside))) return;
      const result = await this.connection.runInTransaction(async (bind) => {
        bind(zone);
        return this.statement(
          new SqlFragments()
            .text(`UPDATE ${this.points} SET ${p.rolled} = ${p.rolled} & `)
            .value(full)
            .text(` WHERE ${p.seq} IN (SELECT ${p.seq} FROM ${this.points} WHERE `)
            .append(this.undeclaredBits(full))
            .text(" LIMIT ")
            .value(PURGE_BATCH)
            .text(` ${this.schema.skipLockedClause()})`),
          zone,
        );
      });
      if (this.connection.toRowCount(result) < PURGE_BATCH) return;
    }
  }

  /**
   * Raw rows older than `boundary` not yet rolled into the tier at `index`. With few
   * tiers the `rolled` values missing its bit are listed, so the index seeks each
   * one's time range; past that it reads the range of rows not rolled everywhere.
   */
  private owing(index: number, boundary: number): SqlFragments {
    const p = this.p;
    const bit = 2 ** index;
    const full = this.fullMask();
    const condition = new SqlFragments().text(`${p.tier} = 0 AND `);
    if (this.tiers.length <= ENUMERATED_TIERS) {
      const values: number[] = [];
      for (let value = 0; value < full; value++) if ((value & bit) === 0) values.push(value);
      condition.text(`${p.rolled} IN (`).valueList(values, ", ").text(")");
    } else {
      condition.text(`${p.rolled} < `).value(full).text(` AND (${p.rolled} & `).value(bit).text(") = 0");
    }
    return condition.text(` AND ${p.timeMs} < `).value(boundary);
  }

  private async rollTier(index: number, resolution: number, boundary: number, zone: ZoneEntry, outside: InvokeContext): Promise<void> {
    for (let batch = 0; batch < BATCHES_PER_PASS; batch++) {
      if (!(await this.anyRow(this.owing(index, boundary), outside))) return;
      const more = await this.connection.runInTransaction(async (bind) => {
        bind(zone);
        return this.rollChunk(index, resolution, boundary, zone);
      });
      if (!more) return;
    }
  }

  /**
   * Locks a chunk of the series owing the tier, passing over series another
   * transaction holds — an engine with one writer takes its write lock here — then
   * folds their due raw points into the tier's buckets and marks them rolled. True
   * when the chunk was full, so more may be owed.
   */
  private async rollChunk(index: number, resolution: number, boundary: number, zone: ZoneEntry): Promise<boolean> {
    const { s, p } = this;
    const locked = await this.statement<{ digest: string; metric_type: SeriesDescriptor["type"]; temporality: string | null }>(
      new SqlFragments()
        .text(
          `UPDATE ${this.series} SET ${s.updatedMs} = ${s.updatedMs} WHERE ${s.digest} IN (SELECT ${s.digest} FROM ${this.series} ` +
            `WHERE ${s.digest} IN (SELECT ${p.series} FROM ${this.points} WHERE `,
        )
        .append(this.owing(index, boundary))
        .text(`) ORDER BY ${s.digest} LIMIT `)
        .value(ROLL_SERIES)
        .text(
          ` ${this.schema.skipLockedClause()}) RETURNING ${s.digest} AS digest, ${s.metricType} AS metric_type, ${s.temporality} AS temporality`,
        ),
      zone,
    );
    if (locked.rows.length === 0) return false;
    const descriptors = new Map<string, Pick<SeriesDescriptor, "type" | "temporality">>(
      locked.rows.map((row) => [row.digest, { type: row.metric_type, ...(row.temporality === "delta" ? { temporality: "delta" as const } : {}) }]),
    );
    const bit = 2 ** index;
    const due = await this.statement<{ seq: unknown; series: string; time_ms: unknown; payload: string }>(
      new SqlFragments()
        .text(
          `SELECT ${p.seq} AS seq, ${p.series} AS series, ${p.timeMs} AS time_ms, ${p.payload} AS payload FROM ${this.points} WHERE ${p.series} IN (`,
        )
        .valueList([...descriptors.keys()], ", ")
        .text(`) AND ${p.tier} = 0 AND (${p.rolled} & `)
        .value(bit)
        .text(`) = 0 AND ${p.timeMs} < `)
        .value(boundary)
        .text(` ORDER BY ${p.series}, ${p.timeNanos} LIMIT `)
        .value(ROLL_POINTS),
      zone,
    );
    const buckets = new Map<string, Bucket>();
    for (const row of due.rows) {
      const endMs = (Math.floor(Number(readInt64Column(row.time_ms)) / resolution) + 1) * resolution;
      const key = bucketKey(row.series, nanosText(nanosOfMs(endMs)));
      const bucket = buckets.get(key) ?? { series: row.series, endMs, bodies: [] };
      bucket.bodies.push(decodePoint(row.payload));
      buckets.set(key, bucket);
    }
    await this.writeBuckets(descriptors, resolution, [...buckets.values()], zone);
    for (const chunk of chunked(due.rows.map((row) => Number(readInt64Column(row.seq))), PURGE_BATCH)) {
      await this.statement(
        new SqlFragments()
          .text(`UPDATE ${this.points} SET ${p.rolled} = ${p.rolled} | `)
          .value(bit)
          .text(` WHERE ${p.seq} IN (`)
          .valueList(chunk, ", ")
          .text(")"),
        zone,
      );
    }
    return locked.rows.length === ROLL_SERIES || due.rows.length === ROLL_POINTS;
  }

  /** Folds each bucket's points into the row already there, or a new one, in one read and one upsert per chunk. */
  private async writeBuckets(
    descriptors: Map<string, Pick<SeriesDescriptor, "type" | "temporality">>,
    resolution: number,
    buckets: Bucket[],
    zone: ZoneEntry,
  ): Promise<void> {
    if (buckets.length === 0) return;
    const p = this.p;
    const held = await this.statement<{ series: string; time_nanos: string; payload: string }>(
      new SqlFragments()
        .text(`SELECT ${p.series} AS series, ${p.timeNanos} AS time_nanos, ${p.payload} AS payload FROM ${this.points} WHERE ${p.tier} = `)
        .value(resolution)
        .text(` AND ${p.series} IN (`)
        .valueList([...new Set(buckets.map((bucket) => bucket.series))], ", ")
        .text(`) AND ${p.timeNanos} IN (`)
        .valueList([...new Set(buckets.map((bucket) => nanosText(nanosOfMs(bucket.endMs))))], ", ")
        .text(")"),
      zone,
    );
    const existing = new Map(held.rows.map((row) => [bucketKey(row.series, row.time_nanos), row.payload]));
    const rows = buckets.map((bucket) => {
      const endNanos = nanosOfMs(bucket.endMs);
      const prior = existing.get(bucketKey(bucket.series, nanosText(endNanos)));
      let folded: StoredPointBody | undefined = prior === undefined ? undefined : decodePoint(prior);
      for (const body of bucket.bodies) folded = foldPoint(descriptors.get(bucket.series)!, folded, body);
      const payload = encodePoint({ ...folded!, timeUnixNano: endNanos } as StoredPointBody);
      return [bucket.series, resolution, bucket.endMs, nanosText(endNanos), payload, 0];
    });
    for (const chunk of chunked(rows, INSERT_CHUNK)) {
      const statement = new SqlFragments().text(
        `INSERT INTO ${this.points} (${p.series}, ${p.tier}, ${p.timeMs}, ${p.timeNanos}, ${p.payload}, ${p.rolled}) VALUES `,
      );
      chunk.forEach((values, at) => {
        if (at > 0) statement.text(", ");
        statement.text("(").valueList(values, ", ").text(")");
      });
      statement.text(` ON CONFLICT (${p.series}, ${p.tier}, ${p.timeNanos}) DO UPDATE SET ${p.payload} = excluded.${p.payload}`);
      await this.statement(statement, zone);
    }
  }

  /** Rows of one tier older than `cutMs` that may go: raw ones once `rolled` holds every declared tier's bit, rolled ones (`rolled` 0) at once. */
  private expired(tier: number, rolled: number, cutMs: number): SqlFragments {
    const p = this.p;
    return new SqlFragments()
      .text(`${p.tier} = `)
      .value(tier)
      .text(` AND ${p.rolled} = `)
      .value(rolled)
      .text(` AND ${p.timeMs} < `)
      .value(cutMs);
  }

  /**
   * Purges one tier in batches, each one transaction: the batch's points, then the
   * series it emptied, then one announcement of what it removed, so a failing
   * handler rolls the whole batch back.
   */
  private async purgeTier(
    label: string,
    tier: number,
    rolled: number,
    cutMs: number,
    zone: ZoneEntry,
    outside: InvokeContext,
    announce: (report: PurgeReport) => Promise<void>,
  ): Promise<void> {
    const p = this.p;
    for (let batch = 0; batch < BATCHES_PER_PASS; batch++) {
      if (!(await this.anyRow(this.expired(tier, rolled, cutMs), outside))) return;
      const removed = await this.connection.runInTransaction(async (bind) => {
        bind(zone);
        const deleted = await this.statement<{ series: string }>(
          new SqlFragments()
            .text(`DELETE FROM ${this.points} WHERE ${p.seq} IN (SELECT ${p.seq} FROM ${this.points} WHERE `)
            .append(this.expired(tier, rolled, cutMs))
            .text(" LIMIT ")
            .value(PURGE_BATCH)
            .text(` ${this.schema.skipLockedClause()}) RETURNING ${p.series} AS series`),
          zone,
        );
        await this.dropEmptySeries([...new Set(deleted.rows.map((row) => row.series))], zone);
        if (deleted.rows.length > 0) await announce({ tier: label, points: deleted.rows.length, beforeMs: cutMs });
        return deleted.rows.length;
      });
      if (removed < PURGE_BATCH) return;
    }
  }

  /** Deletes those of `digests` that hold no point, passing over series another transaction holds. */
  private async dropEmptySeries(digests: string[], zone: ZoneEntry): Promise<void> {
    const { s, p } = this;
    for (const chunk of chunked(digests, SERIES_CHUNK)) {
      await this.statement(
        new SqlFragments()
          .text(
            `DELETE FROM ${this.series} WHERE ${s.digest} IN (SELECT gone.${s.digest} FROM ${this.series} AS gone WHERE gone.${s.digest} IN (`,
          )
          .valueList(chunk, ", ")
          .text(
            `) AND NOT EXISTS (SELECT 1 FROM ${this.points} AS held WHERE held.${p.series} = gone.${s.digest}) ${this.schema.skipLockedClause()})`,
          ),
        zone,
      );
    }
  }

  // ---------------------------------------------------------------- helpers

  private async nowMs(zone?: ZoneEntry, ctx?: InvokeContext): Promise<number> {
    const result = await this.statement<{ now_ms: unknown }>(this.nowStatement(), zone, ctx);
    return Number(readInt64Column(result.rows[0]?.now_ms));
  }

  private nowStatement(): SqlFragments {
    return new SqlFragments().text(`SELECT ${this.connection.dialect.renderCurrentTimeMillis()} AS now_ms`);
  }

  /** A zone entry for one transaction of the store's own; fresh each time, since the connection keys its executor on it. */
  private ownZone(): ZoneEntry {
    return { kind: this.ctx.self.ref.kind, provider: this.ctx.self };
  }

  private statement<T = Record<string, unknown>>(statement: SqlFragments, zone?: ZoneEntry, ctx?: InvokeContext) {
    return this.connection.executeTemplate<T>(statement.fragments, statement.boundValues, zone, ctx);
  }
}

/** True for a store that also maintains itself — what `MetricsSql.Maintenance` sweeps. */
export function isMaintainable(value: unknown): value is SqlMetricsStore {
  return typeof (value as SqlMetricsStore | undefined)?.maintain === "function";
}
