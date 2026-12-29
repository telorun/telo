import { celTimestampFromMillis, isCelTimestamp, type CelTimestamp } from "@telorun/sdk";
import type { Aggregate, DatasetField, DatasetFilter, DatasetReadRequest, FieldType, FieldValue } from "@telorun/semantic-layer";
import {
  COMPARISON_SQL,
  SqlFragments,
  sqlWhere,
  type SqlCodePointCollationDialect,
  type SqlTimeBucketDialect,
} from "@telorun/sql";

export type DatasetDialect = SqlTimeBucketDialect & SqlCodePointCollationDialect;

/** A dimension or a measure's field as the source holds it; without `expression`, every record. */
interface SourceField {
  field: DatasetField;
  expression: SqlFragments;
  /** Whether it is a column known to hold numbers in single precision. */
  singlePrecision?: boolean;
}

interface SourceMeasure {
  field: DatasetField;
  aggregate: Aggregate;
  expression?: SqlFragments;
  /** Whether the figure is of a column known to hold numbers in single precision. */
  singlePrecision?: boolean;
}

const DAY_MS = 86_400_000;
/** Where the year 9999 ends, which no database is given as an instant. */
const END_OF_INSTANTS = 253_402_300_800_000;

const sql = (text: string) => new SqlFragments().text(text);
const wrap = (before: string, expression: SqlFragments, after: string) => sql(before).append(expression).text(after);

const isTime = (type: FieldType) => type === "date" || type === "instant";

/**
 * The statements a dataset is read with. Each has the records in a derived table, every field
 * once and under an alias, so a bound value in a field is never rendered into two clauses the
 * engine would have to match; filters stand beside the source, where its indexes serve them.
 */
export class DatasetStatements {
  constructor(
    private readonly dialect: DatasetDialect,
    /** What stands after FROM. */
    private readonly source: SqlFragments,
    private readonly dimensions: Readonly<Record<string, SourceField>>,
    private readonly measures: Readonly<Record<string, SourceMeasure>>,
  ) {}

  /** The rows of `request`, dimension `n` as `r<n>` and measure `n` as `v<n>`; a bucketed time is its bucket's index. */
  read(request: DatasetReadRequest, limit: number): SqlFragments {
    const { dimensions, measures, filters, sort } = request;
    const fields: SqlFragments[] = [];
    const groups: { expression: string; output: string; bucketed: boolean }[] = [];
    dimensions.forEach(({ name, buckets }, index) => {
      const { field, expression } = this.dimensions[name];
      const alias = `"d${index}"`;
      fields.push(
        wrap(
          "",
          buckets ? this.#bucket(expression, buckets) : this.#comparable(expression, field.type),
          ` AS ${alias}`,
        ),
      );
      // Two times of one day are one date.
      const grouped = field.type === "date" && !buckets ? startOfDay(alias) : alias;
      groups.push({ expression: grouped, output: `${grouped} AS "g${index}"`, bucketed: buckets !== undefined });
    });
    const figures = measures.map((name, index) => {
      const { expression, field, aggregate } = this.measures[name];
      if (!expression) return `COUNT(*)`;
      const alias = `"m${index}"`;
      const ordered = aggregate === "min" || aggregate === "max";
      const value = ordered && field.type === "text" ? this.dialect.renderCodePointCollation(expression) : ordered ? this.#comparable(expression, field.type) : expression;
      fields.push(wrap("", value, ` AS ${alias}`));
      return `${aggregate.toUpperCase()}(${alias})`;
    });

    const placed = groups.flatMap(({ bucketed }, index) => (bucketed ? [`"d${index}" IS NOT NULL`] : []));
    const grouped = sql(`SELECT ${[...groups.map(({ output }) => output), ...figures.map((figure, index) => `${figure} AS "f${index}"`)].join(", ")} FROM (`)
      .append(this.#records(fields, filters))
      .text(`) AS "records"${placed.length > 0 ? ` WHERE ${placed.join(" AND ")}` : ""}`)
      .text(groups.length > 0 ? ` GROUP BY ${groups.map(({ expression }) => expression).join(", ")}` : "");

    const columns = [
      ...dimensions.map(({ name, buckets }, index) => this.#output(`"g${index}"`, buckets ? undefined : this.dimensions[name], `"r${index}"`)),
      ...measures.map((name, index) => this.#output(`"f${index}"`, this.measures[name], `"v${index}"`)),
    ];
    const statement = sql(`SELECT ${columns.join(", ")} FROM (`).append(grouped).text(`) AS "groups"`);
    const sorted = new Set(sort.map(({ property }) => property));
    const keys = [
      ...sort,
      ...dimensions.filter(({ name }) => !sorted.has(name)).map(({ name }) => ({ property: name, direction: "ascending" as const })),
    ];
    keys.forEach(({ property, direction }, index) => {
      const at = dimensions.findIndex(({ name }) => name === property);
      const column = at === -1 ? `"f${measures.indexOf(property)}"` : `"g${at}"`;
      const { type } = (at === -1 ? this.measures : this.dimensions)[property].field;
      // A missing value comes last in both directions, wherever the engine puts one.
      statement
        .text(`${index === 0 ? " ORDER BY" : ","} CASE WHEN ${column} IS NULL THEN 1 ELSE 0 END, `)
        .append(type === "text" ? this.dialect.renderCodePointCollation(sql(column)) : sql(column))
        .text(direction === "descending" ? " DESC" : " ASC");
    });
    return statement.text(` LIMIT ${limit}`);
  }

  /** The first and last instant of a time dimension, as `first` and `last`. */
  range(dimension: string, filters: readonly DatasetFilter[]): SqlFragments {
    const instantOf = wrap("", this.dialect.renderInstantMillis(this.dimensions[dimension].expression), ' AS "d0"');
    return sql(`SELECT CAST(MIN("d0") AS TEXT) AS "first", CAST(MAX("d0") AS TEXT) AS "last" FROM (`)
      .append(this.#records([instantOf], filters))
      .text(`) AS "records"`);
  }

  #records(fields: readonly SqlFragments[], filters: readonly DatasetFilter[]): SqlFragments {
    const records = sql("SELECT ");
    if (fields.length === 0) records.text('1 AS "one"');
    fields.forEach((field, index) => records.text(index === 0 ? "" : ", ").append(field));
    return records.text(" FROM ").append(this.source).append(sqlWhere(filters.map((filter) => this.#condition(filter))));
  }

  /** An expression as a value every engine groups and compares alike: a time in milliseconds, a boolean as 0 or 1. */
  #comparable(expression: SqlFragments, type: FieldType): SqlFragments {
    if (isTime(type)) return this.dialect.renderInstantMillis(expression);
    return type === "boolean" ? asBit(expression) : expression;
  }

  /** The index of the bucket an instant lies in; a last bucket ending with year 9999 has no end to bind. */
  #bucket(expression: SqlFragments, buckets: readonly number[]): SqlFragments {
    const last = buckets.length - 1;
    if (buckets[last] < END_OF_INSTANTS) return this.dialect.renderTimeBucket(expression, buckets.map(instant));
    const starts = buckets.slice(0, last).map(instant);
    return sql("CASE WHEN ")
      .append(this.dialect.renderInstantComparison(expression, "gte", starts[last - 1]))
      .text(` THEN ${last - 1} ELSE `)
      .append(this.dialect.renderTimeBucket(expression, starts))
      .text(" END");
  }

  /**
   * A column of the answer; whole numbers and times as text, which no driver rounds. The text of a
   * number in single precision has as few digits as tell it apart, so a whole one is answered as
   * the double it is exactly. With no `field`, the index of a bucket.
   */
  #output(column: string, source: Pick<SourceField, "field" | "singlePrecision"> | undefined, name: string): string {
    const type = source?.field.type ?? "integer";
    if (type === "number") return `${column} AS ${name}`;
    return `CAST(${column} AS ${type === "integer" && source?.singlePrecision ? "DOUBLE PRECISION" : "TEXT"}) AS ${name}`;
  }

  #condition(filter: DatasetFilter): SqlFragments {
    const { field, expression, singlePrecision } = this.dimensions[filter.dimension];
    if (filter.operator === "absent") return wrap("(", expression, ") IS NULL");
    if (filter.operator === "contains") {
      const text = wrap("CAST((", expression, ") AS TEXT)");
      if (filter.value === "") return wrap("(", expression, ") IS NOT NULL");
      // Case counts, as in a comparison of the whole text; LIKE disagrees between engines.
      return sql("REPLACE(").append(text).text(", ").value(filter.value).text(", '') <> ").append(text);
    }
    if (filter.operator === "in") {
      const values = filter.value.filter((value) => value !== null);
      if (values.length === 0) return sql("1 = 0");
      if (isTime(field.type)) return anyOf(values.map((value) => this.#sameTime(expression, field.type, Number(value))));
      const list = wrap("", this.#operand(expression, field.type), " IN (");
      values.forEach((value, index) => list.text(index === 0 ? "" : ", ").append(bound(value, field.type, singlePrecision)));
      return list.text(")");
    }
    const { operator, value } = filter;
    if (value === null) return sql("1 = 0");
    if (isTime(field.type)) {
      if (operator === "eq") return this.#sameTime(expression, field.type, Number(value));
      return this.dialect.renderInstantComparison(wrap("(", expression, ")"), operator, instant(Number(value)));
    }
    const operand =
      field.type === "text" && operator !== "eq" ? this.dialect.renderCodePointCollation(expression) : this.#operand(expression, field.type);
    return operand.text(` ${COMPARISON_SQL[operator]} `).append(bound(value, field.type, singlePrecision));
  }

  #operand(expression: SqlFragments, type: FieldType): SqlFragments {
    return type === "boolean" ? asBit(expression) : wrap("(", expression, ")");
  }

  /** An instant, or any time of a day. */
  #sameTime(expression: SqlFragments, type: FieldType, millis: number): SqlFragments {
    const compare = (operator: "eq" | "gte" | "lt", at: number) =>
      this.dialect.renderInstantComparison(wrap("(", expression, ")"), operator, instant(at));
    if (type === "instant") return compare("eq", millis);
    if (millis + DAY_MS >= END_OF_INSTANTS) return compare("gte", millis);
    return sql("(").append(compare("gte", millis)).text(" AND ").append(compare("lt", millis + DAY_MS)).text(")");
  }
}

function instant(millis: number): CelTimestamp {
  const read = celTimestampFromMillis(millis);
  if (isCelTimestamp(read)) return read;
  throw new RangeError(`${millis} ms since 1970 lies outside the years 1 to 9999.`);
}

const startOfDay = (column: string) => `(${column} - ((${column} % ${DAY_MS}) + ${DAY_MS}) % ${DAY_MS})`;

const asBit = (expression: SqlFragments): SqlFragments =>
  sql("CASE WHEN (").append(expression).text(") THEN 1 WHEN NOT (").append(expression).text(") THEN 0 END");

const anyOf = (conditions: readonly SqlFragments[]): SqlFragments => {
  const either = sql("(");
  conditions.forEach((condition, index) => either.text(index === 0 ? "" : " OR ").append(condition));
  return either.text(")");
};

/** Whether single precision has a number near `value`; an engine may refuse to cast one it has none for. */
const fitsSinglePrecision = (value: number): boolean => {
  const single = Math.fround(value);
  return Number.isFinite(single) && (single !== 0 || value === 0);
};

/**
 * A bound value of a type, cast where an engine would take the column's narrower one for it. A column of
 * single precision holds the number nearest to the one written, so it is compared with that one.
 */
function bound(value: NonNullable<FieldValue>, type: FieldType, singlePrecision = false): SqlFragments {
  if (type === "boolean") return sql(value ? "1" : "0");
  if (singlePrecision && (type === "integer" || type === "number") && fitsSinglePrecision(Number(value))) {
    return sql("CAST(").value(value).text(" AS REAL)");
  }
  if (type === "integer") return sql("CAST(").value(value).text(" AS BIGINT)");
  if (type === "number") return sql("CAST(").value(value).text(" AS DOUBLE PRECISION)");
  return sql("").value(value);
}
