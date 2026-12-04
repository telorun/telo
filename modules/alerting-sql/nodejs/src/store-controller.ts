import { getRefIdentity, type ResourceContext } from "@telorun/sdk";
import { rendersInstantArithmetic, rendersLockSkipping, resolveSqlConnection, type SqlConnection } from "@telorun/sql";
import { storeSettingsOf } from "@telorun/alerting";
import type { DeliverySchema } from "./delivery-queue.js";
import { SqlAlertingStore } from "./sql-alerting-store.js";
import { isDeclaredTable } from "./storage-tables.js";

interface StoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  alerts?: unknown;
  groups?: unknown;
  silences?: unknown;
  notifications?: unknown;
  deliveries?: unknown;
  retention?: { resolvedAlerts?: unknown; silences?: unknown; notifications?: unknown };
}

export function register(): void {}

/** AlertingSql.Store — an alert store in four tables and a delivery queue of the application's own database. */
export async function create(resource: StoreManifest, ctx: ResourceContext): Promise<SqlAlertingStore> {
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
  if (!rendersInstantArithmetic(schema) || !rendersLockSkipping(schema)) {
    const identity = getRefIdentity(schema);
    throw new Error(
      `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind '${identity?.kind ?? "(unknown)"}', whose ` +
        `engine module predates the instant and lock-skipping members an alert store needs. Upgrade the module that declares that kind.`,
    );
  }
  const table = (slot: "alerts" | "groups" | "silences" | "notifications" | "deliveries") =>
    ctx.resolveRef(resource[slot], isDeclaredTable, () => `${describe}: '${slot}'`, "Sql.Table");
  return new SqlAlertingStore(
    describe,
    ctx,
    connection,
    schema as DeliverySchema,
    {
      alerts: table("alerts"),
      groups: table("groups"),
      silences: table("silences"),
      notifications: table("notifications"),
      deliveries: table("deliveries"),
    },
    // Never an identifier, which a queue's own name must be, so no queue of the table can claim it.
    `alerting.${resource.metadata.name}`,
    storeSettingsOf(resource),
  );
}
