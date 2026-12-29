import { pageMoment } from "./date-range-control.js";
import { presetNamed, spanOf, unavailable } from "./date-range-entry.js";
import type { DayRange } from "./date-ranges.js";
import { holdsInstants, readInstantRange, type RangeSide } from "./range-instants.js";
import { enteredRecord, enteredValues, placeKey, rangeEntry, rangeRefusal, requiredEnds, viewOf, type EnteredValues, type Field, type RangeValue } from "./record-fields.js";
import type { Roots } from "./scope.js";
import { equal, plainTypes, validate, type JsonSchema } from "./validation.js";

/** Where a form writes its values on the page's address: a query parameter by property, or one per member of an object property. */
export type FormParameters = Readonly<Record<string, string | Readonly<Record<string, string>>>>;

/** A form writing to the page's address, as its node says. */
export interface ParameterForm {
  schema: JsonSchema;
  fields: Field[];
  parameters: FormParameters;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const namesOf = (target: string | Readonly<Record<string, string>>): string[] => (typeof target === "string" ? [target] : Object.values(target));

/** Every query parameter a form writes. */
export const parameterNames = (parameters: FormParameters): string[] => Object.values(parameters).flatMap(namesOf);

/** What the address holds for one property, as one text: two addresses with equal text say the same of it. */
export const addressedText = (parameters: FormParameters, property: string, search: string): string => {
  const query = new URLSearchParams(search);
  return JSON.stringify(namesOf(parameters[property] ?? {}).map((name) => query.getAll(name)));
};

const INTEGER = /^[+-]?\d+$/;
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const INT64 = 2n ** 63n;

/** A text of the address as a value of one type; undefined where it is none. */
function typed(type: string, text: string): unknown {
  switch (type) {
    case "boolean":
      return text === "true" ? true : text === "false" ? false : undefined;
    case "integer": {
      if (!INTEGER.test(text)) return undefined;
      const whole = BigInt(text);
      return whole >= -INT64 && whole < INT64 ? Number(whole) : undefined;
    }
    case "number":
      return NUMBER.test(text) && Number.isFinite(Number(text)) ? Number(text) : undefined;
    case "string":
      return text;
    default:
      return undefined;
  }
}

/** How a value is spelled in the address: text as it is, a number or a boolean as JSON. */
const written = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** The value a text stands for under a property's schema; undefined where it fits none. */
function valueOf(schema: JsonSchema, text: string): unknown {
  const types = plainTypes(schema);
  if (Array.isArray(schema.enum)) return schema.enum.find((each: unknown) => each !== null && written(each) === text);
  return (types.length > 0 ? types : ["string"]).map((type) => typed(type, text)).find((value) => value !== undefined && validate(schema, value).length === 0);
}

/** What the texts of one parameter say: nothing, cleared, a value, or a text that fits none. */
type Said = { absent: true } | { cleared: true } | { value: unknown } | { ignored: string };

function said(schema: JsonSchema, texts: string[]): Said {
  if (texts.length === 0) return { absent: true };
  if (texts.length === 1 && texts[0] === "") return { cleared: true };
  const view = viewOf(schema);
  if (plainTypes(view).join() === "array") {
    const items = isRecord(view.items) ? viewOf(view.items as JsonSchema) : {};
    const list = texts.map((text) => valueOf(items, text));
    return list.includes(undefined) || validate(view, list).length > 0 ? { ignored: texts.join(", ") } : { value: list };
  }
  const value = texts.length === 1 ? valueOf(view, texts[0]!) : undefined;
  return value === undefined ? { ignored: texts.join(", ") } : { value };
}

/** What a form's address says: the record it holds, a date range as it was chosen, and each text it does not take, by place. */
export interface AddressReading {
  record: Record<string, unknown>;
  ignored: Record<string, string>;
}

/** One range out of its two texts: both holding one known name is that preset, else each end is read alone, over the end it starts from. One the field would refuse is ignored whole. */
function rangeSaid(field: Field, schema: JsonSchema, texts: Record<RangeSide, string[]>, start: unknown): { value: unknown; ignored?: string } {
  const entry = rangeEntry(field);
  const [from, to] = [texts.from, texts.to];
  if (from.length === 0 && to.length === 0) return { value: start };
  const members = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const at = pageMoment(field.timeZone);
  const refused = { value: start, ignored: [...new Set([...from, ...to])].filter((text) => text !== "").join(", ") };
  const named = from.length === 1 && to.length === 1 && from[0] === to[0] ? presetNamed(entry, from[0]!) : undefined;
  if (named) return unavailable(entry, named, { ...at, maximumLength: field.maximumLength, requires: requiredEnds(schema) }) === null ? { value: named.name } : refused;
  const spanNamed = (name: string) => spanOf(entry, name, at);
  const starts = typeof start === "string" ? spanNamed(start) : (start as Record<RangeSide, string> | undefined);
  let ignored: string | undefined;
  let held = false;
  const ends = (["from", "to"] as const).flatMap((side): [RangeSide, string][] => {
    const span = texts[side].length === 1 ? spanNamed(texts[side][0]!) : undefined;
    const end: Said = span ? (span[side] === null ? { cleared: true } : { value: span[side] }) : said(members[side] ?? {}, texts[side]);
    if ("ignored" in end) ignored ??= end.ignored;
    else if (!("absent" in end)) held = true;
    const value = "value" in end ? (end.value as string) : "cleared" in end ? undefined : (starts?.[side] ?? undefined);
    return value === undefined ? [] : [[side, value]];
  });
  // Neither end says anything that is taken: the range is the one it starts from, by its name where that has one.
  const value = !held ? start : ends.length === 0 ? undefined : Object.fromEntries(ends);
  if (held && ends.length > 0) {
    const range = holdsInstants(schema) ? readInstantRange(value, at.timeZone) : ({ from: null, to: null, ...(value as object) } as DayRange);
    if (range && rangeRefusal(field, schema, range) !== undefined) return refused;
  }
  return { value, ...(ignored === undefined ? {} : { ignored }) };
}

/**
 * The record a form holds over `search`: `start` — what it holds with nothing
 * in the address — with each property the address speaks of read from it.
 * Held to `conformance/form-parameters.json`.
 */
export function readParameters(form: ParameterForm, search: string, start: Record<string, unknown>): AddressReading {
  const query = new URLSearchParams(search);
  const record = { ...start };
  const ignored: Record<string, string> = {};
  const hold = (property: string, value: unknown) => {
    if (value === undefined) delete record[property];
    else record[property] = value;
  };
  for (const field of form.fields) {
    const { property } = field;
    const target = form.parameters[property];
    if (target === undefined) continue;
    const schema = (form.schema.properties as Record<string, JsonSchema> | undefined)?.[property] ?? {};
    if (typeof target === "string") {
      const read = said(schema, query.getAll(target));
      if ("value" in read) hold(property, read.value);
      else if ("cleared" in read) hold(property, undefined);
      else if ("ignored" in read) ignored[placeKey([property])] = read.ignored;
      continue;
    }
    if (field.type === "dateRange") {
      const texts = (side: RangeSide) => (target[side] === undefined ? [] : query.getAll(target[side]));
      const read = rangeSaid(field, schema, { from: texts("from"), to: texts("to") }, start[property]);
      hold(property, read.value);
      if (read.ignored !== undefined) ignored[placeKey([property])] = read.ignored;
      continue;
    }
    const members = (schema.properties ?? {}) as Record<string, JsonSchema>;
    const nested = isRecord(start[property]) ? { ...start[property] } : {};
    for (const [member, parameter] of Object.entries(target)) {
      const read = said(members[member] ?? {}, query.getAll(parameter));
      if ("value" in read) nested[member] = read.value;
      else if ("cleared" in read) delete nested[member];
      else if ("ignored" in read) ignored[placeKey([property, member])] = read.ignored;
    }
    hold(property, Object.keys(nested).length > 0 ? nested : undefined);
  }
  return { record, ignored };
}

const queryOf = (query: URLSearchParams): string => {
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
};

/** The query with every parameter of a form taken out, so each value is the one it starts from. */
export function withoutParameters(parameters: FormParameters, search: string): string {
  const query = new URLSearchParams(search);
  for (const name of parameterNames(parameters)) query.delete(name);
  return queryOf(query);
}

/** Whether the query holds any parameter of a form. */
export const holdsParameters = (parameters: FormParameters, search: string): boolean => {
  const query = new URLSearchParams(search);
  return parameterNames(parameters).some((name) => query.has(name));
};

/**
 * The query with the named properties written as the fields hold them: a preset
 * by its name to both ends, a list with its key repeated, and an emptied value
 * as `name=` where the form starts with one, else left out. Of an object only
 * the members that differ from what the address says are written; a property or
 * member `refused` names is left as it is.
 */
export function writeParameters(
  form: ParameterForm,
  search: string,
  start: Record<string, unknown>,
  values: EnteredValues,
  properties: Iterable<string>,
  refused: (place: string) => boolean = () => false,
  roots: Roots = {},
): string {
  const query = new URLSearchParams(search);
  const { record: before, ignored } = readParameters(form, search, start);
  // What each property starts from, as the record sends it.
  const starting = enteredRecord(form.schema, form.fields, enteredValues(form.schema, form.fields, start), {}, roots);
  const entered = enteredRecord(form.schema, form.fields, values, {}, roots);
  const write = (name: string, value: unknown, first: unknown) => {
    query.delete(name);
    if (Array.isArray(value) && value.length > 0) for (const each of value) query.append(name, written(each));
    else if (value !== undefined && !Array.isArray(value)) query.set(name, written(value));
    else if (first !== undefined) query.set(name, "");
  };
  const member = (record: Record<string, unknown>, property: string, name: string) => (isRecord(record[property]) ? (record[property] as Record<string, unknown>)[name] : undefined);
  for (const property of properties) {
    const field = form.fields.find((each) => each.property === property);
    const target = form.parameters[property];
    if (!field || target === undefined || (field.type !== "object" && refused(placeKey([property])))) continue;
    if (typeof target === "string") {
      write(target, entered[property], starting[property]);
      continue;
    }
    const range = field.type === "dateRange" ? (values[property] as RangeValue) : undefined;
    for (const [name, parameter] of Object.entries(target)) {
      const place = placeKey([property, name]);
      if (range) {
        write(parameter, typeof range.held === "string" ? range.held : member(entered, property, name), member(starting, property, name));
      } else if (!refused(place) && (Object.hasOwn(ignored, place) || !equal(member(entered, property, name), member(before, property, name)))) {
        write(parameter, member(entered, property, name), member(starting, property, name));
      }
    }
  }
  return queryOf(query);
}

/** The query a form's address would hold were each value it starts from written out, without its `?`. */
export const startingParameters = (form: ParameterForm, start: Record<string, unknown>, roots: Roots = {}): string =>
  writeParameters(form, "", {}, enteredValues(form.schema, form.fields, start), Object.keys(form.parameters), undefined, roots).slice(1);
