# Ui.Filters

A filter bar. It is a container: every [listing](listing.md) inside its
`content` obeys what is applied in it, in any layout, and returns to its first
page when that changes.

| Field | | |
| --- | --- | --- |
| `source` | required | the [`Ui.CollectionSource`](collection-source.md) filtered, `!ref` or inline: its collection declares what the list accepts and the shape of a record |
| `size` | optional | the control step of every control of the bar: a [`Ui.Size`](sizes.md); omitted, the application's [defaults](defaults.md) decide |
| `search` | see [below](#search) | a text search over the properties the collection declares — `{ pinned?, default? }` |
| `fields` | every filter the collection accepts | the filters, in order: a property and operator, or a [filter kind](filter-kinds.md) — [below](#fields) |
| `presets` | none | named sets of values — [below](#presets) |
| `policy` | every default | how the bar behaves — [below](#policy) |
| `content` | required | one [node](nodes.md), over the placing page's [`params`](page.md#params) |

```yaml
kind: Ui.Filters
metadata: { name: todoFilters }
source: !ref todosSource
content: { type: composite, ref: !ref todos }
```

A filter bar whose `content` is switched off provides no node.

## Search

A collection that declares `query.search` can be searched by one text, matched
against the properties it lists. The bar sends it as `search=<text>`, with the
other filters, and holds it as one string.

| Key | | |
| --- | --- | --- |
| `pinned` | `false` | kept outside whatever the bar folds into, and always on show |
| `default` | none | the text the search holds until the viewer changes it |

The search is not a `fields` entry: `{ operator: search }` there is a
`SCHEMA_VIOLATION`. **A bar has a search** when `search` is written, or when
both `fields` and `search` are left out and the collection declares
`query.search`. A bar that lists `fields` has chosen its filters and gets a
search only by writing `search` (`search: {}` is enough). `CrudUi.Admin` writes
neither, so an admin over a collection declaring `query.search` has a search.

```yaml
kind: Ui.Filters
source: !ref postsSource
search: { default: release }
fields: [{ property: status, operator: in }]
content: { type: composite, ref: !ref posts }
```

The search is drawn first. Where the placement draws controls it is a typed box
labelled by `ui`'s text `searchFilter`; under
[`Ui.SearchBoxPlacement`](filter-placement.md#the-search-box) it is the box
itself. The bar keeps it under `search`: in the address as
`_telo.f.<key>.search`, and `state.fields` may list `search`. Reset returns it
to its `default`.

## Fields

With `fields` left out, the bar shows one control per entry of the
collection's `query.filters`, in the order declared, each with the operator
declared. Each control is drawn from the collection's `model` property of that
name — its title, its type, its `enum`. The collection itself guarantees every
entry names a property its model declares, with an operator its type carries.

Listed, `fields` chooses and orders them. A field is one filter, so its
operator is written; a property is filtered two ways by two fields, which are
drawn together under one label, each captioned by its operator's word
(`Manager is`, `Manager not set`). No two fields share a property and an
operator: the bar's state, its defaults and its presets name a filter by that
pair.

| Key | | |
| --- | --- | --- |
| `property` | required | a property of the collection's `model` |
| `operator` | required | `eq`, `contains`, `gt`, `gte`, `lt`, `lte`, `in`, `absent` — sent as [the collection contract](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/) spells them |
| `pinned` | `false` | kept outside whatever the bar folds into, always on show, never removable |
| `control` | `auto` | how the value is entered — [below](#controls) |
| `values` | `all` | which choices are offered — [below](#related-records-and-present-values) |
| `options` | none | any [`Ui.OptionSource`](field-kinds.md#option-sources): where the choices and their labels come from, in place of the property's relation or `enum` |
| `default` | none | what the filter holds until the viewer changes it: one value, or a list under `in`; only `true` under `absent`; a [value relative to now](#values-relative-to-now) on a `date` or `date-time` comparison |

```yaml
fields:
  - { property: text, operator: contains, pinned: true }
  - { property: status, operator: in, control: options, default: [open, blocked] }
  - { property: isDone, operator: eq, control: toggle }
  - { property: archived, operator: eq, control: none, default: false }
```

No operator is implied by a property's type: the collection declares it, or
the field does.

### Every other filter — `*`

An entry written `"*"` stands for every filter the collection accepts that no
other entry covers, in the order the collection declares them:

```yaml
fields:
  - { kind: Ui.DateRangeFilter, property: dueOn, presets: !ref reportingPeriods }
  - "*"
```

A pair another entry lists is covered, and so are the `gt`, `gte`, `lt` and
`lte` filters of a property a filter kind filters. A bar holding `*` keeps the
search the collection declares, as a bar with no `fields` does, and a filter
added to the collection later appears in it. `*` written twice is
`UI_FILTER_DUPLICATE`.

### Filter kinds

An entry may instead be a [filter kind](filter-kinds.md), `!ref` or inline — a
filter drawn its own way over one property, such as a
[`Ui.DateRangeFilter`](filter-kinds.md#uidaterangefilter):

```yaml
fields:
  - { kind: Ui.DateRangeFilter, property: startedAt, presets: !ref reportingPeriods, pinned: true }
  - { property: startedAt, operator: absent }
  - { property: tag, operator: in }
```

A filter kind owns its property's comparisons: beside it no other filter kind,
and no `gt`, `gte`, `lt` or `lte` field, filters that property. Other operators
on it — `absent` above — stay legal. Every pair a filter kind sends must be one
the collection accepts. A bar with `fields` left out shows plain filters only, and so does what `*` stands for.

A date range is kept under `<property>.range`: in the address as
`_telo.f.<key>.<property>.range`, spelled as the name of a preset (`thisWeek`)
or as two days (`2026-11-30/2026-12-06`, `..` for an open end), and `state.fields`
names it by its property.

### Controls

| `control` | Draws | Needs |
| --- | --- | --- |
| `auto` | a list for a property with `enum` and for a boolean, a typed box otherwise | — |
| `select` | a list to choose from; any number of entries under `in` | an `enum`, or a boolean |
| `options` | the values side by side; any number of them under `in` | an `enum`, or a boolean |
| `toggle` | a switch: on asks for the rows where the property is true — or, under `absent`, where it is missing — off asks for nothing; it holds true or nothing: `false` is not a `default` or preset value for it | a boolean, with `eq`; any property under `absent` |
| `slider` | a slider between the property's `minimum` and `maximum`, stepping by its `multipleOf` — by 1 for an integer that declares none | a number or an integer declaring both, with `eq` or a comparison |
| `tags` | values typed one at a time, each removable | `in` |
| `none` | nothing | — |

A filter under `absent` is entered with a switch: `auto` draws one.

A filter with `control: none` is drawn nowhere — not in the bar, not in the
summary, not in the count of a folded bar. It holds what its `default` or a
preset gives it, and the list is filtered by that.

A typed `in` filter under `auto` takes its values separated by commas —
`open, blocked` is two values — so a value that itself contains a comma is
entered with `tags`.

## Related records and present values

A field over a property whose relation the source presents offers the
related records, read from the relation's `endpoint` and drawn with its `label`
and `hint`; its node carries that relation's option source as `options`. A
field's own `options` replaces where its choices and labels come from, a
relation or not; its value must be of the property's type.

`values` decides which of them are offered:

- `all` (the default) — every value the property can hold: every related
  record, or every value of its `enum`.
- `present` — only the values that occur in the records the bar's other
  filters leave, each shown with its count, from the
  [facet request](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/); related keys
  are labelled through the relation, or the field's `options`, one batched
  `in` request per page of the answer. It works for any faceted property, a
  relation or not, and needs the property listed under the collection's
  `query.facets`.

The screen decides: declaring a facet on the collection never changes a bar by
itself, so a bar without `values: present` is the same with or without one.

The bar's node carries its source's `basePath` as written. A
`values: present` field's facet request goes there, under the bar's other
filters and those of any bar around it, and every change announced for that
path — a write, a delete, a row action, `notifyChanged` — reads the values and
their counts again, whether or not the bar holds a listing. Each value is shown
through `ui`'s text `valueCount`, `{$label} ({$count})`.

```yaml
fields:
  - { property: authorId, operator: eq, values: present }
```

## Presets

```yaml
presets:
  - label: Open
    values:
      - { property: isDone, operator: eq, value: false }
      - { property: status, operator: in, value: [open, blocked] }
  - label: Finished
    values:
      - { property: isDone, operator: eq, value: true }
```

Presets are drawn as one exclusive choice. Choosing one sets the filters the
presets name **between them** — here `isDone` and `status` — to what it says,
clearing those it does not name, and leaves every other filter as it was. So
`Finished` clears `status`, and neither touches a typed `text`.

A value setting a filter kind names its property and leaves `operator` out, and
is in the kind's own terms, which the kind judges — for a date range the name
of one of its presets' items, resolved when the list is read:

```yaml
presets:
  - label: Billing review
    values:
      - { property: startedAt, value: lastMonth }
      - { property: tag, operator: in, value: [billable] }
```

A preset may carry `search: <text>` beside its `values`; the bar then needs a
search ([`UI_FILTER_SEARCH_UNDECLARED`](#refused) otherwise), and choosing the
preset sets it. A preset with `values: []` and a `search` is a search alone.

Which preset is active is read off the bar's values, never stored: it is the
first whose values the bar holds exactly — and, if it carries a `search`, whose
search the bar holds — however they came to be — chosen,
typed, restored from the address. A value is written as a field's `default`
is: one value, a list under `in`, or a value relative to now.

## Values relative to now

A `default` and a preset's value on a `date` or `date-time` filter may be
`{ unit, offset }`: now moved by `offset` units — `minute`, `hour`, `day`,
`week`, `month` or `year`, a negative offset into the past — counted in the
time zone the page is delivered in, never the device's. "Now" is the page's corrected server clock, the same one the `clock` root reads and
that ticks once per second ([conditions](conditions.md#clock-and-locale)), so a relative value
and an expression comparing against `clock.now` change on the same tick, and a
device whose clock or zone differs asks for the same records. Minutes and hours
move the instant; days and weeks move the calendar day in that zone, keeping its
clock time across a daylight-saving change; months and years move the calendar
month, a day past the shorter month's end taking its last day. A clock time the
change skips lands as far past the change as it was meant to be. It is the
instant for a `date-time` filter and that moment's day in the zone for a `date`
one, and is legal with `eq`, `gt`, `gte`, `lt` and `lte`, not `in`:

```yaml
fields:
  - { property: state, operator: in }
  - { property: revisedAt, operator: lte }
presets:
  - label: Waiting a day or more
    values:
      - { property: state, operator: in, value: [submitted, revised] }
      - { property: revisedAt, operator: lte, value: { unit: day, offset: -1 } }
```

A value that came from a relative default or preset stays relative while the
viewer leaves it: the active preset is still read off the bar's values, and the
address and the store keep it as `now`, a sign, a count and a unit —
`now-1day`, `now+2week`, `now+0hour` — the sign always written and `now` alone
no value. It is resolved when a listing reads its first page; every later
page of that sequence, and every page of one reload, sends the same resolved
value, since the next page's cursor was issued for it, and the next first-page
read, reload or filter change resolves it again. Typing a value replaces it with
an absolute one.

## Policy

`policy` is a `Ui.FilterPolicy` record. Every member is optional
and none decides which others may be written: every combination is valid.

| Key | Values (default) | |
| --- | --- | --- |
| `placement` | a [`Ui.FilterPlacement`](filter-placement.md) (`{ kind: Ui.AbovePlacement }`) | where the controls sit relative to the content, and how they are drawn — [below](#display) |
| `apply` | `commit` \| `typing` \| `button` (`commit`) | when a change reaches the list |
| `state` | `{ key, address, store, fields? }` (in memory) | [where the bar's state is kept](state-store.md) — a `Ui.StateRecord`, shared with forms and actions; `fields` limits which properties' filters are kept (`UI_STATE_FIELD_UNKNOWN` for one no filter shows, `UI_STATE_FIELD_NOT_KEPT` for a `writeOnly` property, which is never kept) |

```yaml
policy:
  placement: { kind: Ui.AsidePlacement, show: chosen, summary: chips, compact: { kind: Ui.CollapsiblePlacement } }
  apply: typing
  state: { key: todos, address: true, store: { kind: Ui.LocalStore } }
```

### Display

The placements that draw controls — `Ui.AbovePlacement`, `Ui.AsidePlacement`,
`Ui.CollapsiblePlacement` and `Ui.OverlayPlacement` — each take three members
of `Ui.FilterDisplay`, the same on all four; `Ui.SearchBoxPlacement` takes none
of them.

| Key | Values (default) | |
| --- | --- | --- |
| `show` | `all` \| `chosen` (`all`) | under `chosen` a filter is on show when it is pinned, was added from the bar's list, or holds a value; removing one clears it |
| `controls` | `direct` \| `chips` (`direct`) | under `chips` each filter is a chip naming it and its value, which opens its control |
| `summary` | `none` \| `chips` (`none`) | under `chips`, a row of removable chips, one per filter holding a value |

A placement's `compact` placement omitting one of them takes the value of the
placement holding it, so the display is written once. A `policy.show`,
`policy.controls` or `policy.summary` is a `SCHEMA_VIOLATION`: write it on the
placement.

`apply`:

- `commit` — a choice applies at once; typed text when it is committed, by
  Enter or by leaving the field.
- `typing` — a choice applies at once; typed text after the typing pause, by the
  [settle rule](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) a
  form's settled record follows too.
- `button` — what is typed or picked in a filter's control waits for the
  bar's Apply button. A preset, Reset and removing a filter through a summary
  chip do not wait: each reaches the list when it is made, and applies with it
  whatever was waiting.

Fixed, whatever the policy: Reset returns every filter to its declared
`default`; the toggle of a folded bar shows how many filters hold a value; a
pinned filter or search stays outside whatever folds, and under `show: chosen` is always
on show; Apply and Reset stay outside whatever folds.

Under `show: chosen`, removing a filter that declares a `default` clears the
default too: the filter leaves the bar holding nothing, and Reset brings it
back.

## Refused

| Rule (`RESOURCE_RULE_VIOLATED`, in `data.rule`) | When |
| --- | --- |
| `UI_FILTER_NOT_ACCEPTED` | a field's `{ property, operator }` is not a pair the collection's `query.filters` declares; or a filter kind sends one that is not (a rule of the kind's own) |
| `UI_FILTER_VALUES_NOT_FACETED` | `values: present` on a property the collection does not list under `query.facets` |
| `UI_FILTER_OPTION_VALUE_MISMATCH` | a field's `options` yields values of another type than its property holds |
| `UI_FILTER_DUPLICATE` | two fields share a property and an operator; or two filter kinds filter one property; or a filter kind sits beside a `gt`, `gte`, `lt` or `lte` field on its property |
| `UI_FILTER_DEFAULT_INVALID` | a `default` is not of the property's type or not one of its `enum`; or is a list without `in`; or one value with `in`; or anything but `true` under `absent`; or `false` for a filter entered with a `toggle`, which holds true or nothing; or is relative to now on a filter that is not a `date` or `date-time` one with `eq`, `gt`, `gte`, `lt` or `lte` |
| `UI_FILTER_CONTROL_UNSUPPORTED` | a `control` its filter cannot be entered with — the *Needs* column [above](#controls) |
| `UI_FILTER_PRESET_UNKNOWN_FILTER` | a preset value names a property and operator the bar does not show; or, with no `operator`, a property no filter kind of the bar filters |
| `UI_FILTER_PRESET_VALUE_INVALID` | a preset value with `operator` fails what a `default` is held to, or is `false` for a filter entered with a `toggle`, which holds true or nothing. A value setting a filter kind is the kind's to judge, [with the kind](filter-kinds.md#refused) |
| `UI_FILTER_PRESET_LABEL_DUPLICATE` | two presets share a label |
| `UI_FILTER_SEARCH_UNDECLARED` | the bar writes `search` and the collection declares no `query.search`; or a preset carries `search` and the bar has no search |
| `UI_STATE_FIELD_NOT_KEPT` | `policy.state.fields` names a property that is never kept: a `writeOnly` property, a file or a list of files |

Each is refused by `telo check` and, under the same name prefixed `ERR_`, by
the filter bar itself when it is first read. What a filter kind refuses of
itself is listed with [the kind](filter-kinds.md#refused); a rule of a kind's
own is reported as `REFERRER_RULE_VIOLATED` at the bar's entry. That a filter names a property
of the model with an operator its type carries is
[the collection's own guarantee](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/). The
default and preset rules judge a property where it declares one plain
`type`. The control rule
reads a property's types with `null` set aside, so a nullable boolean takes a
`toggle` and a nullable number a `slider`.

A `policy` key outside the table (`show`, `controls` and `summary` among them), a value outside a key's list, and a `state`
that keeps nothing — neither `address: true` nor a `store` — are each a
`SCHEMA_VIOLATION`. A resource of the wrong kind at `placement` or `store` is
`REFERENCE_KIND_MISMATCH`.

### Warned

`UI_FILTER_PINNED_UNUSED` — a field, a filter kind or the `search` is `pinned` on a bar that
never folds, so every filter is on show whatever is pinned. It is reported for
an omitted placement (`RESOURCE_RULE_VIOLATED`), for a `Ui.AbovePlacement` with
no `compact` while its `show` is `all`, and for a `Ui.SearchBoxPlacement`
(`REFERRER_RULE_VIOLATED`). A `Ui.AsidePlacement` folds on a narrow viewport
whether or not it names a `compact`, so it is not warned. It is a warning: the
manifest runs.
