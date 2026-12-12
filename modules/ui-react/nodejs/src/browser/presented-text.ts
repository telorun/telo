import { useSay, useText, labelFor, type Say, type ValueLabel, type WireText } from "./texts.js";

/** What a part of a value is drawn as: its labels, and its shape's presentation where one is known. */
export interface PresentedPart {
  labels?: readonly ValueLabel[];
  present?: Presentation;
}

/** How a value is shown as text, as `ui` builds it from the value's shape. */
export interface Presentation {
  type?: unknown;
  format?: unknown;
  members?: readonly (PresentedPart & { property: string; title: WireText })[];
  additionalProperties?: PresentedPart | null;
  items?: PresentedPart | null;
}

/** What draws a text: the renderer's own keyed texts, and a wire text. */
export interface TextEnvironment {
  say: Say;
  text: (text: WireText) => string;
}

/** The leaf texts a value is drawn with before the rest is counted. */
const LEAVES = 3;

const DATE = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const DATE_TIME = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

/** Code point order of two strings. */
function byCodePoint(a: string, b: string): number {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const x = left.next();
    const y = right.next();
    if (x.done || y.done) return x.done === y.done ? 0 : x.done ? -1 : 1;
    const difference = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
}

const isCompound = (value: unknown): value is object => value !== null && typeof value === "object";

/** Whether a value presents as nothing: nothing, an empty text, or a compound holding only such. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (!isCompound(value)) return false;
  return !(Array.isArray(value) ? value : Object.values(value)).some((part) => !isEmpty(part));
}

interface Part {
  name?: string;
  value: unknown;
  shape: PresentedPart | undefined;
}

/** The parts of a compound value in the order they are drawn: a list's items; an object's declared members, then the others by key in code point order. */
function partsOf(value: object, present: Presentation | undefined, env: TextEnvironment): Part[] {
  if (Array.isArray(value)) {
    const shape = present?.items ?? undefined;
    return value.map((item) => ({ value: item, shape }));
  }
  const held = value as Record<string, unknown>;
  const members = Array.isArray(present?.members) ? present.members : [];
  const declared = new Set(members.map((member) => member.property));
  const parts: Part[] = members.map((member) => ({ name: env.text(member.title), value: Object.hasOwn(held, member.property) ? held[member.property] : undefined, shape: member }));
  const rest = present?.additionalProperties ?? undefined;
  for (const key of Object.keys(held).filter((name) => !declared.has(name)).sort(byCodePoint)) parts.push({ name: key, value: held[key], shape: rest });
  return parts;
}

/** A scalar as text: its label, a boolean as yes or no, a date formatted, any other as written. */
function leafText(value: unknown, shape: PresentedPart | undefined, env: TextEnvironment): string {
  const label = labelFor(shape?.labels, value);
  if (label) return env.text(label);
  if (typeof value === "boolean") return env.say(value ? "yes" : "no");
  const format = shape?.present?.format;
  if (typeof value === "string" && (format === "date" || format === "date-time")) {
    const date = new Date(format === "date" ? `${value}T00:00:00Z` : value);
    if (!Number.isNaN(date.getTime())) return (format === "date" ? DATE : DATE_TIME).format(date);
  }
  return String(value);
}

/** One value drawn within `budget` leaves, with how many of its parts were left out. */
function draw(value: unknown, shape: PresentedPart | undefined, budget: { left: number }, env: TextEnvironment): { text: string; cut: number; counted: number } {
  if (!isCompound(value)) {
    if (isEmpty(value)) return { text: "", cut: 0, counted: 0 };
    budget.left -= 1;
    return { text: leafText(value, shape, env), cut: 0, counted: 0 };
  }
  const texts: string[] = [];
  let cut = 0;
  for (const part of partsOf(value, shape?.present, env)) {
    if (budget.left === 0) {
      if (!isEmpty(part.value)) cut += 1;
      continue;
    }
    const drawn = draw(part.value, part.shape, budget, env);
    if (drawn.text === "") continue;
    texts.push(part.name === undefined ? drawn.text : env.say("valueMember", { name: part.name, value: drawn.text }));
    if (drawn.cut > 0) cut += 1;
  }
  return { text: texts.join(env.say("valueSeparator")), cut, counted: texts.length };
}

/**
 * How a value is shown as text, the one rule every cell, field and node follows (`ui`'s
 * `conformance/presentation.json`). An object is each declared member in order as
 * `valueMember`, then the others by key in code point order; a list is its items; a part
 * presenting as nothing is skipped. At most three leaves are drawn, depth first, and the
 * top-level parts not drawn whole are counted by `valueMore`. A value with no shape is
 * presented as the kind it is.
 */
export function presentValue(value: unknown, present: Presentation | undefined, labels: readonly ValueLabel[] | undefined, env: TextEnvironment): string {
  const { text, cut, counted } = draw(value, { labels, present }, { left: LEAVES }, env);
  if (cut === 0) return text;
  const more = env.say("valueMore", { count: cut });
  return counted === 0 ? more : `${text}${env.say("valueSeparator")}${more}`;
}

/** {@link presentValue} over the texts in scope. */
export function usePresentValue(): (value: unknown, present: Presentation | undefined, labels?: readonly ValueLabel[]) => string {
  const say = useSay();
  const text = useText();
  return (value, present, labels) => presentValue(value, present, labels, { say, text: (record) => text(record) });
}
