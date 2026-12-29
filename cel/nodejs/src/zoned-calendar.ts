/**
 * The calendar in a time zone: an instant's wall-clock fields, and the instant a wall
 * clock names.
 *
 * An instant is only a date once a zone is chosen, so every calendar function of the
 * function catalog reads its fields through here. WHICH names are zones is this engine's
 * data (`timeZoneNameRefusal`); a zone's RULES are the host's (`Intl.DateTimeFormat`,
 * ECMA-402, present in a browser as in Node), asked only for a name the data admits: what is
 * written here is only how those rules are applied, which is the half a second engine has
 * to reproduce. A listed name the host's data lacks fails as the host fails, an engine
 * failure rather than a refusal.
 *
 * It is separate from `timestamp-value.ts` on purpose. That file is the language's own
 * zone reading — cel-spec's getters, which also accept a fixed `HH:MM` offset and word
 * their refusal as the language does. This one is the catalog's: it accepts a listed IANA
 * name alone, it is millisecond-granular because the functions built on it render
 * milliseconds, and it answers a gap or a repeated wall clock the way a calendar
 * library does. Folding the two would make one of the two behaviours wrong.
 */

import { timeZoneNameRefusal } from "./time-zone-name.js";

/** A wall clock, to the second: what a zone makes of an instant. */
export interface CivilTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const MS_PER_DAY = 86_400_000;
/** ECMAScript's time range: an instant is at most this far from the epoch. */
const MAX_TIME_VALUE = 8_640_000_000_000_000;

const FIELD_OPTIONS: Intl.DateTimeFormatOptions = {
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};

/** One formatter per zone asked for. Bounded by the zone list: only a listed name is kept. */
const zoneFormats = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(zone: string): Intl.DateTimeFormat {
  let format = zoneFormats.get(zone);
  if (format === undefined) {
    if (timeZoneNameRefusal(zone) !== undefined) {
      throw new RangeError(`${JSON.stringify(zone)} is not a listed time zone`);
    }
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, ...FIELD_OPTIONS });
    zoneFormats.set(zone, format);
  }
  return format;
}

function zoneParts(instant: number, zone: string): Record<string, string> {
  const parts: Record<string, string> = {};
  for (const part of zoneFormat(zone).formatToParts(new Date(instant))) {
    parts[part.type] = part.value;
  }
  return parts;
}

/** The wall clock an instant reads as in a zone. */
export function civilTimeIn(instant: number, zone: string): CivilTime {
  const parts = zoneParts(instant, zone);
  return {
    year: +parts.year!,
    month: +parts.month!,
    day: +parts.day!,
    hour: +parts.hour!,
    minute: +parts.minute!,
    second: +parts.second!,
  };
}

/**
 * The instant these wall-clock fields name read as UTC. The year is read as itself: `Date.UTC`
 * maps years 0-99 to 1900-1999, so the date is set with `setUTCFullYear` and the time after
 * it, which normalizes a field past its range as `Date.UTC` does.
 */
function utcInstantOf(fields: CivilTime): number {
  const date = new Date(0);
  date.setUTCFullYear(fields.year, fields.month - 1, fields.day);
  date.setUTCHours(fields.hour, fields.minute, fields.second, 0);
  return date.getTime();
}

/** The zone's offset at an instant, in milliseconds: its wall clock read as UTC, minus it. */
function offsetAt(instant: number, zone: string): number {
  return utcInstantOf(civilTimeIn(instant, zone)) - instant;
}

function sameWallClock(left: CivilTime, right: CivilTime): boolean {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute &&
    left.second === right.second
  );
}

/**
 * The instant whose wall clock in `zone` is these fields.
 *
 * The offset depends on the instant being solved for, so this takes the offset at the
 * UTC reading, corrects, and then **checks** by reading the result back. That check is
 * the whole point: a plain fixpoint settles on an instant whose wall clock is not the one
 * asked for whenever the requested time does not exist, and it settles BACKWARDS — which
 * silently moves the calendar day, the one thing `addMonths` and `startOfMonth` exist to
 * control. Chile jumps 00:00 to 01:00 on 2026-09-06 and Cuba on 2026-03-08, so "the 6th
 * at midnight" there is not a time; a fixpoint answered "the 5th at 23:00".
 *
 * Resolution follows Java's `ZonedDateTime` and Temporal's `compatible`: a wall clock
 * that exists twice (a fall-back) takes its EARLIER instant, and one that does not exist
 * (a spring-forward gap) moves FORWARD by the length of the gap.
 */
export function instantOfCivilTime(fields: CivilTime, zone: string): number {
  const asUtc = utcInstantOf(fields);
  const offsetA = offsetAt(asUtc, zone);
  const candidateA = asUtc - offsetA;
  const offsetB = offsetAt(candidateA, zone);
  if (offsetA === offsetB) {
    // The wall clock reads back at `candidateA`; where the offset a day before was larger,
    // the clock was since set back and may have shown these fields once already.
    const offsetBefore = offsetAt(Math.max(candidateA - MS_PER_DAY, -MAX_TIME_VALUE), zone);
    if (offsetBefore > offsetA) {
      const earlier = asUtc - offsetBefore;
      if (sameWallClock(civilTimeIn(earlier, zone), fields)) return earlier;
    }
    return candidateA;
  }

  const candidateB = asUtc - offsetB;
  const aHolds = sameWallClock(civilTimeIn(candidateA, zone), fields);
  const bHolds = sameWallClock(civilTimeIn(candidateB, zone), fields);
  if (aHolds && bHolds) return Math.min(candidateA, candidateB);
  if (aHolds) return candidateA;
  if (bHolds) return candidateB;
  return Math.max(candidateA, candidateB);
}

/** `Date.UTC` maps years 0-99 to 1900-1999, so the year is set explicitly. */
export function daysInMonth(year: number, month: number): number {
  const date = new Date(Date.UTC(2000, month, 0));
  date.setUTCFullYear(year, month, 0);
  return date.getUTCDate();
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** The calendar date (`YYYY-MM-DD`) an instant reads as in a zone. */
export function dateTextIn(instant: number, zone: string): string {
  if (zone === "UTC" || zone === "Z") return new Date(instant).toISOString().slice(0, 10);
  const parts = zoneParts(instant, zone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * An instant as ISO-8601 in a zone, with milliseconds: UTC as `…Z`, else the zone's own
 * offset (`2026-06-06T18:30:00.000-05:00`). The offset is derived arithmetically from
 * standard `Intl` fields, so nothing here needs a newer ECMA-402 surface.
 */
export function isoTextIn(instant: number, zone: string): string {
  if (zone === "UTC" || zone === "Z") return new Date(instant).toISOString();
  const fields = civilTimeIn(instant, zone);
  // Sub-second is zone-independent; read it off the instant directly.
  const milliseconds = pad(((instant % 1000) + 1000) % 1000, 3);
  const minutes = Math.round((utcInstantOf(fields) - instant) / 60000);
  const offset =
    minutes === 0
      ? "Z"
      : `${minutes > 0 ? "+" : "-"}${pad(Math.floor(Math.abs(minutes) / 60), 2)}:${pad(Math.abs(minutes) % 60, 2)}`;
  const date = `${pad(fields.year, 4)}-${pad(fields.month, 2)}-${pad(fields.day, 2)}`;
  const time = `${pad(fields.hour, 2)}:${pad(fields.minute, 2)}:${pad(fields.second, 2)}`;
  return `${date}T${time}.${milliseconds}${offset}`;
}
