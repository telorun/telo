/** Whether a value is an object of members; a picked file is one value. */
export const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Blob);

export const present = (value: unknown): boolean => value !== undefined && value !== null;

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
  }
  return a === b;
}

export function setMember(target: Record<string, unknown>, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, enumerable: true, writable: true, configurable: true });
}

/** What turns `before` into `after` as one merge-patch member, or `undefined` when nothing does. */
export function memberPatch(before: unknown, after: unknown): unknown {
  if (!present(after)) return present(before) ? null : undefined;
  if (isRecord(after)) {
    const diff = objectPatch(isRecord(before) ? before : {}, after);
    return isRecord(before) && Object.keys(diff).length === 0 ? undefined : diff;
  }
  return sameValue(before, after) ? undefined : after;
}

/** Whether a property's two values differ as a merge patch tells them apart: a null is nothing, an object is compared by its members. */
export const differs = (before: unknown, after: unknown): boolean => memberPatch(before, after) !== undefined;

/** `target` with the named members as `from` holds them, one it does not hold left out. */
export function withMembers(target: Record<string, unknown>, names: readonly string[], from: Record<string, unknown>): Record<string, unknown> {
  const taken = { ...target };
  for (const name of names) {
    if (present(from[name])) setMember(taken, name, from[name]);
    else delete taken[name];
  }
  return taken;
}

/** The patch of an object's members: a changed one sent (an object recursively), a removed one as `null`. */
function objectPatch(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const name of new Set([...Object.keys(after), ...Object.keys(before)])) {
    const change = memberPatch(before[name], after[name]);
    if (change !== undefined) setMember(patch, name, change);
  }
  return patch;
}

/** The record a merge patch leaves: a `null` removes its member, an object is applied member by member. */
export function patched(record: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...record };
  for (const [name, change] of Object.entries(patch)) {
    if (!present(change)) delete next[name];
    else setMember(next, name, isRecord(change) ? patched(isRecord(record[name]) ? record[name] : {}, change) : change);
  }
  return next;
}
