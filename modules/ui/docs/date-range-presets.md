# Date range presets

`Ui.DateRangePresets` is a list of named periods — today, this week, last
month, a fixed pilot, all time — that a [date range field](field-kinds.md#uidaterangefield)
and a [date range filter](filter-kinds.md#uidaterangefilter) name at `presets`.
One list serves every control naming it, so a filter bar and a form offer the
same periods, and a preset a viewer pins in one shows in every other.

```yaml
kind: Ui.DateRangePresets
metadata: { name: reportingPeriods }
weekStart: monday
default: thisMonth
initialPins: [today, thisWeek, thisMonth, lastMonth]
state: { key: reportingPeriods, store: { kind: Ui.LocalStore } }
items:
  - { name: today, label: Today, from: { period: day }, to: { period: day } }
  - { name: thisWeek, label: This week, from: { period: week }, to: { period: week } }
  - { name: thisMonth, label: This month, from: { period: month }, to: { period: month } }
  - { name: lastMonth, label: Last month, from: { period: month, offset: -1 }, to: { period: month, offset: -1 } }
  - { name: last7Days, label: Last 7 days, from: { period: day, offset: -6 }, to: { period: day } }
  - { name: monthToDate, label: Month to date, from: { period: month }, to: { period: day } }
  - { name: thisSemester, label: This semester, from: { period: halfYear }, to: { period: halfYear } }
  - { name: pilot, label: Pilot, from: "2026-02-02", to: "2026-04-30" }
  - { name: allTime, label: All time }
```

| Key | | |
| --- | --- | --- |
| `items` | required | the presets in the order drawn, at least one: `{ name, label, from?, to? }` |
| `default` | none | the name of the preset a control starts at when nothing else chooses one |
| `initialPins` | every item | the names pinned until a viewer changes them, drawn in `items` order |
| `weekStart` | `monday` | `monday`, `saturday` or `sunday` |
| `state` | in memory, per control | `{ key, store }`, both required: where each viewer's pins and default are kept |

## A preset's bounds

`name` is a letter, then letters and digits: it is what a control holds and what
a `default` names, so rewording a `label` or reordering `items` changes nothing a
viewer kept. `label` is a [text](texts.md), translated like any other.

A bound is a literal day (`"2026-02-02"`) or `{ period, offset }`: the period
holding now, moved by `offset` periods (0 when omitted, negative for the
past). `period` is `minute`, `hour`, `day`, `week`, `month`, `quarter`, `halfYear`
or `year`. The range runs from the start of the `from` period through the end of
the `to` period, so `{ period: month }` on both ends is this whole month, and
`from: { period: month }, to: { period: day }` is the month to date. An omitted
bound is open: a preset with neither is all time.

Today is the day the page's server clock reads in the time zone delivered with
the page (`locale.timeZone`, the zone the server resolved for the request) — never
the viewer's device clock or zone — so a shifted server clock and a delivered
zone other than the device's both decide which days a preset holds.

`weekStart` decides which days "this week" holds, so it is declared rather
than taken from the viewer's locale: a shared link means one week to everyone.
Weeks starting on Monday are numbered by ISO 8601; the others count the week
holding 1 January as week 1.

### Minutes and hours

```yaml
items:
  - { name: last60Minutes, label: Last 60 minutes, from: { period: minute, offset: -59 }, to: { period: minute } }
  - { name: last24Hours, label: Last 24 hours, from: { period: hour, offset: -23 }, to: { period: hour } }
```

A `minute` or an `hour` is the one holding now, starting where the clock in the
control's zone reads a whole one, and `offset` moves it by elapsed time: 24 hours
are 24 hours on the day a clock changes. A preset with such a bound comes to two
instants rather than days, so a control offers it only over a property holding
instants (`format: date-time`). In a control it is held by its name like any
other, so it moves on with the clock; the calendar marks the days it touches, and
two days chosen there are never shown as it.

## When a preset cannot be chosen

A preset is unavailable, derived each time it is shown, where:

- it is longer than the control's `maximumLength` — and one with an open end
  always is, while 24 hours are never longer than a day;
- a bound is open and the form's property requires that member;
- its bounds resolve to no time (`from` today, `to` last month).

It stays in the list, focusable but disabled, with the reason as its hint
(`presetTooLong`, `presetOpenEnded`, `presetEmpty`).

## Pins and the viewer's default

A viewer pins the presets listed beside the range and may make one their own
default, unless the control writes its own `default`. Both live under `state`:
the entry holds only what differs from the manifest, so a preset pinned by a
later release reaches a viewer who changed only another pin. Presets naming one
`key` share the entry, and every control naming them follows a change at once.
Pins and the viewer's default never enter the page's address. Without `state`
they are kept in memory, for each control alone.

## What a control holds

A control holds a preset's **name**, or an absolute range: two dates, or two
instants, the second the first one after the range. A preset is
active exactly when it is held, never because the dates happen to match. A
filter bar resolves a held name when a listing reads its first page, and every
later page of that sequence sends the same dates. A form
keeps the name or `{ from, to }`; the name resolves again on the next visit, each
time what the form holds is sent, and each time a query or a listing naming the form
reads, so "This week" kept on Monday is the new week a week later, and "Last 60
minutes" follows the clock on a page that `reloadEvery` reads again. A preset that
[cannot be chosen](#when-a-preset-cannot-be-chosen) at that moment stays what it last
was. A kept value naming no
preset, or no valid interval, is dropped.

Written out — in an address or a store — a held range is the name
(`thisWeek`) or `<from>/<to>` (`2026-11-30/2026-12-06`), `..` for an open end
(`2026-01-01/..`). Two instants are written as RFC 3339
(`2026-12-02T08:01:00Z/2026-12-02T09:01:00Z`), and read back only where the property
holds instants.

## Stepping

The arrows beside a range move it, and always hold an absolute range afterwards. A preset
whose two bounds share a `period` moves by the periods it spans (last 7 days by
7 days, this quarter by a quarter); any other range by the largest calendar
period its days are a whole run of (a month, two months, a half-year), else by
its length in days. A preset of minutes or hours, and a range held as two
instants, move by their own length and hold two instants: from 09:01–10:01 the
step back is 08:01–09:01. Stepping is disabled on a range with an open end and where
the result would be longer than `maximumLength`.

## Refused

| Rule | When |
| --- | --- |
| `UI_DATE_RANGE_PRESET_NAME_DUPLICATE` | two items share a `name` |
| `UI_DATE_RANGE_PRESET_REVERSED` | two literal days, or two bounds of one `period`, in the wrong order |
| `UI_DATE_RANGE_PRESET_UNKNOWN` | `default` or an `initialPins` entry names no item |

A control offering a preset of minutes or hours over a property that holds days is
refused where it is placed: `UI_DATE_RANGE_PRESET_FINER_THAN_DAY`
([field](field-kinds.md#refused), [filter](filter-kinds.md#refused)). A list with
minutes or hours serves only properties holding instants; give dates a list of their
own.

An item key the list does not declare — a `count`, a `last` — is a
`SCHEMA_VIOLATION`. Each rule has its `ERR_` twin, raised when the presets are
first read.

## What a renderer receives

A control naming the presets carries them filled: `{ items, default,
initialPins, weekStart, state }`, each item `{ name, label, from, to }` with
`label` a text record and each bound a day, `{ period, offset }` with `offset`
filled, or `null` for an open end; `default` is `null` when none is written,
`initialPins` lists every item when none is written, and `state` is
`{ key, store }` or `null` for memory.

The arithmetic a renderer performs over them — resolving bounds against an
instant in a zone, what makes a preset unavailable, week numbers, stepping, the
first instant of a day, and writing and reading a held range — is pinned by
`conformance/date-ranges.json`, which `ui`'s own reference reading and every
renderer are held to.
