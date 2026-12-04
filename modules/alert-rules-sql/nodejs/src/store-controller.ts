import { getRefIdentity, type ResourceContext } from "@telorun/sdk";
import { rendersLockSkipping, rendersTextListMembership, resolveSqlConnection, type SqlConnection } from "@telorun/sql";
import { SqlAlertRulesStore, type StoreSchema } from "./sql-alert-rules-store.js";
import { isDeclaredTable } from "./storage-tables.js";

interface StoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  groups?: unknown;
  state?: unknown;
}

export function register(): void {}

/** AlertRulesSql.Store — a rule store in two tables of the application's own database. */
export async function create(resource: StoreManifest, ctx: ResourceContext): Promise<SqlAlertRulesStore> {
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
  if (!rendersLockSkipping(schema) || !rendersTextListMembership(schema)) {
    const identity = getRefIdentity(schema);
    throw new Error(
      `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind '${identity?.kind ?? "(unknown)"}', whose ` +
        `engine module predates the lock-skipping or text-list members a rule store needs. Upgrade the module that declares that kind.`,
    );
  }
  const table = (slot: "groups" | "state") => ctx.resolveRef(resource[slot], isDeclaredTable, () => `${describe}: '${slot}'`, "Sql.Table");
  return new SqlAlertRulesStore(describe, ctx, connection, schema as StoreSchema, table("groups"), table("state"));
}
