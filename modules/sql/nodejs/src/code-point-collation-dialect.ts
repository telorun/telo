import type { SqlDialect } from "./sql-connection.js";
import type { SqlFragments } from "./sql-fragments.js";

/**
 * A dialect that compares text by code point. Engines and databases order text
 * by collations of their own, so a sort cut by a limit, a range over text and a
 * smallest text pick other rows on each; rendered through here they pick the same.
 */
export interface SqlCodePointCollationDialect extends SqlDialect {
  /** The expression as text that compares and sorts by code point. For where
   *  order matters: an ordinary index serves an equality without it. */
  renderCodePointCollation(expression: SqlFragments): SqlFragments;
}

/** True for a dialect that compares text by code point. */
export function rendersCodePointCollation(dialect: SqlDialect): dialect is SqlCodePointCollationDialect {
  return typeof (dialect as Partial<SqlCodePointCollationDialect>).renderCodePointCollation === "function";
}
