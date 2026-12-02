import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { RangeCalendarProps } from "../../contract/ui-react-controls.js";
import { Icon } from "./icon.js";

const DAY_MS = 86_400_000;
const START: Record<RangeCalendarProps["weekStart"], number> = { sunday: 0, monday: 1, saturday: 6 };
const pad = (value: number, width = 2) => String(value).padStart(width, "0");
const ordinal = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / DAY_MS;
const dayAt = (days: number): string => {
  const at = new Date(days * DAY_MS);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
};
const addDays = (day: string, count: number) => dayAt(ordinal(day) + count);
/** The first day of the month `count` months after `month` (`YYYY-MM`). */
const monthDay = (month: string, count = 0) => dayAt(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + count, 1) / DAY_MS);
const monthOf = (day: string) => day.slice(0, 7);
const rowStart = (day: string, weekStart: RangeCalendarProps["weekStart"]) => addDays(day, -((new Date(ordinal(day) * DAY_MS).getUTCDay() - START[weekStart] + 7) % 7));
/** A day moved by whole months, its date held to the target month's last. */
function addMonths(day: string, count: number): string {
  const first = monthDay(monthOf(day), count);
  const last = Number(addDays(monthDay(monthOf(day), count + 1), -1).slice(8, 10));
  return `${first.slice(0, 8)}${pad(Math.min(Number(day.slice(8, 10)), last))}`;
}

/** Where the focus sits in the grids: a day, or the number of the week a row starts on. */
type Spot = { kind: "day" | "week"; day: string };

/**
 * One or two months of days in the WAI-ARIA grid pattern, a range drawn
 * across them: the arrow keys, Home, End and Page Up / Page Down move one
 * focused cell, Enter, Space or a press pick it, and the month and year
 * pickers choose what is shown. It holds only where the focus is.
 */
export function RangeCalendar({ id, label, lang, weekStart, month, months, today, value, weeks, monthLabel, yearLabel, previousLabel, nextLabel, onMonthChange, onPick, onPickWeek }: RangeCalendarProps) {
  const ids = useId();
  const shown = [...Array(months).keys()].map((index) => monthOf(monthDay(month, index)));
  const first = monthDay(month);
  const last = addDays(monthDay(month, months), -1);
  const visible = (day: string) => day >= first && day <= last;
  const start = value.from !== "" && visible(value.from) ? value.from : visible(today) ? today : first;
  const [spot, setSpot] = useState<Spot>({ kind: "day", day: start });
  const current: Spot = visible(spot.day) || (spot.kind === "week" && visible(addDays(spot.day, 6))) ? spot : { kind: "day", day: start };
  const root = useRef<HTMLDivElement | null>(null);
  const moved = useRef(false);
  // Whether the months are listed to pick from, and the year as it is typed.
  const [choosing, setChoosing] = useState(false);
  const [typedYear, setYear] = useState(month.slice(0, 4));
  useEffect(() => setYear(month.slice(0, 4)), [month]);
  const year = /^\d{4}$/.test(typedYear) ? Number(typedYear) : typedYear;
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    root.current?.querySelector<HTMLElement>('[tabindex="0"][role="gridcell"]')?.focus();
  });

  const go = (next: Spot) => {
    moved.current = true;
    setSpot(next);
    if (next.kind === "day" && !visible(next.day)) onMonthChange(next.day < first ? monthOf(next.day) : monthOf(monthDay(monthOf(next.day), 1 - months)));
  };
  const week = (start: string) => weeks?.find((entry) => entry.start === start);
  const inRange = (day: string) => (value.from !== "" || value.to !== "") && (value.from === "" || day >= value.from) && (value.to === "" || day <= value.to);
  const edge = (day: string) => (day === value.from && day === value.to ? "both" : day === value.from ? "start" : day === value.to ? "end" : undefined);
  const dayKeys = (day: string) => (event: KeyboardEvent) => {
    const row = rowStart(day, weekStart);
    const steps: Record<string, () => Spot> = {
      ArrowLeft: () => (day === row && week(row) ? { kind: "week", day: row } : { kind: "day", day: addDays(day, -1) }),
      ArrowRight: () => ({ kind: "day", day: addDays(day, 1) }),
      ArrowUp: () => ({ kind: "day", day: addDays(day, -7) }),
      ArrowDown: () => ({ kind: "day", day: addDays(day, 7) }),
      Home: () => ({ kind: "day", day: row }),
      End: () => ({ kind: "day", day: addDays(row, 6) }),
      PageUp: () => ({ kind: "day", day: addMonths(day, event.shiftKey ? -12 : -1) }),
      PageDown: () => ({ kind: "day", day: addMonths(day, event.shiftKey ? 12 : 1) }),
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onPick(day);
    } else if (steps[event.key]) {
      event.preventDefault();
      go(steps[event.key]());
    }
  };
  const weekKeys = (start: string, monthFirst: string) => (event: KeyboardEvent) => {
    const steps: Record<string, () => Spot> = {
      ArrowRight: () => ({ kind: "day", day: start < monthFirst ? monthFirst : start }),
      ArrowUp: () => ({ kind: "week", day: addDays(start, -7) }),
      ArrowDown: () => ({ kind: "week", day: addDays(start, 7) }),
    };
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onPickWeek(start);
    } else if (steps[event.key]) {
      event.preventDefault();
      const next = steps[event.key]();
      go(next.kind === "week" && !week(next.day) ? current : next);
    }
  };

  const monthName = new Intl.DateTimeFormat([lang, "en"], { month: "long", timeZone: "UTC" });
  const title = new Intl.DateTimeFormat([lang, "en"], { month: "long", year: "numeric", timeZone: "UTC" });
  const dayName = new Intl.DateTimeFormat([lang, "en"], { dateStyle: "full", timeZone: "UTC" });
  const weekdayShort = new Intl.DateTimeFormat([lang, "en"], { weekday: "short", timeZone: "UTC" });
  const weekdayLong = new Intl.DateTimeFormat([lang, "en"], { weekday: "long", timeZone: "UTC" });
  const at = (day: string) => new Date(ordinal(day) * DAY_MS);
  const header = rowStart(first, weekStart);
  const monthOptions = `${ids}-months`;
  // A week two months share is drawn in both; the focus stops on its first.
  const drawnWeeks = new Set<string>();
  return (
    <div data-telo-part="range-calendar" id={id} role="group" aria-label={label} ref={root}>
      <div data-telo-part="range-calendar-header">
        <button data-telo-part="range-calendar-previous" type="button" aria-label={previousLabel} onClick={() => onMonthChange(monthOf(monthDay(month, -1)))}>
          <Icon name="previous" />
        </button>
        <button
          data-telo-part="range-calendar-month-select"
          type="button"
          aria-label={monthLabel}
          aria-describedby={`${ids}-${shown[0]}`}
          aria-expanded={choosing}
          aria-controls={monthOptions}
          onClick={() => setChoosing(!choosing)}
        >
          {monthName.format(at(first))}
        </button>
        <input
          data-telo-part="range-calendar-year-select"
          type="number"
          inputMode="numeric"
          aria-label={yearLabel}
          min={1}
          max={9999}
          step={1}
          value={year}
          onChange={(event) => {
            const typed = event.currentTarget.value;
            setYear(typed);
            // A year is told once it has its four digits; anything shorter is still being typed.
            if (/^\d{4}$/.test(typed) && typed !== month.slice(0, 4)) onMonthChange(`${typed}-${month.slice(5, 7)}`);
          }}
        />
        <button data-telo-part="range-calendar-next" type="button" aria-label={nextLabel} onClick={() => onMonthChange(monthOf(monthDay(month, 1)))}>
          <Icon name="next" />
        </button>
      </div>
      {choosing && (
        <div data-telo-part="range-calendar-months" id={monthOptions} role="group" aria-label={monthLabel}>
          {[...Array(12).keys()].map((index) => {
            const option = `${month.slice(0, 4)}-${pad(index + 1)}`;
            return (
              <button
                key={option}
                data-telo-part="range-calendar-month-option"
                type="button"
                aria-pressed={option === month}
                onClick={() => {
                  setChoosing(false);
                  if (option !== month) onMonthChange(option);
                }}
              >
                {monthName.format(new Date(Date.UTC(2000, index, 1)))}
              </button>
            );
          })}
        </div>
      )}
      {shown.map((each) => {
        const monthFirst = monthDay(each);
        const monthLast = addDays(monthDay(each, 1), -1);
        const rows: string[] = [];
        for (let row = rowStart(monthFirst, weekStart); row <= monthLast; row = addDays(row, 7)) rows.push(row);
        const titleId = `${ids}-${each}`;
        return (
          <div key={each} data-telo-part="range-calendar-month">
            <div data-telo-part="range-calendar-title" id={titleId}>
              {title.format(at(monthFirst))}
            </div>
            <table data-telo-part="range-calendar-grid" role="grid" aria-labelledby={titleId}>
              <thead>
                <tr>
                  {weeks && <td />}
                  {[...Array(7).keys()].map((index) => addDays(header, index)).map((day) => (
                    <th key={day} data-telo-part="range-calendar-weekday" scope="col" abbr={weekdayLong.format(at(day))}>
                      {weekdayShort.format(at(day))}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const number = week(row);
                  const again = drawnWeeks.has(row);
                  drawnWeeks.add(row);
                  return (
                    <tr key={row}>
                      {weeks && (number ? (
                        <td
                          data-telo-part="range-calendar-week"
                          role="gridcell"
                          tabIndex={current.kind === "week" && current.day === row && !again ? 0 : -1}
                          aria-label={number.label}
                          onClick={() => onPickWeek(row)}
                          onKeyDown={weekKeys(row, monthFirst)}
                        >
                          {number.label}
                        </td>
                      ) : (
                        <td />
                      ))}
                      {[...Array(7).keys()].map((index) => addDays(row, index)).map((day) => {
                        if (day < monthFirst || day > monthLast) return <td key={day} />;
                        const on = inRange(day);
                        return (
                          <td
                            key={day}
                            data-telo-part="range-calendar-day"
                            role="gridcell"
                            tabIndex={current.kind === "day" && current.day === day ? 0 : -1}
                            aria-selected={on}
                            aria-current={day === today ? "date" : undefined}
                            aria-label={dayName.format(at(day))}
                            data-state={on ? "on" : "off"}
                            data-edge={edge(day)}
                            data-today={day === today ? "true" : undefined}
                            onClick={() => {
                              setSpot({ kind: "day", day });
                              onPick(day);
                            }}
                            onKeyDown={dayKeys(day)}
                          >
                            {Number(day.slice(8, 10))}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
