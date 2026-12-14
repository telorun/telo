/**
 * A member beside the way to a region, shown shallow: a scalar itself, an
 * object or an expression an empty object, a list an empty list. A shallow
 * object or list stands for a value the region does not hold, so it is told
 * apart from one an author wrote empty by its identity.
 */

const shallow = new WeakSet<object>();

/** A member as an enclosing object shows it: its kind and, for a scalar, its
 *  value, which is all a union branch is selected by. */
export function shallowMember(value: unknown): unknown {
  if (Array.isArray(value)) return held([]);
  if (value !== null && typeof value === "object") return held({});
  return value;
}

/** Whether `value` is a shallow member standing for a value beside the way. */
export function isShallowMember(value: unknown): boolean {
  return value !== null && typeof value === "object" && shallow.has(value);
}

/** `value` with each shallow member it holds read as the empty value it
 *  shows — the slots a value's shape declares, whatever a region holds of
 *  what stands in them; `value` itself where it holds none. */
export function shownEmpty(value: unknown): unknown {
  if (isShallowMember(value)) return Array.isArray(value) ? [] : {};
  if (value === null || typeof value !== "object" || (value as { __compiled?: unknown }).__compiled) return value;
  let copy: Record<string, unknown> | unknown[] | undefined;
  const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
  for (const [key, field] of entries) {
    const shown = shownEmpty(field);
    if (shown === field) continue;
    copy ??= Array.isArray(value) ? [...value] : { ...(value as Record<string, unknown>) };
    (copy as Record<string | number, unknown>)[key] = shown;
  }
  return copy ?? value;
}

function held<T extends object>(value: T): T {
  shallow.add(value);
  return value;
}

/** `value` holding the way to `keys` and everything beneath it: each object
 *  and list on the way keeps its other members shallow — a declaration on it
 *  its `metadata` whole — and the value at `keys` stands as it is. */
export function wayTo(value: unknown, keys: readonly (string | number)[]): unknown {
  if (keys.length === 0 || value === null || typeof value !== "object") return value;
  const [key, ...rest] = keys;
  if (Array.isArray(value)) return value.map((item, i) => (i === Number(key) ? wayTo(item, rest) : shallowMember(item)));
  const record = value as Record<string, unknown>;
  const declaration = typeof record.kind === "string";
  const out: Record<string, unknown> = {};
  for (const [member, field] of Object.entries(record)) {
    out[member] = member === String(key) ? wayTo(field, rest) : declaration && member === "metadata" ? field : shallowMember(field);
  }
  return out;
}
