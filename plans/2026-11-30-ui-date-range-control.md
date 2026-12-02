---
status: done
priority: medium
depends-on: []
packages: [analyzer/nodejs, modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, modules/crud-ui, examples/report-console, examples/ui-showcase, apps/hub, apps/authoring-agent, docs]
refinement: not-started
---

# A date range control with shared presets

## Problem

A screen over dated records (time entries, invoices, logs) needs one control that says "This week · W49", steps with arrows, and opens a calendar beside a list of presets the viewer can pin. Telo has no such control:

- A filter bar has no range. A range is two unrelated filters, `gte` and `lte`, each with its own date input.
- A bar's relative value is "now, moved", so "this week" or "last quarter" cannot be a default or a preset.
- `Ui.DateRangeField` exists for forms only. It draws preset buttons over two native date inputs, with no calendar and no stepping.
- A form keeps a chosen preset as two fixed dates: "This week", kept on Monday, is last week's dates on the next visit.
- Presets are written in each field, identified by their label, and a viewer cannot pin one or choose a default.
- The docs promise the viewer's time zone and the page's server clock. The range's "today" comes from the device's clock and zone, and a bar's relative value counts in the device's zone, so a page under a shifted clock or another delivered zone asks for the wrong days.

## Constraints

None.

## Surface

**Added**

- `Ui.DateRangePresets` — kind: a shareable list of named periods, `{ items, default?, initialPins?, weekStart?, state? }`.
- `Ui.Filter` — abstract: one filter of a bar, `{ property, pinned? }`.
- `Ui.DateRangeFilter` — kind under `Ui.Filter`: `{ property, pinned?, presets?, default?, maximumLength?, warnLongerThan?, weekNumbers?, surface? }`.
- `Ui.DateRangeEntry` — shape: the six keys a range filter and a range field share.
- `Ui.DateRangePresetsSpec` — shape: the catalogue as a renderer receives it.
- `Ui.FilterAnswer` — shape: what a filter kind answers, `{ property, sends, problems, spec? }`.
- `Ui.DateRangeField.default`, `.maximumLength`, `.weekNumbers`, `.surface` — keys.
- `UI_DATE_RANGE_PRESET_NAME_DUPLICATE` / `ERR_…` — two items share a `name`.
- `UI_DATE_RANGE_PRESET_REVERSED` / `ERR_…` — two literal bounds, or two bounds of one `period`, in the wrong order.
- `UI_DATE_RANGE_DEFAULT_UNAVAILABLE` / `ERR_…` — a control's `default` names an item with an open bound beside `maximumLength`.
- `RangeCalendar` — control of the controls contract.
- `ui_react_controls-6` — controls generation.
- `_telo.f.<key>.<property>.range` — address key of a range filter.
- `telo.ui:<mount>:r:<key>` — local or session storage key of a viewer's pins and default.
- `conformance/date-ranges.json` — vectors shipped by `ui`.
- Keyed texts of `Ui.Translations`: `allPresets`, `findPreset`, `pinPreset`, `unpinPreset`, `defaultPreset`, `makeDefaultPreset`, `resetDefaultPreset`, `presetTooLong`, `presetOpenEnded`, `presetEmpty`, `previousRange`, `nextRange`, `openCalendar`, `weekNumber`, `rangeAnyTime`.

**Changed**

- `Ui.Filters.fields` — an entry is the plain `{ property, operator, … }` record or a `Ui.Filter`, `!ref` or inline.
- `Ui.Filters.presets[].values[]` — an entry setting a filter kind is `{ property, value }` with no `operator`.
- `Ui.DateRangeField.presets` — a `Ui.DateRangePresets` reference, optional; was a required inline list.
- `UI_FILTER_NOT_ACCEPTED` — also a filter kind sending a pair the collection does not declare.
- `UI_FILTER_DUPLICATE` — also two kinds over one property, or a kind beside a plain `gt` / `gte` / `lt` / `lte` on it.
- `UI_FILTER_PRESET_UNKNOWN_FILTER` — also for an entry without `operator` naming a property no filter kind filters.
- `UI_FILTER_PRESET_VALUE_INVALID` — the bar's for a plain property-and-operator entry, reported at the preset; the filter kind's for an entry setting its own property, reported at the bar's entry (`Ui.DateRangeFilter`: anything but an item name of its `presets`).
- `Ui.Filter` input — gains `presetValues`, every value the bar's presets set on the filter's property, in preset order.
- `UI_FILTER_PINNED_UNUSED` and the placements' own pinned rules — also read a filter kind's `pinned`.
- `UI_DATE_RANGE_PROPERTY_INVALID` — also a range filter over a property that is neither `date` nor `date-time`.
- `UI_DATE_RANGE_PRESET_UNKNOWN` — also the catalogue's `default` and `initialPins`, and a filter's `default`.
- `UI_DATE_RANGE_DEFAULT_CONFLICT` — judges the field's `default` beside the model's.
- Form state — a kept range is an item name or `{ from, to }`.
- `filters` node `fields` (wire) — entries tagged `type: value | dateRange`.
- `dateRange` field spec (wire) — carries the catalogue spec, `default`, `maximumLength?`, `weekNumbers`, `surface`; loses `weekStart`, `initialPreset` and the inline presets.
- `DateRangeInput` — the two typed dates; loses `presets` and `weekStart`.
- Search box tokens — `<property>:<item name, label or interval>` for a range filter.
- A bar's relative values — counted in the delivered time zone.

**Removed**

- `Ui.DateRangeField.initialPreset` and `.weekStart`.
- `UI_DATE_RANGE_PRESET_LABEL_DUPLICATE` / `ERR_…`.

## Solution

### The catalogue

`Ui.DateRangePresets` is a provider a filter bar and a form field both reference at `presets`.

| Key | Default | |
| --- | --- | --- |
| `items` | required | ordered `{ name, label, from?, to? }`, at least one; `name` is a letter, then letters and digits |
| `default` | none | the item a control starts at |
| `initialPins` | every item | the names pinned until the viewer changes it, drawn in `items` order |
| `weekStart` | `monday` | `monday`, `saturday` or `sunday` |
| `state` | in memory, per control | `{ key, store }`, both required: where the viewer's pins and default are kept |

A bound is a literal day or `{ period, offset }`, `period` one of `day`, `week`, `month`, `quarter`, `halfYear`, `year`, and `offset` 0 when omitted. The range runs from the first day of the `from` period through the last day of the `to` period. An omitted bound is open. That one shape states this week, month to date, the last 7 days, a fixed pilot, a semester and all time.

**An unavailable preset is derived.** It is unavailable where it is longer than the control's `maximumLength` (an open range always is), where a bound is open and the form's property requires that member, or where it resolves to no day. It stays in the list, focusable and `aria-disabled`, with the reason as its hint.

### What a control holds

A control holds an item **name** or an absolute range. Picking a day, typing a date or stepping holds dates. A preset is active exactly when it is held, never because the dates match.

- **In a bar**, the address and the store spell it `thisWeek` or `2026-11-30/2026-12-06`, `..` for an open end; present and empty is cleared. It resolves when a listing reads its first page, and every later page of that sequence sends the same dates.
- **In a form**, the kept value is the name or `{ from, to }`. It resolves when the form starts and when a preset is chosen, so midnight never moves what is shown or triggers an autosave. The next visit resolves again.
- A value naming no item, or no valid interval, is dropped and what was kept is rewritten.

### The filter

`Ui.Filter` mirrors `Ui.Field`: an invocable taking the model and answering `{ property, sends, problems, spec? }`. A bar judges what a kind sends without naming any kind, so another module's filter needs no change to `ui`.

`Ui.DateRangeFilter` sends `gte` and `lte` over a `date` property. Over a `date-time` one it sends `gte` the first instant of the first day and `lt` the first instant of the day after the last, in the delivered zone. An open end sends nothing for its side. The collection must declare both pairs either way. A reversed or too long range is marked invalid and never applied.

A bar without `fields` still derives plain filters only, so `CrudUi.Admin` is unchanged.

### Pins, default and which value wins

Pins and the viewer's default live on the catalogue's `state`; the selection stays in the bar's or form's own. The stored entry is `{ "v": 1, "pinned": { "yesterday": true }, "default": "thisQuarter" }` and holds only what differs from the manifest, so a preset pinned in a later release reaches viewers who never touched it. Catalogues naming one `key` share an entry, and mounted controls follow each other. None of it enters the address.

A bar starts from the address, else its store, else the control's `default`, else the viewer's default, else the catalogue's. A form starts from the record it edits, then address and store, then the model's or the field's `default`, then the viewer's, then the catalogue's. A default that is unavailable or unknown is skipped. A control writing its own `default` is fixed by its author: "Make default" is not offered on it. Reset restores the selection and never touches pins or the viewer's default; a cleared range stays cleared until Reset.

### What is drawn

A trigger with previous and next arrows opens a panel: the pinned presets, "All presets" with search and a pin per entry, two typed dates, and a calendar with month and year pickers, two months where they fit. `surface` is any `Ui.Overlay`; omitted, a `Ui.Popover` below whose `compact` is a bottom `Ui.Drawer`.

- `weekNumbers: true` draws week numbers, each pressable to pick that week, and adds `· W49` to a range of one whole week. Monday weeks are ISO 8601; the others count the week holding 1 January as 1.
- **Stepping** holds absolute dates. A preset whose two bounds share a `period` moves by the periods it spans; any other range by the largest calendar period its dates are a whole run of, else by its length in days. It is disabled on an open range and where the result exceeds `maximumLength`.
- A preset, a completed calendar range and a step are choices; typed dates commit. The bar's `apply` governs both.
- Under `controls: chips` the chip is the trigger. In a search box, picking the field offers its presets and an entry opening the calendar.
- The panel is composed by the renderer inside the existing `Popover` and `Drawer`, so the eleven layer controls are unchanged and `RangeCalendar` is replaceable on its own.

All range and relative-value arithmetic reads the page's server clock and the delivered zone (`locale.timeZone`), pinned by the new vectors.

### Upgrading

A range field with an inline `presets` list, `initialPreset` or `weekStart` is refused at its own line (`SCHEMA_VIOLATION`). No library migration is declared: a rule writes literals at fixed places and cannot give each entry of a list a `name`.

## Decisions

- **`presets`, not "shortcuts".** Telo already names this concept `presets` and other products split between the two words. The drawn text is `allPresets`, so an application can word it "All shortcuts".
- **A shared catalogue, not a list per control.** Two bars would drift, and pins would have no owner.
- **Structured periods, not date-math strings.** Grafana's and Kibana's `now/w` rounding, as keys that are checked and edited visually. `period` rather than `unit`, because `{ unit, offset }` in a bar already means "now, moved".
- **No `unavailable` flag.** It goes stale when the limit changes.
- **No earliest or latest day.** Cutting "this week" at today gives partial periods stepping cannot undo.
- **A list with `name`, not a map.** Order is what is drawn, and a JSON object promises none.
- **Held by name.** On 1 January "today" and "this year to date" hold equal dates, so matching on dates is ambiguous; a label or an index changes under rewording.
- **A filter kind, not `operator: between`.** A range operator would change which sibling keys are legal, and cannot say half-open for an instant. The collection contract keeps its two pairs.
- **Not `Ui.DateRangeField` in a bar.** It enters an object property of a form model, with a `group` and a `visible` a bar does not have.
- **Personalisation is not in `Ui.StateRecord`.** `address: true` would publish one viewer's pins in every shared link.
- **`initialPins`, not `pinned` on an item.** A bar's `pinned` promises a filter that is never removable; a viewer can unpin a preset.
- **`weekStart` is declared, not taken from the locale.** It decides which records "this week" returns, and a shared link must mean one week to everyone.
- **One presentation.** The overlay is the author's one choice; an inline or compact mode would duplicate the `surface` seam.
- **`DateRangeField` evolves in place.** Leaving it would keep two preset vocabularies, one identified by label.

## Complete example after the change

The server, the API and the `members` / `clients` / `projects` declarations are unchanged and left out.

```yaml
kind: Ui.DateRangePresets
metadata: { name: reportingPeriods }
weekStart: monday
default: thisMonth
initialPins: [today, thisWeek, thisMonth, thisQuarter, thisYear, lastWeek, lastMonth]
state: { key: reportingPeriods, store: { kind: Ui.LocalStore } }
items:
  - { name: today, label: Today, from: { period: day }, to: { period: day } }
  - { name: thisWeek, label: This week, from: { period: week }, to: { period: week } }
  - { name: thisMonth, label: This month, from: { period: month }, to: { period: month } }
  - { name: thisQuarter, label: This quarter, from: { period: quarter }, to: { period: quarter } }
  - { name: thisYear, label: This year, from: { period: year }, to: { period: year } }
  - { name: lastWeek, label: Last week, from: { period: week, offset: -1 }, to: { period: week, offset: -1 } }
  - { name: lastMonth, label: Last month, from: { period: month, offset: -1 }, to: { period: month, offset: -1 } }
  - { name: yesterday, label: Yesterday, from: { period: day, offset: -1 }, to: { period: day, offset: -1 } }
  - { name: last7Days, label: Last 7 days, from: { period: day, offset: -6 }, to: { period: day } }
  - { name: monthToDate, label: Month to date, from: { period: month }, to: { period: day } }
  - { name: thisSemester, label: This semester, from: { period: halfYear }, to: { period: halfYear } }
  - { name: lastQuarter, label: Last quarter, from: { period: quarter, offset: -1 }, to: { period: quarter, offset: -1 } }
  - { name: pilot, label: Pilot, from: "2026-02-02", to: "2026-04-30" }
  - { name: allTime, label: All time }
---
kind: Telo.JsonSchema
metadata: { name: TimeEntry }
schema:
  type: object
  required: [id, startedAt, memberId, clientId, projectId]
  properties:
    id: { type: string }
    description: { type: string, title: Description }
    startedAt: { type: string, format: date-time, title: Date }
    memberId: { type: string, title: Member }
    clientId: { type: string, title: Client }
    projectId: { type: string, title: Project }
    tag: { type: string, title: Tag }
---
kind: DataModel.Collection
metadata: { name: timeEntries }
model: !ref TimeEntry
query:
  filters:
    - { property: startedAt, operator: gte }
    - { property: startedAt, operator: lt }
    - { property: memberId, operator: in }
    - { property: clientId, operator: in }
    - { property: projectId, operator: in }
    - { property: tag, operator: in }
  sort: [{ property: startedAt }]
  facets: [{ property: tag }]
relations:
  memberId: { collection: !ref members }
  clientId: { collection: !ref clients }
  projectId: { collection: !ref projects }
---
kind: Ui.CollectionPresentation
metadata: { name: timeEntriesPresentation }
source: { kind: Ui.CollectionSource, collection: !ref timeEntries, basePath: /api/time-entries }
relations:
  memberId: { source: !ref membersSource, label: !cel "row.name" }
  clientId: { source: !ref clientsSource, label: !cel "row.name" }
  projectId: { source: !ref projectsSource, label: !cel "row.name" }
---
kind: Ui.Page
metadata: { name: timePage }
path: /time
title: Time
children:
  - type: composite
    ref:
      kind: Ui.Filters
      presentation: !ref timeEntriesPresentation
      fields:
        - kind: Ui.DateRangeFilter
          property: startedAt
          pinned: true
          presets: !ref reportingPeriods
          maximumLength: { unit: year, count: 1 }
          weekNumbers: true
        - { property: memberId, operator: in }
        - { property: clientId, operator: in }
        - { property: projectId, operator: in }
        - { property: tag, operator: in, values: present }
      presets:
        - { label: Billing review, values: [{ property: startedAt, value: lastMonth }] }
      policy:
        placement: { kind: Ui.AbovePlacement, compact: { kind: Ui.CollapsiblePlacement } }
        state: { key: time, address: true, store: { kind: Ui.LocalStore } }
      content:
        type: composite
        ref: { kind: Ui.Listing, presentation: !ref timeEntriesPresentation, model: !ref TimeEntry }
---
kind: Telo.JsonSchema
metadata: { name: ReportRequest }
schema:
  type: object
  additionalProperties: false
  required: [period]
  properties:
    period:
      type: object
      title: Period
      additionalProperties: false
      required: [from, to]
      properties:
        from: { type: string, format: date }
        to: { type: string, format: date }
---
kind: Ui.Form
metadata: { name: reportForm }
model: !ref ReportRequest
fields:
  - kind: Ui.DateRangeField
    property: period
    presets: !ref reportingPeriods
    default: lastMonth
    warnLongerThan: { unit: month, count: 3 }
    weekNumbers: true
state: { key: report, store: { kind: Ui.LocalStore } }
```

The bar starts at "This month", or at the viewer's own default, and "All time" is disabled with its reason. The report starts at "Last month" when nothing is kept. A preset pinned in either is pinned in both.

## Verify

- The example checks and boots; the bar's first request carries `startedAt.gte` and `startedAt.lt` at midnight in the delivered zone, half-open across a daylight-saving change.
- Keep `thisWeek`, move `TELO_HOST_CLOCK_START` a week on, reload: the new week is requested, from the bar and the form. Reword or reorder the items: the choice survives. Remove the item: it is dropped and the entry rewritten.
- With the device in another zone than the delivered one, presets and `now-1day` follow the delivered one.
- A pin made in the bar shows in the form on the same page at once and leaves the address as it was. Clearing site data restores the manifest. Two catalogues of different keys never meet.
- An item pinned in a later manifest appears for a viewer who changed only another pin.
- "All time" is disabled exactly where `maximumLength` is written or the property requires both dates.
- A `date-time` range over a collection without `lt`, and a range beside a plain `gte` on its property, are each refused by `telo check` and at start; a range beside an `absent` filter is accepted.
- A `Ui.Filter` kind of a fixture library is judged and drawn with no change to `ui`.
- Each new or changed `UI_*` code has a refused fixture and its `ERR_` twin; a legacy range field is refused at its line.
- Vectors pin stepping (a month into February, 7 days, 28 days landing on February, a half-year) and both week numberings across a year's end.
- `count` or `last` on an item is `SCHEMA_VIOLATION`.
- The built-in, Radix and conformance fixture control sets pass generation 6; the panel is operated by keyboard alone and returns focus to its trigger.
- A rule reading through a shape reached by `$ref` gives the verdict it gives with the shape inline.

## Bookkeeping

- **Analyzer:** the other plan, `2026-11-28-ui-collection-endpoints.md`, turns `presentation` into `source` here.
- **Documentation:** a `date-range-presets.md` and a `filter-kinds.md`; `field-kinds.md`, `filters.md`, `filter-placement.md`, `state-store.md`, `conditions.md` and the `ui` README; `ui-react`'s `urls.md`, `controls-abi.md` and `styling.md`; the resource-rule and referrer-rule guides.
- **Guides:** the hub `build-ui` guide (19 bytes below its 32768-byte bound, so text is cut to make room), the authoring primer, `modules/CLAUDE.md`, `analyzer/nodejs/CLAUDE.md`.
- **Ledger:** extend "Forms with lookups, date ranges and remembered values", and add an entry for a date range filter.
- **Texts:** the new keyed texts in all fourteen languages; the translations fixture stays complete.
- **Manifests:** `report-console`, the showcase's forms page and every fixture move to the catalogue; the showcase gains a bar with a range filter and a page-document test.
- **Themes:** parts, states and scenes of the panel in both themes and the conformance scenes; `report-console`'s Radix fixture moves to the catalogue.
- **Release:** `telo release floor`; `Added` fragments, stating the break, for `analyzer`, `ui`, `ui-react`, `ui-react-radix` and `ui-react-conformance`, and one for `crud-ui`, which republishes over the new `ui`.
