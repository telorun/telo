import type { Location } from "./row-binding.js";

/** Where one expression of a document is written. */
export interface ExpressionLocation {
  expression: string;
  location: Location;
}

/** A spec without the lines it was written on, and where each expression was written. */
export interface SeparatedLocations<T> {
  spec: T;
  /** Distinct, sorted by expression, module, file, line, column. */
  locations: ExpressionLocation[];
}

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** A position as a number; a provider's field carries a CEL integer, which is a bigint. */
const isPosition = (value: unknown): value is number | bigint => typeof value === "number" || typeof value === "bigint";

type WrittenLocation = { module: string; file: string; line: number | bigint; column: number | bigint };

const isLocation = (value: unknown): value is WrittenLocation =>
  isPlainObject(value) &&
  typeof value.module === "string" &&
  typeof value.file === "string" &&
  isPosition(value.line) &&
  isPosition(value.column);

const compare = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

const LEAF_KEYS = new Set(["expression", "location", "chain"]);

/** A delivered expression leaf: an `expression` string with at most a `location` and a `chain`. */
const isExpressionLeaf = (value: Record<string, unknown>): boolean =>
  typeof value.expression === "string" && Object.keys(value).every((key) => LEAF_KEYS.has(key));

/** A delivered literal leaf, `{ value }`: the data inside it is the author's, never walked. */
export const isLiteralLeaf = (value: Record<string, unknown>): boolean => {
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === "value";
};

/**
 * A spec as a renderer's controller serves it: without any `location`, and with
 * the locations it held beside it. A line a value was written on is not what
 * the viewer sees, so it never enters a served document or its digest.
 *
 * A `location` is taken only from an expression leaf — `expression` with
 * nothing beside it but `location` and `chain` — so a data property named
 * `location` is left as it is, and a literal leaf, `{ value }`, is not walked,
 * so a literal that holds such an object keeps it. Every served object holding
 * `value` has other members, bar a binding's map, whose entries are walked as
 * bindings so an entry named `value` is not mistaken for a literal.
 */
export function separateLocations<T>(spec: T): SeparatedLocations<T> {
  const found = new Map<string, ExpressionLocation>();
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!isPlainObject(value)) return value;
    if (isLiteralLeaf(value)) return value;
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "map" && isPlainObject(value.map)) {
      return { map: Object.fromEntries(Object.entries(value.map).map(([name, entry]) => [name, walk(entry)])) };
    }
    const leaf = isExpressionLeaf(value);
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(value)) {
      if (leaf && key === "location" && isLocation(member)) {
        const { module, file } = member;
        const line = Number(member.line);
        const column = Number(member.column);
        found.set(JSON.stringify([value.expression, module, file, line, column]), {
          expression: value.expression as string,
          location: { module, file, line, column },
        });
        continue;
      }
      out[key] = walk(member);
    }
    return out;
  };
  const stripped = walk(spec) as T;
  const locations = [...found.values()].sort(
    (a, b) =>
      compare(a.expression, b.expression) ||
      compare(a.location.module, b.location.module) ||
      compare(a.location.file, b.location.file) ||
      compare(a.location.line, b.location.line) ||
      compare(a.location.column, b.location.column),
  );
  return { spec: stripped, locations };
}
