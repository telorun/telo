import { barFilterKey, heldParams } from "./bar-params.js";
import type { Operator, Param } from "./collection.js";
import { readHeld, type RangeEntrySpec } from "./date-range-entry.js";
import { isDay, type HeldRange } from "./date-ranges.js";
import { FILTER_KEYS } from "./open-address.js";
import type { OptionSourceSpec } from "./option-source.js";
import { isRelativeValue, readRelative, relativeFormat, spellRelative, type RelativeValue } from "./relative-values.js";
import type { ValueLabel, WireText } from "./texts.js";
import { plainTypes, type JsonSchema } from "./validation.js";

export { barFilterKey };

type Scalar = string | number | boolean;

/** A value a default or a preset declares: a scalar, or one relative to now. */
type Declared = Scalar | RelativeValue;

/** A declared value as a bar holds it: a scalar's text, a relative value's spelling. */
const heldValue = (value: Declared): string => (isRelativeValue(value) ? spellRelative(value) : String(value));

export type Control = "auto" | "select" | "options" | "toggle" | "slider" | "tags" | "none";

/** A filter listed plainly, as a property and an operator. */
export interface FilterField {
  type: "value";
  property: string;
  operator: Operator;
  label: WireText;
  /** What each value the model labels is shown as. */
  labels?: ValueLabel[];
  schema: JsonSchema;
  /** Kept outside whatever the bar folds into, and never removable. */
  pinned: boolean;
  control: Control;
  /** Every value the choices offer, or only those present under the bar's other filters. */
  values: "all" | "present";
  /** Where the choices are records: the property's relation, or the field's own source. */
  options?: OptionSourceSpec;
  default?: Declared[];
}

/** A range of days over a `date` or `date-time` property, kept under `<property>.range`. */
export interface RangeFilterField extends RangeEntrySpec {
  type: "dateRange";
  property: string;
  label: WireText;
  schema: JsonSchema;
  format: "date" | "date-time";
  pinned: boolean;
}

/** One filter of a bar: listed plainly, or a range of days. */
export type BarField = FilterField | RangeFilterField;

export const isRange = (field: BarField): field is RangeFilterField => field.type === "dateRange";

export interface FilterPreset {
  label: WireText;
  /** The search the preset sets, where it sets one. */
  search?: string;
  /** A value with no `operator` sets the range over its property, to a preset's name. */
  values: { property: string; operator?: Operator; value: Declared[] }[];
}

/** The reserved query name the bar's search is held and sent under. */
const SEARCH = "search";

/** The bar's search as a filter of its own: a string held under `search`, sent as `search=<text>`. */
export function searchFilter(search: { pinned: boolean; default: string | null }, set: string): FilterField {
  return {
    type: "value",
    property: SEARCH,
    operator: "eq",
    label: { set, key: "searchFilter" },
    schema: { type: "string" },
    pinned: search.pinned,
    control: "auto",
    values: "all",
    ...(search.default === null ? {} : { default: [search.default] }),
  };
}

/** Whether a filter is the bar's search; no property of a collection can be, since `search` is reserved. */
export const isSearch = (field: BarField): boolean => field.type !== "dateRange" && field.property === SEARCH && field.operator === "eq";

/** Whether a filter is drawn: one with no control is set by a preset or a default alone. */
export const isDrawn = (field: BarField): boolean => field.type === "dateRange" || field.control !== "none";

/**
 * What a bar's filters hold, by filter. A filter that is not in it holds its
 * nothing and was never touched; one in it with no values is on show holding
 * nothing, or had a default the user cleared — a range so emptied is cleared.
 */
export type Values = Record<string, string[]>;

/** What a range filter holds: a preset's name, two instants or two days — typed in the wrong
 *  order included, which is shown as entered and never applied — or nothing. */
export const heldRange = (field: RangeFilterField, values: readonly string[]): HeldRange | null => {
  if (values.length !== 1) return null;
  const read = readHeld(field, values[0], field.format === "date-time");
  if ("held" in read) return read.held;
  const [from, to, ...rest] = values[0].split("/");
  return rest.length === 0 && isDay(from) && isDay(to) && from > to ? { from, to } : null;
};

/** Whether a filter can hold a value, by its property's type and listed values. */
function holds(field: BarField, value: string): boolean {
  if (value === "") return false;
  // A range holds a preset's name or a valid interval.
  if (field.type === "dateRange") return "held" in readHeld(field, value, field.format === "date-time");
  // Whether a property is absent is asked for, or nothing is.
  if (field.operator === "absent") return value === "true";
  // A switch is on or holds nothing.
  if (field.control === "toggle" && value === "false") return false;
  // A date or a date-time compared holds a value relative to now as it is spelled.
  if (readRelative(value) !== undefined) return relativeFormat(field.schema, field.operator) !== undefined;
  const listed = Array.isArray(field.schema.enum) && (field.operator === "eq" || field.operator === "in");
  if (listed && !field.schema.enum.some((allowed: unknown) => String(allowed) === value)) return false;
  const declared = plainTypes(field.schema);
  if (declared.length !== 1) return true;
  if (declared[0] === "boolean") return value === "true" || value === "false";
  if (declared[0] === "integer") return Number.isInteger(Number(value));
  if (declared[0] === "number") return Number.isFinite(Number(value));
  return true;
}

/**
 * Values read from outside the page, held to what the bar declares: an entry
 * for a filter it does not show, or holding a value the filter cannot — a
 * range naming a preset it lacks or no valid interval among them — is
 * dropped. `dropped` says whether anything was.
 */
export function admitted(fields: BarField[], read: unknown): { values: Values; dropped: boolean } {
  const values: Values = {};
  let dropped = false;
  for (const [key, held] of Object.entries((read ?? {}) as Record<string, unknown>)) {
    const field = fields.find((candidate) => barFilterKey(candidate) === key);
    const fits =
      field !== undefined &&
      Array.isArray(held) &&
      (held.length <= 1 || (field.type !== "dateRange" && field.operator === "in")) &&
      held.every((value) => typeof value === "string" && holds(field, value));
    if (fits) values[key] = held as string[];
    else dropped = true;
  }
  return { values, dropped };
}

/** What every filter holds before the user changes anything: a field's declared
 *  `default`, and the preset a range starts at as `startOf` says. */
export function declaredDefaults(fields: BarField[], startOf: (field: RangeFilterField) => string | null): Values {
  const values: Values = {};
  for (const field of fields) {
    if (field.type === "dateRange") {
      const start = startOf(field);
      if (start !== null) values[barFilterKey(field)] = [start];
    } else if (field.default) values[barFilterKey(field)] = field.default.map(heldValue);
  }
  return values;
}

/** The parameters a bar's values send; a value relative to now and a range are
 *  resolved by the read that sends them. */
export const paramsOf = (fields: BarField[], values: Values): Param[] => heldParams(fields, values);

export const sameValues = (one: Values, other: Values): boolean => {
  const text = (values: Values) => JSON.stringify(Object.keys(values).sort().map((key) => [key, values[key]]));
  return text(one) === text(other);
};

/** How many of the filters the bar draws hold a value. */
export const activeCount = (fields: BarField[], values: Values): number =>
  fields.filter((field) => isDrawn(field) && (values[barFilterKey(field)] ?? []).length > 0).length;

/** A preset value's filter key: a range's, where it names no operator. */
const presetValueKey = (entry: FilterPreset["values"][number]): string =>
  entry.operator === undefined ? barFilterKey({ type: "dateRange", property: entry.property }) : barFilterKey({ type: "value", property: entry.property, operator: entry.operator });

/** The filters the presets name between them; the search is named by any preset that sets one. */
const presetKeys = (presets: FilterPreset[]): string[] => [
  ...new Set([...presets.flatMap((preset) => preset.values.map(presetValueKey)), ...(presets.some((preset) => preset.search !== undefined) ? [SEARCH] : [])]),
];

/** A bar's values with a preset chosen: the filters the presets name between
 *  them set to what this one says — or cleared — and the rest as they were. */
export function withPreset(presets: FilterPreset[], chosen: FilterPreset, values: Values): Values {
  const next = { ...values };
  for (const key of presetKeys(presets)) next[key] = [];
  if (chosen.search) next[SEARCH] = [chosen.search];
  for (const entry of chosen.values) next[presetValueKey(entry)] = entry.value.map(heldValue);
  return next;
}

/** The first preset the bar's values are exactly; none when they are no preset's. */
export function activePreset(presets: FilterPreset[], values: Values): number {
  const keys = presetKeys(presets);
  const held = (from: Values) => JSON.stringify(keys.map((key) => from[key] ?? []));
  return presets.findIndex((preset) => held(withPreset(presets, preset, {})) === held(values));
}

/* ----------------------------------------------------------------- address */

const addressKey = (stateKey: string, field: BarField) => `${FILTER_KEYS}${stateKey}.${barFilterKey(field)}`;

/** A bar's values as the address carries them, held to what the bar declares —
 *  `dropped` says whether a value was not; nothing when it carries none of the
 *  bar's keys. A key is matched whole against a declared filter, and one
 *  present and empty holds nothing: a range so written is cleared. */
export function readAddress(search: string, stateKey: string, fields: BarField[]): { values: Values; dropped: boolean } | undefined {
  const query = new URLSearchParams(search);
  const read: Values = {};
  for (const field of fields) {
    const key = addressKey(stateKey, field);
    if (query.has(key)) read[barFilterKey(field)] = query.getAll(key).filter((value) => value !== "");
  }
  return Object.keys(read).length === 0 ? undefined : admitted(fields, read);
}

/** The query string with the bar's values written into it: a key per value,
 *  and one empty key for a filter holding none. */
export function writeAddress(search: string, stateKey: string, fields: BarField[], values: Values): string {
  const query = new URLSearchParams(search);
  for (const field of fields) {
    const key = addressKey(stateKey, field);
    query.delete(key);
    const held = values[barFilterKey(field)];
    if (!held) continue;
    if (held.length === 0) query.append(key, "");
    for (const value of held) query.append(key, value);
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

/* ----------------------------------------------------------------- storage */

const VERSION = 1;

export interface Stored {
  values: Values;
  /** The fold of a collapsible bar: as its placement declares it until the
   *  viewer folds or unfolds it, their choice from then on. */
  open?: boolean;
}

/** The storage key of a bar's state: scoped by where the application is
 *  mounted, so two applications on one origin keep theirs apart. */
export const storageKey = (mount: string, stateKey: string): string => `telo.ui:${mount === "" ? "/" : mount}:f:${stateKey}`;

const refused = new Set<string>();

/** Say, once per kind of storage, that the browser refuses it. */
function reportRefused(type: "local" | "session", error: unknown): void {
  if (refused.has(type)) return;
  refused.add(type);
  console.error(`The browser refuses ${type} storage, so filters are kept in memory: ${error instanceof Error ? error.message : String(error)}`);
}

/** The browser's storage of a kind, or nothing — said once — where the browser
 *  refuses it. */
export function browserStorage(type: "local" | "session"): Storage | undefined {
  try {
    const storage = type === "local" ? window.localStorage : window.sessionStorage;
    // A browser may hand the object over and refuse every use of it.
    storage.getItem("telo.ui");
    return storage;
  } catch (error) {
    reportRefused(type, error);
    return undefined;
  }
}

/** What a store holds for a bar, held to what the bar declares. `stale` says
 *  the entry held something it should not, and is to be rewritten. */
export function readStore(storage: Storage, key: string, fields: BarField[]): { stored?: Stored; stale: boolean } {
  const text = storage.getItem(key);
  if (text === null) return { stale: false };
  let entry: { v?: unknown; values?: unknown; open?: unknown };
  try {
    entry = JSON.parse(text);
  } catch {
    // Not an entry this renderer wrote: it is discarded.
    return { stale: true };
  }
  if (entry === null || typeof entry !== "object" || entry.v !== VERSION) return { stale: true };
  const { values, dropped } = admitted(fields, entry.values);
  return { stored: { values, ...(typeof entry.open === "boolean" ? { open: entry.open } : {}) }, stale: dropped };
}

/** Write a bar's entry. A store may be read and still take nothing — a full
 *  quota, a private mode: that is said once, and answered with `false`. */
export function writeStore(storage: Storage, type: "local" | "session", key: string, stored: Required<Stored>): boolean {
  try {
    storage.setItem(key, JSON.stringify({ v: VERSION, values: stored.values, open: stored.open }));
    return true;
  } catch (error) {
    reportRefused(type, error);
    return false;
  }
}
