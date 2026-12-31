import { toPlainJson, writePlainJson } from "@telorun/sdk";

/** The canonical text of a value: compact plain JSON, members in name order at
 *  every depth, so equal values are written alike. */
export function canonicalJson(value: unknown): string {
  return canonicalOf(toPlainJson(value));
}

function canonicalOf(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalOf).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalOf(v)}`).join(",")}}`;
  }
  return writePlainJson(value);
}
