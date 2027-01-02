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
  rendersInstantArithmetic,
  resolveSqlConnection,
  type DeclaredTable,
  type SqlConnection,
  type SqlFragments,
  type SqlInstantArithmeticSchema,
} from "@telorun/sql";

export type Row = Record<string, unknown>;

/** A table resource as every engine's `Table` kind exposes it. */
interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** The wiring a store reads from its manifest. */
export interface TableStoreManifest {
  kind: string;
  metadata: { name: string };
  connection?: unknown;
  schema?: unknown;
  table?: unknown;
}

export interface ResolvedWiring {
  readonly describe: string;
  readonly connection: SqlConnection;
  readonly schema: SqlInstantArithmeticSchema;
  readonly declaration: DeclaredTable;
}

/** The connection, schema and table a store's manifest names, resolved and checked at creation. */
export function resolveWiring(resource: TableStoreManifest, ctx: ResourceContext): ResolvedWiring {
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
  if (!rendersInstantArithmetic(schema)) {
    const identity = getRefIdentity(schema);
    throw new Error(
      `${describe}: 'schema' references '${identity?.name ?? "(inline)"}' of kind ` +
        `'${identity?.kind ?? "(unknown)"}', whose engine module predates the instants a ` +
        `store writes — its schema instance cannot say how the database's clock is read ` +
        `and an instant is bound. Upgrade the module that declares that kind.`,
    );
  }
  const table = ctx.resolveRef(resource.table, isDeclaredTable, () => `${describe}: 'table'`, "Sql.Table");
  return { describe, connection, schema, declaration: table.declaration };
}

/** One store's table: its name, its quoted columns and the readings of its rows. */
export class TableStorage<Column extends string> {
  readonly describe: string;
  readonly connection: SqlConnection;
  readonly table: string;
  /** Every column, quoted in the connection's dialect. */
  readonly c: Readonly<Record<Column, string>>;

  /** `holds` and `tableKind` word the refusal of a table lacking a column. */
  constructor(wiring: ResolvedWiring, columns: readonly Column[], holds: string, tableKind: string) {
    const { describe, connection, schema, declaration } = wiring;
    const missing = columns.filter((column) => !declaration.internalColumns.includes(column));
    if (missing.length > 0) {
      throw new Error(
        `${describe}: table '${declaration.name}' has no internal column ${missing
          .map((column) => `'${column}'`)
          .join(", ")}, so it cannot hold ${holds}. Declare it with the engine module's own ${tableKind} kind.`,
      );
    }
    this.describe = describe;
    this.connection = connection;
    this.table = schema.qualifiedTableName(declaration);
    this.c = Object.fromEntries(
      columns.map((column) => [column, connection.dialect.quoteIdentifier(column)]),
    ) as Record<Column, string>;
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
