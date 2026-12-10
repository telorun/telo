import {
  celTimestampFromMillis,
  getRefIdentity,
  isCelTimestamp,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ZoneEntry,
} from "@telorun/sdk";
import {
  readTimestampColumn,
  rendersCurrentInstant,
  resolveSqlConnection,
  type DeclaredTable,
  type SqlConnection,
  type SqlFragments,
  type SqlInstantSchema,
} from "@telorun/sql";

export type Row = Record<string, unknown>;

/** The user table's layout. Every column is internal: the engine table kinds declare them under `internalColumns`. */
export const COLUMNS = [
  "id",
  "subject",
  "identifier",
  "password_hash",
  "claims",
  "disabled_at",
  "created_at",
  "updated_at",
] as const;

export type UserColumn = (typeof COLUMNS)[number];

/** A table resource as every engine's `Table` kind exposes it. */
interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** The wiring the store reads from its manifest. */
export interface UserStoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  table?: unknown;
}

/** Where the users live, resolved and checked at creation. */
export class UserStorage {
  readonly table: string;
  /** Every column, quoted in the connection's dialect. */
  readonly c: Readonly<Record<UserColumn, string>>;

  private constructor(
    readonly describe: string,
    readonly connection: SqlConnection,
    readonly schema: SqlInstantSchema,
    declaration: DeclaredTable,
  ) {
    const missing = COLUMNS.filter((column) => !declaration.internalColumns.includes(column));
    if (missing.length > 0) {
      throw new Error(
        `${describe}: table '${declaration.name}' has no internal column ${missing
          .map((column) => `'${column}'`)
          .join(", ")}, so it cannot hold users. Declare it with the engine module's own user table kind.`,
      );
    }
    this.table = schema.qualifiedTableName(declaration);
    this.c = Object.fromEntries(
      COLUMNS.map((column) => [column, connection.dialect.quoteIdentifier(column)]),
    ) as Record<UserColumn, string>;
  }

  static resolve(resource: UserStoreManifest, ctx: ResourceContext): UserStorage {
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
    if (!rendersCurrentInstant(schema)) {
      const identity = getRefIdentity(schema);
      throw new Error(
        `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind ` +
          `'${identity?.kind ?? "(unknown)"}', whose engine module predates the instant a ` +
          `store records — its schema instance cannot say how the database's clock is read. ` +
          `Upgrade the module that declares that kind.`,
      );
    }
    const table = ctx.resolveRef(resource.table, isDeclaredTable, () => `${describe}: 'table'`, "Sql.Table");
    return new UserStorage(describe, connection, schema, table.declaration);
  }

  /** Runs a statement on the caller's open transaction, or on `zone` when the statement belongs to a nested block. */
  execute<T = Row>(statement: SqlFragments, ctx: InvokeContext | undefined, zone?: ZoneEntry) {
    return this.connection.executeTemplate<T>(statement.fragments, statement.boundValues, zone, ctx);
  }

  /** A column read as text; a NULL or other type is a corrupt row. */
  text(row: Row, column: string): string {
    const value = row[column];
    if (typeof value !== "string") {
      throw new Error(`${this.describe}: column '${column}' held ${typeof value}, expected text.`);
    }
    return value;
  }

  optionalText(row: Row, column: string): string | null {
    const value = row[column];
    return value === null || value === undefined ? null : this.text(row, column);
  }

  instant(row: Row, column: string): CelTimestamp {
    const value = celTimestampFromMillis(readTimestampColumn(row[column]).getTime());
    if (!isCelTimestamp(value)) throw new RangeError(`${this.describe}: column '${column}' is no instant.`);
    return value;
  }

  optionalInstant(row: Row, column: string): CelTimestamp | null {
    return row[column] === null || row[column] === undefined ? null : this.instant(row, column);
  }
}
