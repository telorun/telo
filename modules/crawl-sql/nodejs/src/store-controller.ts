import { getRefIdentity, type ResourceContext } from "@telorun/sdk";
import {
  rendersInstantArithmetic,
  rendersLockSkipping,
  rendersTextListMembership,
  resolveSqlConnection,
  type SqlConnection,
} from "@telorun/sql";
import { SqlSiteStore, type SiteStoreSchema } from "./sql-site-store.js";
import { isDeclaredTable } from "./site-table.js";

interface StoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  table?: unknown;
}

export function register(): void {}

/** CrawlSql.SiteStore — a site store in one table of the application's own database. */
export async function create(resource: StoreManifest, ctx: ResourceContext): Promise<SqlSiteStore> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const connection = resolveSqlConnection(resource.connection as SqlConnection | undefined, ctx, () => `${describe}: 'connection'`);
  if (!connection) throw new Error(`${describe}: 'connection' is required.`);
  const schema = ctx.resolveRef(
    resource.schema,
    // Any live instance, so one without the members is refused below by name.
    (candidate): candidate is object => typeof candidate === "object" && candidate !== null && !!getRefIdentity(candidate),
    () => `${describe}: 'schema'`,
    "Sql.Schema",
  );
  if (!rendersInstantArithmetic(schema) || !rendersLockSkipping(schema) || !rendersTextListMembership(schema)) {
    const identity = getRefIdentity(schema);
    throw new Error(
      `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind '${identity?.kind ?? "(unknown)"}', whose ` +
        `engine module predates the instant, lock-skipping or text-list members a site store needs. Upgrade the module that declares that kind.`,
    );
  }
  const table = ctx.resolveRef(resource.table, isDeclaredTable, () => `${describe}: 'table'`, "Sql.Table");
  return new SqlSiteStore(describe, ctx, connection, schema as SiteStoreSchema, table);
}
