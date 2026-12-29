import { getRefIdentity, RuntimeError, type ResourceContext } from "@telorun/sdk";
import { rendersLockSkipping, resolveSqlConnection, type DeclaredTable, type SqlConnection, type SqlLockSchema } from "@telorun/sql";

/** The columns of the two tables. Every one is internal: the engine table kinds declare them under `internalColumns`. */
const DASHBOARD_COLUMNS = [
  "id",
  "name",
  "version",
  "digest",
  "title",
  "tags",
  "owner",
  "created_at",
  "created_by",
  "updated_at",
  "updated_by",
  "removed_at",
  "removed_by",
] as const;
const VERSION_COLUMNS = ["dashboard_id", "version", "digest", "document", "saved_at", "actor"] as const;

export interface StoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  dashboards?: unknown;
  versions?: unknown;
}

/** A table by its qualified name, its columns quoted in the connection's dialect. */
export interface Table<Column extends string> {
  readonly name: string;
  readonly c: Readonly<Record<Column, string>>;
}

/** A table resource as every engine's `Table` kind exposes it. */
interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** Where the dashboards live, resolved and checked at creation. */
export interface DashboardTables {
  readonly connection: SqlConnection;
  readonly dashboards: Table<(typeof DASHBOARD_COLUMNS)[number]>;
  readonly versions: Table<(typeof VERSION_COLUMNS)[number]>;
  /** Whether the engine locks rows; one that does not has a single writer. */
  readonly locksRows: boolean;
}

export function resolveTables(resource: StoreManifest, ctx: ResourceContext): DashboardTables {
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
  if (!rendersLockSkipping(schema)) {
    const identity = getRefIdentity(schema);
    throw new Error(
      `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind '${identity?.kind ?? "(unknown)"}', whose engine ` +
        `module does not say whether it locks rows. Upgrade the module that declares that kind.`,
    );
  }
  // The twin of `DASHBOARD_SCHEMA_CONNECTION_MISMATCH`, for what no rule sees.
  if (schema.connection !== connection) {
    throw new RuntimeError(
      "ERR_DASHBOARD_SCHEMA_CONNECTION_MISMATCH",
      `${describe}: 'schema' runs on another connection than 'connection', so the store would look for its tables in another database. Name the schema's connection, or the schema on this one.`,
    );
  }
  const table = <Column extends string>(slot: "dashboards" | "versions", columns: readonly Column[]): Table<Column> => {
    const { declaration } = ctx.resolveRef(resource[slot], isDeclaredTable, () => `${describe}: '${slot}'`, "Sql.Table");
    const missing = columns.filter((column) => !declaration.internalColumns.includes(column));
    if (missing.length > 0) {
      throw new Error(`${describe}: table '${declaration.name}' (${slot}) has no internal column ${missing.join(", ")}. Declare it with the engine module's own table kind.`);
    }
    return {
      name: (schema as SqlLockSchema).qualifiedTableName(declaration),
      c: Object.fromEntries(columns.map((column) => [column, connection.dialect.quoteIdentifier(column)])) as Record<Column, string>,
    };
  };
  return {
    connection,
    dashboards: table("dashboards", DASHBOARD_COLUMNS),
    versions: table("versions", VERSION_COLUMNS),
    locksRows: schema.skipLockedClause() !== "",
  };
}
