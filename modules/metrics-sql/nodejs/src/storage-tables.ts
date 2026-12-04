import type { DeclaredTable, SqlDialect } from "@telorun/sql";

/**
 * The two tables of a metrics store. Every column is internal: the engine table
 * kinds declare them under `internalColumns`, so no row contract sees them, and the
 * layout changes only with this module and the engine Schema's migrations.
 *
 * A series row is one stream's identity and descriptor, keyed by the digest of its
 * name, scope, `job`, `instance` and attributes. A point row is one point of one series in one tier:
 * tier 0 holds points as ingested, any other tier holds points rolled up to that
 * many milliseconds, each at the end of its bucket.
 */
export const SERIES_COLUMNS = {
  digest: "digest",
  name: "name",
  scopeName: "scope_name",
  scopeVersion: "scope_version",
  job: "job",
  instance: "instance",
  attributes: "attributes",
  unit: "unit",
  description: "description",
  metricType: "metric_type",
  temporality: "temporality",
  isMonotonic: "is_monotonic",
  updatedMs: "updated_ms",
} as const;

export const POINT_COLUMNS = {
  seq: "seq",
  series: "series",
  tier: "tier",
  timeMs: "time_ms",
  timeNanos: "time_nanos",
  payload: "payload",
  rolled: "rolled",
} as const;

export type SeriesColumns = { readonly [K in keyof typeof SERIES_COLUMNS]: string };
export type PointColumns = { readonly [K in keyof typeof POINT_COLUMNS]: string };

/** A table resource as every engine's `Table` kind exposes it. */
export interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

export function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** The columns of a table declared with an engine module's own kind, quoted in the connection's dialect. */
export function quotedColumns<K extends string>(
  describe: string,
  slot: string,
  table: DeclaredTable,
  dialect: SqlDialect,
  columns: Readonly<Record<K, string>>,
): { readonly [P in K]: string } {
  const missing = Object.values<string>(columns).filter((column) => !table.internalColumns.includes(column));
  if (missing.length > 0) {
    throw new Error(
      `${describe}: table '${table.name}' (${slot}) has no internal column ${missing
        .map((column) => `'${column}'`)
        .join(", ")}, so it cannot hold metrics. Declare it with the engine module's own table kind.`,
    );
  }
  const quoted = {} as Record<K, string>;
  for (const [key, column] of Object.entries<string>(columns) as [K, string][]) {
    quoted[key] = dialect.quoteIdentifier(column);
  }
  return quoted;
}

/** Nanoseconds as fixed-width decimal text, so text order is time order on every engine. */
export function nanosText(nanos: bigint): string {
  return nanos.toString().padStart(20, "0");
}

export function nanosFromText(text: unknown): bigint {
  if (typeof text !== "string" || !/^\d{20}$/.test(text)) {
    throw new Error(`Expected a fixed-width nanosecond text in a point row, got ${String(text)}.`);
  }
  return BigInt(text);
}

export const NANOS_PER_MILLI = 1_000_000n;
