import { InvokeError, isCelUint } from "@telorun/sdk";
import { DAY_MS, dateIn, dayStart } from "./calendar.js";
import type { DatasetDimension, DatasetFilter, DatasetSettings, FieldValue, WrittenFilter } from "./dataset-contract.js";
import { readInstant } from "./instant-values.js";
import { isTime } from "./model-fields.js";
import { isOpenStart, withinYears } from "./supported-years.js";

type Range = "gt" | "gte" | "lt" | "lte";

/** The whole numbers a field holds: those of an int64. */
const LEAST_WHOLE = -(2n ** 63n);
const GREATEST_WHOLE = 2n ** 63n - 1n;

const OPERATORS: readonly string[] = ["eq", "contains", "gt", "gte", "lt", "lte", "in", "absent"];

/** What no text a database holds has in it. */
const NUL = "\0";

/** Passes no record: every dimension is compared with nothing at all. */
const nothing = (dimension: string): DatasetFilter => ({ dimension, operator: "in", value: [] });

/**
 * Reads filters as they are written into the values a dataset compares, each of its dimension's
 * type: a time from text, a day given to an instant as its start in `timeZone` and the reverse,
 * and a fraction given to an integer as the whole number that decides alike. `source` names
 * who wrote them, for a refusal.
 */
export function readFilters(
  written: readonly WrittenFilter[],
  settings: DatasetSettings,
  timeZone: string,
  source: string,
  code = "ERR_INPUT_INVALID",
): DatasetFilter[] {
  return written.flatMap((filter, index) => {
    const refuse = (message: string): never => {
      throw new InvokeError(code, `${source} ${index + 1}: ${message}`);
    };
    const { dimension: name, operator, value } = filter ?? {};
    if (typeof name !== "string" || !Object.hasOwn(settings.dimensions, name)) {
      return refuse(`'${name}' is no dimension of ${settings.name}. It has ${Object.keys(settings.dimensions).join(", ")}.`);
    }
    if (!OPERATORS.includes(operator)) return refuse(`'${operator}' is no operator. Use one of ${OPERATORS.join(", ")}.`);
    if (operator === "absent") return [{ dimension: name, operator }];
    // A record holding nothing passes no comparison, and none passes one with nothing.
    if (value === undefined) return refuse(`'${name}' is compared with no value.`);
    const field = settings.dimensions[name];
    if (operator === "contains") {
      if (field.type !== "text") return refuse(`'${name}' holds no text, and 'contains' looks for one.`);
      if (value === null) return [nothing(name)];
      if (typeof value !== "string") return refuse(`'${name}' holds text, and is compared with ${describe(value)}.`);
      return [value.includes(NUL) ? nothing(name) : { dimension: name, operator, value }];
    }
    const read = (item: unknown) => readFieldValue(item, field, name, refuse);
    if (operator === "in") {
      if (!Array.isArray(value)) return refuse(`'in' takes a list, and '${name}' is given ${describe(value)}.`);
      const listed = { dimension: name, operator, value: value.flatMap((item) => (item === null ? [] : equalTo(read(item), field, timeZone))) } as const;
      return [isTime(field) ? withinYears(listed) : listed];
    }
    if (value === null) return [nothing(name)];
    const compared = read(value);
    if (field.type === "integer") return [wholeComparison(name, operator, compared as number | bigint)];
    if (field.type === "date" || field.type === "instant") {
      return timeComparison(name, operator, compared as Time, field.type, timeZone).map(withinYears);
    }
    if (field.type === "text") return [textComparison(name, operator, compared as string)];
    return [{ dimension: name, operator, value: compared as FieldValue }];
  });
}

/** A time as written: an instant, or a day of no zone. */
interface Time {
  millis: number;
  day: boolean;
}

function readFieldValue(value: unknown, field: DatasetDimension, name: string, refuse: (message: string) => never): FieldValue | Time {
  switch (field.type) {
    case "text":
      if (typeof value === "string") return value;
      break;
    case "boolean":
      if (typeof value === "boolean") return value;
      break;
    case "integer":
    case "number": {
      const number = isCelUint(value) ? BigInt(String(value.value)) : value;
      if (typeof number === "bigint") return field.type === "number" ? Number(number) : number;
      if (typeof number === "number" && Number.isFinite(number)) return number;
      break;
    }
    default: {
      const time = readInstant(value);
      if (time) return time;
    }
  }
  const holds = { text: "text", boolean: "true or false", integer: "whole numbers", number: "numbers", date: "dates", instant: "times" };
  return refuse(`'${name}' holds ${holds[field.type]}, and is compared with ${describe(value)}.`);
}

const describe = (value: unknown): string =>
  typeof value === "string" ? `the text '${value.slice(0, 64)}'` : value === null ? "null" : Array.isArray(value) ? "a list" : `a ${typeof value}`;

/** The values equal to one written: none where no value of the field can be. */
function equalTo(value: FieldValue | Time, field: DatasetDimension, timeZone: string): FieldValue[] {
  if (field.type === "integer") return isWhole(value) && beyondWholes(value) === 0 ? [value] : [];
  if (field.type === "text") return (value as string).includes(NUL) ? [] : [value as string];
  if (field.type !== "date" && field.type !== "instant") return [value as FieldValue];
  const time = value as Time;
  if (field.type === "instant") return [time.day ? dayStart(time.millis / DAY_MS, timeZone) : time.millis];
  if (time.day) return [time.millis];
  const date = dateIn(time.millis, timeZone);
  return dayStart(date, timeZone) === time.millis ? [date * DAY_MS] : [];
}

/** A text with a NUL is no record's own, and stands just after what comes before the NUL. */
function textComparison(dimension: string, operator: "eq" | Range, value: string): DatasetFilter {
  const end = value.indexOf(NUL);
  if (end === -1) return { dimension, operator, value };
  if (operator === "eq") return nothing(dimension);
  return { dimension, operator: operator === "gt" || operator === "gte" ? "gt" : "lte", value: value.slice(0, end) };
}

const isWhole = (value: unknown): value is number | bigint => typeof value === "bigint" || Number.isInteger(value);

/** On which side of every int64 a number lies, or 0 among them. */
const beyondWholes = (value: number | bigint): -1 | 0 | 1 => (value < LEAST_WHOLE ? -1 : value > GREATEST_WHOLE ? 1 : 0);

function wholeComparison(dimension: string, operator: "eq" | Range, value: number | bigint): DatasetFilter {
  const upwards = operator === "gt" || operator === "gte";
  const beyond = beyondWholes(value);
  if (beyond !== 0) {
    // No database takes such a number for a whole one. Every record holding a value passes, or none does.
    if (operator === "eq" || upwards === beyond > 0) return nothing(dimension);
    return upwards ? { dimension, operator: "gte", value: LEAST_WHOLE } : { dimension, operator: "lte", value: GREATEST_WHOLE };
  }
  if (isWhole(value)) return { dimension, operator, value };
  if (operator === "eq") return nothing(dimension);
  return upwards ? { dimension, operator: "gte", value: Math.ceil(value) } : { dimension, operator: "lte", value: Math.floor(value) };
}

/**
 * A comparison of times. A day of no zone stands for its start in `timeZone` beside an instant, and
 * a date stands at its day's start there, so either way a period of days holds the same records.
 */
function timeComparison(dimension: string, operator: "eq" | Range, time: Time, type: "date" | "instant", timeZone: string): DatasetFilter[] {
  if (type === "instant") {
    return [{ dimension, operator, value: time.day ? dayStart(time.millis / DAY_MS, timeZone) : time.millis }];
  }
  let date: number;
  let atStart = true;
  if (time.day) date = time.millis / DAY_MS;
  else {
    date = dateIn(time.millis, timeZone);
    atStart = dayStart(date, timeZone) === time.millis;
  }
  const day = (of: number) => of * DAY_MS;
  if (operator === "eq") {
    if (!atStart) return [nothing(dimension)];
    return [{ dimension, operator: "gte", value: day(date) }, { dimension, operator: "lt", value: day(date + 1) }];
  }
  // Within a day, only the days before it have started; at its start, `gt` and `lte` count the day itself as past.
  const next = operator === "gt" || operator === "lte" || !atStart;
  return [{ dimension, operator: operator === "gt" || operator === "gte" ? "gte" : "lt", value: day(next ? date + 1 : date) }];
}

/** The period filters put on a time dimension, `from` included and `until` not; an end no filter gives is open. */
export function filteredPeriod(filters: readonly DatasetFilter[], dimension: string, ofDays: boolean): { from?: number; until?: number } {
  const after = ofDays ? DAY_MS : 1;
  let from: number | undefined;
  let until: number | undefined;
  const narrow = (start: number | undefined, end: number | undefined) => {
    if (start !== undefined) from = from === undefined ? start : Math.max(from, start);
    if (end !== undefined) until = until === undefined ? end : Math.min(until, end);
  };
  for (const filter of filters) {
    if (filter.dimension !== dimension) continue;
    if (filter.operator === "in") {
      const values = filter.value.map(Number);
      // An empty list passes nothing, which is a period of nothing.
      if (values.length === 0) narrow(0, 0);
      else narrow(Math.min(...values), Math.max(...values) + after);
      continue;
    }
    if (filter.operator === "absent" || filter.operator === "contains") continue;
    const value = Number(filter.value);
    if (filter.operator === "eq") narrow(value, value + after);
    else if (filter.operator === "gte") narrow(isOpenStart(value) ? undefined : value, undefined);
    else if (filter.operator === "gt") narrow(value + after, undefined);
    else if (filter.operator === "lt") narrow(undefined, value);
    else narrow(undefined, value + after);
  }
  return { ...(from === undefined ? {} : { from }), ...(until === undefined ? {} : { until }) };
}
