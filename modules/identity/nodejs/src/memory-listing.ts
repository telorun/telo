/** Where a row of a memory store stands in a sort: its key (null for none), then its unique name. */
export type Position = readonly [key: string | bigint | null, tie: string];

const compare = <T extends string | bigint>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

/** Order under `sign` (1 ascending, -1 descending); a missing key is last either way. */
export function comparePositions(a: Position, b: Position, sign: number): number {
  const [left, leftTie] = a;
  const [right, rightTie] = b;
  if ((left === null) !== (right === null)) return left === null ? 1 : -1;
  const byKey = left === null || right === null ? 0 : compare(left, right);
  return sign * (byKey || compare(leftTie, rightTie));
}

/** The position a tail names, or undefined for one that `writeTail` did not write for such a sort. */
export function readTail(tail: string, keys: { nullable: boolean; instant: boolean }): Position | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(tail);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[1] !== "string") return undefined;
  const [key, tie] = parsed as [unknown, string];
  if (key === null) return keys.nullable ? [null, tie] : undefined;
  if (typeof key !== "string") return undefined;
  if (!keys.instant) return [key, tie];
  return /^-?\d+$/.test(key) ? [BigInt(key), tie] : undefined;
}

export const writeTail = ([key, tie]: Position): string =>
  JSON.stringify([typeof key === "bigint" ? key.toString() : key, tie]);
