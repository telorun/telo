import { getRefIdentity, type ResourceContext } from "@telorun/sdk";
import { rendersLockSkipping, resolveSqlConnection, type SqlConnection } from "@telorun/sql";
import { sourceLimitsOf, storeSettingsOf } from "@telorun/metrics";
import { SqlMetricsStore } from "./sql-metrics-store.js";
import { isDeclaredTable } from "./storage-tables.js";

interface StoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  series?: unknown;
  points?: unknown;
  retention?: unknown;
  downsampling?: { resolution: unknown; after: unknown; retention: unknown }[];
  maxSeriesPerMetric?: unknown;
  maxSeries?: unknown;
  maxSamples?: unknown;
}

export function register(): void {}

/** MetricsSql.Store — a metrics store in two tables of the application's own database. */
export async function create(resource: StoreManifest, ctx: ResourceContext): Promise<SqlMetricsStore> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const connection = resolveSqlConnection(
    resource.connection as SqlConnection | undefined,
    ctx,
    () => `${describe}: 'connection'`,
  );
  if (!connection) throw new Error(`${describe}: 'connection' is required.`);
  const schema = ctx.resolveRef(
    resource.schema,
    // Any live instance, so one without the members is refused below by name.
    (candidate): candidate is object =>
      typeof candidate === "object" && candidate !== null && !!getRefIdentity(candidate),
    () => `${describe}: 'schema'`,
    "Sql.Schema",
  );
  if (!rendersLockSkipping(schema)) {
    const identity = getRefIdentity(schema);
    throw new Error(
      `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind ` +
        `'${identity?.kind ?? "(unknown)"}', whose engine module predates the lock-skipping member ` +
        `a metrics store's maintenance needs. Upgrade the module that declares that kind.`,
    );
  }
  const series = ctx.resolveRef(resource.series, isDeclaredTable, () => `${describe}: 'series'`, "Sql.Table");
  const points = ctx.resolveRef(resource.points, isDeclaredTable, () => `${describe}: 'points'`, "Sql.Table");
  return new SqlMetricsStore(
    describe,
    ctx,
    connection,
    schema,
    series,
    points,
    storeSettingsOf(resource),
    sourceLimitsOf(resource),
  );
}
