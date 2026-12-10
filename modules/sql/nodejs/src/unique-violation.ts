import type { SqlConnection } from "./sql-connection.js";

/** Reads an engine failure as a unique-index (or primary-key) violation, as the
 *  connection's backend classifies it. */
export function isUniqueViolation(connection: Pick<SqlConnection, "dialect">, err: unknown): boolean {
  return connection.dialect.isUniqueViolation(err);
}
