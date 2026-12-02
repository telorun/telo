# Field kinds

The `fields` of a [`Ui.Form`](form.md) and a [`Ui.Prompt`](mutation.md#asking-first) are one
flat ordered list. Each entry is a property name, entered as its model says, or
a field kind — a kind extending `Ui.Field`, written inline or by `!ref`:

```yaml
kind: Ui.Form
metadata: { name: taskForm }
model: !ref Task
source: { basePath: /api/tasks }
groups:
  - { name: who, label: People, description: Who works on it. }
fields:
  - title
  - { kind: Ui.ChoiceField, property: owner, options: !ref people, group: who }
  - { kind: Ui.PickerField, property: watchers, options: !ref people, group: who }
  - { kind: Ui.DateRangeField, property: period, presets: !ref reportingPeriods, default: thisMonth }
  - { kind: Ui.InputField, property: effort, control: slider }
state: { key: task, store: { kind: Ui.LocalStore } }
```

A property name is exactly `{ kind: Ui.InputField, property: <name> }`, and the
page document is the same for both spellings. The model still decides the
label (`title`), the hint (`description`), validation and the initial value
(`default`); the one exception is a date range's `default`, a preset by name,
which a model cannot express.

## `Ui.Field`

What every field kind has:

| Key | | |
| --- | --- | --- |
| `property` | required | the model property it enters; every field kind enters exactly one |
| `group` | none | the name of the [group](#groups) it is drawn in |
| `visible` | always | a [condition](conditions.md) over `values`, the record the form holds now — typed from the model of whichever form or prompt places the field |

A field kind judges its own fit to the model it is placed in: a rule on the
form or prompt referencing it, for `telo check`, and the same answer from the
kind's `invoke` when the form is first read. `Ui.Field` is a `Telo.Invocable`
taking `{ model }` — the JSON Schema of the record — and answering
`{ property, problems, spec? }`: `problems` is `[{ code, message }]`, and
`spec` — one of the four specs [below](#what-a-renderer-receives), defaults
filled — is present exactly when the model declares the property and nothing
is wrong. The owner raises `ERR_<code>` for the first problem, naming no field
kind, so a field kind from another module is placed and judged with no change
to `ui`. A field kind requiring more than `model` is refused at the `fields`
slot (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`).

## `Ui.InputField`

| Key | | |
| --- | --- | --- |
| `control` | `auto` | a `Ui.Control`: `auto`, `select`, `options`, `toggle`, `slider` or `tags` |

`auto` is the renderer's [derivation table](form.md#how-a-control-is-derived).
Whether a control fits is one predicate, `Ui.controlFits(control, property,
operator)`, exported for any module's rules — `operator` is a filter's, or
`null` for a field, whose value is a list when the property is an `array` and
is entered by its `items` then:

| Control | Fits a field's property that |
| --- | --- |
| `auto` | holds one plain value or a list of them |
| `select`, `options` | declares an `enum`, or is a boolean — or a list of either |
| `toggle` | is a boolean; off holds `false` |
| `slider` | is a number or integer declaring `minimum` and `maximum` |
| `tags` | is a list of plain values |

Its rows are `conformance/control-fits.json`, which the function and every
renderer's fit are held to.

## `Ui.ChoiceField`

| Key | | |
| --- | --- | --- |
| `options` | required | an [option source](#option-sources), over the form's `values` |
| `control` | `auto` | `auto` or `select` draw a list, `options` the options side by side |

One value, or several for a list property. `toggle`, `slider` and `tags` do not
fit a choice.

## `Ui.PickerField`

| Key | | |
| --- | --- | --- |
| `options` | required | an [option source](#option-sources), over the form's `values` |
| `surface` | a dialog with its defaults | a `Ui.Overlay` the options are searched and chosen in |

For a set too large for a list — a foreign key, an assignee. The chosen values
are drawn as their labels, linked where the source gives a `to`.

## `Ui.DateRangeField`

| Key | | |
| --- | --- | --- |
| `presets` | none | a [`Ui.DateRangePresets`](date-range-presets.md), `!ref` or inline: the named periods offered, pinned and defaulted; omitted, only dates are entered |
| `default` | none | the name of the preset the field starts at; a field writing one offers no "Make default" |
| `maximumLength` | none | `{ unit, count }`, `unit` one of `day`, `week`, `month`, `quarter`, `year`: the longest range that can be chosen |
| `warnLongerThan` | none | `{ unit, count }`: a longer range is shown a warning, without blocking |
| `weekNumbers` | `false` | whether the calendar draws week numbers, each picking its week, and a range of one whole week is labelled `· W49` |
| `surface` | a popover below the field, a drawer from the bottom on a narrow viewport | a `Ui.Overlay` the presets and the calendar open in |

The property is one object of exactly `from` and `to`, each `type: string,
format: date`. The field is a trigger showing the range, with arrows
[stepping](date-range-presets.md#stepping) it, that opens the pinned presets,
"All presets" with a search and a pin per entry, the two dates typed, and a
calendar. Presets resolve against the page's server clock in the delivered
time zone, when the form starts and when one is chosen — so midnight never moves
what is shown or triggers an autosave. A preset is active exactly when it is
held, and one longer than `maximumLength`, open where the property requires
both dates, or holding no day is
[unavailable](date-range-presets.md#when-a-preset-cannot-be-chosen). A start
after the end blocks the submission.

The field starts from the record it edits, then the address and the store, then
the model's `default` or the field's `default`, then the viewer's own default,
then the presets' `default`; an unknown or unavailable preset is skipped. A
legacy field writing an inline `presets` list, `initialPreset` or `weekStart` is
refused at its line.

A filter bar narrows a list by a period with the
[`Ui.DateRangeFilter`](filter-kinds.md#uidaterangefilter), which takes the same
six keys; a range field is never placed in a bar.

## Option sources

`Ui.OptionSource` is the abstract every source of options extends: `model` (the
shape of one option's record), `value` (what choosing it yields, a `!path` over
`row`, a record of `model`), `label` and `hint?` (expressions over `row`) and `to?`, a
[destination](presses.md) over `row`, so a chosen option goes to
`{ kind: Ui.OpenPage, page: !ref personPage, pathParams: { id: !cel "row.id" } }`.
`Ui.CollectionOptions` reads them from a
[collection](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/):

| Key | | |
| --- | --- | --- |
| `source` | required | the [`Ui.CollectionSource`](collection-source.md) read: its collection is what the list request is held to, its `basePath` the URL |
| `filters` | none | property → a fixed value or a path into `values` or the page's [`params`](page.md#params): equalities sent with every request, each a filter the collection accepts with `eq` and typed against its model property — a key the model does not declare is refused by `telo check` (`SCHEMA_VIOLATION`) and when the source is first read (`ERR_UI_SOURCE_FILTER_UNKNOWN_PROPERTY`) |
| `search` | none | `{ property, operator }`: the filter what the viewer types is sent as |
| `pageSize` | `25` | options per request, sent as `limit` |

```yaml
kind: Ui.CollectionOptions
metadata: { name: people }
model: !ref Person
value: !path "row.id"
label: !cel "row.name"
hint: !cel "row.team"
source: !ref peopleSource
filters: { team: !cel "values.team" }
search: { property: name, operator: contains }
```

A form field over a property with a relation needs no option source of its
own: the [presentation's relation](collection-presentation.md#relations) is
one, and a picker over it is derived ([`Ui.Form`](form.md#related-records)).

- Options are read page by page by `next` as the list scrolls, at most one page
  per scroll.
- A search is sent after the typing pause a filter bar's `apply: typing` uses,
  or at once on Enter; an answer to an older search is discarded.
- A chosen value with no label in hand — an edit's record, a model default, a
  kept value — is labelled by one request filtering `value` with `in`, in
  batches of `pageSize`; a value the request does not return is dropped.
  Labels are never kept.
- While a filter it reads holds nothing, the source reads nothing and offers
  nothing. When one changes, it reads again from its first page, and the chosen
  values are held to it by the same `in` lookup: values still offered are kept,
  the rest dropped.
- Entries reading each other's values in a cycle — a source filtered by the
  property its own field enters, or two reading each other — are
  `CONTEXT_FILL_CYCLE`.

## Groups

`groups: [{ name, label, description?, visible? }]` declares labelled sections; a
field names its section by `group`. A group's fields are listed one after
another, so the list's order is the order they are drawn in. A group's `visible`
is a condition over `values`; its hidden fields are hidden fields.

## Kept values

`state` is a `Ui.StateRecord` — `{ key, address, store, fields? }`, at least one
of `address: true` and `store` written — the same record a
[filter bar](state-store.md) uses:

- `fields` lists the properties kept; omitted, every property a field shows. A
  property the model marks `writeOnly: true` is never kept. Only values are
  kept.
- A form starts from the record it edits, else the address, else the store,
  else the model's defaults and each date range's default preset. A date range
  is kept as the preset's name, resolved again on the next visit, or as
  `{ from, to }`; one naming no preset or no valid interval is dropped.
- Entries sharing a `key` and a place to keep it — the address, or one store —
  hold each kept property as one value: what one enters, every other mounted
  in the page follows (one editing a record excepted), and a store write
  changes only the properties the writer keeps, so a narrower entry leaves a
  wider one's other properties. Another tab reads it when it next opens.
- Values read back are held to the interpreted profile, to the current fields
  and to their option source; a store the browser refuses leaves the values in
  memory.
- The renderer spells a form's keys apart from a bar's
  (`_telo.v.<key>.<property>` in the address, `telo.ui:<mount>:v:<key>` in
  storage), so a bar and a form sharing a `key` never read each other's
  entries.

## Refused

Declared by the field kinds and the option source, each reported at the
field's place in `fields`:

| Rule | Kind | When |
| --- | --- | --- |
| `UI_FIELD_CONTROL_UNSUPPORTED` | input and choice fields | the control does not fit the property |
| `UI_FIELD_OPTION_VALUE_MISMATCH` | choice and picker fields | the source's `value` type is not the property's (or its items') |
| `UI_DATE_RANGE_PROPERTY_INVALID` | date range | the property is not an object of exactly `from` / `to`, each `format: date` |
| `UI_DATE_RANGE_DEFAULT_CONFLICT` | date range | the field's `default` beside a model `default` on the property |
| `UI_DATE_RANGE_PRESET_UNKNOWN` | date range | `default` names no preset its `presets` hold, or it names no `presets` |
| `UI_DATE_RANGE_DEFAULT_UNAVAILABLE` | date range | `default` names a preset with an open end beside `maximumLength` |
| `UI_OPTION_SEARCH_NOT_ACCEPTED` | collection options | `search` is not a filter pair the source's collection declares |
| `UI_OPTION_VALUE_NOT_FILTERABLE` | collection options | `value` is not `row.<property>` for a property the collection declares with `in` |
| `UI_SOURCE_FILTER_NOT_ACCEPTED` | collection options | a `filters` key names a property the collection does not accept with `eq` |

The form and prompt rules are listed on [`Ui.Form`](form.md#refused); a prompt
is judged by them as a form is. Each has its `ERR_` twin, raised when the form,
the prompt or the option source is first read.

## What a renderer receives

A field is its kind's spec, tagged on `type`, `group` and `visible` present when
declared. Every field carries `label` (a text record — the property's `title`,
else its name), `description` (the property's `description` as a text record,
drawn as a hint under the control, or `null`) and `labels`, the label of each
value an enumeration of the property offers (`[{ value, label }]` — a `const`
branch's `title`, else the value itself; `[]` when the property is no
enumeration):

| `type` | Members |
| --- | --- |
| `input` | `property`, `label`, `description`, `labels`, `control` |
| `choice` | `property`, `label`, `description`, `labels`, `control`, `options` |
| `picker` | `property`, `label`, `description`, `labels`, `options`, `surface` (an overlay spec) |
| `dateRange` | `property`, `label`, `description`, `labels`, `presets`, `default`, `maximumLength?`, `warnLongerThan?`, `weekNumbers`, `surface` (an overlay spec) |

A date range's `presets` is the [presets as a renderer receives them](date-range-presets.md#what-a-renderer-receives),
or `null` when it names none, and `default` the field's own, `null` when it
writes none. The two dates a viewer types are the property's `from` and `to`.
See [Texts and translation](texts.md#what-a-renderer-receives).

An option source is `{ type: collection, schema, value, label, hint?, to?,
basePath, filters, pageSize, search? }`, `value` a `{ root, path }` and the rest [delegated values](conditions.md#what-a-renderer-receives), `to` a [`Ui.DestinationSpec`](presses.md#what-a-renderer-receives) and `basePath` the source's literal path or its [template](collection-source.md#a-templated-base-path). The form node carries `groups` (empty when none) and `state` — `{ key?, address,
store, fields }`, `store` `{ type: memory }` when none is named; a call's prompt
spec carries `groups` alone.
