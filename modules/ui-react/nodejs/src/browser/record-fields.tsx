import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Presentation } from "./presented-text.js";
import { FileField, refusalsOf } from "./file-field.js";
import { ChosenFiles } from "./file-entry.js";
import { clockBindings, useClockPlace, useClockSite } from "./clock-site.js";
import type { Option, Semantics } from "../contract/ui-react-controls.js";
import { holds, type Binding } from "./delegated.js";
import { overInside, overRead, storedInside, unchangedFrom, UnreadInput, type Entering, type Over, type StoredRecord } from "./edit-record.js";
import { differs, setMember } from "./merge-patch.js";
import { extendRoots, type Roots } from "./scope.js";
import { ChipsSelect, narrowed } from "./chips-select.js";
import { SelectList } from "./choice-lists.js";
import { ErrorNode } from "./nodes.js";
import { DateRangeControl, pageMoment } from "./date-range-control.js";
import { daysOf, presetNamed, presetNames, spanOf, unavailable, type PresetsSpec, type RangeEntrySpec } from "./date-range-entry.js";
import { heldAsInstants, isDay, rangeLongerThan, readKeptRange, type DayRange, type HeldRange, type InstantRange, type LengthUnit, type RangeLength, type RequiredEnds } from "./date-ranges.js";
import { currentLocale } from "./ambient-roots.js";
import { dayOfInstant, holdsInstants, instantOf, instantsReversed, readInstantRange, type RangeSide } from "./range-instants.js";
import { useStep } from "./control-size.js";
import { useControls } from "./effective-controls.js";
import { PasswordEntry } from "./password-entry.js";
import { isPassword } from "./password-values.js";
import { optionKey, searchable, useChosenOptions, useOptionPages, type ChoiceOption, type OptionSourceSpec } from "./option-source.js";
import { useRested } from "./rested-text.js";
import { resolveRequest, type AddressWire } from "./address-wire.js";
import { useHost } from "./host.js";
import { ParsedText, parsedEntryOf, sameParsed, type FormatAnswer, type ParseAnswer, type ParsedEntry } from "./parsed-text.js";
import { Picker } from "./picker.js";
import { issuePlace, issueText, problemOf } from "./problem-details.js";
import { RendererContext, underMount } from "./renderer-context.js";
import type { SurfaceSpec } from "./surface.js";
import { findingText, labelFor, useSay, useText, type Say, type ValueLabel, type WireText } from "./texts.js";
import { requestErrorOf, unansweredError } from "./ui-error.js";
import type { ChangeKind } from "./typing-pause.js";
import { equal, plainTypes, validate, type JsonSchema } from "./validation.js";

/** The text warning of a range longer than its limit, by unit. */
export const LONGER_THAN: Record<LengthUnit, string> = {
  day: "rangeLongerThanDays",
  week: "rangeLongerThanWeeks",
  month: "rangeLongerThanMonths",
  quarter: "rangeLongerThanQuarters",
  year: "rangeLongerThanYears",
};

/** One field of a record being entered, as the page document says: tagged by
 *  `type`, drawn while `visible` holds, in the group it names. */
export interface Field {
  type: "input" | "choice" | "picker" | "dateRange" | "parsedText" | "object" | "repeater" | "union" | "keyValue" | "file";
  property: string;
  label: WireText;
  /** Drawn under the control as its hint. */
  description?: WireText | null;
  /** What each value the model labels is shown as. */
  labels?: ValueLabel[];
  /** An object, repeater, union or key-value field's: how its property's value is drawn as text. */
  present?: Presentation;
  group?: string;
  visible?: Binding;
  control?: "auto" | "select" | "options" | "toggle" | "slider" | "tags";
  options?: OptionSourceSpec;
  surface?: SurfaceSpec;
  /** An input field's: its empty control is the empty text, not no value. */
  allowBlank?: boolean;
  /** An input field's HTML autofill token; absent, autofill is off. */
  autocomplete?: string;
  /** A date range's presets, or null where it names none. */
  presets?: PresetsSpec | null;
  /** The preset a date range starts at, written by its author; null where none is. */
  default?: string | null;
  maximumLength?: RangeLength;
  warnLongerThan?: RangeLength;
  weekNumbers?: boolean;
  /** The zone a date range's days are days of; absent, the page's. */
  timeZone?: string;
  /** Its value is written to the page's address: it can be cleared, and no viewer keeps a default for it. */
  shared?: boolean;
  /** Where a parsed-text field's typed text is read into its value. */
  parse?: AddressWire;
  /** Where a parsed-text field's held value is written as its text. */
  format?: AddressWire;
  /** An object field's nested record, or a repeater's each row: the shape it is held to beside its property's, and its own fields and groups. */
  model?: JsonSchema;
  /** A repeater over a map, whose rows each enter a key; over a list, none. */
  keyed?: boolean;
  fields?: Field[];
  groups?: Group[];
  /** A union field's: the member naming the record's shape, and the shapes offered, in order. */
  discriminator?: string;
  variants?: Variant[];
  /** Members every record of these nested fields holds, which none enters: a variant's discriminator. Set by the renderer. */
  fixed?: Record<string, unknown>;
  /** A file field's look, whether it holds a list of files, and what it refuses before the model does. */
  display?: "button" | "dropzone";
  multiple?: boolean;
  mediaTypes?: string[] | null;
  maxBytes?: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** A value a field holds that its control cannot enter — one of another branch of a union — drawn read-only and sent as it is. */
export class HeldValue {
  constructor(readonly value: unknown) {}
}

/** One row of a key-value field: the typed key and what its value's control holds. */
export interface EntryRow {
  key: string;
  value: unknown;
}

/** One row of a repeater field: the typed key of a map's (`""` for a list's), what its nested fields hold, and the members of the record no nested field enters, kept as read. */
export interface RepeatRow {
  key: string;
  values: EnteredValues;
  held: Record<string, unknown>;
}

/** One shape of a union field: the value its discriminator holds, and the nested fields entering it. */
export interface Variant {
  value: string;
  label: WireText;
  model: JsonSchema;
  fields: Field[];
  groups: Group[];
}

/** What a union field holds: the chosen variant, `""` for none, and each variant's record, kept while another is chosen. */
export interface UnionValue {
  chosen: string;
  records: Record<string, RepeatRow>;
}

/** A variant as the nested record it is entered as. */
const variantRecord = (field: Field, variant: Variant): Field => ({
  type: "object",
  property: field.property,
  label: variant.label,
  model: variant.model,
  fields: variant.fields,
  groups: variant.groups,
  fixed: { [field.discriminator!]: variant.value },
});

/** The variant a stored record is one of, by its discriminator alone. */
const variantOf = (field: Field, record: unknown): Variant | undefined =>
  isRecord(record) ? field.variants!.find((variant) => variant.value === record[field.discriminator!]) : undefined;

/** The chosen variant of what a union field holds, with what its controls hold; none where nothing is chosen or a stored variant is not offered. */
function chosenOfUnion(field: Field, value: unknown): { record: Field; row: RepeatRow } | undefined {
  if (value === undefined || value instanceof HeldValue) return undefined;
  const { chosen, records } = value as UnionValue;
  const variant = field.variants!.find((each) => each.value === chosen);
  return variant && { record: variantRecord(field, variant), row: records[chosen] };
}

/** The place a row is keyed by within its field: a map's key, a list's index. */
export const rowPlace = (field: Field, row: RepeatRow, index: number): string => (field.keyed ? row.key : String(index));

const SCALAR_TYPES = ["string", "number", "integer", "boolean"];

/** Whether a union branch is one a control can enter: a plain value or a list of them. */
function enterable(branch: JsonSchema): boolean {
  const types = plainTypes(branch);
  if (types.length === 0) return Array.isArray(branch.enum);
  if (types.join() === "array") return isRecord(branch.items) && enterable(branch.items as JsonSchema);
  return types.every((type) => SCALAR_TYPES.includes(type));
}

/** What a control enters of a property: a union (`anyOf`, no `type`) with exactly one branch it can enter is read as that branch beside the union's own keywords, any other property as itself. */
export function viewOf(schema: JsonSchema): JsonSchema {
  if (schema.type !== undefined || !Array.isArray(schema.anyOf)) return schema;
  const branches = (schema.anyOf as unknown[]).filter(isRecord).filter((branch) => enterable(branch as JsonSchema)) as JsonSchema[];
  if (branches.length !== 1) return schema;
  const { anyOf: _union, ...own } = schema;
  return { ...own, ...branches[0] };
}

/** Whether a stored value is of the branch a control enters. */
function ofBranch(value: unknown, branch: JsonSchema): boolean {
  const types = plainTypes(branch);
  if (types.length === 0) return Array.isArray(branch.enum) && branch.enum.some((allowed: unknown) => equal(allowed, value));
  return types.some((type) =>
    type === "array" ? Array.isArray(value) : type === "integer" ? Number.isInteger(value) : type === "number" ? typeof value === "number" : typeof value === type,
  );
}

const valueSchemaOf = (property: JsonSchema): JsonSchema => (isRecord(property.additionalProperties) ? (property.additionalProperties as JsonSchema) : {});

/** The control of each row's value, as an input field of the key-value field's own label and control. */
const memberOf = (field: Field): Field => ({ type: "input", property: field.property, label: field.label, control: field.control ?? "auto" });

/** Whether any field, a nested one included, says what autofill it takes: its form then leaves autofill on. */
export const holdsAutofill = (fields: readonly Field[]): boolean =>
  fields.some((field) => field.autocomplete !== undefined || holdsAutofill(field.fields ?? []) || (field.variants ?? []).some((variant) => holdsAutofill(variant.fields)));

/** The key of a field's place — a path of properties, a nested field's under the object field holding it — in the maps of errors and touched fields. */
export const placeKey = (path: readonly string[]): string => path.map((segment) => segment.replace(/~/g, "~0").replace(/\//g, "~1")).join("/");

/** Every place a set of fields draws, nested ones included. */
export function placeKeys(fields: readonly Field[], prefix: readonly string[] = [], values?: EnteredValues): string[] {
  return fields.flatMap((field) => {
    const own = [...prefix, field.property];
    const held = values?.[field.property];
    if (field.type === "object") return [placeKey(own), ...placeKeys(field.fields ?? [], own, held as EnteredValues | undefined)];
    if (field.type === "union") {
      const chosen = chosenOfUnion(field, held);
      return [placeKey(own), ...(chosen ? placeKeys(chosen.record.fields!, own, chosen.row.values) : [])];
    }
    if (field.type !== "repeater") return [placeKey(own)];
    // A repeater's rows are drawn where the values hold them: each a place, its nested fields below.
    const rows = Array.isArray(held) ? (held as RepeatRow[]) : [];
    return [placeKey(own), ...rows.flatMap((row, at) => [placeKey([...own, rowPlace(field, row, at)]), ...placeKeys(field.fields ?? [], [...own, rowPlace(field, row, at)], row.values)])];
  });
}

/** The place an issue's path within the record lands on: the deepest field it
 *  names, descending through object fields while the path still names one and
 *  through a repeater's row, a list's index or a map's key, into the row's fields. */
export function landing(fields: readonly Field[], path: readonly string[]): string[] | undefined {
  const field = fields.find((each) => each.property === path[0]);
  if (!field) return undefined;
  if (field.type === "repeater" && path.length > 1) {
    // The row the pointer names, then the nested field within it.
    const within = path.length > 2 ? landing(field.fields ?? [], path.slice(2)) : undefined;
    return [field.property, path[1], ...(within ?? [])];
  }
  if (field.type === "union" && path.length > 1) {
    // Every variant's fields, the deepest landing: only the chosen one's places are drawn.
    const found = field.variants!.map((variant) => landing(variant.fields, path.slice(1)) ?? []);
    return [field.property, ...found.reduce((deepest, each) => (each.length > deepest.length ? each : deepest), [])];
  }
  const inner = field.type === "object" && path.length > 1 ? landing(field.fields ?? [], path.slice(1)) : undefined;
  return [field.property, ...(inner ?? [])];
}

/** The parsed-text entries a set of fields holds, nested ones included. */
export function parsedEntriesOf(fields: readonly Field[], values: EnteredValues): ParsedEntry[] {
  return fields.flatMap((field) => {
    if (field.type === "union") {
      const chosen = chosenOfUnion(field, values[field.property]);
      return chosen ? parsedEntriesOf(chosen.record.fields!, chosen.row.values) : [];
    }
    return field.type === "parsedText"
      ? [values[field.property] as ParsedEntry]
      : field.type === "object"
        ? parsedEntriesOf(field.fields ?? [], values[field.property] as EnteredValues)
        : field.type === "repeater"
          ? (values[field.property] as RepeatRow[]).flatMap((row) => parsedEntriesOf(field.fields ?? [], row.values))
          : [];
  });
}

/** The schema a kept value is read back against: an object field's property held to its model too, and a repeater's records. */
export function heldSchema(schema: JsonSchema, fields: readonly Field[]): JsonSchema {
  const nested = fields.filter((field) => (field.type === "object" || field.type === "repeater") && schema.properties?.[field.property] !== undefined);
  if (nested.length === 0) return schema;
  const properties = { ...schema.properties };
  for (const field of nested) {
    const rows = field.keyed ? { type: "object", additionalProperties: field.model } : { type: "array", items: field.model };
    properties[field.property] = { allOf: [properties[field.property], field.type === "repeater" ? rows : field.model] };
  }
  return { ...schema, properties };
}

/** A date range field's entry, every member filled. */
export const rangeEntry = (field: Field): RangeEntrySpec => ({
  presets: field.presets ?? null,
  default: field.default ?? null,
  ...(field.maximumLength ? { maximumLength: field.maximumLength } : {}),
  ...(field.warnLongerThan ? { warnLongerThan: field.warnLongerThan } : {}),
  weekNumbers: field.weekNumbers ?? false,
  // The page document fills a range's surface.
  surface: field.surface!,
  ...(field.timeZone ? { timeZone: field.timeZone } : {}),
  ...(field.shared ? { shared: true } : {}),
});

/** What a date range field holds while values are entered: what it was chosen
 *  as — a preset's name, or two days — and the days that comes to, resolved
 *  when the form starts and when it is chosen, `""` for an open end. */
export interface RangeValue {
  held: HeldRange | null;
  from: string;
  to: string;
  /** The two instants it was read as, or a preset finer than a day came to; none once days are chosen. */
  instants?: InstantRange;
  /** Whether one of them, under no preset's name, is no day's edge, so the two days do not say what is held. */
  timed?: boolean;
}

const rangeZone = (field: Field): string => field.timeZone ?? currentLocale().timeZone;

/** Two instants as a date range field holds them, each on the day it stands on. */
export function instantsHeld(instants: InstantRange, field: Field): RangeValue {
  const ends = (["from", "to"] as const).map((side) => (instants[side] === null ? null : dayOfInstant(instants[side], side, rangeZone(field))));
  const [from, to] = ends.map((end) => end?.day ?? null) as [string | null, string | null];
  return { held: { from, to }, from: from ?? "", to: to ?? "", instants, ...(ends.some((end) => end?.edge === false) ? { timed: true } : {}) };
}

/** A range chosen, resolved as its field holds one. */
function rangeChosen(held: HeldRange | null, entry: RangeEntrySpec, field: Field): RangeValue {
  const at = pageMoment(field.timeZone);
  const days = held === null ? undefined : daysOf(entry, held, at);
  const span = held === null ? undefined : spanOf(entry, held, at);
  return { held, from: days?.from ?? "", to: days?.to ?? "", ...(span && heldAsInstants(span) ? { instants: span } : {}) };
}

/** Which members of the range the property requires. */
export const requiredEnds = (schema: JsonSchema): RequiredEnds => {
  const required = Array.isArray(schema.required) ? schema.required : [];
  return { from: required.includes("from"), to: required.includes("to") };
};

/** Why a field writing to the page's address takes no such range, as the key of what it says; undefined for one it takes. */
export function rangeRefusal(field: Field, schema: JsonSchema, range: DayRange | InstantRange): string | undefined {
  if (heldAsInstants(range) ? instantsReversed(range) : range.from !== null && range.to !== null && range.from > range.to) return "rangeStartsAfterEnd";
  const required = requiredEnds(schema);
  if ((required.from && range.from === null) || (required.to && range.to === null)) return "presetOpenEnded";
  return field.maximumLength && rangeLongerThan(range, field.maximumLength, rangeZone(field)) ? "presetTooLong" : undefined;
}

/** The ends a range holds, an open one left out. */
const endsOf = (range: InstantRange): Record<string, string> => Object.fromEntries(Object.entries(range).filter(([, end]) => end !== null));

/** A date range as a form keeps it: the name, or `{ from, to }` with each day it holds. */
function keptRange(value: RangeValue): unknown {
  if (value.held === null) return undefined;
  if (typeof value.held === "string") return value.held;
  if (value.timed) return endsOf(value.instants!);
  return { ...(value.held.from !== null ? { from: value.held.from } : {}), ...(value.held.to !== null ? { to: value.held.to } : {}) };
}

/** A stored range ending before it starts, held as it is so the field shows it
 *  invalid and a save is refused, never silently cleared; a kept value read
 *  back is held to `keepable` before it gets here. */
function reversedRange(value: unknown): DayRange | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { from, to, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || !isDay(from) || !isDay(to) || from <= to) return null;
  return { from, to };
}

/** What a date range field shows for a value kept or edited: a preset's name
 *  resolved today, or two days or instants as they are. */
function enteredRange(value: unknown, field: Field, schema: JsonSchema): RangeValue {
  if (typeof value !== "string" && holdsInstants(schema)) {
    const instants = readInstantRange(value, rangeZone(field));
    return instants ? instantsHeld(instants, field) : { held: null, from: "", to: "" };
  }
  const entry = rangeEntry(field);
  const held = readKeptRange(value, presetNames(entry)) ?? reversedRange(value);
  return rangeChosen(held, entry, field);
}

/** A labelled section of a form, drawn while `visible` holds. */
export interface Group {
  name: string;
  label: WireText;
  description?: WireText;
  visible?: Binding;
}

type Widget =
  | "checkbox"
  | "switch"
  | "select"
  | "multiselect"
  | "single-options"
  | "options"
  | "slider"
  | "number"
  | "date"
  | "datetime-local"
  | "time"
  | "textarea"
  | "password"
  | "text"
  | "tags";

const itemsOf = (schema: JsonSchema): JsonSchema =>
  schema.items !== null && typeof schema.items === "object" && !Array.isArray(schema.items) ? schema.items : {};

const isList = (schema: JsonSchema) => plainTypes(schema).join() === "array";

/** The control a property is entered with, from what the model says it is. */
export function controlFor(schema: JsonSchema): Widget {
  const types = plainTypes(schema);
  // A list is entered whole: chosen from its items' values, or typed one item at a time.
  if (types.includes("array")) return Array.isArray(itemsOf(schema).enum) ? "options" : "tags";
  if (types.includes("boolean")) return "checkbox";
  if (Array.isArray(schema.enum)) return "select";
  if (types.includes("number") || types.includes("integer")) return "number";
  if (schema.format === "date") return "date";
  if (schema.format === "date-time") return "datetime-local";
  if (schema.format === "time") return "time";
  // Before a document's multi-line box, which shows what it holds.
  if (isPassword(schema)) return "password";
  // Multi-line only where the model says the text is a document.
  if (typeof schema.contentMediaType === "string" && schema.contentMediaType.startsWith("text/")) return "textarea";
  return "text";
}

/** The control an input field is drawn with: the one it names, or the one the model calls for. */
function widgetOf(field: Field, schema: JsonSchema): Widget {
  const many = isList(schema);
  switch (field.control) {
    case "select":
      return many ? "multiselect" : "select";
    case "options":
      return many ? "options" : "single-options";
    case "toggle":
      return "switch";
    case "slider":
      return "slider";
    case "tags":
      return "tags";
    default:
      return controlFor(schema);
  }
}

/** What a list or a single value is chosen from: the listed values, or yes and no. */
function listedValues(element: JsonSchema): unknown[] {
  return Array.isArray(element.enum) ? element.enum : plainTypes(element).includes("boolean") ? [true, false] : [];
}

/** What a value is shown as among the options: its label, yes or no, or its text. */
export type ShowValue = (value: unknown) => string;

/** The options a list or a single value is chosen from, each shown as `show` says. */
function listedOptions(element: JsonSchema, show: ShowValue = String): { value: unknown; option: Option }[] {
  return listedValues(element).map((value) => ({ value, option: { key: String(value), label: show(value) } }));
}

/** How a field shows a value of its property: the label the model gives it,
 *  yes or no, or its text. */
export function useShowValue(labels: readonly ValueLabel[] | undefined): ShowValue {
  useClockPlace([labels]);
  const text = useText();
  const say = useSay();
  return (value) => {
    const label = labelFor(labels, value);
    if (label) return text(label);
    return typeof value === "boolean" ? say(value ? "yes" : "no") : String(value);
  };
}

/** What the controls hold, by property. */
export type EnteredValues = Record<string, unknown>;

const pad = (value: number) => String(value).padStart(2, "0");

const chosenOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]);

/** A repeater's row over a stored record: what each nested field holds, and the members none enters kept as they were read. */
function enteredRow(field: Field, key: string, record: unknown): RepeatRow {
  const read = isRecord(record) ? record : {};
  const entering = new Set(field.fields!.map((each) => each.property));
  return { key, values: enteredValues(field.model!, field.fields!, read), held: Object.fromEntries(Object.entries(read).filter(([name]) => !entering.has(name))) };
}

/** A row added to a repeater: its nested fields start from their properties' defaults. */
export function newRow(field: Field): RepeatRow {
  const properties = (field.model?.properties ?? {}) as Record<string, JsonSchema>;
  const start = Object.fromEntries(field.fields!.flatMap((each) => (properties[each.property]?.default !== undefined ? [[each.property, properties[each.property].default]] : [])));
  return enteredRow(field, "", start);
}

/** What a control shows for a stored value. */
function entered(value: unknown, field: Field, schema: JsonSchema): unknown {
  if (field.type === "keyValue") {
    const member = memberOf(field);
    const element = valueSchemaOf(schema);
    return isRecord(value) ? Object.entries(value).map(([key, each]): EntryRow => ({ key, value: entered(each, member, element) })) : [];
  }
  if (field.type === "object") return enteredValues(field.model!, field.fields!, isRecord(value) ? value : undefined);
  if (field.type === "union") {
    const stored = variantOf(field, value);
    if (stored === undefined && value !== undefined && value !== null) return new HeldValue(value);
    const records = field.variants!.map((variant) => {
      const record = variantRecord(field, variant);
      return [variant.value, variant === stored ? enteredRow(record, "", value) : newRow(record)];
    });
    return { chosen: stored?.value ?? "", records: Object.fromEntries(records) } satisfies UnionValue;
  }
  if (field.type === "repeater") {
    if (field.keyed) return isRecord(value) ? Object.entries(value).map(([key, each]) => enteredRow(field, key, each)) : [];
    return Array.isArray(value) ? value.map((each) => enteredRow(field, "", each)) : [];
  }
  if (field.type === "choice" || field.type === "picker") return chosenOf(value);
  if (field.type === "dateRange") return enteredRange(value, field, schema);
  if (field.type === "parsedText") return parsedEntryOf(value);
  // A file is never kept nor started from: a field holds the files picked in this form.
  if (field.type === "file") return new ChosenFiles();
  const view = viewOf(schema);
  if (view !== schema && value !== null && value !== undefined && !ofBranch(value, view)) return new HeldValue(value);
  schema = view;
  const widget = widgetOf(field, schema);
  if (widget === "options" || widget === "tags" || widget === "multiselect") {
    const items = itemsOf(schema);
    // A boolean item has no control of its own: it is typed as its text.
    const text = (item: unknown) => (item === null || item === undefined ? "" : typeof item === "boolean" ? String(item) : (entered(item, { ...field, control: "auto" }, items) as string));
    return Array.isArray(value) ? value.map(text) : [];
  }
  if (widget === "checkbox" || widget === "switch") return value === true;
  if (value === null || value === undefined) return "";
  if (widget === "datetime-local") {
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  return String(value);
}

/** What the control of a field's property holds with nothing entered: where a held value was removed. */
export const emptyEntry = (field: Field, schema: JsonSchema): unknown => entered(undefined, field, viewOf(schema));

/** One typed item of a list, as the type its `items` declare. Text that is no
 *  value of that type is kept as typed, for validation to refuse. */
function storedItem(text: string, items: JsonSchema): unknown {
  const widget = controlFor(items);
  if (widget === "checkbox") return text === "true" ? true : text === "false" ? false : text;
  if (widget === "number") return Number.isNaN(Number(text)) ? text : Number(text);
  // The field stands for the item's type alone; its label is never read.
  return stored(text, { type: "input", property: "", label: { message: [], lang: "und" }, control: "auto" }, items, {});
}

/** How the record of a set of controls is read: with `every` field in it, a hidden one included, or judging what is hidden over the record an object field's nested one is held `over`. */
interface Reading {
  every?: true;
  over?: Over;
}

/** The value sent for what a control holds; `undefined` leaves the property out. */
function stored(value: unknown, field: Field, schema: JsonSchema, roots: Roots, { every, over }: Reading = {}): unknown {
  if (value instanceof HeldValue) return value.value;
  if (field.type === "keyValue") {
    const member = memberOf(field);
    const element = valueSchemaOf(schema);
    const text = plainTypes(viewOf(element)).includes("string");
    const map: Record<string, unknown> = {};
    for (const row of value as EntryRow[]) {
      if (row.key === "") continue;
      const each = stored(row.value, member, element, roots);
      // An emptied text value is the empty text; any other emptied value leaves its entry out.
      if (each !== undefined) map[row.key] = each;
      else if (text) map[row.key] = "";
    }
    return Object.keys(map).length > 0 ? map : undefined;
  }
  if (field.type === "object") {
    const nested = value as EnteredValues;
    const inside = over && overInside(over, field.property);
    return controlRecord(field.model!, every ? field.fields! : shownFields(field.model!, field.fields!, nested, roots, field.groups, inside), nested, roots, { every, over: inside });
  }
  if (field.type === "union") {
    const chosen = chosenOfUnion(field, value);
    return chosen && rowRecord(chosen.record, chosen.row, roots, every);
  }
  if (field.type === "repeater") {
    const rows = value as RepeatRow[];
    if (!field.keyed) return rows.length > 0 ? rows.map((row) => rowRecord(field, row, roots, every)) : undefined;
    const map: Record<string, unknown> = {};
    for (const row of rows) if (row.key !== "") map[row.key] = rowRecord(field, row, roots, every);
    return Object.keys(map).length > 0 ? map : undefined;
  }
  if (field.type === "choice" || field.type === "picker") {
    const chosen = value as unknown[];
    if (isList(schema)) return chosen.length > 0 ? chosen : undefined;
    return chosen[0];
  }
  if (field.type === "parsedText") return (value as ParsedEntry).value;
  if (field.type === "file") return (value as ChosenFiles).stored(field.multiple === true);
  if (field.type === "dateRange") {
    const range = value as RangeValue;
    if (range.from === "" && range.to === "") return undefined;
    if (range.instants) return endsOf(range.instants);
    if (holdsInstants(schema)) {
      const at = (day: string, side: RangeSide) => (day === "" ? null : instantOf(day, side, rangeZone(field)));
      return endsOf({ from: at(range.from, "from"), to: at(range.to, "to") });
    }
    return { ...(range.from !== "" ? { from: range.from } : {}), ...(range.to !== "" ? { to: range.to } : {}) };
  }
  schema = viewOf(schema);
  const widget = widgetOf(field, schema);
  if (widget === "options" || widget === "tags" || widget === "multiselect") {
    const items = itemsOf(schema);
    const held = value as string[];
    const listed = listedOptions(items);
    // Chosen options are sent in the order the model lists them.
    const list =
      widget !== "tags" && listed.length > 0
        ? listed.filter(({ option }) => held.includes(option.key)).map(({ value: chosen }) => chosen)
        : held.map((text) => storedItem(text, items));
    return list.length > 0 ? list : undefined;
  }
  if (widget === "checkbox" || widget === "switch") return value === true;
  if (value === "") return field.allowBlank ? value : undefined;
  if (widget === "number" || widget === "slider") return Number(value);
  if (widget === "datetime-local") return new Date(String(value)).toISOString();
  if (widget === "select" || widget === "single-options") return listedOptions(schema).find(({ option }) => option.key === value)?.value;
  return value;
}

const propertyOf = (schema: JsonSchema, field: Field): JsonSchema => schema.properties?.[field.property] ?? {};

/** What each field's control holds over a record, or over none. */
export function enteredValues(schema: JsonSchema, fields: Field[], record?: Record<string, unknown>): EnteredValues {
  return Object.fromEntries(fields.map((field) => [field.property, entered(record?.[field.property], field, propertyOf(schema, field))]));
}

/** The values with every period held by a preset's name resolved again, as it is now; the same object where none is. A preset that cannot be chosen now stays as it was. */
export function valuesNow(schema: JsonSchema, fields: Field[], values: EnteredValues): EnteredValues {
  const next = { ...values };
  let changed = false;
  for (const field of fields) {
    const value = values[field.property];
    let now: unknown = value;
    if (value === undefined) continue;
    if (field.type === "object") now = valuesNow(field.model!, field.fields!, value as EnteredValues);
    else if (field.type === "union") {
      const chosen = chosenOfUnion(field, value);
      const held = chosen && valuesNow(chosen.record.model!, chosen.record.fields!, chosen.row.values);
      if (chosen && held !== chosen.row.values) {
        const union = value as UnionValue;
        now = { ...union, records: { ...union.records, [union.chosen]: { ...chosen.row, values: held! } } };
      }
    }
    else if (field.type === "repeater") {
      const rows = (value as RepeatRow[]).map((row) => {
        const held = valuesNow(field.model!, field.fields!, row.values);
        return held === row.values ? row : { ...row, values: held };
      });
      if (rows.some((row, at) => row !== (value as RepeatRow[])[at])) now = rows;
    } else if (field.type === "dateRange") {
      const { held } = value as RangeValue;
      const entry = rangeEntry(field);
      const preset = typeof held === "string" ? presetNamed(entry, held) : undefined;
      const judge = { ...pageMoment(field.timeZone), maximumLength: field.maximumLength, requires: requiredEnds(propertyOf(schema, field)) };
      if (preset && unavailable(entry, preset, judge) === null) now = rangeChosen(preset.name, entry, field);
    }
    if (now === value) continue;
    next[field.property] = now;
    changed = true;
  }
  return changed ? next : values;
}

/** The record of values holding a period by a preset's name, as it is now; nothing where they hold none, or where the model refuses what it came to. */
export function recordNow(schema: JsonSchema, shown: Field[], values: EnteredValues, roots: Roots, over?: Over): Record<string, unknown> | undefined {
  const now = valuesNow(schema, shown, values);
  if (now === values) return undefined;
  const record = enteredRecord(schema, shown, now, {}, roots, over);
  return validate(schema, record).length === 0 ? record : undefined;
}

/** The record a repeater's row sends: its nested fields' values over the members none enters, kept as read. */
export function rowRecord(field: Field, row: RepeatRow, roots: Roots, every?: true): Record<string, unknown> {
  const shown = every ? field.fields! : shownFields(field.model!, field.fields!, row.values, roots, field.groups, undefined, field.fixed);
  return { ...row.held, ...controlRecord(field.model!, shown, row.values, roots, { every }), ...field.fixed };
}

/** The values a form keeps — in the address or a store — for what the fields
 *  hold: as the record sends them, but a date range as it was chosen. */
export function keptRecord(schema: JsonSchema, fields: Field[], values: EnteredValues, roots: Roots = {}): Record<string, unknown> {
  const record = enteredRecord(schema, fields, values, {}, roots);
  for (const field of fields) {
    if (field.type !== "dateRange") continue;
    const kept = keptRange(values[field.property] as RangeValue);
    if (kept === undefined) delete record[field.property];
    else record[field.property] = kept;
  }
  return record;
}

/** Whether two sets of entered values hold the same in every field. */
export function sameValues(fields: Field[], a: EnteredValues, b: EnteredValues): boolean {
  return fields.every((field) =>
    field.type === "parsedText"
      ? sameParsed(a[field.property] as ParsedEntry | undefined, b[field.property] as ParsedEntry | undefined)
      : field.type === "object"
        ? sameValues(field.fields!, a[field.property] as EnteredValues, b[field.property] as EnteredValues)
        : field.type === "repeater"
          ? sameRows(field, a[field.property] as RepeatRow[], b[field.property] as RepeatRow[])
          : field.type === "union"
            ? sameChoice(field, a[field.property], b[field.property])
          : field.type === "dateRange"
            ? sameRange(a[field.property] as RangeValue, b[field.property] as RangeValue)
            : JSON.stringify(a[field.property]) === JSON.stringify(b[field.property]),
  );
}

/** Whether two ranges hold the same: the same choice, and the same instants where the days do not say them. */
const sameRange = (a: RangeValue | undefined, b: RangeValue | undefined): boolean => {
  const text = (range: RangeValue | undefined) => JSON.stringify(range && [range.held, range.from, range.to, range.timed ? range.instants : null]);
  return text(a) === text(b);
};

/** Whether two unions hold the same: the same variant and the same in it, what another variant holds aside. */
function sameChoice(field: Field, a: unknown, b: unknown): boolean {
  if (a instanceof HeldValue || b instanceof HeldValue) return JSON.stringify(a) === JSON.stringify(b);
  if ((a as UnionValue).chosen !== (b as UnionValue).chosen) return false;
  const [first, second] = [chosenOfUnion(field, a), chosenOfUnion(field, b)];
  return first === undefined || sameRows(first.record, [first.row], [second!.row]);
}

function sameRows(field: Field, a: RepeatRow[], b: RepeatRow[]): boolean {
  return a.length === b.length && a.every((row, at) => row.key === b[at].key && JSON.stringify(row.held) === JSON.stringify(b[at].held) && sameValues(field.fields!, row.values, b[at].values));
}

/** The record the controls make by themselves: each field that has a value, in the type the model declares. */
export function controlRecord(schema: JsonSchema, fields: Field[], values: EnteredValues, roots: Roots = {}, reading: Reading = {}): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const field of fields) {
    const value = stored(values[field.property], field, propertyOf(schema, field), roots, reading);
    if (value !== undefined) record[field.property] = value;
  }
  return record;
}

/** Whether a control holds input that makes no value: typed text not read or refused, or a row whose key is empty or taken. */
function holdsUnreadInput(field: Field, value: unknown): boolean {
  if (field.type === "parsedText") return ["typing", "refused"].includes((value as ParsedEntry).phase);
  const unkeyed = (rows: { key: string }[]) => new Set(rows.map((row) => row.key)).size < rows.length || rows.some((row) => row.key === "");
  if (field.type === "keyValue") return unkeyed(value as EntryRow[]);
  const within = (values: EnteredValues) => field.fields!.some((each) => holdsUnreadInput(each, values[each.property]));
  if (field.type === "object") return within(value as EnteredValues);
  if (field.type === "union") {
    const chosen = chosenOfUnion(field, value);
    return chosen !== undefined && chosen.record.fields!.some((each) => holdsUnreadInput(each, chosen.row.values[each.property]));
  }
  if (field.type !== "repeater") return false;
  const rows = value as RepeatRow[];
  return (field.keyed === true && unkeyed(rows)) || rows.some((row) => within(row.values));
}

/** What the controls hold by themselves, as a change is told by it: every field's value, a hidden one's included, and input that makes none. */
export function heldControls(schema: JsonSchema, fields: Field[], values: EnteredValues, roots: Roots): Record<string, unknown> {
  const marked = (fields: Field[], values: EnteredValues, made: Record<string, unknown>): Record<string, unknown> => {
    const held = { ...made };
    for (const field of fields) {
      const { property } = field;
      const value = values[property];
      if (!holdsUnreadInput(field, value)) continue;
      const own = field.type === "object" ? marked(field.fields!, value as EnteredValues, made[property] as Record<string, unknown>) : new UnreadInput(made[property], JSON.stringify(value));
      setMember(held, property, own);
    }
    return held;
  };
  return marked(fields, values, controlRecord(schema, fields, values, roots, { every: true }));
}

/** What a set of fields enters, `nestedOf` naming the fields taken of an object field; every one where it is not given. */
export function enteringOf(schemas: readonly JsonSchema[], fields: Field[], nestedOf: (field: Field, at: readonly string[]) => Field[] = (field) => field.fields!, at: readonly string[] = []): Entering {
  const nested = (field: Field): Entering => {
    const path = [...at, field.property];
    const declared = schemas.flatMap((schema) => (schema.properties?.[field.property] === undefined ? [] : [schema.properties[field.property] as JsonSchema]));
    return enteringOf([...declared, field.model!], nestedOf(field, path), nestedOf, path);
  };
  return { schemas, fields: new Map(fields.map((field) => [field.property, field.type === "object" ? nested(field) : null])) };
}

/** What the fields drawn now enter: `shown`, and of each object field the nested ones shown. */
export function shownEntering(schema: JsonSchema, shown: Field[], values: EnteredValues, roots: Roots, over?: Over): Entering {
  return enteringOf([schema], shown, (field, at) => {
    const nested = at.reduce<EnteredValues>((held, name) => held[name] as EnteredValues, values);
    const inside = at.reduce<Over | undefined>((held, name) => held && overInside(held, name), over);
    return shownFields(field.model!, field.fields!, nested, roots, field.groups, inside);
  });
}

/** A stored record as the fields hold it, `values` being what their controls hold over it. */
export function storedOver(schema: JsonSchema, fields: Field[], record: Record<string, unknown>, roots: Roots, values: EnteredValues = enteredValues(schema, fields, record)): StoredRecord {
  return overRead(enteringOf([schema], fields), record, heldControls(schema, fields, values, roots));
}

/**
 * The record sent for what the fields hold: each field that has a value, in
 * the type the model declares, over `held`. A field with no value — an empty
 * control, a list with nothing in it — is left out. Entered `over` a stored
 * record, an unchanged field holds that record's value.
 */
export function enteredRecord(
  schema: JsonSchema,
  fields: Field[],
  values: EnteredValues,
  held: Record<string, unknown> = {},
  roots: Roots = {},
  over?: Over,
): Record<string, unknown> {
  const own = controlRecord(schema, fields, values, roots, { over });
  const record = { ...held };
  for (const field of fields) delete record[field.property];
  if (over === undefined) return Object.assign(record, own);
  return Object.assign(record, unchangedFrom(shownEntering(schema, fields, values, roots, over), over.controls, heldControls(schema, fields, values, roots), over.entered, own));
}

/**
 * What the controls hold, and what was last saved, once the record is read
 * again: each field left alone takes the value read, in an object field each
 * nested one, and a changed one keeps what was entered. A changed field the
 * server changed since `start` is unsaved until it holds what was read.
 * `read` is the record read as the controls show it, and `taken` what a field
 * left alone takes: the same, but for what the page's address says instead. A
 * period left alone keeps its preset's name where the server holds what was last
 * saved: a save stores the period as it was then, which the name now stands for.
 */
export function rereadValues(
  fields: Field[],
  at: { before: Record<string, unknown>; now: Record<string, unknown>; start: Record<string, unknown>; read: StoredRecord },
  values: EnteredValues,
  saved: EnteredValues,
  read: EnteredValues,
  taken: EnteredValues = read,
): { values: EnteredValues; saved: EnteredValues } {
  const next = { ...values };
  const kept = { ...saved };
  const inside = (record: Record<string, unknown>, name: string): Record<string, unknown> => (isRecord(record[name]) ? record[name] : {});
  for (const field of fields) {
    const { property } = field;
    if (field.type === "object") {
      const nested = { before: inside(at.before, property), now: inside(at.now, property), start: inside(at.start, property), read: storedInside(at.read, property) };
      const reread = rereadValues(field.fields!, nested, values[property] as EnteredValues, saved[property] as EnteredValues, read[property] as EnteredValues, taken[property] as EnteredValues);
      next[property] = reread.values;
      kept[property] = reread.saved;
      continue;
    }
    const same = !differs(at.now[property], at.read.controls[property]);
    if (!differs(at.before[property], at.now[property])) {
      const held = field.type === "dateRange" ? (values[property] as RangeValue).held : undefined;
      const named = typeof held === "string" && !differs(at.start[property], at.read.record[property]);
      if (!same) next[property] = named ? { ...(read[property] as RangeValue), held, timed: undefined } : field.type === "union" ? takenUnion(values[property], taken[property]) : taken[property];
      kept[property] = next[property];
    } else if (same) kept[property] = values[property];
    else if (differs(at.start[property], at.read.record[property])) kept[property] = read[property];
  }
  return { values: next, saved: kept };
}

/** A union taking what was read: the read variant's record, what the other variants hold kept. */
function takenUnion(held: unknown, taken: unknown): unknown {
  if (held instanceof HeldValue || taken instanceof HeldValue) return taken;
  const { chosen, records } = taken as UnionValue;
  const kept = (held as UnionValue).records;
  return { chosen, records: chosen === "" ? kept : { ...kept, [chosen]: records[chosen] } };
}

/** What was last saved once a write of `sent` succeeded: what it sent of each field changed since `base`, in an object field each nested one, and what a field left alone holds. */
export function savedValues(fields: Field[], at: { base: Record<string, unknown>; now: Record<string, unknown> }, values: EnteredValues, sent: EnteredValues): EnteredValues {
  const inside = (record: Record<string, unknown>, name: string): Record<string, unknown> => (isRecord(record[name]) ? record[name] : {});
  return Object.fromEntries(
    fields.map(({ type, property, fields: nested }) => {
      if (type === "object") {
        const within = { base: inside(at.base, property), now: inside(at.now, property) };
        return [property, savedValues(nested!, within, values[property] as EnteredValues, sent[property] as EnteredValues)];
      }
      return [property, (differs(at.base[property], at.now[property]) ? sent : values)[property]];
    }),
  );
}

/**
 * The fields drawn now: those whose condition — and whose group's — holds over
 * the form's current `values`, every field's value in the type the model
 * declares, beside the roots in scope. A hidden field keeps what it holds.
 */
export function shownFields(
  schema: JsonSchema,
  fields: Field[],
  values: EnteredValues,
  roots: Roots = {},
  groups: Group[] = [],
  over?: Over,
  fixed?: Record<string, unknown>,
): Field[] {
  const scope = extendRoots(roots, { values: enteredRecord(schema, fields, values, fixed, roots, over) }, { values: schema });
  const hiddenGroups = new Set(groups.filter((group) => !holds(group.visible, scope)).map((group) => group.name));
  return fields.filter((field) => holds(field.visible, scope) && (field.group === undefined || !hiddenGroups.has(field.group)));
}

/** What the model refuses of a hidden field's property — its value is neither
 *  sent nor checked, so a property it requires — read for under the form. */
export function hiddenFindings(
  schema: JsonSchema,
  hidden: Field[],
  record: Record<string, unknown>,
  say: Say,
  text: (label: WireText) => string,
): string[] {
  const labels = new Map(hidden.map((field) => [field.property, field.label]));
  return validate(schema, record)
    .filter((finding) => labels.has(finding.path[0]))
    .map((finding) => `${text(labels.get(finding.path[0])!)}: ${say(finding.text.key, finding.text.values)}`);
}

/** What the model refuses of the hidden fields inside each shown object field or repeater row
 *  — nested ones, as a hidden field of the form is — read for under the form. */
export function nestedHiddenFindings(
  shown: Field[],
  record: Record<string, unknown>,
  values: EnteredValues,
  say: Say,
  text: (label: WireText) => string,
  roots: Roots,
  over?: Over,
): string[] {
  return shown.flatMap((field) => {
    if (field.type === "repeater") {
      return (values[field.property] as RepeatRow[]).flatMap((row) => {
        const inner = shownFields(field.model!, field.fields!, row.values, roots, field.groups);
        const held = rowRecord(field, row, roots);
        return [
          ...hiddenFindings(field.model!, field.fields!.filter((each) => !inner.includes(each)), held, say, text),
          ...nestedHiddenFindings(inner, held, row.values, say, text, roots),
        ];
      });
    }
    if (field.type === "union") {
      const chosen = chosenOfUnion(field, values[field.property]);
      if (!chosen) return [];
      const { record: variant, row } = chosen;
      const inner = shownFields(variant.model!, variant.fields!, row.values, roots, variant.groups, undefined, variant.fixed);
      const held = rowRecord(variant, row, roots);
      return [
        ...hiddenFindings(variant.model!, variant.fields!.filter((each) => !inner.includes(each)), held, say, text),
        ...nestedHiddenFindings(inner, held, row.values, say, text, roots),
      ];
    }
    if (field.type !== "object") return [];
    const nested = values[field.property] as EnteredValues;
    const inside = over && overInside(over, field.property);
    const inner = shownFields(field.model!, field.fields!, nested, roots, field.groups, inside);
    const held = isRecord(record[field.property]) ? (record[field.property] as Record<string, unknown>) : {};
    return [
      ...hiddenFindings(field.model!, field.fields!.filter((each) => !inner.includes(each)), held, say, text),
      ...nestedHiddenFindings(inner, held, nested, say, text, roots, inside),
    ];
  });
}

/** What is wrong with a record, by place: what the model refuses of a shown
 *  field's property, a date range that starts after it ends or that the
 *  page's address would not hold, and text a
 *  parsed-text field's route refused; an object field's nested record is held
 *  to its own model the same way, each finding keyed by the nested field's
 *  place. A property no field shows is the API's to judge. */
export function fieldFindings(
  schema: JsonSchema,
  fields: Field[],
  record: Record<string, unknown>,
  values: EnteredValues,
  say: Say,
  roots: Roots = {},
  over?: Over,
  prefix: readonly string[] = [],
): Record<string, string> {
  const invalid: Record<string, string> = {};
  for (const field of fields) {
    const key = placeKey([...prefix, field.property]);
    const range = field.type === "dateRange" ? (values[field.property] as RangeValue | undefined) : undefined;
    if (range && (range.instants ? instantsReversed(range.instants) : range.from !== "" && range.to !== "" && range.from > range.to)) invalid[key] = say("rangeStartsAfterEnd");
    else if (range && range.held !== null && field.shared) {
      const refusal = rangeRefusal(field, propertyOf(schema, field), range.instants ?? { from: range.from || null, to: range.to || null });
      if (refusal !== undefined) invalid[key] = say(refusal);
    }
    const parsed = field.type === "parsedText" ? (values[field.property] as ParsedEntry | undefined) : undefined;
    if (parsed?.phase === "refused" && parsed.error !== undefined) invalid[key] = parsed.error;
    if (field.type === "keyValue") {
      const seen = new Set<string>();
      for (const row of values[field.property] as EntryRow[]) {
        if (row.key === "") invalid[key] ??= say("emptyKey");
        else if (seen.has(row.key)) invalid[key] ??= say("duplicateKey");
        seen.add(row.key);
      }
    }
    if (field.type === "repeater") {
      const seen = new Set<string>();
      (values[field.property] as RepeatRow[]).forEach((row, at) => {
        if (field.keyed) {
          if (row.key === "") invalid[key] ??= say("emptyKey");
          else if (seen.has(row.key)) invalid[key] ??= say("duplicateKey");
          seen.add(row.key);
        }
        const inner = shownFields(field.model!, field.fields!, row.values, roots, field.groups);
        for (const [place, message] of Object.entries(fieldFindings(field.model!, inner, rowRecord(field, row, roots), row.values, say, roots, undefined, [...prefix, field.property, rowPlace(field, row, at)]))) invalid[place] ??= message;
      });
    }
    const chosen = field.type === "union" ? chosenOfUnion(field, values[field.property]) : undefined;
    if (chosen) {
      const { record: variant, row } = chosen;
      const inner = shownFields(variant.model!, variant.fields!, row.values, roots, variant.groups, undefined, variant.fixed);
      for (const [place, message] of Object.entries(fieldFindings(variant.model!, inner, rowRecord(variant, row, roots), row.values, say, roots, undefined, [...prefix, field.property]))) invalid[place] ??= message;
    }
    if (field.type === "object") {
      const nested = values[field.property] as EnteredValues;
      const inside = over && overInside(over, field.property);
      const inner = shownFields(field.model!, field.fields!, nested, roots, field.groups, inside);
      const held = isRecord(record[field.property]) ? (record[field.property] as Record<string, unknown>) : {};
      for (const [place, message] of Object.entries(fieldFindings(field.model!, inner, held, nested, say, roots, inside, [...prefix, field.property]))) invalid[place] ??= message;
    }
  }
  for (const finding of validate(schema, record)) {
    const at = landing(fields, finding.path);
    if (!at) continue;
    const place = placeKey([...prefix, ...at]);
    // A union's `anyOf` says nothing its chosen variant's nested findings have not.
    if (finding.text.key === "anyOf" && Object.keys(invalid).some((each) => each.startsWith(`${place}/`))) continue;
    invalid[place] ??= say(finding.text.key, finding.text.values);
  }
  return invalid;
}

/** A 400's problem, read for a set of fields. */
export interface Refusal {
  /** What each issue within the body at a shown field's property says. */
  byField: Record<string, string>;
  /** Every other issue, or the problem's `detail` when it carries none. */
  other: string[];
}

/** Each issue lands on the field its pointer names after `/body` — `period`
 *  for `/body/period/from`, the nested `expr` of an object field `inputs` for
 *  `/body/inputs/expr` — worded as the browser's own validation words it, each
 *  place keyed by `placeKey`; the rest are said under the form, by their path. */
export function refusalOf(body: unknown, fields: Field[], say: Say): Refusal {
  const problem = problemOf(body);
  const byField: Record<string, string> = {};
  const other: string[] = [];
  for (const issue of problem.issues) {
    const { inBody, path } = issuePlace(issue);
    const text = issueText(issue);
    const at = inBody ? landing(fields, path) : undefined;
    if (at) byField[placeKey(at)] ??= say(text.key, text.values);
    else other.push(findingText({ path, text }, say));
  }
  if (problem.issues.length === 0) other.push(problem.detail ?? say("recordRefused"));
  return { byField, other };
}

interface FieldsProps {
  /** What makes the controls' ids unique in the document. */
  id: string;
  schema: JsonSchema;
  fields: Field[];
  groups?: Group[];
  values: EnteredValues;
  /** The roots in scope, `values` among them: what option sources read. */
  roots: Roots;
  /** The stored record the values are entered over; none where they are entered over none. */
  over?: Over;
  /** What is wrong with a field, by place: its property, `inputs/expr` for the field `expr` nested in the object field `inputs`. */
  errors: Record<string, string>;
  /** The text of the address a field does not take, by place. */
  ignored?: Record<string, string>;
  /** The properties of the object fields these fields are nested in, outermost first. */
  prefix?: readonly string[];
  /** A field's value changed: by a choice, which is whole when it is made, or by typing. `within` names the nested field an object field's value changed at. */
  onChange: (property: string, value: unknown, how: ChangeKind, within?: string[]) => void;
  /** Typed text is meant: Enter, leaving a field, releasing a slider. The last two, where no box reports them, say `elsewhere`. */
  onCommit?: (from?: "elsewhere") => void;
}

/** How much of an address's text a warning repeats. */
const IGNORED_TEXT = 60;

const cut = (text: string): string => {
  const characters = [...text];
  return characters.length > IGNORED_TEXT ? `${characters.slice(0, IGNORED_TEXT).join("")}…` : text;
};

const TYPED = ["number", "date", "datetime-local", "time"] as const;

/** A list property's values chosen from its listed ones, as chips. */
function ListedChips({ semantics, options, values, onChange, onCommit }: Pick<ControlProps, "semantics" | "onChange" | "onCommit"> & { options: Option[]; values: string[] }) {
  const [typed, setTyped] = useState("");
  return (
    <ChipsSelect
      semantics={semantics}
      chosen={values.map((key) => options.find((option) => option.key === key) ?? { key, label: key })}
      offered={narrowed(options, typed)}
      typed={typed}
      onType={setTyped}
      settled
      loading={false}
      failed={false}
      onChange={onChange}
      onCommit={onCommit}
    />
  );
}

/** A choice from what a source offers: a list, or options side by side. */
function Choice({ semantics, field, schema, roots, value, onChange, onCommit }: ControlProps) {
  const step = useStep();
  useClockPlace([field.label]);
  const text = useText();
  const say = useSay();
  const control = useControls();
  const source = field.options!;
  const many = isList(schema);
  // Several values from a list are chips; typed text is sent where the source searches.
  const chips = many && field.control !== "options";
  const [typed, setTyped] = useState("");
  const searches = chips && searchable(source);
  const [rested, send] = useRested(searches ? typed : "");
  const pages = useOptionPages(source, roots, rested);
  const drawnPages = useRef<ChoiceOption[]>([]);
  // What is listed stays while another search is being answered.
  if (pages.settled || pages.options.length > 0) drawnPages.current = pages.options;
  const chosen = value as unknown[];
  const shown = useChosenOptions(source, roots, chosen, pages, onChange);
  // The chosen ones stay listed, labelled, while their page is not read.
  const all = [...pages.options, ...shown.filter((option) => !pages.options.some((offered) => optionKey(offered.value) === optionKey(option.value)))];
  const chipOf = (option: ChoiceOption) => ({ key: optionKey(option.value), label: option.label, hint: option.hint });
  const options = all.map(chipOf);
  const valueOf = (key: string) => all.find((option) => optionKey(option.value) === key)?.value;
  const keys = chosen.map(optionKey);
  const set = (next: string[]) => onChange(next.map(valueOf).filter((each) => each !== undefined));
  if (field.control === "options") {
    const OptionGroup = control("OptionGroup");
    return (
      <>
        <OptionGroup {...semantics} label={text(field.label)} parts={{ root: "options", option: "option" }} multiple={many} options={options} value={keys} onChange={set} />
        {pages.failure && <ErrorNode error={pages.failure} />}
        {pages.more && (
          <button data-telo-part="options-more" data-size={step} type="button" disabled={pages.loading} onClick={pages.next}>
            {say("more")}
          </button>
        )}
      </>
    );
  }
  const list = { ...semantics, part: "select" as const, options, loading: pages.loading, hasMore: pages.more, onEndReached: pages.next };
  const listed = drawnPages.current.map(chipOf);
  const drawn = many ? (
    <ChipsSelect
      semantics={semantics}
      chosen={shown.map(chipOf)}
      offered={searches ? listed : narrowed(listed, typed)}
      typed={typed}
      onType={setTyped}
      settled={pages.settled && (!searches || typed === rested)}
      onSend={searches && typed !== rested ? send : undefined}
      loading={pages.loading}
      failed={pages.failure !== undefined}
      onMore={pages.more ? pages.next : undefined}
      onChange={set}
      onCommit={onCommit}
    />
  ) : (
    <SelectList {...list} value={keys[0] ?? ""} placeholder={say("select")} noneLabel={say("none")} onChange={(next) => set(next === "" ? [] : [next])} />
  );
  return (
    <>
      {drawn}
      {pages.failure && <ErrorNode error={pages.failure} />}
    </>
  );
}

export interface ControlProps {
  /** What the control forwards to the element a person focuses. */
  semantics: Semantics;
  field: Field;
  schema: JsonSchema;
  roots: Roots;
  value: unknown;
  /** A choice: whole when it is made. */
  onChange: (next: any) => void;
  /** Typed text, whole once committed or when typing pauses. */
  onType: (next: any) => void;
  onCommit: (from?: "elsewhere") => void;
}

/** An input field's control, as it names it or as its property calls for. */
function Input({ semantics, field, schema, value, onChange, onType, onCommit }: ControlProps) {
  useClockPlace([field.label]);
  const text = useText();
  const say = useSay();
  const show = useShowValue(field.labels);
  const { lang } = useContext(RendererContext);
  const name = text(field.label);
  const widget = widgetOf(field, schema);
  const element = isList(schema) ? itemsOf(schema) : schema;
  const options = listedOptions(element, show).map(({ option }) => option);
  const control = useControls();
  const entry = { ...semantics, name: field.property, value: String(value), onChange: onType };
  switch (widget) {
    case "checkbox": {
      const Checkbox = control("Checkbox");
      return <Checkbox {...semantics} name={field.property} checked={value === true} onChange={onChange} />;
    }
    case "switch": {
      const Switch = control("Switch");
      return <Switch {...semantics} part="switch" checked={value === true} onChange={onChange} />;
    }
    case "select":
      return <SelectList {...semantics} part="select" options={options} value={String(value)} placeholder={say("select")} noneLabel={say("none")} onChange={onChange} />;
    case "multiselect":
      return <ListedChips semantics={semantics} options={options} values={value as string[]} onChange={onChange} onCommit={onCommit} />;
    case "options":
    case "single-options": {
      const OptionGroup = control("OptionGroup");
      const many = widget === "options";
      return (
        <OptionGroup
          {...semantics}
          label={name}
          parts={{ root: "options", option: "option" }}
          multiple={many}
          options={options}
          value={many ? (value as string[]) : value === "" ? [] : [String(value)]}
          onChange={(next) => onChange(many ? next : (next[0] ?? ""))}
        />
      );
    }
    case "slider": {
      const Slider = control("Slider");
      const { minimum, maximum, multipleOf } = schema;
      return (
        <Slider
          {...semantics}
          label={name}
          part="slider"
          min={minimum}
          max={maximum}
          step={multipleOf ?? (plainTypes(schema).includes("integer") ? 1 : (maximum - minimum) / 100)}
          value={value === "" ? String(minimum) : String(value)}
          valueText={value === "" ? undefined : String(value)}
          onChange={onType}
          // Letting go is the position meant.
          onCommit={() => onCommit("elsewhere")}
        />
      );
    }
    case "tags": {
      const TagsInput = control("TagsInput");
      const values = value as string[];
      return (
        <TagsInput
          {...semantics}
          parts={{ root: "tags", tag: "tag", remove: "tag-remove", input: "input" }}
          type={TYPED.find((type) => type === controlFor(itemsOf(schema))) ?? "text"}
          values={values}
          removeLabels={values.map((each) => say("remove", { label: each }))}
          onChange={onChange}
        />
      );
    }
    case "textarea": {
      const TextArea = control("TextArea");
      return <TextArea {...entry} />;
    }
    case "number": {
      const NumberInput = control("NumberInput");
      return <NumberInput {...entry} part="input" integer={plainTypes(schema).includes("integer")} onCommit={onCommit} />;
    }
    case "date": {
      const DateInput = control("DateInput");
      return <DateInput {...entry} part="input" lang={lang} onCommit={onCommit} />;
    }
    case "datetime-local": {
      const DateTimeInput = control("DateTimeInput");
      return <DateTimeInput {...entry} lang={lang} />;
    }
    case "time": {
      const TimeInput = control("TimeInput");
      return <TimeInput {...entry} lang={lang} />;
    }
    case "password":
      return <PasswordEntry {...entry} part="input" autocomplete={field.autocomplete} onCommit={onCommit} />;
    default: {
      const TextInput = control("TextInput");
      return <TextInput {...entry} part="input" type="text" autocomplete={field.autocomplete} onCommit={onCommit} />;
    }
  }
}

const PARSE_ANSWER: JsonSchema = { type: "object", required: ["value"] };
const FORMAT_ANSWER: JsonSchema = { type: "object", required: ["text"], properties: { text: { type: "string" } } };

/**
 * One request of a parsed-text field's route contract: `POST` the body to the
 * address, a 2xx answering the member `key`. A 400 whose issue points at
 * `/body/<member sent>` is worded as the browser's own validation words it;
 * any other failure as its problem's detail, or what its status stands for.
 */
async function parsedRequest(
  request: { fetch: (url: string, init: RequestInit) => Promise<Response>; prefix: string; roots: Roots; say: Say },
  address: AddressWire,
  body: Record<string, unknown>,
  answer: JsonSchema,
): Promise<{ answer: Record<string, unknown> } | { refused: string }> {
  const { say } = request;
  const resolved = resolveRequest(address, request.roots, "parsed text field");
  if (!resolved.ok) return { refused: resolved.error.message };
  let response: Response;
  try {
    response = await request.fetch(underMount(request.prefix, resolved.address), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    return { refused: unansweredError(error, say).message! };
  }
  let read: unknown;
  let json = true;
  try {
    read = await response.json();
  } catch {
    json = false;
  }
  if (!response.ok) {
    const sent = Object.keys(body)[0];
    const issue = response.status === 400 ? problemOf(read).issues.find((each) => issuePlace(each).inBody && issuePlace(each).path.join("/") === sent) : undefined;
    if (issue) {
      const text = issueText(issue);
      return { refused: say(text.key, text.values) };
    }
    return { refused: requestErrorOf(response.status, read, say).message! };
  }
  if (!json) return { refused: say("answerNotJson") };
  if (read === null || typeof read !== "object" || Array.isArray(read)) return { refused: say("answerNotObject") };
  const findings = validate(answer, read, [], { formats: false });
  if (findings.length > 0) return { refused: say("answerNotModel", { detail: findingText(findings[0], say) }) };
  return { answer: read as Record<string, unknown> };
}

/** A parsed-text field's control: the text the viewer edits, read into the
 *  property's value by the field's `parse` route and written from a held value
 *  by its `format` route. Only the value is the record's. */
function ParsedTextInput({ semantics, field, schema, roots, value, onChange, onType, onCommit }: ControlProps) {
  const host = useHost();
  const { prefix } = useContext(RendererContext);
  const say = useSay();
  const control = useControls();
  const entry = value as ParsedEntry;
  const latest = useRef({ entry, roots, say, onChange, onType });
  latest.current = { entry, roots, say, onChange, onType };
  const machine = useRef<ParsedText>(undefined);
  useEffect(() => {
    const request = () => ({ fetch: host.fetch.bind(host), prefix, roots: latest.current.roots, say: latest.current.say });
    const parsedText = new ParsedText(latest.current.entry, {
      parse: async (text): Promise<ParseAnswer> => {
        const outcome = await parsedRequest(request(), field.parse!, { text }, PARSE_ANSWER);
        return "refused" in outcome ? outcome : { value: outcome.answer.value };
      },
      format: async (held): Promise<FormatAnswer> => {
        const outcome = await parsedRequest(request(), field.format!, { value: held }, FORMAT_ANSWER);
        return "refused" in outcome ? outcome : { text: outcome.answer.text as string };
      },
      changed: (next, how) => (how === "typed" ? latest.current.onType : latest.current.onChange)(next),
    });
    machine.current = parsedText;
    parsedText.follow(latest.current.entry);
    return () => {
      parsedText.dispose();
      machine.current = undefined;
    };
  }, []);
  const entryKey = JSON.stringify(entry);
  useEffect(() => machine.current?.follow(latest.current.entry), [entryKey]);
  const box = {
    ...semantics,
    name: field.property,
    part: "input" as const,
    value: entry.text,
    onChange: (text: string) => machine.current?.type(text),
    onCommit: () => {
      machine.current?.commit();
      onCommit();
    },
  };
  if (isPassword(viewOf(schema))) return <PasswordEntry {...box} />;
  const TextInput = control("TextInput");
  return <TextInput {...box} type="text" />;
}

/** A date range field's control: its arrows and the trigger opening its presets
 *  and calendar. A choice resolves the days at once, which then stay as they
 *  are until the next choice, so the clock never moves what is entered. */
function DateRangeField({ semantics, field, schema, value, onChange }: ControlProps) {
  useClockPlace([field.label]);
  const text = useText();
  const say = useSay();
  const entry = rangeEntry(field);
  const range = value as RangeValue;
  return (
    <DateRangeControl
      id={semantics.id}
      label={text(field.label)}
      entry={entry}
      owner={semantics.id}
      held={range.held}
      days={range.from === "" && range.to === "" ? null : { from: range.from || null, to: range.to || null }}
      {...(range.timed ? { instants: range.instants } : {})}
      requires={requiredEnds(schema)}
      invalid={semantics.invalid}
      describedBy={semantics.describedBy}
      labelledBy={`${semantics.id}-label`}
      {...(field.shared ? { clearLabel: say("clear", { label: text(field.label) }) } : {})}
      onChange={(held, how) => {
        // An end typed beside one holding a time leaves that end as it is.
        if (how === "commit" && range.timed && held !== null && typeof held === "object") {
          const end = (side: RangeSide) => (held[side] === (range[side] || null) ? range.instants![side] : held[side] === null ? null : instantOf(held[side], side, rangeZone(field)));
          return onChange(instantsHeld({ from: end("from"), to: end("to") }, field));
        }
        onChange(rangeChosen(held, entry, field));
      }}
      onInstants={(moved) => onChange(instantsHeld(moved, field))}
    />
  );
}

/** A value a control cannot enter, read-only, with the button that removes it so the control takes its place. */
function HeldValueView({ id, value, onRemove }: { id: string; value: HeldValue; onRemove: () => void }) {
  const say = useSay();
  const step = useStep();
  return (
    <span data-telo-part="held-value" id={id} aria-readonly="true">
      <code>{JSON.stringify(value.value)}</code>
      <button data-telo-part="entry-remove" data-size={step} type="button" onClick={onRemove}>
        {say("removeEntry")}
      </button>
    </span>
  );
}

/** A key-value field's rows: a typed key, the value's control and a button removing the row, then the button adding one. */
function KeyValueInput({ id, field, schema, roots, rows, invalid, onChange, onCommit }: Pick<FieldsProps, "roots" | "onCommit"> & { id: string; field: Field; schema: JsonSchema; rows: EntryRow[]; invalid: boolean; onChange: (rows: EntryRow[], how: ChangeKind) => void }) {
  const say = useSay();
  const step = useStep();
  const control = useControls();
  const TextInput = control("TextInput");
  const member = memberOf(field);
  const element = valueSchemaOf(schema);
  const update = (at: number, next: Partial<EntryRow>, how: ChangeKind) => onChange(rows.map((row, index) => (index === at ? { ...row, ...next } : row)), how);
  const semantics = (at: number, label: string): Semantics => ({ size: step, id: `${id}-${at}-${label}`, label: say(label === "key" ? "entryKey" : "entryValue"), invalid, required: false, disabled: false });
  return (
    <div data-telo-part="entries" id={id}>
      {rows.map((row, at) => (
        <div key={at} data-telo-part="entry">
          <TextInput {...semantics(at, "key")} part="input" type="text" name={`${field.property}-key`} value={row.key} onChange={(key) => update(at, { key }, "typed")} onCommit={onCommit} />
          {row.value instanceof HeldValue ? (
            <HeldValueView id={`${id}-${at}-value`} value={row.value} onRemove={() => update(at, { value: emptyEntry(member, element) }, "choice")} />
          ) : (
            <Input
              semantics={semantics(at, "value")}
              field={member}
              schema={viewOf(element)}
              roots={roots}
              value={row.value}
              onChange={(value) => update(at, { value }, "choice")}
              onType={(value) => update(at, { value }, "typed")}
              onCommit={(from) => onCommit?.(from)}
            />
          )}
          <button data-telo-part="entry-remove" data-size={step} type="button" onClick={() => onChange(rows.filter((_, index) => index !== at), "choice")}>
            {say("removeEntry")}
          </button>
        </div>
      ))}
      <button data-telo-part="entry-add" data-size={step} type="button" onClick={() => onChange([...rows, { key: "", value: emptyEntry(member, element) }], "choice")}>
        {say("addEntry")}
      </button>
    </div>
  );
}

/** An object field's nested fields, drawn in a fieldset of their own: they read
 *  and write the nested record, which is `values` for their conditions and
 *  option sources. */
function ObjectInput({ id, field, value, roots, over, errors, ignored, prefix, onChange, onCommit }: Pick<FieldsProps, "id" | "roots" | "over" | "errors" | "ignored" | "onChange" | "onCommit"> & { field: Field; value: EnteredValues; prefix: readonly string[] }) {
  const { model, fields, groups = [] } = field;
  const inside = over && overInside(over, field.property);
  const reads = useMemo(() => clockBindings([fields!.map((each) => each.visible), groups.map((group) => group.visible)]), [fields, groups]);
  const drawn = () => shownFields(model!, fields!, value, roots, groups, inside, field.fixed);
  useClockSite(reads.length > 0, () => drawn().map((each) => each.property).join("\u0000"));
  const shown = drawn();
  const nested = extendRoots(roots, { values: enteredRecord(model!, shown, value, field.fixed, roots, inside) }, { values: model });
  return (
    <Fields
      id={id}
      schema={model!}
      fields={shown}
      groups={groups}
      values={value}
      roots={nested}
      over={inside}
      errors={errors}
      ignored={ignored}
      prefix={[...prefix, field.property]}
      onChange={(property, next, how, within = []) => onChange(field.property, { ...value, [property]: next }, how, [property, ...within])}
      onCommit={onCommit}
    />
  );
}

/** A union field's chooser and the chosen variant's nested fields; a stored variant it does not offer is drawn held. `onChange` takes the union whole, `within` naming the nested field changed at. */
function UnionInput({ semantics, field, value, declared, roots, errors, ignored, prefix, onChange, onCommit }: Pick<FieldsProps, "roots" | "errors" | "ignored" | "onCommit"> & {
  semantics: Semantics;
  field: Field;
  value: unknown;
  /** The property as the record declares it. */
  declared: JsonSchema;
  prefix: readonly string[];
  onChange: (next: unknown, how: ChangeKind, within?: string[]) => void;
}) {
  useClockPlace([field.label, ...field.variants!.map((variant) => variant.label)]);
  const text = useText();
  const say = useSay();
  if (value instanceof HeldValue) return <HeldValueView id={`${semantics.id}-variant`} value={value} onRemove={() => onChange(emptyEntry(field, declared), "choice")} />;
  const union = value as UnionValue;
  const chosen = chosenOfUnion(field, union);
  return (
    <>
      <SelectList
        {...semantics}
        id={`${semantics.id}-variant`}
        label={text(field.label)}
        part="select"
        options={field.variants!.map((variant) => ({ key: variant.value, label: text(variant.label) }))}
        value={union.chosen}
        placeholder={say("select")}
        noneLabel={say("none")}
        onChange={(next) => onChange({ ...union, chosen: next }, "choice")}
      />
      {chosen && (
        <ObjectInput
          key={union.chosen}
          id={semantics.id}
          field={chosen.record}
          value={chosen.row.values}
          roots={roots}
          errors={errors}
          ignored={ignored}
          prefix={prefix}
          onChange={(_property, values, how, within) => onChange({ ...union, records: { ...union.records, [union.chosen]: { ...chosen.row, values: values as EnteredValues } } }, how, within)}
          onCommit={onCommit}
        />
      )}
    </>
  );
}

/** One row of a repeater field: the key a map's row enters, the buttons moving and removing it and its nested fields, drawn in a record of their own. */
function RepeaterRow({ id, field, row, at, last, roots, errors, prefix, invalid, onChange, onMove, onRemove, onCommit }: Pick<FieldsProps, "id" | "roots" | "errors" | "onCommit"> & {
  field: Field;
  row: RepeatRow;
  at: number;
  last: boolean;
  /** The places of the field this is a row of: the properties down to it, its own last. */
  prefix: readonly string[];
  invalid: boolean;
  /** The row changed: its key or its nested fields' values; `within` names the nested field changed at. */
  onChange: (next: RepeatRow, how: ChangeKind, within: string[]) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const say = useSay();
  const step = useStep();
  const control = useControls();
  const TextInput = control("TextInput");
  const { model, fields, groups = [] } = field;
  const place = rowPlace(field, row, at);
  const here = [...prefix, place];
  const reads = useMemo(() => clockBindings([fields!.map((each) => each.visible), groups.map((group) => group.visible)]), [fields, groups]);
  useClockSite(reads.length > 0, () => shownFields(model!, fields!, row.values, roots, groups).map((each) => each.property).join("\u0000"));
  const shown = shownFields(model!, fields!, row.values, roots, groups);
  const nested = extendRoots(roots, { values: enteredRecord(model!, shown, row.values, {}, roots) }, { values: model });
  const error = errors[placeKey(here)];
  const errorId = error === undefined ? undefined : `${id}-${at}-error`;
  const keyed: Semantics = { size: step, id: `${id}-${at}-key`, label: say("entryKey"), describedBy: errorId, invalid: invalid || error !== undefined, required: false, disabled: false };
  // A map's row is named by its key once one is entered, any other by its position.
  const name = field.keyed && row.key !== "" ? say("entryKeyed", { key: row.key }) : say("entryNumbered", { number: at + 1 });
  return (
    <div
      data-telo-part="entry"
      role="group"
      aria-label={name}
      aria-describedby={field.keyed ? undefined : errorId}
      data-invalid={error !== undefined ? "true" : undefined}
    >
      {field.keyed && (
        <TextInput
          {...keyed}
          part="input"
          type="text"
          name={`${field.property}-key`}
          value={row.key}
          onChange={(key) => onChange({ ...row, key }, "typed", [])}
          onCommit={onCommit}
        />
      )}
      <button data-telo-part="entry-move-up" data-size={step} type="button" disabled={at === 0} onClick={() => onMove(-1)}>
        {say("moveEntryUp")}
      </button>
      <button data-telo-part="entry-move-down" data-size={step} type="button" disabled={last} onClick={() => onMove(1)}>
        {say("moveEntryDown")}
      </button>
      <button data-telo-part="entry-remove" data-size={step} type="button" onClick={onRemove}>
        {say("removeEntry")}
      </button>
      {error && (
        <span data-telo-part="field-error" id={errorId}>
          {error}
        </span>
      )}
      <div data-telo-part="entry-record">
        <Fields
          id={`${id}-${at}`}
          schema={model!}
          fields={shown}
          groups={groups}
          values={row.values}
          roots={nested}
          errors={errors}
          prefix={here}
          onChange={(property, next, how, within = []) => onChange({ ...row, values: { ...row.values, [property]: next } }, how, [property, ...within])}
          onCommit={onCommit}
        />
      </div>
    </div>
  );
}

/** A repeater field's rows, each a record of the nested fields, then the button adding one. `onChange` takes the rows whole, and `within` the place changed at: the row, then the nested field. */
function RepeaterInput({ id, field, roots, rows, errors, prefix, invalid, onChange, onCommit }: Pick<FieldsProps, "id" | "roots" | "errors" | "onCommit"> & {
  field: Field;
  rows: RepeatRow[];
  prefix: readonly string[];
  invalid: boolean;
  onChange: (rows: RepeatRow[], how: ChangeKind, within: string[]) => void;
}) {
  const say = useSay();
  const step = useStep();
  const move = (at: number, by: -1 | 1) => {
    const next = [...rows];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    onChange(next, "choice", []);
  };
  return (
    <div data-telo-part="entries" id={id}>
      {rows.map((row, at) => (
        <RepeaterRow
          key={at}
          id={id}
          field={field}
          row={row}
          at={at}
          last={at === rows.length - 1}
          roots={roots}
          errors={errors}
          prefix={prefix}
          invalid={invalid}
          onChange={(next, how, within) => onChange(rows.map((each, index) => (index === at ? next : each)), how, [rowPlace(field, row, at), ...within])}
          onMove={(by) => move(at, by)}
          onRemove={() => onChange(rows.filter((_, index) => index !== at), "choice", [])}
          onCommit={onCommit}
        />
      ))}
      <button data-telo-part="entry-add" data-size={step} type="button" onClick={() => onChange([...rows, newRow(field)], "choice", [])}>
        {say("addEntry")}
      </button>
    </div>
  );
}

/** The control entering a field's value: a choice, a picker, a date range, parsed text, an input, or the held value a control cannot enter. */
export function ValueControl({ field, declared, props, controlId, label, invalid }: { field: Field; declared: JsonSchema; props: ControlProps; controlId: string; label: string; invalid: boolean }) {
  const say = useSay();
  const { value, roots, schema } = props;
  if (field.type === "choice") return <Choice {...props} />;
  if (field.type === "picker") {
    return (
      <Picker id={controlId} label={label} source={field.options!} surface={field.surface!} many={isList(schema)} roots={roots} chosen={value as unknown[]} invalid={invalid} describedBy={props.semantics.describedBy} {...(field.shared ? { clearLabel: say("clear", { label }) } : {})} onChange={props.onChange} />
    );
  }
  if (field.type === "dateRange") return <DateRangeField {...props} />;
  if (field.type === "parsedText") return <ParsedTextInput {...props} />;
  if (value instanceof HeldValue) return <HeldValueView id={controlId} value={value} onRemove={() => props.onChange(emptyEntry(field, declared))} />;
  return <Input {...props} />;
}

/** One labelled field. */
function FieldControl({ id, schema, field, values, roots, over, errors, ignored = {}, prefix = [], onChange, onCommit }: Omit<FieldsProps, "fields" | "groups"> & { field: Field }) {
  useClockPlace([field.label, field.description]);
  const text = useText();
  const say = useSay();
  const name = text(field.label);
  const declared = propertyOf(schema, field);
  const property = viewOf(declared);
  const value = values[field.property];
  // A held value whose text could not be written is said on the field, as a refused text is.
  const refused = field.type === "file" ? refusalsOf(value as ChosenFiles, say) : [];
  const findings = [errors[placeKey([...prefix, field.property])] ?? (field.type === "parsedText" ? (value as ParsedEntry).error : undefined), ...refused].filter(
    (message): message is string => message !== undefined,
  );
  const error = findings.length > 0 ? findings.join(" ") : undefined;
  const wrapper = useRef<HTMLDivElement>(null);
  const controlId = `${id}-${field.property}`;
  const set = (next: unknown) => onChange(field.property, next, "choice");
  const type = (next: unknown) => onChange(field.property, next, "typed");
  const commit = (from?: "elsewhere") => onCommit?.(from);
  const range = field.type === "dateRange" ? (value as RangeValue) : undefined;
  const longer = range && range.from !== "" && range.to !== "" && field.warnLongerThan && rangeLongerThan(range.instants ?? { from: range.from, to: range.to }, field.warnLongerThan, rangeZone(field));
  const described = field.description != null;
  const unread = ignored[placeKey([...prefix, field.property])];
  const semantics: Semantics = {
    size: useStep(),
    id: controlId,
    describedBy: [described && `${controlId}-description`, error !== undefined && `${controlId}-error`, unread !== undefined && `${controlId}-ignored`].filter(Boolean).join(" ") || undefined,
    invalid: error !== undefined,
    required: Array.isArray(schema.required) && schema.required.includes(field.property),
    disabled: false,
  };
  const props: ControlProps = { semantics, field, schema: property, roots, value, onChange: set, onType: type, onCommit: commit };
  const nestedRecord = field.type === "object" || field.type === "repeater" || field.type === "union" || field.type === "keyValue";
  const ownLabel = field.type === "input" && ["checkbox", "switch"].includes(widgetOf(field, property));
  const label = (
    <label data-telo-part="label" id={`${controlId}-label`} htmlFor={controlId}>
      {name}
    </label>
  );
  return (
    // Leaving a field commits what was typed in it.
    <div ref={wrapper} data-telo-part="field" data-invalid={error ? "true" : undefined} onBlur={() => commit("elsewhere")}>
      {!ownLabel && !nestedRecord && label}
      {field.type === "object" ? (
        <fieldset data-telo-part="field-group" id={controlId} aria-describedby={semantics.describedBy}>
          <legend data-telo-part="field-group-label">{name}</legend>
          <ObjectInput id={controlId} field={field} value={value as EnteredValues} roots={roots} over={over} errors={errors} ignored={ignored} prefix={prefix} onChange={onChange} onCommit={onCommit} />
        </fieldset>
      ) : field.type === "repeater" ? (
        <fieldset data-telo-part="field-group" id={controlId} aria-describedby={semantics.describedBy}>
          <legend data-telo-part="field-group-label">{name}</legend>
          <RepeaterInput
            id={controlId}
            field={field}
            rows={value as RepeatRow[]}
            roots={roots}
            errors={errors}
            prefix={[...prefix, field.property]}
            invalid={error !== undefined}
            onChange={(rows, how, within) => onChange(field.property, rows, how, within)}
            onCommit={onCommit}
          />
        </fieldset>
      ) : field.type === "union" ? (
        <fieldset data-telo-part="field-group" id={controlId} aria-describedby={semantics.describedBy}>
          <legend data-telo-part="field-group-label">{name}</legend>
          <UnionInput semantics={semantics} field={field} value={value} declared={declared} roots={roots} errors={errors} ignored={ignored} prefix={prefix} onChange={(next, how, within) => onChange(field.property, next, how, within)} onCommit={onCommit} />
        </fieldset>
      ) : field.type === "keyValue" ? (
        <fieldset data-telo-part="field-group" aria-describedby={semantics.describedBy}>
          <legend data-telo-part="field-group-label">{name}</legend>
          <KeyValueInput id={controlId} field={field} schema={property} roots={roots} rows={value as EntryRow[]} invalid={error !== undefined} onChange={set} onCommit={onCommit} />
        </fieldset>
      ) : field.type === "file" ? (
        <FileField
          field={field}
          semantics={semantics}
          value={value as ChosenFiles}
          maxItems={field.multiple === true && typeof declared.maxItems === "number" ? declared.maxItems : null}
          wrapper={wrapper}
          onChange={set}
        />
      ) : (
        <ValueControl field={field} declared={declared} props={props} controlId={controlId} label={name} invalid={error !== undefined} />
      )}
      {ownLabel && label}
      {described && (
        <span data-telo-part="field-description" id={`${controlId}-description`}>
          {text(field.description!)}
        </span>
      )}
      {error && (
        <span data-telo-part="field-error" id={`${controlId}-error`}>
          {error}
        </span>
      )}
      {unread !== undefined && (
        <span data-telo-part="field-warning" id={`${controlId}-ignored`} role="status">
          {say("parameterIgnored", { value: cut(unread) })}
        </span>
      )}
      {!error && longer && (
        <span data-telo-part="field-warning">
          {say(LONGER_THAN[field.warnLongerThan!.unit], { count: field.warnLongerThan!.count })}
        </span>
      )}
    </div>
  );
}

/** A labelled control per field, each in the group it names; a group is drawn
 *  where its fields are, under its label. */
export function Fields({ groups = [], fields, ...shared }: FieldsProps) {
  const groupTexts = useMemo(() => groups.map((group) => [group.label, group.description]), [groups]);
  useClockPlace([groupTexts]);
  const text = useText();
  const drawn: ReactNode[] = [];
  for (let at = 0; at < fields.length; ) {
    const group = groups.find((each) => each.name === fields[at].group);
    if (!group) {
      drawn.push(<FieldControl key={fields[at].property} {...shared} field={fields[at]} />);
      at++;
      continue;
    }
    const members: Field[] = [];
    while (at < fields.length && fields[at].group === group.name) members.push(fields[at++]);
    drawn.push(
      <fieldset key={`group-${group.name}`} data-telo-part="field-group">
        <legend data-telo-part="field-group-label">{text(group.label)}</legend>
        {group.description !== undefined && <p data-telo-part="field-group-description">{text(group.description)}</p>}
        {members.map((field) => (
          <FieldControl key={field.property} {...shared} field={field} />
        ))}
      </fieldset>,
    );
  }
  return drawn;
}
