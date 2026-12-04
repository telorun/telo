import type { DeclaredTable, SqlDialect } from "@telorun/sql";

/**
 * The two tables of a rule store. Every column is internal: the engine table kinds
 * declare them under `internalColumns`, so no row contract sees them. A group and
 * each of its saved versions are rows of the group table, told apart by `row_kind`;
 * a series state is a row of the state table. The columns a statement filters or
 * orders on are columns of their own; the value itself is kept whole as JSON text
 * in `doc`. Instants are milliseconds since the Unix epoch.
 */
export const GROUP_COLUMNS = {
  id: "id",
  rowKind: "row_kind",
  groupId: "group_id",
  name: "name",
  version: "version",
  dueAt: "due_at",
  leaseOwner: "lease_owner",
  leaseToken: "lease_token",
  leaseExpiresAt: "lease_expires_at",
  doc: "doc",
} as const;

export const STATE_COLUMNS = {
  id: "id",
  groupId: "group_id",
  rule: "rule",
  fingerprint: "fingerprint",
  doc: "doc",
} as const;

export type Quoted<C extends Record<string, string>> = { readonly [K in keyof C]: string };

/** A table resource as every engine's `Table` kind exposes it. */
export interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

export function isDeclaredTable(value: unknown): value is DeclaredTableHolder {
  const declaration = (value as DeclaredTableHolder | undefined)?.declaration;
  return !!declaration && typeof declaration.name === "string" && Array.isArray(declaration.columns);
}

/** The columns of a table declared with an engine module's own kind, quoted in the connection's dialect. */
export function quotedColumns<C extends Record<string, string>>(
  describe: string,
  slot: string,
  table: DeclaredTable,
  dialect: SqlDialect,
  columns: C,
  kindHint: string,
): Quoted<C> {
  const missing = Object.values(columns).filter((column) => !table.internalColumns.includes(column));
  if (missing.length > 0) {
    throw new Error(
      `${describe}: table '${table.name}' (${slot}) has no internal column ${missing
        .map((column) => `'${column}'`)
        .join(", ")}. Declare it with ${kindHint}.`,
    );
  }
  const quoted: Record<string, string> = {};
  for (const [key, column] of Object.entries(columns)) quoted[key] = dialect.quoteIdentifier(column);
  return quoted as Quoted<C>;
}
