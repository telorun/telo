/**
 * `fields` with an empty sequence written at `pointer` when nothing is there,
 * so a step can be relocated into a branch the author never wrote (`else`).
 * Returns `fields` itself when the place holds a value or its parent is absent.
 */
export function withWrittenBranch(fields: Record<string, unknown>, pointer: string): Record<string, unknown> {
  const keys = pointer
    .split("/")
    .slice(1)
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"));
  const last = keys.pop();
  if (last === undefined) return fields;
  const write = (node: unknown, rest: string[]): unknown => {
    if (node === null || typeof node !== "object") return node;
    const [head, ...tail] = rest;
    if (head === undefined) {
      const record = node as Record<string, unknown>;
      return Array.isArray(node) || record[last] !== undefined ? node : { ...record, [last]: [] };
    }
    const child = (node as Record<string, unknown>)[head];
    const next = write(child, tail);
    if (next === child) return node;
    if (Array.isArray(node)) return node.map((item, i) => (String(i) === head ? next : item));
    return { ...(node as Record<string, unknown>), [head]: next };
  };
  return write(fields, keys) as Record<string, unknown>;
}
