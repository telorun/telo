import { isCelUint } from "@telorun/sdk";
import type { Aggregate } from "./measure-declaration.js";
import type { DatasetField, DatasetFilter, DatasetReadRequest, DatasetRow, FieldType, FieldValue } from "./dataset-contract.js";
import { groupKey } from "./derived-measures.js";
import { readInstant, startOfDay } from "./instant-values.js";
import { compareValues, rowOrder } from "./value-order.js";

/** A figure of a group; with no `value`, every record counts. */
interface GroupedMeasure<R> {
  aggregate: Aggregate;
  field: DatasetField;
  value?: (record: R) => FieldValue;
}

/** A record's value as a field of a type holds it. Throws where it is no such value, so that no
 *  record leaves a total silently. */
export function readRecordValue(value: unknown, type: FieldType, where: string): FieldValue {
  if (value === null || value === undefined) return null;
  switch (type) {
    case "text":
      if (typeof value === "string") return value;
      if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
      break;
    case "boolean":
      if (typeof value === "boolean") return value;
      break;
    case "integer":
    case "number": {
      const number = isCelUint(value) ? value.value : value;
      if (type === "number" && typeof number === "bigint") return Number(number);
      if (typeof number === "bigint" || (typeof number === "number" && (type === "number" ? Number.isFinite(number) : Number.isInteger(number)))) {
        return number;
      }
      break;
    }
    default: {
      const time = readInstant(value);
      if (time) return type === "date" ? startOfDay(time.millis) : time.millis;
    }
  }
  const shown = typeof value === "string" ? `'${value.slice(0, 64)}'` : `a ${typeof value}`;
  const names = { text: "text", boolean: "true or false", integer: "a whole number", number: "a number", date: "a date", instant: "a date and time" };
  throw new Error(`${where} holds ${shown}, which is not ${names[type]}.`);
}

/** Whether a value passes a comparison; a missing one passes `absent` alone. */
export function passes(value: FieldValue, filter: DatasetFilter): boolean {
  if (filter.operator === "absent") return value === null;
  if (value === null) return false;
  if (filter.operator === "in") return filter.value.some((item) => item !== null && compareValues(value, item) === 0);
  if (filter.value === null) return false;
  if (filter.operator === "contains") return String(value).includes(String(filter.value));
  const compared = compareValues(value, filter.value);
  switch (filter.operator) {
    case "eq":
      return compared === 0;
    case "gt":
      return compared > 0;
    case "gte":
      return compared >= 0;
    case "lt":
      return compared < 0;
    case "lte":
      return compared <= 0;
  }
}

/** The bucket start an instant lies at or after, unless it lies outside them all. */
function bucketStart(millis: number, buckets: readonly number[]): number | undefined {
  let low = 0;
  let high = buckets.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (buckets[middle] <= millis) low = middle + 1;
    else high = middle;
  }
  return low === 0 || low === buckets.length ? undefined : buckets[low - 1];
}

/** One figure being worked out; `answer` is null where no record held a value. */
interface Aggregation {
  take(value: FieldValue): void;
  answer(): FieldValue;
}

/** Adds up without losing the small parts of many numbers (Neumaier), whole numbers exactly. */
class Sum {
  #whole = 0n;
  #total = 0;
  #lost = 0;
  #fractions = false;
  count = 0;

  take(value: FieldValue): void {
    if (value === null) return;
    this.count++;
    if (typeof value === "bigint" || Number.isInteger(value)) {
      this.#whole += BigInt(value as number);
      return;
    }
    this.#fractions = true;
    const number = Number(value);
    const total = this.#total + number;
    this.#lost += Math.abs(this.#total) >= Math.abs(number) ? this.#total - total + number : number - total + this.#total;
    this.#total = total;
  }

  get value(): number | bigint {
    return this.#fractions ? Number(this.#whole) + (this.#total + this.#lost) : this.#whole;
  }
}

function aggregation(aggregate: Aggregate, everyRecord: boolean): Aggregation {
  if (aggregate === "count") {
    let count = 0;
    return { take: (value) => void (everyRecord || value !== null ? count++ : 0), answer: () => count };
  }
  if (aggregate === "sum" || aggregate === "avg") {
    const sum = new Sum();
    return {
      take: (value) => sum.take(value),
      answer: () => (sum.count === 0 ? null : aggregate === "sum" ? sum.value : Number(sum.value) / sum.count),
    };
  }
  let found: FieldValue = null;
  const wanted = aggregate === "min" ? -1 : 1;
  return {
    take(value) {
      if (value !== null && (found === null || Math.sign(compareValues(value, found)) === wanted)) found = value;
    },
    answer: () => found,
  };
}

/**
 * Groups records in memory, exactly as a database behind the dataset contract does: what
 * `read` of a dataset holding its records at hand answers.
 */
export function groupRecords<R>(
  records: Iterable<R>,
  request: Pick<DatasetReadRequest, "dimensions" | "measures" | "filters" | "sort" | "limit">,
  valueOf: (record: R, dimension: string) => FieldValue,
  measures: Readonly<Record<string, GroupedMeasure<R>>>,
): DatasetRow[] {
  const names = request.dimensions.map(({ name }) => name);
  const groups = new Map<string, { row: Record<string, FieldValue>; figures: Aggregation[] }>();
  const begin = (row: Record<string, FieldValue>) => {
    const group = { row, figures: request.measures.map((name) => aggregation(measures[name].aggregate, !measures[name].value)) };
    groups.set(groupKey(row, names), group);
    return group;
  };
  if (names.length === 0) begin({});
  records: for (const record of records) {
    if (!request.filters.every((filter) => passes(valueOf(record, filter.dimension), filter))) continue;
    const row: Record<string, FieldValue> = {};
    for (const { name, buckets } of request.dimensions) {
      const value = valueOf(record, name);
      const start = buckets && value !== null ? bucketStart(Number(value), buckets) : undefined;
      if (buckets && start === undefined) continue records;
      row[name] = buckets ? start! : value;
    }
    const group = groups.get(groupKey(row, names)) ?? begin(row);
    request.measures.forEach((name, index) => group.figures[index].take(measures[name].value?.(record) ?? null));
  }
  const rows = [...groups.values()].map(({ row, figures }) => {
    request.measures.forEach((name, index) => {
      const { type } = measures[name].field;
      const value = figures[index].answer();
      // A smallest or largest time is worked out as its milliseconds already.
      row[name] = type === "date" || type === "instant" ? value : readRecordValue(value, type, `The measure '${name}'`);
    });
    return row;
  });
  return rows.sort(rowOrder(request.sort, names)).slice(0, request.limit);
}
