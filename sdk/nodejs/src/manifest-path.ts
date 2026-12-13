/**
 * The CONCRETE PATH spelling of a place in a manifest (`routes[0].request.schema.query`)
 * and its FIELD PATH form (`routes[].handler`, `content.{}.encoder`): one writer
 * and one reader for every producer and consumer of the spelling. Normative
 * grammar: `sdk/manifest-path/README.md`; vectors beside it.
 */

/** One step of a concrete path: a key or a list index. */
export type ConcretePathKey = string | number;

/** One step of a field path: a key, a list index, or a wildcard. */
export type FieldPathSegment = ConcretePathKey | { readonly wildcard: "[]" | "{}" };

const SPLICE_KEY = "...";
const QUOTED_CHARACTERS = /[.[\]"*()|]/;
const BARE_KEY = /^[^.[\]"*()|]+/;

/** Whether `key` must be written as a quoted key in brackets. */
function needsQuoting(key: string): boolean {
  if (key === SPLICE_KEY) return false;
  return key === "" || key === "{}" || QUOTED_CHARACTERS.test(key);
}

/** `key` appended to `path`: `a.b`, `b` at the root, `a["b.c"]`. */
export function appendConcreteKey(path: string, key: string): string {
  if (needsQuoting(key)) return `${path}[${JSON.stringify(key)}]`;
  return path ? `${path}.${key}` : key;
}

/** A concrete path `rel` below `base`, both spelled by this grammar. */
export function joinConcretePath(base: string, rel: string): string {
  if (!base) return rel;
  if (!rel) return base;
  return rel.startsWith("[") ? `${base}${rel}` : `${base}.${rel}`;
}

/** The part of `path` below `base`, or undefined when `path` is not inside it. */
export function concretePathBelow(path: string, base: string): string | undefined {
  if (!base) return path;
  if (path.startsWith(`${base}.`)) return path.slice(base.length + 1);
  if (path.startsWith(`${base}[`)) return path.slice(base.length);
  return undefined;
}

/** The spelling of `keys`. */
export function concretePathOf(keys: readonly ConcretePathKey[]): string {
  let out = "";
  for (const key of keys) out = typeof key === "number" ? `${out}[${key}]` : appendConcreteKey(out, key);
  return out;
}

/** The spelling of a field path's segments. */
export function fieldPathOf(segments: readonly FieldPathSegment[]): string {
  let out = "";
  for (const segment of segments) {
    if (typeof segment === "number") out = `${out}[${segment}]`;
    else if (typeof segment === "string") out = appendConcreteKey(out, segment);
    else if (segment.wildcard === "[]") out = `${out}[]`;
    else out = out ? `${out}.{}` : "{}";
  }
  return out;
}

/** A field path's segments, or undefined off the grammar — a key spelled
 *  other than the one way the writer spells it included. */
export function parseFieldPath(path: string): FieldPathSegment[] | undefined {
  const out: FieldPathSegment[] = [];
  let i = 0;
  let expectKey = true;
  while (i < path.length) {
    if (path[i] === "[") {
      if (path[i + 1] === "]") {
        out.push({ wildcard: "[]" });
        i += 2;
      } else if (path[i + 1] === '"') {
        const end = quotedEnd(path, i + 1);
        if (end === undefined || path[end + 1] !== "]") return undefined;
        const raw = path.slice(i + 1, end + 1);
        const key = JSON.parse(raw) as string;
        if (!needsQuoting(key) || JSON.stringify(key) !== raw) return undefined;
        out.push(key);
        i = end + 2;
      } else {
        const match = /^\[(0|[1-9]\d*)\]/.exec(path.slice(i));
        if (!match) return undefined;
        out.push(Number(match[1]));
        i += match[0].length;
      }
      expectKey = false;
      continue;
    }
    if (!expectKey) {
      if (path[i] !== ".") return undefined;
      i++;
    }
    const rest = path.slice(i);
    const bare = /^\.\.\.(?=[.[]|$)/.test(rest) ? SPLICE_KEY : BARE_KEY.exec(rest)?.[0];
    if (bare === undefined) return undefined;
    out.push(bare === "{}" ? { wildcard: "{}" } : bare);
    i += bare.length;
    expectKey = false;
  }
  return expectKey && path.length > 0 ? undefined : out;
}

/** A concrete path's keys and indexes, or undefined off the grammar (a
 *  wildcard included). */
export function parseConcretePath(path: string): ConcretePathKey[] | undefined {
  const segments = parseFieldPath(path);
  if (!segments) return undefined;
  const keys: ConcretePathKey[] = [];
  for (const segment of segments) {
    if (typeof segment === "object") return undefined;
    keys.push(segment);
  }
  return keys;
}

/** The index of the closing quote of the JSON string opening at `from`. */
function quotedEnd(path: string, from: number): number | undefined {
  for (let i = from + 1; i < path.length; i++) {
    if (path[i] === "\\") i++;
    else if (path[i] === '"') return i;
  }
  return undefined;
}

/**
 * The value at `path`, or `undefined` when any segment is absent.
 *
 * Absence is what makes a candidate path a CHECK rather than a guess: a caller
 * offering several possible shapes can try each and know a hit is a real node.
 */
export function navigateConcretePath(root: Record<string, any>, path: string): unknown {
  const keys = parseConcretePath(path);
  if (!keys) return undefined;
  let current: unknown = root;
  for (const key of keys) {
    if (typeof key === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[key];
    } else {
      if (current === null || typeof current !== "object") return undefined;
      current = (current as Record<string, unknown>)[key];
    }
  }
  return current;
}

/**
 * Write `value` at a concrete path the caller read from `root`. A path
 * addressing nothing is a defect in whatever produced it, not in a manifest, so
 * it throws.
 */
export function assignConcretePath(root: Record<string, any>, path: string, value: unknown): void {
  const keys = parseConcretePath(path);
  if (!keys) throw new Error(`manifest path '${path}' is not a concrete path`);
  const last = keys.pop();
  let container: any = root;
  for (const key of keys) container = container?.[key];
  if (last === undefined || container === null || typeof container !== "object") {
    throw new Error(`manifest path '${path}' addresses no value in the resource`);
  }
  // An own data property, so a `__proto__` key never replaces the prototype.
  Object.defineProperty(container, last, { value, writable: true, enumerable: true, configurable: true });
}
