import type { DatasetFilter } from "./dataset-contract.js";

/** The instants a dataset is asked about: those of the years 1 to 9999 in UTC, `END` not included. */
export const FIRST_INSTANT = -62_135_596_800_000;
export const END_OF_INSTANTS = 253_402_300_800_000;

const isSupported = (instant: number) => instant >= FIRST_INSTANT && instant < END_OF_INSTANTS;

/**
 * A comparison of times, decided here where its bound lies outside the years a database can be
 * given one of: every record holding a value passes it, or none does. Passing every one is written
 * as from the first instant on, which {@link isOpenStart} knows for no end at all.
 */
export function withinYears(filter: DatasetFilter): DatasetFilter {
  const { dimension, operator } = filter;
  if (operator === "absent" || operator === "contains") return filter;
  if (operator === "in") return { dimension, operator, value: filter.value.filter((value) => isSupported(Number(value))) };
  const at = Number(filter.value);
  const nothing: DatasetFilter = { dimension, operator: "in", value: [] };
  if (operator === "eq") return isSupported(at) ? filter : nothing;
  // Whole milliseconds, so an exclusive bound is the inclusive one beside it.
  const edge = operator === "gt" || operator === "lte" ? at + 1 : at;
  const [everything, none] =
    operator === "gt" || operator === "gte"
      ? [edge <= FIRST_INSTANT, edge >= END_OF_INSTANTS]
      : [edge >= END_OF_INSTANTS, edge <= FIRST_INSTANT];
  if (none) return nothing;
  return everything ? { dimension, operator: "gte", value: FIRST_INSTANT } : filter;
}

/** Whether a period starting here has no start: nothing a dataset holds lies before it. */
export const isOpenStart = (instant: number): boolean => instant <= FIRST_INSTANT;
