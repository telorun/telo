import {
  presetOpenEnded,
  presetRange,
  presetUnavailable,
  readHeldRange,
  type Day,
  type DayRange,
  type HeldRange,
  type Period,
  type PresetUnavailable,
  type RangeLength,
  type RequiredEnds,
  type WeekStart,
} from "./date-ranges.js";
import type { SurfaceSpec } from "./surface.js";
import type { WireText } from "./texts.js";

/** One preset as the page document carries it: a bound is a day, a period with its offset, or null for an open end. */
export interface PresetSpec {
  name: string;
  label: WireText;
  from: Day | { period: Period; offset: number } | null;
  to: Day | { period: Period; offset: number } | null;
}

/** The presets a range control names, as the page document carries them, every default filled. */
export interface PresetsSpec {
  items: PresetSpec[];
  default: string | null;
  initialPins: string[];
  weekStart: WeekStart;
  /** Where each viewer's pins and default are kept; null keeps them in memory, per control. */
  state: { key: string; store: { type: "memory" | "local" | "session" } } | null;
}

/** What a range filter and a range field share, as the page document carries them. */
export interface RangeEntrySpec {
  presets: PresetsSpec | null;
  /** The preset the control starts at, written by its author; null where none is. */
  default: string | null;
  maximumLength?: RangeLength;
  warnLongerThan?: RangeLength;
  weekNumbers: boolean;
  surface: SurfaceSpec;
}

/** What a control judges a preset by today: the day, and what the control allows. */
export interface RangeJudge {
  today: Day;
  maximumLength?: RangeLength;
  requires?: RequiredEnds;
}

export const presetNames = (entry: RangeEntrySpec): string[] => (entry.presets?.items ?? []).map((item) => item.name);

export const presetNamed = (entry: RangeEntrySpec, name: string): PresetSpec | undefined => entry.presets?.items.find((item) => item.name === name);

/** The week a control's weeks start on: its presets', else Monday's. */
export const weekStartOf = (entry: RangeEntrySpec): WeekStart => entry.presets?.weekStart ?? "monday";

/** Why a preset cannot be chosen today, or null when it can. */
export const unavailable = (entry: RangeEntrySpec, preset: PresetSpec, judge: RangeJudge): PresetUnavailable | null =>
  presetUnavailable(preset, { today: judge.today, weekStart: weekStartOf(entry), maximumLength: judge.maximumLength, requires: judge.requires });

/** The days a held range is today; undefined for a name the presets lack. */
export function daysOf(entry: RangeEntrySpec, held: HeldRange, today: Day): DayRange | undefined {
  if (typeof held !== "string") return held;
  const preset = presetNamed(entry, held);
  return preset ? presetRange(preset, today, weekStartOf(entry)) : undefined;
}

/** The first preset, in the catalogue's order, whose days today are exactly `days`: the
 *  one a range held as two dates is shown as. */
export function presetMatching(entry: RangeEntrySpec, days: DayRange | null | undefined, today: Day): PresetSpec | undefined {
  if (!days) return undefined;
  return entry.presets?.items.find((preset) => {
    const range = presetRange(preset, today, weekStartOf(entry));
    return range.from === days.from && range.to === days.to;
  });
}

/** The preset a control starts at with nothing kept: its own `default`, else the
 *  viewer's, else its presets', each skipped where it names no preset or one
 *  that cannot be chosen today; null for none. */
export function startingPreset(entry: RangeEntrySpec, viewerDefault: string | null, judge: RangeJudge): string | null {
  for (const name of [entry.default, viewerDefault, entry.presets?.default ?? null]) {
    if (name === null) continue;
    const preset = presetNamed(entry, name);
    if (preset && unavailable(entry, preset, judge) === null) return name;
  }
  return null;
}

/** Whether a control offers "Make default": it has presets and writes no `default` of its own. */
export const offersDefault = (entry: RangeEntrySpec): boolean => entry.presets !== null && entry.default === null;

/** The text a control holds read back, held to its presets; `dropped` for a name
 *  it lacks or no valid interval. */
export const readHeld = (entry: RangeEntrySpec, text: string) => readHeldRange(text, presetNames(entry));

/** Whether a preset can never be chosen beside the control's `maximumLength`. */
export const neverAvailable = (entry: RangeEntrySpec, preset: PresetSpec): boolean => entry.maximumLength !== undefined && presetOpenEnded(preset);
