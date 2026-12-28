import type { DatasetMeasure, DatasetRow, FieldValue } from "./dataset-contract.js";
import { compareValues } from "./value-order.js";

type Measures = Readonly<Record<string, DatasetMeasure>>;

/** The measures the dataset itself computes that the ones asked for rest on, each once. */
export function sourceMeasures(asked: readonly string[], measures: Measures): string[] {
  const found = new Set<string>();
  const visit = (name: string): void => {
    const measure = measures[name];
    if (measure.computed === "source") found.add(name);
    else for (const of of measure.computed === "ratio" ? [measure.numerator, measure.denominator] : [measure.measure]) visit(of);
  };
  asked.forEach(visit);
  return [...found];
}

/** Every cumulative measure the ones asked for rest on. */
export function cumulativeMeasures(asked: readonly string[], measures: Measures): string[] {
  const found = new Set<string>();
  for (const name of asked) {
    const measure = measures[name];
    for (const of of measure.computed === "ratio" ? [measure.numerator, measure.denominator] : [name]) {
      if (measures[of].computed === "cumulative") found.add(of);
    }
  }
  return [...found];
}

const add = (total: FieldValue, value: FieldValue): FieldValue => {
  if (value === null) return total;
  if (total === null) return value;
  return typeof total === "bigint" && typeof value === "bigint" ? total + value : exactSum(total, value);
};

function exactSum(left: FieldValue, right: FieldValue): number | bigint {
  const sum = Number(left) + Number(right);
  const whole = (value: FieldValue) => typeof value === "bigint" || Number.isSafeInteger(value);
  return whole(left) && whole(right) && !Number.isSafeInteger(sum) ? BigInt(left as number) + BigInt(right as number) : sum;
}

/**
 * Rows with the measures asked for worked out from the ones read, which stay beside them. A
 * cumulative one adds up along `over` within each group of the other dimensions; where rows are
 * not told apart by it, it is the measure itself.
 */
export function withDerivedMeasures(
  rows: readonly DatasetRow[],
  asked: readonly string[],
  dimensions: readonly string[],
  measures: Measures,
): DatasetRow[] {
  const worked = rows.map((row): Record<string, FieldValue> => ({ ...row }));
  for (const name of cumulativeMeasures(asked, measures)) {
    const { measure, over } = measures[name] as Extract<DatasetMeasure, { computed: "cumulative" }>;
    const groups = new Map<string, Record<string, FieldValue>[]>();
    for (const row of worked) {
      const key = groupKey(row, dimensions.filter((dimension) => dimension !== over));
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    for (const group of groups.values()) {
      if (dimensions.includes(over)) {
        group.sort(({ [over]: left }, { [over]: right }) =>
          left === null || right === null ? Number(left === null) - Number(right === null) : compareValues(left, right),
        );
      }
      let total: FieldValue = null;
      for (const row of group) row[name] = total = add(total, row[measure]);
    }
  }
  for (const name of asked) {
    const measure = measures[name];
    if (measure.computed !== "ratio") continue;
    for (const row of worked) {
      const [numerator, denominator] = [row[measure.numerator], row[measure.denominator]];
      row[name] = numerator === null || denominator === null || Number(denominator) === 0 ? null : Number(numerator) / Number(denominator);
    }
  }
  return worked;
}

/** One text per combination of values, told apart by type and by content. */
export const groupKey = (row: DatasetRow, dimensions: readonly string[]): string =>
  JSON.stringify(
    dimensions.map((name) => {
      const value = row[name] ?? null;
      // One integer reaches here as a number from one source and an int64 from another.
      return typeof value === "bigint" ? (Number.isSafeInteger(Number(value)) ? Number(value) : `int ${value}`) : typeof value === "string" ? `text ${value}` : value;
    }),
  );
