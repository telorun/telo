import { addDays, dayIn, dayStartInstant, isDay, nextDay, type Day, type InstantRange } from "./date-ranges.js";
import { plainTypes, validate, type JsonSchema } from "./validation.js";

export type RangeSide = "from" | "to";

/** Whether a range's property holds two instants, `false` where it holds two days. */
export const holdsInstants = (property: JsonSchema): boolean =>
  (["from", "to"] as const).some((side) => {
    const member = property.properties?.[side] as JsonSchema | undefined;
    return member !== undefined && plainTypes(member).join() === "string" && member.format === "date-time";
  });

export const isInstant = (value: unknown): value is string => typeof value === "string" && validate({ type: "string", format: "date-time" }, value).length === 0;

/** The instant a day begins a range at, or ends one before: the start of the day, or of the day after it. */
export const instantOf = (day: Day, side: RangeSide, timeZone: string): string => dayStartInstant(side === "from" ? day : nextDay(day), timeZone);

/** The day an instant stands on as an end of a range — a midnight ending one stands on the day before it —, and whether it is that day's edge. */
export function dayOfInstant(instant: string, side: RangeSide, timeZone: string): { day: Day; edge: boolean } {
  const at = Date.parse(instant);
  const starts = dayIn(at, timeZone);
  const midnight = Date.parse(dayStartInstant(starts, timeZone)) === at;
  return { day: side === "to" && midnight ? addDays(starts, -1) : starts, edge: midnight };
}

/** The range read from what a record holds of one: each end a day or an instant; undefined for anything else, or one open at both ends. */
export function readInstantRange(value: unknown, timeZone: string): InstantRange | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { from, to, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return undefined;
  const ends = ([["from", from], ["to", to]] as const).map(([side, end]) =>
    end == null ? null : isDay(end) ? instantOf(end, side, timeZone) : isInstant(end) ? end : undefined,
  );
  if (ends.includes(undefined) || (ends[0] === null && ends[1] === null)) return undefined;
  return { from: ends[0]!, to: ends[1]! };
}

/** Whether a range starts after it ends. */
export const instantsReversed = (range: InstantRange): boolean => range.from !== null && range.to !== null && Date.parse(range.from) > Date.parse(range.to);
