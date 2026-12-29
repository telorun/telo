import { useContext, useEffect, useRef, useState } from "react";
import type { CalendarWeek, DateRange } from "../contract/ui-react-controls.js";
import { readMoment } from "./ambient-roots.js";
import { useClockPlace } from "./clock-site.js";
import {
  daysOf,
  offersDefault,
  presetMatching,
  presetNamed,
  unavailable as presetUnavailableOf,
  weekStartOf,
  type PresetSpec,
  type RangeEntrySpec,
  type RangeJudge,
} from "./date-range-entry.js";
import {
  addDays,
  dayIn,
  finerThanDay,
  heldAsInstants,
  isDay,
  monthStart,
  periodStart,
  stepRange,
  weekNumber,
  wholeWeekNumber,
  type Day,
  type DayRange,
  type HeldRange,
  type InstantRange,
  type PresetUnavailable,
  type RangeMoment,
  type RequiredEnds,
} from "./date-ranges.js";
import { dayOfInstant, type RangeSide } from "./range-instants.js";
import { useStep } from "./control-size.js";
import { useControl, useControls } from "./effective-controls.js";
import { usePresetPreferences } from "./range-preferences.js";
import { Reasoned, unavailable } from "./reasoned.js";
import { RendererContext } from "./renderer-context.js";
import { ClearButton } from "./clear-button.js";
import { Surface } from "./surface.js";
import { useSay, useText, type Say } from "./texts.js";

/** The text naming why a preset cannot be chosen. */
export const PRESET_REASONS: Record<PresetUnavailable, string> = { tooLong: "presetTooLong", openEnded: "presetOpenEnded", empty: "presetEmpty" };

/** Now under the page's server clock, in the delivered zone or the one named — never the device's. */
export const pageMoment = (timeZone?: string): RangeMoment => {
  const at = readMoment();
  return timeZone === undefined ? at : { now: at.now, timeZone };
};

const dayFormat = (lang: string) => new Intl.DateTimeFormat([lang, "en"], { dateStyle: "medium", timeZone: "UTC" });

/** What a range control shows for what it holds: a preset's label — also for two
 *  days a preset spans today — the two days otherwise, or any time; a range of
 *  one whole week followed by its number where the control draws week numbers. */
export function rangeText(entry: RangeEntrySpec, held: HeldRange | null, days: DayRange | null | undefined, at: RangeMoment, lang: string, say: Say, text: (label: PresetSpec["label"]) => string): string {
  if (held === null) return say("rangeAnyTime");
  if (typeof held !== "string" && heldAsInstants(held)) return instantsText(held, at.timeZone, lang);
  let shown: string;
  const matching = typeof held === "string" ? presetNamed(entry, held) : presetMatching(entry, held, at);
  if (typeof held === "string" || matching) {
    shown = matching ? text(matching.label) : String(held);
  } else {
    const format = dayFormat(lang);
    const end = (day: Day | null) => (day === null ? "…" : format.format(new Date(`${day}T00:00:00Z`)));
    shown = `${end(held.from)} – ${end(held.to)}`;
  }
  const week = entry.weekNumbers && days && !(matching && finerThanDay(matching)) ? wholeWeekNumber(days, weekStartOf(entry)) : null;
  return week === null ? shown : `${shown} · ${say("weekNumber", { week })}`;
}

/** What a range control shows for two instants: each end as its day where it is the day's edge, else with its time. */
function instantsText(range: InstantRange, timeZone: string, lang: string): string {
  const days = dayFormat(lang);
  const times = new Intl.DateTimeFormat([lang, "en"], { dateStyle: "medium", timeStyle: "short", timeZone });
  const end = (instant: string | null, side: RangeSide) => {
    if (instant === null) return "…";
    const { day, edge } = dayOfInstant(instant, side, timeZone);
    return edge ? days.format(new Date(`${day}T00:00:00Z`)) : times.format(new Date(instant));
  };
  return `${end(range.from, "from")} – ${end(range.to, "to")}`;
}

/** The weeks the months shown hold, each with its number as finished text. */
function weeksShown(month: Day, months: number, entry: RangeEntrySpec, say: Say): CalendarWeek[] {
  const weekStart = weekStartOf(entry);
  const weeks: CalendarWeek[] = [];
  const last = addDays(monthStart(month, months), -1);
  for (let start = periodStart(month, "week", weekStart); start <= last; start = addDays(start, 7)) {
    weeks.push({ start, label: say("weekNumber", { week: weekNumber(start, weekStart) }) });
  }
  return weeks;
}

/** A name a person reads for a field of a date: the language's own word for a month or a year. */
function fieldName(lang: string, field: "month" | "year"): string {
  try {
    return new Intl.DisplayNames([lang, "en"], { type: "dateTimeField" }).of(field) ?? field;
  } catch {
    return field;
  }
}

interface PanelProps {
  id: string;
  label: string;
  entry: RangeEntrySpec;
  /** Whose pins and default these are, where the presets keep none of their own. */
  owner: string;
  held: HeldRange | null;
  days: DayRange | null;
  judge: RangeJudge;
  /** A preset, a completed calendar range, a week: chosen, and the panel closes. */
  onChoose: (held: HeldRange) => void;
  /** Typed dates: committed, and the panel stays. */
  onType: (held: HeldRange | null) => void;
}

const typedOf = (days: DayRange | null): DateRange => ({ from: days?.from ?? "", to: days?.to ?? "" });

/**
 * What a range control opens: the pinned presets, every preset with a search,
 * a pin each and the default, the two dates typed, and a calendar. A preset
 * that cannot be chosen today stays listed and focusable, with its reason.
 */
export function RangePanel({ id, label, entry, owner, held, days, judge, onChoose, onType }: PanelProps) {
  const say = useSay();
  const text = useText();
  const { lang } = useContext(RendererContext);
  const control = useControls();
  const step = useStep();
  const Icon = useControl("Icon");
  const preferences = usePresetPreferences(entry.presets, owner);
  const items = entry.presets?.items ?? [];
  const [all, setAll] = useState(false);
  const toggle = useRef<HTMLButtonElement | null>(null);
  const [search, setSearch] = useState("");
  const [typed, setTyped] = useState<DateRange>(typedOf(days));
  useEffect(() => setTyped(typedOf(days)), [days?.from, days?.to]);
  const today = dayIn(judge.now, judge.timeZone);
  const [month, setMonth] = useState<Day>(monthStart(days?.from ?? days?.to ?? today));
  const [pending, setPending] = useState<Day | null>(null);
  const months = 1;
  const startsAt = entry.default ?? (entry.shared ? null : preferences.viewerDefault) ?? entry.presets?.default ?? null;

  const preset = (item: PresetSpec, place: string) => {
    const reason = presetUnavailableOf(entry, item, judge);
    const on = held === item.name || (typeof held === "object" && held !== null && presetMatching(entry, held, judge)?.name === item.name);
    return (
      <Reasoned reason={reason === null ? null : say(PRESET_REASONS[reason])}>
        <button
          data-telo-part="range-preset"
          data-size={step}
          id={`${id}-${place}-${item.name}`}
          type="button"
          data-state={on ? "on" : "off"}
          aria-pressed={on}
          {...unavailable(reason)}
          onClick={() => reason === null && onChoose(item.name)}
        >
          {text(item.label)}
        </button>
      </Reasoned>
    );
  };

  const TextInput = all ? control("TextInput") : undefined;
  const Popover = control("Popover");
  const DateRangeInput = control("DateRangeInput");
  const RangeCalendar = control("RangeCalendar");
  const found = items.filter((item) => search.trim() === "" || text(item.label).toLowerCase().includes(search.trim().toLowerCase()));
  const shown = pending !== null ? { from: pending, to: pending } : typedOf(days);
  return (
    <div data-telo-part="range-panel">
      {items.length > 0 && (
        <div data-telo-part="range-pinned" role="group" aria-label={label}>
          {items
            .filter((item) => preferences.pinned.includes(item.name))
            .map((item) => (
              <div data-telo-part="range-entry" key={item.name}>
                {preset(item, "pinned")}
                {startsAt === item.name && <span data-telo-part="range-default">{say("defaultPreset")}</span>}
              </div>
            ))}
        </div>
      )}
      {items.length > 0 && (
        <button
          data-telo-part="range-all-toggle"
          data-size={step}
          id={`${id}-all-toggle`}
          ref={toggle}
          type="button"
          aria-expanded={all}
          aria-haspopup="dialog"
          onClick={() => setAll(!all)}
        >
          {say("allPresets")}
          <Icon name="expand" />
        </button>
      )}
      {all && (
        <Popover
          open
          anchor={toggle.current}
          side="end"
          align="end"
          labelledBy={`${id}-all-toggle`}
          attributes={{ "data-surface": "popover", "data-side": "end", "data-align": "end" }}
          onOpenChange={(open) => !open && setAll(false)}
        >
          <div data-telo-part="range-all" id={`${id}-all`}>
            {TextInput && (
              <TextInput size={step} id={`${id}-search`} label={say("findPreset")} invalid={false} required={false} disabled={false} part="range-search" type="search" value={search} onChange={setSearch} />
            )}
            <ul data-telo-part="range-entries">
              {found.map((item) => {
                const pinned = preferences.pinned.includes(item.name);
                const name = text(item.label);
                return (
                  <li key={item.name} data-telo-part="range-entry">
                    {preset(item, "all")}
                    {startsAt === item.name ? (
                      <span data-telo-part="range-default">{say("defaultPreset")}</span>
                    ) : (
                      offersDefault(entry) && (
                        <button data-telo-part="range-make-default" data-size={step} type="button" aria-describedby={`${id}-all-${item.name}`} onClick={() => preferences.makeDefault(item.name)}>
                          {say("makeDefaultPreset")}
                        </button>
                      )
                    )}
                    <button
                      data-telo-part="range-pin"
                      data-size={step}
                      type="button"
                      aria-pressed={pinned}
                      aria-label={say(pinned ? "unpinPreset" : "pinPreset", { label: name })}
                      onClick={() => preferences.pin(item.name, !pinned)}
                    >
                      <Icon name={pinned ? "done" : "add"} />
                    </button>
                  </li>
                );
              })}
            </ul>
            {offersDefault(entry) && preferences.viewerDefault !== null && (
              <button data-telo-part="range-reset-default" data-size={step} type="button" onClick={() => preferences.makeDefault(null)}>
                {say("resetDefaultPreset")}
              </button>
            )}
          </div>
        </Popover>
      )}
      <RangeCalendar
        id={`${id}-calendar`}
        label={label}
        lang={lang}
        weekStart={weekStartOf(entry)}
        month={month.slice(0, 7)}
        months={months}
        today={today}
        value={shown}
        {...(entry.weekNumbers ? { weeks: weeksShown(month, months, entry, say) } : {})}
        monthLabel={fieldName(lang, "month")}
        yearLabel={fieldName(lang, "year")}
        previousLabel={say("previousMonth")}
        nextLabel={say("nextMonth")}
        onMonthChange={(next) => setMonth(`${next}-01`)}
        onPick={(day) => {
          if (pending === null) return setPending(day);
          setPending(null);
          onChoose(pending <= day ? { from: pending, to: day } : { from: day, to: pending });
        }}
        onPickWeek={(start) => onChoose({ from: start, to: addDays(start, 6) })}
      />
      <DateRangeInput
        size={step}
        id={`${id}-dates`}
        label={label}
        invalid={typed.from !== "" && typed.to !== "" && typed.from > typed.to}
        required={false}
        disabled={false}
        fromLabel={say("rangeFrom")}
        toLabel={say("rangeTo")}
        lang={lang}
        value={typed}
        onChange={(next) => {
          setTyped(next);
          if (next.from === "" && next.to === "") return onType(null);
          if ((next.from === "" || isDay(next.from)) && (next.to === "" || isDay(next.to))) onType({ from: next.from || null, to: next.to || null });
        }}
      />
    </div>
  );
}

interface RangeControlProps {
  /** Set on the trigger, which a label names. */
  id: string;
  /** The field's or the filter's name. */
  label: string;
  entry: RangeEntrySpec;
  owner: string;
  held: HeldRange | null;
  /** The days held as the control shows them. */
  days: DayRange | null;
  /** The two instants held, where an end is no day's edge: shown with its time, and stepped by their own length. */
  instants?: InstantRange;
  /** Which members the property requires, for a form's field. */
  requires?: RequiredEnds;
  invalid: boolean;
  describedBy?: string;
  /** The id of its label, which names the trigger with what it holds. */
  labelledBy?: string;
  /** Offers emptying both ends, named by this text. */
  clearLabel?: string;
  /** Drawn as a bar's chip: the trigger is the chip, saying this. */
  chip?: { text: string; active?: string };
  /** A preset, a completed calendar range or a step is a choice; typed dates a commit. */
  onChange: (held: HeldRange | null, how: "choice" | "commit") => void;
  /** Two instants stepped to; without it they are a choice like any other. */
  onInstants?: (range: InstantRange) => void;
}

/** The arrows stepping a range and the trigger opening its panel. */
export function DateRangeControl({ id, label, entry, owner, held, days, instants, requires, invalid, describedBy, labelledBy, clearLabel, chip, onChange, onInstants }: RangeControlProps) {
  useClockPlace([entry.presets]);
  const say = useSay();
  const text = useText();
  const size = useStep();
  const Icon = useControl("Icon");
  const { lang, compact } = useContext(RendererContext);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const at = pageMoment(entry.timeZone);
  const judge: RangeJudge = { ...at, maximumLength: entry.maximumLength, requires };
  const ranged = instants ?? held;
  const step = (direction: "previous" | "next") =>
    ranged === null ? null : stepRange(ranged, direction, { ...at, presets: entry.presets?.items ?? [], weekStart: weekStartOf(entry), maximumLength: entry.maximumLength });
  const arrow = (direction: "previous" | "next") => {
    const moved = step(direction);
    const move = moved === null ? undefined : () => (onInstants && heldAsInstants(moved) ? onInstants(moved) : onChange(moved, "choice"));
    return (
      <button
        data-telo-part={direction === "previous" ? "range-previous" : "range-next"}
        data-size={size}
        type="button"
        aria-label={say(direction === "previous" ? "previousRange" : "nextRange")}
        aria-disabled={move === undefined ? true : undefined}
        onClick={() => move?.()}
      >
        <Icon name={direction} />
      </button>
    );
  };
  const surface = compact && entry.surface.compact ? entry.surface.compact : entry.surface;
  return (
    <div data-telo-part="range-control" data-invalid={invalid ? "true" : undefined}>
      {arrow("previous")}
      <button
        data-telo-part={chip ? "filter-chip" : "range-trigger"}
        data-size={size}
        id={id}
        type="button"
        ref={trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-labelledby={labelledBy === undefined ? undefined : `${labelledBy} ${id}`}
        data-state={chip ? (open ? "open" : "closed") : undefined}
        data-active={chip?.active}
        title={chip?.text}
        onClick={() => setOpen(!open)}
      >
        {chip?.text ?? rangeText(entry, ranged, days, at, lang, say, text)}
      </button>
      {arrow("next")}
      {clearLabel !== undefined && held !== null && <ClearButton label={clearLabel} trigger={trigger} onClear={() => onChange(null, "choice")} />}
      {open && (
        <Surface spec={surface} title={label} anchor={trigger} onClose={() => setOpen(false)}>
          <RangePanel
            id={id}
            label={label}
            entry={entry}
            owner={owner}
            held={held}
            days={days}
            judge={judge}
            onChoose={(next) => {
              onChange(next, "choice");
              setOpen(false);
            }}
            onType={(next) => onChange(next, "commit")}
          />
        </Surface>
      )}
    </div>
  );
}

/** The days a held range is now, for a control showing it. */
export const shownDays = (entry: RangeEntrySpec, held: HeldRange | null, at: RangeMoment): DayRange | null => (held === null ? null : (daysOf(entry, held, at) ?? null));
