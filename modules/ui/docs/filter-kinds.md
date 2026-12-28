# Filter kinds

An entry of a [filter bar's](filters.md) `fields` is either a property and an
operator, or a filter kind — a kind extending `Ui.Filter`, written inline or by
`!ref` — which filters one property its own way. `ui` ships one, the date range.

```yaml
kind: Ui.Filters
metadata: { name: timeFilters }
source: !ref timeEntriesSource
fields:
  - kind: Ui.DateRangeFilter
    property: startedAt
    pinned: true
    presets: !ref reportingPeriods
    maximumLength: { unit: year, count: 1 }
    weekNumbers: true
  - { property: memberId, operator: in }
presets:
  - { label: Billing review, values: [{ property: startedAt, value: lastMonth }] }
content: !ref timeEntries
```

## `Ui.Filter`

What every filter kind has:

| Key | | |
| --- | --- | --- |
| `property` | required | the model property it filters |
| `pinned` | `false` | kept outside whatever the bar folds into, always on show, never removable |

A filter kind judges its own fit to the collection it filters, and the values
the bar's presets set on it: a rule on the bar referencing it, for
`telo check`, and the same answer from the kind's `invoke` when the bar is first
read. `Ui.Filter` is a `Telo.Component` taking `{ model, presetValues }` —
the JSON Schema of the records the bar filters, and every value the bar's
presets set on the `property` the filter's declaration writes through an entry
without `operator`, in preset order, empty when none — and answering
`{ property, sends, problems, spec? }`:

- `sends` — every `{ property, operator }` pair the filter sends to the list
  endpoint. The bar holds each to the collection's `query.filters`
  (`UI_FILTER_NOT_ACCEPTED`).
- `problems` — `[{ code, message }]`. The bar raises `ERR_<code>` for the first.
- `spec` — the entry a renderer draws, present exactly when nothing is wrong:
  one of the tagged entries of [the wire](#what-a-renderer-receives), defaults
  filled.

The bar also keeps one filter per property for a kind: two filter kinds over
one property, or a filter kind beside a `gt`, `gte`, `lt` or `lte` field on it,
are `UI_FILTER_DUPLICATE`. It names no filter kind in any of this, so a filter
kind from another module is placed, judged and drawn with no change to `ui`.

## `Ui.DateRangeFilter`

A range of days over a `date` or `date-time` property: a trigger showing the
range, with arrows [stepping](date-range-presets.md#stepping) it, that opens
the pinned presets, "All presets" with a search and a pin per entry, the two
dates typed, and a calendar — the panel a
[`Ui.DateRangeField`](field-kinds.md#uidaterangefield) draws in a form.

| Key | | |
| --- | --- | --- |
| `property` | required | a `date` or `date-time` property of the collection's model |
| `pinned` | `false` | as every filter kind's |
| `presets` | none | a [`Ui.DateRangePresets`](date-range-presets.md), `!ref` or inline: the named periods offered, pinned and defaulted; omitted, only dates are entered |
| `default` | none | the name of the preset the filter starts at; a filter writing one offers no "Make default" |
| `maximumLength` | none | `{ unit, count }`, `unit` one of `day`, `week`, `month`, `quarter`, `year`: the longest range that can be chosen |
| `warnLongerThan` | none | `{ unit, count }`: a longer range is shown a warning, without blocking |
| `weekNumbers` | `false` | whether the calendar draws week numbers, each picking its week, and a range of one whole week is labelled `· W49` |
| `surface` | a popover below the trigger, a drawer from the bottom on a narrow viewport | a `Ui.Overlay` the presets and the calendar open in |

### What it sends

Over a `date` property the range sends `<property>.gte` its first day and
`<property>.lte` its last. Over a `date-time` one it sends `<property>.gte` the
first instant of its first day and `<property>.lt` the first instant of the day
after its last, both in the time zone the page is delivered in — so a range is
half-open, and a day a daylight-saving change shortens or lengthens is whole. An
open end sends nothing for its side. Over a `date-time` property the filter also
takes [presets of minutes and hours](date-range-presets.md#minutes-and-hours), which
send the two instants they run between. The collection declares both pairs either
way, whichever ends a given range holds: `gte` and `lte` for a date, `gte` and
`lt` for a date-time. A range ending before it starts, or longer than
`maximumLength`, is marked invalid and never applied.

A held preset is resolved against the page's server clock in the delivered zone
when a listing reads its first page, and every later page of that sequence
sends the same range; a reload or a change resolves it again. So "This week"
kept in the address or a store is the current week on the next visit.

### Where it starts, and how it is kept

The filter holds a preset's name, two days or, over a `date-time` property, two
instants, kept under `<property>.range`: in
the address as `_telo.f.<key>.<property>.range`, spelled `thisWeek` or
`2026-11-30/2026-12-06`, or `<instant>/<instant>` as stepping a preset of minutes
leaves it, `..` for an open end; present and empty is cleared. A
name its presets lack, or no valid interval, is dropped and what was kept is
rewritten. The bar starts the filter from the address, else its store, else the
filter's `default`, else the viewer's own default, else the presets' `default`;
a default that is unknown or unavailable is skipped. Reset restores it and
never touches pins or the viewer's default; a cleared range stays cleared until
Reset. A bar preset sets it by a preset's name, `{ property, value }` with no
`operator`.

In a [search box](filter-placement.md#the-search-box), `<property>:` followed by
a preset's name or label, or by an interval, sets the range; the property
alone offers its presets and an entry opening the calendar.

### Refused

| Rule | When |
| --- | --- |
| `UI_DATE_RANGE_PROPERTY_INVALID` | the property is neither a `date` nor a `date-time` |
| `UI_FILTER_NOT_ACCEPTED` | the collection does not declare both pairs the range sends |
| `UI_DATE_RANGE_PRESET_UNKNOWN` | `default` names no item of `presets` |
| `UI_DATE_RANGE_DEFAULT_UNAVAILABLE` | `default` names a preset with an open end beside `maximumLength`, which is never available |
| `UI_DATE_RANGE_PRESET_FINER_THAN_DAY` | its `presets` hold one of minutes or hours, and the property is a `date` |
| `UI_FILTER_PRESET_VALUE_INVALID` | a bar preset sets the range to anything but the name of an item of its `presets` — a number, or any value on a range with no `presets` |

`UI_DATE_RANGE_PROPERTY_INVALID`, `UI_FILTER_NOT_ACCEPTED`,
`UI_DATE_RANGE_PRESET_FINER_THAN_DAY` and `UI_FILTER_PRESET_VALUE_INVALID` are reported at the bar's entry
(`REFERRER_RULE_VIOLATED`), the other two at the filter
(`RESOURCE_RULE_VIOLATED`). Each is refused again, under the same name prefixed
`ERR_`, when the bar is first read.

## A filter kind of another module

A module adds a filter kind by extending `Ui.Filter` with a controller of its
own that answers one of the entries `ui` draws. `telo check` cannot run that
controller, so what it answers is the kind's to state again as rules on
`Ui.Filters`, each refusing what the bar refuses at start:

- its fit to the property — a problem its `invoke` answers, with the code the
  rule carries;
- every pair it answers in `sends`, held to the collection's `query.filters`
  under `UI_FILTER_NOT_ACCEPTED`. Without such a rule a collection lacking a
  pair passes `telo check` and the bar is refused when it is first read;
- every value in `presetValues` — a problem its `invoke` answers, and a rule
  reading the bar's `presets` entries without `operator` that name
  `self.property`, both under `UI_FILTER_PRESET_VALUE_INVALID`. A kind answering
  a `dateRange` entry is set by the names of its `presets` items, however it
  builds them.

The bar judges the rest itself, naming no kind: one filter kind per property
(`UI_FILTER_DUPLICATE`), and a preset entry without `operator` naming a
property no filter kind filters (`UI_FILTER_PRESET_UNKNOWN_FILTER`).

```yaml
kind: Telo.Definition
metadata:
  name: WeekFilter
  description: A filter bar control narrowing a list to one whole week of a date property.
extends: Ui.Filter
controllers: [pkg:telo/local/js?path=./nodejs/weeks.mjs&local_path=./nodejs/src/index.ts#WeekFilter]
schema:
  type: object
  additionalProperties: false
  properties: {}
  x-telo-referrer-rules:
    - referrer: Ui.Filters
      resolve: [/source/collection, /source/collection/model]
      condition: !cel >-
        cel.bind(m, has(referrer.source.collection.model.schema) ? referrer.source.collection.model.schema : referrer.source.collection.model,
          !has(m.properties) || (self.property in m.properties && 'format' in m.properties[self.property]
            && m.properties[self.property].format == 'date'))
      code: WEEKS_PROPERTY_NOT_DATE
      message: filters a property that is not a `date`.
    - referrer: Ui.Filters
      resolve: [/source/collection]
      condition: !cel >-
        cel.bind(q, referrer.source.collection,
          !has(q.query) || !has(q.query.filters)
          || ['gte', 'lte'].all(op, q.query.filters.exists(f, f.property == self.property && f.operator == op)))
      code: UI_FILTER_NOT_ACCEPTED
      message: filters by a week the collection does not accept.
    - referrer: Ui.Filters
      condition: !cel >-
        !has(referrer.presets) || referrer.presets.all(p, p.values.all(e, 'operator' in e || e.property != self.property
          || (type(e.value) == string && e.value in ['thisWeek', 'lastWeek'])))
      code: UI_FILTER_PRESET_VALUE_INVALID
      message: is set by a preset of the bar to a week it does not offer.
```

Its `invoke` offers the same two weeks as the `presets` items of the entry it
answers, and answers the same problem for any other value in `presetValues`.

The entry it answers is tagged by how a renderer draws it, never by the kind
that answered it: a kind answering a `dateRange` entry is drawn by the range
control and sends what that entry says, whichever module declares it.

## What a renderer receives

The `filters` node's `fields` are entries tagged on `type`:

- `value` — a property and operator listed plainly: `{ type, property,
  operator, label, labels, schema, pinned, control, values, options?, default? }`,
  as [the bar](filters.md#fields) describes.
- `dateRange` — `{ type, property, label, schema, format, pinned, presets,
  default, maximumLength?, warnLongerThan?, weekNumbers, surface }`: `format` is
  `date` or `date-time` and decides the pairs sent; `presets` is the
  [presets](date-range-presets.md#what-a-renderer-receives) filled, or `null`;
  `default` the filter's own, or `null`; `surface` the overlay, filled.

A preset's `values` entry with `operator` sets a `value` filter, and one without
it sets the filter kind over its property, its `value` a list holding the
preset's name.

The parameters a bar's held values send — a range resolved to its days and
instants, a value relative to now resolved in the delivered zone — are pinned
by the `bars` rows of `conformance/listing-reads.json`, and how text typed into
a search box sets a range by `conformance/filter-tokens.json`; `ui`'s own
reference and every renderer are held to both.
