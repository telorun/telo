import { readKeptRange } from "./date-ranges.js";
import { holdsInstants, instantsReversed, readInstantRange } from "./range-instants.js";
import { browserStorage } from "./filter-state.js";
import { withoutRequiredPasswords } from "./password-values.js";
import { validate, type JsonSchema } from "./validation.js";

/** Where a form's or an action's values are kept, as the page document says. */
export interface KeptState {
  key?: string;
  address: boolean;
  store: { type: "memory" | "local" | "session" };
  fields: string[];
}

/** What every query key holding a form's or an action's values begins with —
 *  spelled apart from a filter bar's `_telo.f.`, so the two never read each
 *  other's entries under one key. */
export const VALUE_KEYS = "_telo.v.";

const VERSION = 1;

/** The storage key of a form's values, scoped by where the application is mounted. */
export const valueStorageKey = (mount: string, key: string): string => `telo.ui:${mount === "" ? "/" : mount}:v:${key}`;

/** The names of each date range's presets, by property: a range is kept as a
 *  preset's name or `{ from, to }`, not as the property holds it. */
export type KeptRanges = Readonly<Record<string, readonly string[]>>;

/** Whether a value kept for a property can be read back: a date range's held
 *  to its presets, any other to the property's interpreted profile. */
export function keepable(schema: JsonSchema, ranges: KeptRanges, property: string, value: unknown): boolean {
  const declared = (schema.properties as Record<string, JsonSchema> | undefined)?.[property] ?? {};
  if (Object.hasOwn(ranges, property)) {
    if (readKeptRange(value, ranges[property]) !== undefined) return true;
    const instants = holdsInstants(declared) ? readInstantRange(value, "UTC") : undefined;
    return instants !== undefined && !instantsReversed(instants);
  }
  // A nested password is left out of what is kept, so it is not missed on reading back.
  return validate(withoutRequiredPasswords(declared), value).length === 0;
}

/** What was kept for a form, held to what it keeps now; `dropped` says whether
 *  anything was not, so what was kept is rewritten. */
export interface KeptRead {
  values: Record<string, unknown>;
  dropped: boolean;
}

/** Values read from outside the page, held to what the form keeps: anything else is dropped. */
function admitted(schema: JsonSchema, state: KeptState, ranges: KeptRanges, read: Record<string, unknown>): KeptRead {
  const values: Record<string, unknown> = {};
  let dropped = false;
  for (const property of state.fields) {
    if (!Object.hasOwn(read, property)) continue;
    if (keepable(schema, ranges, property, read[property])) values[property] = read[property];
    else dropped = true;
  }
  return { values, dropped };
}

/** The values the address carries for a form, or nothing when it carries none. */
export function readValueAddress(search: string, schema: JsonSchema, state: KeptState, ranges: KeptRanges = {}): KeptRead | undefined {
  if (state.key === undefined || !state.address) return undefined;
  const query = new URLSearchParams(search);
  const read: Record<string, unknown> = {};
  for (const property of state.fields) {
    const text = query.get(`${VALUE_KEYS}${state.key}.${property}`);
    if (text === null) continue;
    try {
      read[property] = JSON.parse(text);
    } catch {
      // Not a value this renderer wrote: it is left out.
    }
  }
  return Object.keys(read).length === 0 ? undefined : admitted(schema, state, ranges, read);
}

/** The query string with a form's kept values written into it, each as its JSON. */
export function writeValueAddress(search: string, state: KeptState, record: Record<string, unknown>): string {
  const query = new URLSearchParams(search);
  for (const property of state.fields) {
    const key = `${VALUE_KEYS}${state.key}.${property}`;
    query.delete(key);
    if (record[property] !== undefined) query.set(key, JSON.stringify(record[property]));
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

/** The storage a form's state is kept in, or none: memory, no key, or a store
 *  the browser refuses. */
export function valueStorage(state: KeptState): Storage | undefined {
  return state.key === undefined || state.store.type === "memory" ? undefined : browserStorage(state.store.type);
}

export function readValueStore(storage: Storage, at: string, schema: JsonSchema, state: KeptState, ranges: KeptRanges = {}): KeptRead | undefined {
  const text = storage.getItem(at);
  if (text === null) return undefined;
  try {
    const entry = JSON.parse(text) as { v?: unknown; values?: unknown };
    if (entry?.v !== VERSION || entry.values === null || typeof entry.values !== "object") return undefined;
    return admitted(schema, state, ranges, entry.values as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

/** What an entry under a key holds now, as written: every property any entry sharing it keeps. */
function storedValues(storage: Storage, at: string): Record<string, unknown> {
  try {
    const entry = JSON.parse(storage.getItem(at) ?? "null") as { v?: unknown; values?: unknown } | null;
    return entry?.v === VERSION && entry.values !== null && typeof entry.values === "object" && !Array.isArray(entry.values)
      ? { ...(entry.values as Record<string, unknown>) }
      : {};
  } catch {
    // Not an entry this renderer wrote: it is replaced.
    return {};
  }
}

/** Write a form's kept values, property by property: each property it keeps
 *  set — or removed, when it holds none — and every other property another
 *  entry of the key keeps left as it is. `false` when the store takes nothing,
 *  which is then left alone — the values stay in memory. */
export function writeValueStore(storage: Storage, at: string, state: KeptState, record: Record<string, unknown>): boolean {
  try {
    const values = storedValues(storage, at);
    for (const property of state.fields) {
      if (record[property] === undefined) delete values[property];
      else values[property] = record[property];
    }
    storage.setItem(at, JSON.stringify({ v: VERSION, values }));
    return true;
  } catch (error) {
    console.error(`The browser refuses ${state.store.type} storage, so values are kept in memory: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
