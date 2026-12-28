import { dayIn, dayStartInstant, isDay, nextDay } from "../date-ranges.js";
import type { Say } from "../texts.js";
import { UiError, type OwnText } from "../ui-error.js";
import { plainTypes, validate, type JsonSchema } from "../validation.js";
import { written } from "./chart-selection.js";

/** The type of each parameter a chart's selections write, by name. */
export type ChartParameters = Readonly<Record<string, JsonSchema>>;

type Taken = "Number" | "Integer" | "Text" | "Boolean" | "Date" | "Instant";

const isInstant = (value: unknown): value is string => typeof value === "string" && validate({ format: "date-time" }, value).length === 0;

function takenBy(schema: JsonSchema): Taken | undefined {
  const [type] = plainTypes(schema);
  if (type === "number") return "Number";
  if (type === "integer") return "Integer";
  if (type === "boolean") return "Boolean";
  if (type !== "string") return undefined;
  return schema.format === "date" ? "Date" : schema.format === "date-time" ? "Instant" : "Text";
}

function kindOf(value: unknown): Taken {
  if (typeof value === "number") return "Number";
  if (typeof value === "boolean") return "Boolean";
  return isDay(value) ? "Date" : isInstant(value) ? "Instant" : "Text";
}

const FITS: Readonly<Record<Taken, (value: unknown) => boolean>> = {
  Number: (value) => typeof value === "number",
  Integer: Number.isInteger,
  Text: (value) => typeof value === "string",
  Boolean: (value) => typeof value === "boolean",
  Date: isDay,
  Instant: isInstant,
};

/** An end of a brushed range as the parameter it is written to can hold it: the nearest whole number, or the nearest midnight in the chart's zone. */
export function settled(value: unknown, schema: JsonSchema | undefined, timeZone: string): unknown {
  const taken = schema === undefined ? undefined : takenBy(schema);
  if (taken === "Integer" && typeof value === "number") return Math.round(value);
  if (taken === "Instant" && isDay(value)) return dayStartInstant(value, timeZone);
  if (taken === "Date" && isInstant(value)) {
    const day = dayIn(value, timeZone);
    const at = Date.parse(value);
    const [start, end] = [day, nextDay(day)].map((each) => Date.parse(dayStartInstant(each, timeZone))) as [number, number];
    return at - start <= end - at ? day : nextDay(day);
  }
  return value;
}

/** Why the first of `values` a parameter does not take is refused; undefined where each is taken. Null leaves its parameter out. */
export function refusalOf(values: Readonly<Record<string, unknown>>, parameters: ChartParameters | undefined, say: Say): UiError | undefined {
  for (const [parameter, value] of Object.entries(values)) {
    const schema = parameters?.[parameter];
    if (value === null || schema === undefined) continue;
    const taken = takenBy(schema);
    const text: OwnText | undefined =
      taken !== undefined && !FITS[taken](value)
        ? { key: "chartSelectionType", values: { parameter, selected: say(`chartTakes${kindOf(value)}`), taken: say(`chartTakes${taken}`) } }
        : validate(schema, value).length > 0
          ? { key: "chartSelectionValue", values: { parameter, value: written(value) } }
          : undefined;
    if (text) return new UiError("ERR_UI_CHART_SELECTION_INVALID", say(text.key, text.values), text);
  }
  return undefined;
}
