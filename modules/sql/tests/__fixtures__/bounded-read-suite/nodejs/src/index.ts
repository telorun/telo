import {
  celTimestampFromMillis,
  createCancellationSource,
  deriveContext,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
} from "@telorun/sdk";
import {
  boundsReads,
  readInt64Column,
  rendersTimeBuckets,
  SqlFragments,
  type SqlBoundedReadConnection,
  type SqlTimeBucketDialect,
} from "@telorun/sql";

const LIMIT_MS = 200;
/** Beyond any read here that is meant to finish. */
const AMPLE_MS = 30_000;

const ENDLESS_COUNT =
  "WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n) SELECT COUNT(*) AS total FROM n";

/** 27 billion pairs, so nothing comes out until the grouping has read them all. */
const largeGroupBy = (rows: SqlFragments) =>
  new SqlFragments()
    .text("WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM n WHERE v < ")
    .append(rows)
    .text(") SELECT a.v % 7 AS bucket, SUM(b.v) AS amount FROM n a CROSS JOIN n b CROSS JOIN n c GROUP BY a.v % 7");

/** An author's SELECT as a source: what `!sql` yields, ending in a comment. */
const derived = (rows: number) => {
  const authored = largeGroupBy(new SqlFragments().value(rows)).text(" HAVING COUNT(*) > ").value(0).text(" -- by week");
  return new SqlFragments()
    .text("SELECT COUNT(*) AS buckets FROM (")
    .append(SqlFragments.fromTemplate({ fragments: authored.fragments, values: authored.boundValues }))
    .text('\n) AS "source"');
};

const limitScenarios = {
  endlessCount: async ({ limited }: Limits) => limited(new SqlFragments().text(ENDLESS_COUNT)),
  largeGroupBy: async ({ limited }: Limits) => limited(largeGroupBy(new SqlFragments().text("3000"))),
  selectSource: async ({ limited }: Limits) => ({
    past: await limited(derived(3000)),
    within: await limited(derived(3), AMPLE_MS),
  }),
  /** No interrupt of an ended read reaches a later one. */
  readsAfterwards: async ({ connection, limited, ctx }: Limits) => {
    const ended = await limited(new SqlFragments().text(ENDLESS_COUNT));
    let answered = 0;
    for (let i = 0; i < 100; i++) {
      const read = await connection.executeBoundedRead<{ v: unknown }>(new SqlFragments().text("SELECT 1 AS v"), AMPLE_MS, ctx);
      if (!read.timedOut && read.rows.length === 1) answered++;
    }
    return { ended, answered };
  },
  /** An engine refuses a write in a bounded read or takes it back; either way none is left. */
  writeNeverLasts: async ({ connection, ctx }: Limits) => {
    await connection
      .executeBoundedRead(new SqlFragments().text("INSERT INTO kept_rows (id) VALUES (99)"), AMPLE_MS, ctx)
      .catch(() => {});
    const left = await connection.execute("SELECT id FROM kept_rows WHERE id = 99", [], undefined, ctx);
    return { left: left.rows.length };
  },
  /** A caller already gone runs nothing. */
  cancelledCaller: async ({ connection, clock, ctx }: Limits) => {
    const source = createCancellationSource(clock);
    source.cancel("the caller left");
    return connection
      .executeBoundedRead(new SqlFragments().text("SELECT 1 AS v"), AMPLE_MS, deriveContext(ctx, { cancellation: source.token }))
      .then(() => "ran", (error: { code?: string }) => error.code);
  },
  /** Counts table `t`, which takes no time once the table can be read; for an engine's own tests. */
  tableRead: async ({ limited }: Limits) => limited(new SqlFragments().text("SELECT COUNT(*) AS total FROM t")),
  spentLimit: async ({ connection, ctx }: Limits) =>
    connection.executeBoundedRead(new SqlFragments().text("SELECT 1 AS v"), 0, ctx),
};

interface Limits {
  readonly connection: SqlBoundedReadConnection;
  readonly clock: ResourceContext["clock"];
  readonly ctx: InvokeContext;
  /** Runs a statement under the suite's limit; `soon` is whether it ended before SQLite's 5 s lock wait would have. */
  limited(statement: SqlFragments, limitMs?: number): Promise<{ timedOut: boolean; rows: unknown[] | null; soon: boolean }>;
}

function boundedConnection(value: unknown, ctx: ResourceContext): SqlBoundedReadConnection {
  return ctx.resolveRef(value as SqlBoundedReadConnection, boundsReads, () => "connection", "Sql.Connection that bounds reads");
}

/** Runs one scenario of the bounded read contract against the connection it names. */
export const Read = {
  async create(resource: { connection: unknown }, resourceCtx: ResourceContext) {
    const connection = boundedConnection(resource.connection, resourceCtx);
    const { clock } = resourceCtx;
    return {
      async invoke(inputs: { scenario: keyof typeof limitScenarios }, ctx: InvokeContext) {
        const answer = await limitScenarios[inputs.scenario]({
          connection,
          clock,
          ctx,
          async limited(statement, limitMs = LIMIT_MS) {
            const startedAt = clock.monotonicNow();
            const read = await connection.executeBoundedRead(statement, limitMs, ctx);
            return { timedOut: read.timedOut, rows: read.timedOut ? null : read.rows, soon: clock.monotonicNow() - startedAt < 4_000 };
          },
        });
        // An integer reaches JSON as text on one driver and a number on the other.
        return { answer: JSON.parse(JSON.stringify(answer), (_, v: unknown) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v)) as unknown };
      },
    };
  },
};

/** Daily boundaries in Europe/Warsaw over the 23-hour day of 29 March 2026. */
const WARSAW_DAYS = ["2026-03-27T23:00:00Z", "2026-03-28T23:00:00Z", "2026-03-29T22:00:00Z", "2026-03-30T22:00:00Z"];

/** One row per id, each instant in a spelling of its own. */
const SPELLED: readonly [id: string, spelling: string | null][] = [
  ["beforeFirst", "2026-03-27T22:59:59.999Z"],
  ["dateOnly", "2026-03-29"],
  ["lastMillisecond", "2026-03-29T21:59:59.999Z"],
  ["noOffset", "2026-03-28 22:59:59"],
  ["nothing", null],
  ["offset", "2026-03-29T01:30:00+01:00"],
  ["onBoundary", "2026-03-29T01:00:00+02:00"],
  ["onFirst", "2026-03-27T23:00:00Z"],
  ["onLast", "2026-03-30T22:00:00Z"],
  ["shortDayEnds", "2026-03-29T22:00:00Z"],
  ["utc", "2026-03-29T00:30:00Z"],
];

const instantAt = (millis: number) => celTimestampFromMillis(millis) as CelTimestamp;
const instant = (text: string) => instantAt(Date.parse(text));

/** The same instant in UTC, for a column that keeps instants rather than spellings. */
const canonical = (spelling: string) =>
  new Date(/T.*(Z|[+-]\d\d:\d\d)$/.test(spelling) ? spelling : `${spelling.replace(" ", "T")}${spelling.length > 10 ? "Z" : "T00:00:00Z"}`).toISOString();

const column = () => new SqlFragments().text('"at"');

/** Places one set of instants, stored in the column type named, and reads them back. */
export const Placement = {
  async create(resource: { connection: unknown; columnType: string }, resourceCtx: ResourceContext) {
    const connection = boundedConnection(resource.connection, resourceCtx);
    if (!rendersTimeBuckets(connection.dialect)) throw new Error("The connection's dialect places no instants in buckets.");
    const dialect: SqlTimeBucketDialect = connection.dialect;
    const spelled = resource.columnType === "text";
    const table = dialect.quoteIdentifier(`instants_${resource.columnType}`);
    return {
      async invoke(_: unknown, ctx: InvokeContext) {
        const read = async (statement: SqlFragments) => {
          const answer = await connection.executeBoundedRead<Record<string, unknown>>(statement, AMPLE_MS, ctx);
          if (answer.timedOut) throw new Error("A read of a dozen rows ran past its limit.");
          return answer.rows;
        };
        const select = (selected: SqlFragments, rest = "") =>
          read(new SqlFragments().text("SELECT ").append(selected).text(` FROM ${table}${rest}`));

        await connection.execute(`CREATE TABLE ${table} (id text NOT NULL, "at" ${resource.columnType})`, [], undefined, ctx);
        for (const [id, spelling] of SPELLED) {
          const row = new SqlFragments().text(`INSERT INTO ${table} (id, "at") VALUES (`).value(id).text(", ")
            .value(spelling === null || spelled ? spelling : canonical(spelling)).text(")");
          await connection.executeTemplate(row.fragments, row.boundValues, undefined, ctx);
        }

        const days = WARSAW_DAYS.map(instant);
        const index = await select(new SqlFragments().text("id, ").append(dialect.renderTimeBucket(column(), days)).text(" AS bucket"), " ORDER BY id");
        // An expression holding a value of its own: what lies nowhere counts into the second day.
        const defaulted = new SqlFragments().text('COALESCE("at", ').value("2026-03-29T12:00:00Z").text(")");
        const grouped = await read(
          new SqlFragments().text("SELECT bucket, COUNT(*) AS total FROM (SELECT ")
            .append(dialect.renderTimeBucket(defaulted, days))
            .text(` AS bucket FROM ${table}) AS "placed" WHERE bucket IS NOT NULL GROUP BY bucket ORDER BY bucket`),
        );
        const minutes = Array.from({ length: 300 }, (_, minute) => instantAt(Date.parse("2026-03-29T00:00:00Z") + minute * 60_000));
        const byMinute = dialect.renderTimeBucket(column(), minutes);
        const ids = async (operator: "eq" | "gte" | "lt", text: string) =>
          (await read(
            new SqlFragments().text(`SELECT id FROM ${table} WHERE `)
              .append(dialect.renderInstantComparison(column(), operator, instant(text))).text(" ORDER BY id"),
          )).map((row) => row.id);
        const [ends] = await select(
          new SqlFragments().text("MIN(").append(dialect.renderInstantMillis(column())).text(") AS earliest, MAX(")
            .append(dialect.renderInstantMillis(column())).text(") AS latest"),
        );
        // An instant finer than a millisecond, compared with that millisecond and with the next.
        const fine = async (text: string) => {
          const operators = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;
          const [row] = await read(
            operators.reduce(
              (selected, operator) =>
                selected.text(", CASE WHEN ")
                  .append(dialect.renderInstantComparison(new SqlFragments().value("2026-03-29T00:30:00.123600Z"), operator, instant(text)))
                  .text(` THEN 1 ELSE 0 END AS "${operator}"`),
              new SqlFragments().text("SELECT ").append(dialect.renderInstantMillis(new SqlFragments().value("2026-03-29T00:30:00.123600Z"))).text(" AS millis"),
            ),
          );
          return { at: new Date(Number(readInt64Column(row.millis))).toISOString(), holds: operators.filter((operator) => Number(row[operator]) === 1) };
        };
        return {
          fine: [await fine("2026-03-29T00:30:00.123Z"), await fine("2026-03-29T00:30:00.124Z")],
          index: Object.fromEntries(index.map((row) => [row.id as string, row.bucket])),
          grouped: grouped.map((row) => [row.bucket, Number(row.total)]),
          minutes: {
            bound: byMinute.boundValues.length,
            placed: (await select(new SqlFragments().text("id, ").append(byMinute).text(" AS bucket"), " ORDER BY id"))
              .filter((row) => row.bucket !== null).map((row) => [row.id, row.bucket]),
          },
          equal: await ids("eq", "2026-03-29T00:30:00Z"),
          from: await ids("gte", "2026-03-29T22:00:00Z"),
          before: await ids("lt", "2026-03-27T23:00:00Z"),
          ends: [ends.earliest, ends.latest].map((millis) => new Date(Number(readInt64Column(millis))).toISOString()),
          // No code is part of the contract; the engine's own message names the text it could not read.
          unreadable: await read(
            new SqlFragments().text("SELECT ").append(dialect.renderInstantMillis(new SqlFragments().text("'not a date'"))).text(" AS millis"),
          ).then(() => "read", (error: Error) => (error.message.includes("not a date") ? "refused" : error.message)),
        };
      },
    };
  },
};
