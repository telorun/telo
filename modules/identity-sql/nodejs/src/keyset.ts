import { SqlFragments } from "@telorun/sql";

export const CONTROL = /\p{Cc}/u;

/** `WHERE` the conditions joined with `AND`, or nothing. */
export function where(statement: SqlFragments, conditions: readonly SqlFragments[]): void {
  conditions.forEach((condition, index) => statement.text(index === 0 ? " WHERE " : " AND ").append(condition));
}

/** A search as a `LIKE` pattern; LIKE's wildcards and the escape itself are literal text in it. */
export function containsPattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, "\\$&")}%`;
}

/** Either folded column contains the search. */
export function searchCondition(first: string, second: string, search: string): SqlFragments {
  const pattern = containsPattern(search);
  return new SqlFragments()
    .text(`(${first} LIKE `)
    .value(pattern)
    .text(` ESCAPE '\\' OR ${second} LIKE `)
    .value(pattern)
    .text(` ESCAPE '\\')`);
}

/**
 * The rows after a position in a sort of one key column, ties broken by a unique
 * one in the same direction. `key` null is a row without the key, which comes
 * after every row with one; `nullable` says such rows exist.
 */
export function followingCondition(
  sort: { readonly column: string; readonly tie: string; readonly ascending: boolean; readonly nullable: boolean },
  [key, tie]: readonly [key: string | null, tie: string],
): SqlFragments {
  const { column } = sort;
  const beyond = sort.ascending ? ">" : "<";
  const condition = new SqlFragments();
  if (key === null) return condition.text(`(${column} IS NULL AND ${sort.tie} ${beyond} `).value(tie).text(")");
  condition
    .text(`(${column} ${beyond} `)
    .value(key)
    .text(` OR (${column} = `)
    .value(key)
    .text(` AND ${sort.tie} ${beyond} `)
    .value(tie)
    .text(")");
  if (sort.nullable) condition.text(` OR ${column} IS NULL`);
  return condition.text(")");
}
