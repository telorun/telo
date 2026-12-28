/** Writes the values of a chart in the viewer's language, each format compiled once. */

import { compileDateTimeFormat, compileNumberFormat, type DateTimeFields, type NumberFormat, type NumberWriter } from "@telorun/i18n";
import { formatMessage, parsePattern, type Message } from "@telorun/message-format";
import type { Channel } from "./chart-expressions.js";
import { ChartFailure } from "./chart-failure.js";
import type { BoundLabel, ChartPhrase } from "./chart-input.js";
import type { Temporal } from "./channel-origins.js";
import { DAY, type ZoneCalendar } from "./zone-calendar.js";

const DAY_TEXT = /^(\d{4})-(\d\d)-(\d\d)$/;
const INSTANT_TEXT = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/;

/** The midnight UTC of a written day, or undefined where the text is no day. */
function dayInstant(text: string): number | undefined {
  if (!DAY_TEXT.test(text)) return undefined;
  const at = Date.parse(`${text}T00:00:00Z`);
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== text ? undefined : at;
}

/** An RFC 3339 instant in milliseconds, held to the years 1 to 9999 of the zone. A text without an offset names no instant. */
export function instantOf(text: string, calendar: ZoneCalendar): number | undefined {
  if (text.startsWith("0000")) return undefined;
  const day = dayInstant(text);
  if (day !== undefined) return calendar.dayStart(Math.round(day / DAY));
  const parts = INSTANT_TEXT.exec(text.toUpperCase());
  if (!parts) return undefined;
  const at = Date.parse(`${parts[1]}.${(parts[2] ?? "").slice(0, 3).padEnd(3, "0")}${parts[3]}`);
  return Number.isNaN(at) ? undefined : calendar.held(at);
}

export type Writer = (value: unknown) => string;

export class ValueWriter {
  private readonly numbers = new Map<string, NumberWriter>();
  private readonly dates = new Map<string, (instant: number) => string>();

  constructor(
    readonly locale: string,
    readonly calendar: ZoneCalendar,
  ) {}

  number(format: NumberFormat | undefined): NumberWriter {
    const { unit, decimals, compact, suffix } = format ?? {};
    const key = JSON.stringify([unit, decimals === undefined ? null : Number(decimals), compact, suffix]);
    let writer = this.numbers.get(key);
    if (!writer) this.numbers.set(key, (writer = compileNumberFormat(format ?? {}, this.locale)));
    return writer;
  }

  date(fields: DateTimeFields, timeZone = this.calendar.timeZone): (instant: number) => string {
    const key = `${fields} ${timeZone}`;
    let writer = this.dates.get(key);
    if (!writer) this.dates.set(key, (writer = compileDateTimeFormat(fields, this.locale, timeZone)));
    return writer;
  }

  /** What writes the values of one channel, its dates all with the fields the finest of them needs. */
  of(temporal: Temporal | undefined, format: NumberFormat | undefined, values: () => Iterable<unknown>): Writer {
    let instants: ((instant: number) => string) | undefined;
    return (value) => {
      if (value === null || value === undefined) return "";
      if (typeof value === "number" || typeof value === "bigint") return this.number(format)(value);
      if (typeof value !== "string") return typeof value === "boolean" ? String(value) : JSON.stringify(value);
      if (temporal === undefined) return value;
      const day = temporal === "date" ? dayInstant(value) : undefined;
      if (day !== undefined) return this.date("date", "UTC")(day);
      const at = instantOf(value, this.calendar);
      if (at === undefined) return value;
      return (instants ??= this.date(this.fieldsOf(values())))(at);
    };
  }

  /** A value never reads coarser than its day: a daily point on 1 March is not March. */
  private fieldsOf(values: Iterable<unknown>): DateTimeFields {
    let fields: DateTimeFields = "date";
    const seen = new Set<unknown>();
    for (const value of values) {
      if (typeof value !== "string" || seen.has(value)) continue;
      seen.add(value);
      const at = instantOf(value, this.calendar);
      if (at === undefined) continue;
      if (this.calendar.civil(at).second !== 0) return "dateTimeWithSeconds";
      if (fields === "date" && at !== this.calendar.dayStart(this.calendar.dayOf(at))) fields = "dateTime";
    }
    return fields;
  }

  /** The words of a label for one row. */
  label(label: string | BoundLabel, values: ReadonlyMap<string, Channel>, write: (channel: Channel, value: unknown) => string, row: number): string {
    if (typeof label === "string") return label;
    const bound = Object.fromEntries([...values].map(([name, channel]) => [name, channel.at(row)]));
    return this.phrase(label.text, bound, Object.fromEntries([...values].map(([name, channel]) => [name, write(channel, bound[name])])), label.lang);
  }

  /** A phrase with its values: a selector reads the value itself, what stands in the text is written as the chart writes it. */
  phrase(text: ChartPhrase, values: Readonly<Record<string, unknown>>, written: Readonly<Record<string, string>>, lang = this.locale): string {
    let message: Message;
    if (typeof text === "string") {
      const read = parsePattern(text);
      if (!read.ok) throw new ChartFailure(`\`label\` is no text: ${read.problem.message}`, undefined, { channel: "label", text });
      message = read.pattern;
    } else message = text;
    return formatMessage(selectCase(message, lang, values), lang, written);
  }
}

/** The case the plurals of a message choose for these numbers: a message of its placeholders alone. */
function selectCase(message: Message, lang: string, values: Readonly<Record<string, unknown>>): Message {
  let at = message;
  while ("plural" in at) {
    const cases = Object.entries(at.cases);
    const value = values[at.plural];
    const marked = {
      plural: at.plural,
      cases: Object.fromEntries(cases.map(([key], index) => [key, [String(index)]])),
    };
    if (typeof value !== "number" && typeof value !== "bigint") {
      throw new ChartFailure(`\`${at.plural}\` of \`label\` chooses a plural and is no number.`, undefined, { channel: "label", value });
    }
    at = cases[Number(formatMessage(marked, lang, { [at.plural]: value }))]![1];
  }
  return at;
}
