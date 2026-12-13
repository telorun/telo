import { appendConcreteKey, concretePathOf, fieldPathOf, joinConcretePath, parseConcretePath as parseKeys, parseFieldPath } from "@telorun/sdk";
import { isRecord } from "./utils";

/**
 * The concrete field-map path grammar — `@telorun/sdk`'s, read and written here
 * for every consumer: the value reader (node ports, edge inputs), the
 * JSON-pointer builder (edge inputs), and the writer (ref writes / delete-prune)
 * MUST agree on it; drift silently mis-targets a write. Route them all here.
 *
 * A key follows a `.`, an index is in brackets (`routes[2].handler`), and a key
 * a bare spelling cannot hold is a JSON string in brackets (`tokens["font.body"]`).
 */

export { appendConcreteKey, joinConcretePath };

/** A concrete path's keys and indexes (`routes[2].handler` →
 *  `["routes", 2, "handler"]`). A path off the grammar is a defect in whatever
 *  produced it, so it throws. */
export function parseConcretePath(path: string): (string | number)[] {
  const keys = parseKeys(path);
  if (!keys) throw new Error(`'${path}' is not a concrete path`);
  return keys;
}

/** Concrete path for a JSON pointer (`/routes/2/handler` → `routes[2].handler`)
 *  — the inverse of {@link concretePathToPointer}, and the spelling the analyzer
 *  addresses a site by (its eval paths, its CEL scope query). */
export function pointerToConcretePath(pointer: string): string {
  return concretePathOf(pointerToKeys(pointer));
}

/** Key path for a JSON pointer (`/routes/2/handler` → `["routes",2,"handler"]`),
 *  keeping a dotted map key whole. */
export function pointerToKeys(pointer: string): (string | number)[] {
  const keys: (string | number)[] = [];
  for (const raw of pointer.replace(/^\//, "").split("/")) {
    if (raw === "") continue;
    const segment = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    keys.push(/^\d+$/.test(segment) ? Number(segment) : segment);
  }
  return keys;
}

/** A path with every index erased to the list wildcard: the place it is
 *  written at (`children[0].content[1].ref` → `children[].content[].ref`). */
export function placeOfPath(path: string): string {
  const segments = parseFieldPath(path);
  if (!segments) throw new Error(`'${path}' is not a field path`);
  return fieldPathOf(segments.map((segment) => (typeof segment === "number" ? { wildcard: "[]" as const } : segment)));
}

/** The list a concrete path's entry sits in, read against a slot pattern
 *  (`children[].ref` → `children` and 2 for `children[2].ref`; a pattern may name
 *  indexes before its first `[]`: `steps[0].then[].invoke`). */
export function listEntryOf(pattern: string, path: string): { array: string; index: number } | undefined {
  const segments = parseFieldPath(pattern);
  const keys = parseKeys(path);
  if (!segments || !keys) return undefined;
  const at = segments.findIndex((segment) => typeof segment === "object" && segment.wildcard === "[]");
  if (at < 0 || keys.length <= at) return undefined;
  for (let i = 0; i < at; i++) if (segments[i] !== keys[i]) return undefined;
  const index = keys[at];
  return typeof index === "number" ? { array: concretePathOf(keys.slice(0, at)), index } : undefined;
}

/** JSON pointer for a concrete path (`routes[2].handler` → `/routes/2/handler`). */
export function concretePathToPointer(path: string): string {
  return "/" + parseConcretePath(path).map((key) => String(key).replace(/~/g, "~0").replace(/\//g, "~1")).join("/");
}

/** Reads the value at a concrete path in a data tree, or undefined. */
export function readConcretePath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const key of parseConcretePath(path)) {
    if (typeof key === "number") cur = Array.isArray(cur) ? cur[key] : undefined;
    else cur = isRecord(cur) ? cur[key] : undefined;
  }
  return cur;
}

/** Trailing array index of a concrete path, or -1. Used to order a batch's
 *  removals high-to-low so array splices don't shift earlier targets. */
export function leafConcreteIndex(path: string): number {
  const last = parseConcretePath(path).at(-1);
  return typeof last === "number" ? last : -1;
}

/**
 * Sets (or, when `value === null`, clears) the slot at a concrete path on a
 * mutable fields tree. Intermediate containers are created on demand (so an
 * append to `targets[len]` materializes the array / object). Clearing deletes
 * an object key or splices an array index.
 *
 * Note: clearing a *sub-field* (`mounts[0].type`) removes only that key and
 * leaves its container object (the typeless `{ path }` mount) — clearing a slot
 * is deliberately not the same as removing the slot's container.
 */
export function writeConcretePath(
  fields: Record<string, unknown>,
  path: string,
  value: unknown,
  /** Write a `null` as the value rather than clearing the slot. */
  options: { keepNull?: boolean } = {},
): void {
  const clears = value === null && !options.keepNull;
  const keys = parseConcretePath(path);
  let parent: Record<string, unknown> | unknown[] = fields;
  keys.forEach((key, t) => {
    const isLeaf = t === keys.length - 1;
    const holder = parent as Record<string | number, unknown>;
    if (isLeaf) {
      if (!clears) holder[key] = value;
      else if (Array.isArray(parent)) {
        if (typeof key === "number" && key < parent.length) parent.splice(key, 1);
      } else delete holder[key];
      return;
    }
    const next = keys[t + 1];
    if (typeof next === "number") {
      if (!Array.isArray(holder[key])) holder[key] = [];
    } else if (!isRecord(holder[key])) holder[key] = {};
    parent = holder[key] as Record<string, unknown> | unknown[];
  });
}
