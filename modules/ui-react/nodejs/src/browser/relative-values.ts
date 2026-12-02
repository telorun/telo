/**
 * A filter value relative to now — `{ unit, offset }`, held by a bar as
 * `now-1day` — resolved against the page's server clock in the delivered time
 * zone, never the device's: the renderer's twin of `ui`'s reference. Minutes and hours move the instant; days and weeks
 * move the zone's calendar day keeping its clock time; months and years move
 * the zone's calendar month, the day held to the month's last. A `date` filter
 * is sent that moment's day in the zone, a `date-time` one the instant.
 * `conformance/listing-reads.json` (`bars`) pins every rule.
 */
import { dayIn, instantAtWall, wallReading } from "./date-ranges.js";

export type RelativeUnit = "minute" | "hour" | "day" | "week" | "month" | "year";

/** Now moved by `offset` units. */
export interface RelativeValue {
  unit: RelativeUnit;
  offset: number;
}

/** What a relative value resolves to: the instant, or that moment's day. */
export type RelativeFormat = "date" | "date-time";

const DAY_MS = 86_400_000;
const ELAPSED_MS: Partial<Record<RelativeUnit, number>> = { minute: 60_000, hour: 3_600_000 };

export const isRelativeValue = (value: unknown): value is RelativeValue =>
  value !== null && typeof value === "object" && "unit" in value && "offset" in value;

/** `now<sign><count><unit>`: how a bar holds a relative value. */
const SPELLING = /^now([+-])(\d+)(minute|hour|day|week|month|year)$/;

/** A relative value as a bar holds it: `now-1day`, `now+2week`, `now+0hour`. */
export const spellRelative = (value: RelativeValue): string =>
  `now${value.offset < 0 ? "-" : "+"}${Math.abs(value.offset)}${value.unit}`;

/** The relative value a bar's text spells, or nothing when it spells none. */
export function readRelative(text: string): RelativeValue | undefined {
  const match = SPELLING.exec(text);
  if (!match) return undefined;
  const count = Number(match[2]);
  return { unit: match[3] as RelativeUnit, offset: match[1] === "-" ? -count : count };
}

/** The format a filter's property gives a relative value, or nothing when it takes none. */
export function relativeFormat(schema: { format?: unknown } | undefined, operator: string): RelativeFormat | undefined {
  const compares = ["eq", "gt", "gte", "lt", "lte"].includes(operator);
  return compares && (schema?.format === "date" || schema?.format === "date-time") ? schema.format : undefined;
}

/** A wall-clock reading moved by whole calendar months, its day held to the target month's last. */
function movedMonths(wall: number, months: number): number {
  const at = new Date(wall);
  const target = at.getUTCMonth() + months;
  const last = new Date(Date.UTC(at.getUTCFullYear(), target + 1, 0)).getUTCDate();
  const time = wall - Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  return Date.UTC(at.getUTCFullYear(), target, Math.min(at.getUTCDate(), last)) + time;
}

/** A relative value at `now` (RFC 3339) in `timeZone`: the day for `date`, the
 *  instant (RFC 3339 in UTC, milliseconds included) for `date-time`. */
export function resolveRelative(value: RelativeValue, format: RelativeFormat, now: string, timeZone: string): string {
  const instant = Date.parse(now);
  const elapsed = ELAPSED_MS[value.unit];
  let moved: number;
  if (elapsed !== undefined) moved = instant + value.offset * elapsed;
  else {
    const wall = wallReading(instant, timeZone);
    const shifted =
      value.unit === "day" || value.unit === "week"
        ? wall + value.offset * (value.unit === "week" ? 7 : 1) * DAY_MS
        : movedMonths(wall, value.offset * (value.unit === "year" ? 12 : 1));
    if (format === "date") return new Date(shifted).toISOString().slice(0, 10);
    moved = instantAtWall(shifted, timeZone);
  }
  return format === "date" ? dayIn(moved, timeZone) : new Date(moved).toISOString();
}
