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

## Every other property — `*`

An entry written `*` enters every model property no other entry enters, in the
model's declaration order, each as its bare name:

```yaml
fields:
  - { kind: Ui.ParsedTextField, property: at, valueModel: !ref Point, parse: /api/point/parse, format: /api/point/format }
  - "*"
```

A field enters the plain JSON form of its property: a duration as text in its
grammar, an instant as `date-time` text, a URL as `uri` text, a port as an
integer; a value with no plain JSON form, a stream, cannot be entered
(`UI_FIELD_UNSUPPORTED`).

A page generating a form over a contract lists only the properties that need
a field kind of their own. The page document carries the concrete fields, so a
renderer never sees `*`. It is judged property by property: one no control can
enter is `UI_FIELD_UNSUPPORTED` at the `*` entry (the `ERR_` twin names the
property), so name a field kind that enters it, before or after the `*`. A
required property it covers counts as entered, and `*` written twice is
`UI_FIELD_DUPLICATE`. A property literally named `*` is entered only as
`{ kind: Ui.InputField, property: "*" }`.

A `model` may also be a declaration of a kind whose declarations are derived
shapes, written inline or by `!ref`; the fields, the field kinds' rules and
`*` read the shape it stands for.

## `Ui.Field`

What every field kind has:

| Key | | |
| --- | --- | --- |
| `property` | required | the model property it enters; every field kind enters exactly one |
| `group` | none | the name of the [group](#groups) it is drawn in |
| `visible` | always | a [condition](conditions.md) over `values`, the record the form holds now — typed from the model of whichever form or prompt places the field |

A field kind judges its own fit to the model it is placed in: a rule on the
field kind itself, for `telo check`, and the same answer from the kind's
`invoke` when the form is first read. `Ui.Field` is a `Telo.Component`
taking `{ model }` — the JSON Schema of the record as declared, a property
written as a reference to a named shape kept as `{ $ref: "telo:<Module>/<Shape>" }`,
the shape's canonical identity, exactly as the rule condition sees it — and answering
`{ property, problems, spec? }`: `problems` is `[{ code, message }]`, and
`spec` — one of the five specs [below](#what-a-renderer-receives), defaults
filled — is present exactly when the model declares the property and nothing
is wrong. The owner raises `ERR_<code>` for the first problem, naming no field
kind, so a field kind from another module is placed and judged with no change
to `ui`. A field kind requiring more than `model` is refused at the `fields`
slot (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`).

### One rule over the model it is called with

A field's fit depends only on the `model` it is called with, whoever calls it.
`Ui.Form`, `Ui.Prompt` and `Ui.ObjectField` declare that their `fields` are
called with `{ model: <their own model> }`, and a layout's
[inline fields](listing-layouts.md#editing-in-place) with the collection's
update shape (`x-telo-ref.passes`), so a field kind states each rule once, as a
referrer rule over the call's `inputs` — no `referrer:`, `resolveInputs: [/model]`:

```yaml
x-telo-referrer-rules:
  - resolveInputs: [/model]
    condition: !cel >-
      !has(inputs.model.properties) || !(self.property in inputs.model.properties)
      || Ui.controlFits('slider', inputs.model.properties[self.property], null)
    code: STARS_RATING_UNBOUNDED
    message: rates a property that is not a number declaring `minimum` and `maximum`.
```

`inputs.model` is the effective JSON Schema of the model the call passes, so
one rule is judged in a form, a prompt, a nested object field, a table column
and a layout's `fields`, from `ui` and from any module's own panel kind that
declares `passes: { model: 2/model }` on its `fields` slot — with no change to
`ui` or to the field kind. `inputs.modle` is `CEL_UNKNOWN_FIELD` at the kind.

All ten field kinds of `ui` (`Ui.InputField`, `Ui.ChoiceField`,
`Ui.PickerField`, `Ui.DateRangeField`, `Ui.ParsedTextField`, `Ui.ObjectField`,
`Ui.RepeaterField`, `Ui.UnionField`, `Ui.KeyValueField` and `Ui.FileField`) and `MetricsUi.ExpressionField` state
each of their rules once this way. A property written as a reference to a named
shape keeps its canonical `{ $ref }` in `inputs.model`, as the controller
receives it, so a rule comparing it to a shape — `UI_FIELD_VALUE_MODEL_MISMATCH`
— is judged inline too. A field placed in a layout is judged as in a form: by
`telo check` at its entry, and again when the listing is first read. Only a file
is refused there by what the field edits: `Ui.FileField`, or any field, over a
property the update shape types as a file is `UI_WRITE_SHAPE_MISMATCH`.

A rule that still filters on `referrer: Ui.Form` (or `Ui.Prompt`,
`Ui.ObjectField`) is judged only where that owner places the field: placed in a
layout's `fields` or a field column, the field is judged by its own `invoke`
when the listing is first read, never by `telo check`. Replace one such rule per
owner with the one rule above.

## `Ui.InputField`

| Key | | |
| --- | --- | --- |
| `control` | `auto` | a `Ui.Control`: `auto`, `select`, `options`, `toggle`, `slider` or `tags` |
| `allowBlank` | `false` | an empty control is the empty text, sent as entered, instead of no value |
| `autocomplete` | none | the [HTML autofill token](#autofill) of what the field holds; omitted, autofill is off |

With `allowBlank`, an empty control is `""` wherever the field is placed — a
create, an edit (never `null`), a repeater row, a union variant, an object field,
a prompt and inline — and a required property is satisfied by it. On an edit, a
field left alone over a record that lacks the property is not a change. It fits a
property of one plain text (or a union whose one enterable branch is) with no
`enum`, under `control: auto`, with no `minLength` above 0, any `pattern`
matching `""` and any `format` one of `json-pointer`, `uri-reference`,
`iri-reference`, `uri-template` or `regex`; anywhere else it is
`UI_FIELD_BLANK_UNSUPPORTED`.

```yaml
fields:
  - { kind: Ui.InputField, property: pointer, allowBlank: true }
```

### Passwords

A string property with `format: password` is a password wherever the model is
entered: it is drawn masked, with an eye in the box, named **Show password**, showing
the text and masking it again, and it is
[never kept](state-store.md) in the page's address or a state store —
`parameters` naming it is `UI_FORM_PARAMETER_UNSUPPORTED`. The button's words
are `ui`'s own texts `showPassword` and `hidePassword`. A list of passwords is
never kept either; its items are typed as tags, which are not masked.

```yaml
kind: Telo.JsonSchema
metadata: { name: Credentials }
schema:
  type: object
  required: [email, password]
  properties:
    email: { type: string, format: email }
    password: { type: string, format: password, minLength: 15 }
```

### Autofill

`autocomplete` tells the browser's password manager and autofill what a field
holds, by one HTML autofill token: `username`, `current-password`,
`new-password`, `one-time-code`, `email`, `name` and the rest of the standard
list, which the editor completes; any other value is `SCHEMA_VIOLATION`. A
field entered in a text box or a password box carries it; other controls keep
autofill off. A form holding such a field does not turn autofill off for
itself.

The model says what is masked, the field what is filled: a current and a new
password have the same shape.

```yaml
kind: Ui.Form
metadata: { name: signIn }
model: !ref Credentials
fields:
  - { kind: Ui.InputField, property: email, autocomplete: username }
  - { kind: Ui.InputField, property: password, autocomplete: current-password }
```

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

A union (`anyOf`, no `type`) fits a control when exactly one of its branches
does ([below](#unions-and-held-values)). Its rows are `conformance/control-fits.json`, which the function and every
renderer's fit are held to.

Two more predicates are exported for a field kind that holds a file, both read
from the property as declared (the plain form erases the value type a file is
written as): `Ui.fileCardinality(property)` answers `'one'` for a byte stream,
`'many'` for a list of them and `null` for anything else, and
`Ui.neverKept(property)` is true for a property an address or a state store
never keeps — a `writeOnly` one, a password (`format: password`, or a list of
them), a file or a list of files. A field kind of
another module judges its property with them (`Ui.fileCardinality(p) == 'one'`
for a kind entering a single file). Their rows are
`conformance/file-cardinality.json` and `conformance/never-kept.json`.

## `Ui.ChoiceField`

| Key | | |
| --- | --- | --- |
| `options` | required | an [option source](#option-sources), over the form's `values` |
| `control` | `auto` | `auto` or `select` draw a list that opens, for a list property a box of chips; `options` the options side by side |

One value, or several for a list property. `toggle`, `slider` and `tags` do not
fit a choice.

Over a list property with `auto` or `select` the field holds the chosen values as
removable chips, in the order chosen, which is the order they are sent in, before
a box typed into to find more. The box grows with its chips; none is hidden or
counted. A source that searches is sent the text as `search`, so a route behind
`Ui.EndpointOptions` accepts it; a source that searches nothing is narrowed over
the options read so far, by label and `hint`. A further page is the list's last
entry, "More".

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
| `maximumLength` | none | `{ unit, count }`, `unit` one of `day`, `week`, `month`, `quarter`, `year`: the longest range that can be chosen; a field of a form [writing to the address](form.md#values-in-the-pages-address) refuses a longer one entered as dates too |
| `warnLongerThan` | none | `{ unit, count }`: a longer range is shown a warning, without blocking |
| `timeZone` | the page's zone | the zone a day begins and ends in: a name of the tz database |
| `weekNumbers` | `false` | whether the calendar draws week numbers, each picking its week, and a range of one whole week is labelled `· W49` |
| `surface` | a popover below the field, a drawer from the bottom on a narrow viewport | a `Ui.Overlay` the presets and the calendar open in |

The property is one object of exactly `from` and `to`, both `type: string` with
`format: date`, or both with `format: date-time`. Two dates are the first and the
last day. Two instants are the start of the first day and the start of the day
after the last, in the field's zone, so a query compares `>= from` and `< to`. A
range holding an instant that is no day's edge — one brushed on a chart, or stepped
to from a [preset of minutes or hours](date-range-presets.md#minutes-and-hours) — is
shown with its times, and its arrows step it by its own length. Such presets are for
two instants only.

The field is a trigger showing the range, with arrows
[stepping](date-range-presets.md#stepping) it, that opens the pinned presets,
"All presets" with a search and a pin per entry, the two dates typed, and a
calendar. A preset resolves against the page's server clock in the delivered time
zone, again each time the form is submitted or saved and each time a query or a
listing [following the form](form.md#a-query-that-follows-a-form) reads: "Last 60
minutes" is the last hour then, "Today" the day it is. The field goes on holding
the name, so time passing is no edit: it triggers no autosave and no question about
unsaved input. A preset is active exactly when it is
held, and one longer than `maximumLength`, open where the property requires
both dates, or holding no time is
[unavailable](date-range-presets.md#when-a-preset-cannot-be-chosen). A start
after the end blocks the submission.

The field starts from the record it edits, then the address and the store, then
the model's `default` or the field's `default`, then the viewer's own default,
then the presets' `default`; an unknown or unavailable preset is skipped. A
legacy field writing an inline `presets` list, `initialPreset` or `weekStart` is
refused at its line. A field whose form writes it to the
[page's address](form.md#values-in-the-pages-address) can be cleared, and offers no
"Make default", since a link must show everyone the same.

A filter bar narrows a list by a period with the
[`Ui.DateRangeFilter`](filter-kinds.md#uidaterangefilter), which takes the same
keys but `timeZone`; a range field is never placed in a bar.

## `Ui.ParsedTextField`

| Key | | |
| --- | --- | --- |
| `valueModel` | required | the named shape the field holds (`!ref` to a `Telo.JsonSchema`); the property must reference this very shape |
| `parse` | required | a request target that reads typed text into a value |
| `format` | required | a request target that writes a held value as text |

A structured value — a query tree, a schedule, a color — shown as text the
viewer edits. The application serves the two routes, so the renderer knows no
language and ships no parser:

| Route | Request | Answer |
| --- | --- | --- |
| `parse` | `POST { text }` | 2xx `{ value }`, the property's new value; a `400` problem whose `data.issues` has a pointer `/body/text` is shown on the field, any other failure as the field's error |
| `format` | `POST { value }` | 2xx `{ text }` |

```yaml
kind: Telo.JsonSchema
metadata: { name: Point }
schema: { type: object, required: [x, y], properties: { x: { type: integer }, y: { type: integer } } }
---
kind: Ui.Form
metadata: { name: markerForm }
model:
  kind: Telo.JsonSchema
  schema: { type: object, required: [at], properties: { at: { $ref: "telo://Self/Point" } } }
fields:
  - { kind: Ui.ParsedTextField, property: at, valueModel: !ref Point, parse: /api/point/parse, format: /api/point/format }
```

- A form that starts holding a value — the record it edits, `initialValues`, a
  kept value — formats it once for the text shown.
- Typed text is read after the typing pause, or on Enter or leaving the field;
  an answer for older text than the field shows is dropped, so the latest edit
  wins.
- Empty text leaves the property absent, with no request.
- A submission waits for the shown text to be read; a refused text blocks it,
  its issue on the field.
- Only the value is the record's: the text is never sent, and kept state keeps
  the value.

The property is compared with `valueModel` by the shape's canonical identity,
so it matches however each is spelled — through an import alias or a library
re-exporting the shape — and never by structure: a property declaring the same
schema inline is refused. Its rules are `conformance/parsed-text.json`.

## `Ui.ObjectField`

Enters one object property as a nested record over a model of its own, so a
record whose part is typed elsewhere — a rule's `inputs`, typed by its source —
is validated, held unsaved, reset and given its server issues as one record.

```yaml
kind: Ui.Form
model: !ref Rule
fields:
  - name
  - kind: Ui.ObjectField
    property: inputs
    model: !ref Arguments
    fields: [window, "*"]
```

| Key | | |
| --- | --- | --- |
| `model` | required | the shape of the nested record, a `Telo.Type` reference or an inline declaration, a derived one read as the shape it stands for, as on a form |
| `fields` | every enterable property | the same grammar as a form's: property names, `*` and field kinds |
| `groups` | none | labelled sections of the nested fields, as on a form |

The nested fields are judged against `model` exactly as a form's are against
its own: `UI_FIELD_UNKNOWN_PROPERTY`, `UI_FIELD_UNSUPPORTED` (at the `*` entry
for a property it covers that no control enters), `UI_FIELD_REQUIRED_NOT_ENTERED`,
`UI_FIELD_DUPLICATE` and `UI_FIELD_GROUP_*`, and a field kind's fit rules fire
against `model`, not the form's. `values` in the nested `fields` and `groups` is
the nested record, typed by `model`; the field's own `visible` reads the form's
`values`. An object field may hold another.

A nested record holds no file: a file is sent as a part of its own only at the
top of the record ([the mutation contract](mutation-contract.md#files)), so a
`model` holding a byte stream at any depth is `SCHEMA_NOT_SERIALIZABLE` at
`model`, naming the path to it (`ERR_SCHEMA_NOT_SERIALIZABLE` when the field is
created).

The property must be an object and `model` must fit it, a narrower model
included: an open `inputs: { type: object }` admits a closed argument shape.
`UI_FIELD_MODEL_MISMATCH` reports only a definite mismatch — a property that is
not an object, a member the two type alike differently, a member `model` fixes
to a value the property excludes, a member the property requires and `model` does
not, a member a closed property (one declaring no `patternProperties`) refuses. A
property naming a shape is read through it.

A renderer draws a fieldset, holds the nested record to `model` as well as to
the property, sends it whole under its property, keeps it under its top-level
property in the address and the store, and lands a 400 issue at
`/body/<property>/<rest>` on the nested field `<rest>` names, as deep as the
pointer goes (`conformance/issue-landing.json`). An entry in the nested record
no nested field enters is not sent.

Placed [inline](listing-layouts.md#editing-in-place), the field is a button
showing the property's value as a [summary of its members](listing.md#nested-values-in-a-cell)
that opens it in a popover, and sends the nested
merge patch of the property — only the members that changed, a removed member
as `null` — when the popover closes holding a value its model accepts.

## Repeater fields

`Ui.RepeaterField` enters a property that is a list of records, or a map of
them, as rows — each row a nested record of fields over a model of its own,
as an [object field](#uiobjectfield) enters one record: a pipeline's `steps`,
an extraction's named `fields`, a rule's `conditions`.

```yaml
kind: Ui.Form
model: !ref Pipeline
fields:
  - name
  - kind: Ui.RepeaterField
    property: steps
    model: !ref Step
    fields:
      - name
      - retries
      - { kind: Ui.RepeaterField, property: checks, model: !ref Check, fields: ["*"] }
  - { kind: Ui.RepeaterField, property: stages, model: !ref Step, fields: [name] }
```

| Key | | |
| --- | --- | --- |
| `model` | required | the shape of one row, a `Telo.Type` reference or an inline declaration, as on an object field |
| `fields` | every enterable property | the same grammar as an object field's: property names, `*` and field kinds, a repeater among them |
| `groups` | none | labelled sections of a row's fields |

The nested fields are judged against `model` by the rules of an object field
(`UI_FIELD_UNKNOWN_PROPERTY`, `UI_FIELD_UNSUPPORTED`,
`UI_FIELD_REQUIRED_NOT_ENTERED`, `UI_FIELD_DUPLICATE`, `UI_FIELD_GROUP_*`), and
a nested field kind's fit rules fire against `model`; `values` in them is the
row's record. A row holds no file (`SCHEMA_NOT_SERIALIZABLE` at `model`).

`UI_REPEATER_PROPERTY_INVALID` (twin `ERR_UI_REPEATER_PROPERTY_INVALID`) is
raised for a property that is neither an array whose `items` are objects nor an
object with no `properties` whose `additionalProperties` are objects, and
`UI_FIELD_MODEL_MISMATCH` when `model` does not fit the records, by the object
field's rule applied to `items` or `additionalProperties`. A property or a row
naming a shape is read through it. A shape that repeats itself — a rule
whose `children` are rules — is a repeater's rows as well: its rows are read
through the reference the shape is closed with, and a nested repeater over
`children` enters the same shape a level down.

What a person does, and what is sent:

- **A list's rows** are added, removed and moved one place earlier or later,
  and the list is sent in the order of its rows. A map's rows are the same, with
  the order of the keys in the object sent, and each row also enters its key.
- **A key** is typed text, checked against the model's `propertyNames` where it
  declares them, at the row. An empty or a repeated key is refused in the browser
  at the field, with the keyed texts `emptyKey` and `duplicateKey`, and nothing
  is sent.
- **Each row is sent whole**: its nested fields' values over every member of the
  row no nested field enters, which is kept exactly as it was read — so a record
  edited below the depth the form draws is never cut down. A nested field left
  empty is left out of its row, and a list or map with no rows out of the record.
  An edit of a stored record sends the merge patch of the changed members like
  any other: a list whole, a map by the rows and members that changed.
- **A 400 issue** lands at `/body/<property>/<index or key>/<rest>`: on the
  nested field `<rest>` names, as deep as it goes, through nested repeaters; on the
  row where no nested field is named, on the field itself where no row is held
  (`conformance/issue-landing.json`). A place is the property, the row — its
  index, or its key as typed — and the nested field's path, `/`-joined.
- **Each row is a group a screen reader names**: by its key once one is typed on a
  map, else by its position counting from 1, with the keyed texts `entryKeyed`
  and `entryNumbered`. A finding on the row describes the row's key box, or the
  row itself on a list.
- **Placed [inline](listing-layouts.md#editing-in-place)**, the field is a button
  showing the value as a summary that opens the rows in a popover, and sends when it closes
  holding a value its model accepts.

The browser holds the rows to the keywords of the interpreted profile
([`Ui.Match`](conditions.md)) and leaves every other — `if` / `then` / `else`,
`oneOf`, `dependentRequired` — to the server, whose 400 lands as above. The
rows of the whole field are `conformance/repeater.json`.

## `Ui.UnionField`

`Ui.UnionField` enters a property holding one of several record shapes, told apart
by one member: a chooser of the shapes, then the chosen one's fields.

```yaml
kind: Telo.JsonSchema
metadata: { name: EmailChannel }
schema:
  type: object
  title: E-mail
  additionalProperties: false
  required: [type, to]
  properties: { type: { const: email }, to: { type: string, title: Address } }
---
kind: Ui.Form
model: !ref AlertRoute   # channel: anyOf [EmailChannel, WebhookChannel]
fields:
  - name
  - kind: Ui.UnionField
    property: channel
    discriminator: type
    variants:
      email: { model: !ref EmailChannel }
      webhook:
        model: !ref WebhookChannel
        label: Web address
        groups: [{ name: request, label: Request }]
        fields:
          - { kind: Ui.InputField, property: url, group: request }
          - { kind: Ui.KeyValueField, property: headers, group: request }
```

| Key | | |
| --- | --- | --- |
| `property`, `group`, `visible` | | as on every field |
| `discriminator` | required | the member of the record the chooser writes |
| `variants` | required | a map from the discriminator's value to a variant, listed by the chooser in the written order |
| `variants.<key>.model` | required | the shape of the variant, which fixes the discriminator to `<key>` by a `const` or a one-value `enum`; it holds no file |
| `variants.<key>.label` | the model's `title`, else `<key>` | what the chooser names it |
| `variants.<key>.fields` | every property a control can enter, but the discriminator | the variant's fields, as a form's; the discriminator is never listed |
| `variants.<key>.groups` | none | sections of the variant's fields |

The chosen variant alone is checked and sent, whole, with its discriminator.
What each variant held is kept while another is chosen, until the form is reset.
A condition of a variant's field reads that variant's record as `values`, the
discriminator included.

Choosing "None" leaves the property out, and removes a stored one (`null` in a
merge patch); a property the model requires is then refused. Switching the
variant of a stored record removes the members of the old one. A stored record is
matched to a variant by its discriminator alone: one the form offers no variant
for, or one with no discriminator, is shown read-only and saved unchanged, as any
[held value](#unions-and-held-values) is. Members of the stored variant no field
enters are sent back as read.

A union field is entered on a form, a prompt, a repeater's row, an object field
and [inline](listing-layouts.md#editing-in-place) alike. A server's issue naming
a member of a variant lands on that nested field, and one naming the
discriminator on the union field.

`UI_UNION_VARIANT_MISMATCH` (twin `ERR_UI_UNION_VARIANT_MISMATCH`) is raised at
`variants.<key>` for a model that does not fix the discriminator to `<key>`.

`UI_FIELD_MODEL_MISMATCH` (twin `ERR_UI_FIELD_MODEL_MISMATCH`) is raised there
for a variant the property cannot hold: the property holds no object (text, or a
union of text and `null`), or its own keywords or every alternative of its
`anyOf` or `oneOf` refuse the variant's model by the
[object field](#uiobjectfield)'s rule, a required discriminator aside. So a
`pager` variant over a property allowing an e-mail and a webhook shape is
refused, however open the two are, since each fixes `type` to another value.
Only a definite misfit is reported: `{ type: object }`, a shape reached through
`allOf` or `if`, and a union nested inside an alternative admit any variant.

Each variant's `fields` and `groups` are refused by the codes of an
[object field](#uiobjectfield). The rows of the whole field are
`conformance/union.json`.

## Key–value fields

`Ui.KeyValueField` enters a map property — an object with no `properties` and
an `additionalProperties` schema — as rows of a typed key and a value: a rule's
`labels` and `annotations`, headers, settings.

```yaml
kind: Ui.Form
model: !ref Rule
fields:
  - name
  - { kind: Ui.KeyValueField, property: labels }
  - { kind: Ui.KeyValueField, property: annotations, group: more }
```

| Key | | |
| --- | --- | --- |
| `property`, `group`, `visible` | | as on every field |
| `control` | `auto` | the control of each value, a `Ui.Control` judged by `Ui.controlFits` against the `additionalProperties` schema |

A bare name, and `*`, never enter a map: an object property with no field is
`UI_FIELD_UNSUPPORTED`. The key is typed text, checked against the model's
`propertyNames` where it declares them. A repeated or empty key is refused in
the browser, with the keyed texts `duplicateKey` and `emptyKey`; the row's
parts are named by `entryKey` and `entryValue`, and the buttons `addEntry` and
`removeEntry`. An emptied map is left out of the record sent, and rows keep the
order they were added in. The field is entered on a form, a prompt and an
[object field](#uiobjectfield) alike, and [inline](listing-layouts.md#editing-in-place)
in a popover, where a removed entry is sent as `null` (`{ "labels": { "b": null } }`).

`UI_KEY_VALUE_PROPERTY_INVALID` (twin `ERR_UI_KEY_VALUE_PROPERTY_INVALID`) is
raised for a property that is no such map — a scalar, an object with fixed
`properties`, a map whose `additionalProperties` is a boolean — and
`UI_FIELD_CONTROL_UNSUPPORTED` when `control` does not fit the value schema, so
a map of objects is refused until its values are entered by a field of their
own.

## `Ui.FileField`

`Ui.FileField` enters files: one into a property typed as a byte stream
(`x-telo-type: { name: Telo.Stream, of: Telo.Bytes }`), several into an `array`
whose `items` are one. The model decides how many — a list's `minItems`,
`maxItems` and `required` are its validation, as for every list field — and the
field adds the look and the checks the browser makes before anything is sent.

```yaml
kind: Telo.JsonSchema
metadata: { name: ImportRequest }
schema:
  type: object
  required: [files, plan]
  properties:
    files:
      type: array
      title: CSV files
      minItems: 1
      maxItems: 5
      items: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    plan: { type: string, title: Plan, enum: [free, pro, team] }
---
kind: Ui.Form
model: !ref ImportRequest
fields:
  - { kind: Ui.FileField, property: files, display: dropzone, mediaTypes: [text/csv], maxBytes: 1048576 }
  - plan
onSubmit:
  mutation: !ref importMutation
  inputs: { files: !cel "values.files", plan: !cel "values.plan" }
```

| Key | | |
| --- | --- | --- |
| `property`, `group`, `visible` | | as on every field |
| `display` | `button` | `button`, a button opening the picker, or `dropzone`, an area files are dropped on that opens the picker when pressed |
| `mediaTypes` | any | the media types a file may have — `text/csv`, `image/*`, `*/*` — each a lower-case media type, never an extension (`.csv` is `SCHEMA_VIOLATION`) |
| `maxBytes` | any | the largest file taken, in bytes |

A file's media type is worked out by Telo, not taken from the browser alone:
the type its extension maps to in `conformance/file-extensions.json`, else the
type the browser reports, else none — and a file with none is taken, the
server judging. So a `.csv` a platform reports as a spreadsheet, or as nothing,
is `text/csv` everywhere, and is sent as `text/csv`. The picker opens filtered
to the media types and every extension the table maps to them, unfiltered when
an entry maps to none.

Each file picked or dropped is checked in order — `mediaTypes`, then
`maxBytes`, the first failure reported — and one that fails never enters the
value. A list takes passing files until its `maxItems`, refusing the rest under
one `maxItems` finding; a single file is replaced by a passing pick, and a
failing file or several at once leave the one held, the latter with the
`maxItems` finding at limit 1. The refusals are drawn under the field after the
model's own findings, worded by the validation texts `mediaTypes`, `maxBytes`
and `maxItems`, until the field's next pick, drop or removal or until the
form's values are replaced; they never block a submit. The whole rule is pinned
by `conformance/file-admission.json`.

Files dropped anywhere on the page go to a file field too: the one focused or
used last of the topmost layer — an open prompt's before the page's — else its
first, which shows `fileDrop` / `fileDropMultiple` while files are dragged over
the window. The field is placed on a form and a prompt alike, and its picker
button, dropzone and drop mark are named by the texts `fileChoose` /
`fileChooseMultiple`, `fileDrop` / `fileDropMultiple` and each chosen file's
remove button by `fileRemove`.

`mediaTypes` and `maxBytes` are checked in the browser only. The route's
`maxBodyBytes` and its decoder's `maxPartBytes` / `maxTotalBytes` are set by
hand at least as high, and the part names it selects are the model's property
names ([the mutation contract](mutation-contract.md#files)).

A bare name, `*` and `Ui.InputField` never enter a file: a bare name over one is
`UI_FIELD_UNSUPPORTED`, an input field `UI_FIELD_CONTROL_UNSUPPORTED`. A file
field over any other property — in a form, a prompt or an object field — is
`UI_FILE_PROPERTY_INVALID` (twin `ERR_UI_FILE_PROPERTY_INVALID`). A file sits
only at the top of a record that is sent: an object field's `model` holding one
is `SCHEMA_NOT_SERIALIZABLE` ([`Ui.ObjectField`](#uiobjectfield)). A file is
never kept, so `state.fields` may not name one ([kept values](#kept-values));
an `autosave` sending one is refused, and a record editor's `model` holding one
is `UI_WRITE_SHAPE_MISMATCH` whatever its collection's write shapes declare
([`Ui.Form`](form.md#refused)) — a record editor sends JSON, so send files
through a mutation.

## Unions and held values

A property typed as a union (`anyOf`, no `type`) with exactly one branch a
control fits is entered through that branch: `Ui.controlFits` judges the union
as the one branch that fits, and a bare name, `*` and `Ui.InputField` enter it.
Two scalar branches still do not fit (`UI_FIELD_UNSUPPORTED`), as nothing says
which the person means. A key–value field whose values are such a union — an
annotation that is text or an object — fits the same way.

A stored value of another branch is never destroyed. The field draws it
read-only (the `held-value` part, with a `removeEntry` button), sends it
unchanged, and still holds it to the model. It is removed — and the property
left out — only by the person pressing that button, after which the entered
branch's control takes its place, and a value typed there replaces it
(`conformance/held-values.json`).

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
| `endpoint` | required | the [`Ui.CollectionEndpoint`](collection-endpoint.md) read: its collection is what the list request is held to, its `basePath` the URL |
| `filters` | none | property → a fixed value or a path into `values` or the page's [`params`](page.md#params): equalities sent with every request, each a filter the collection accepts with `eq` and typed against its model property — a key the model does not declare is refused by `telo check` (`SCHEMA_VIOLATION`) and when the endpoint is first read (`ERR_UI_SOURCE_FILTER_UNKNOWN_PROPERTY`) |
| `search` | the collection's | `{ property, operator }`: the filter what the viewer types is sent as. Omitted, the text is sent as `search=<text>` where the collection declares `query.search`; with neither, no search input is drawn |
| `pageSize` | `25` | options per request, sent as `limit` |

```yaml
kind: Ui.CollectionOptions
metadata: { name: people }
model: !ref Person
value: !path "row.id"
label: !cel "row.name"
hint: !cel "row.team"
endpoint: !ref peopleEndpoint
filters: { team: !cel "values.team" }
search: { property: name, operator: contains }
```

A form field over a property with a relation needs no option source of its
own: the [source's relation](collection-source.md#relations) is
one, and a picker over it is derived ([`Ui.Form`](form.md#related-records)).

### Options from a route

`Ui.EndpointOptions` reads them from a route of your own, for values no
collection holds: the distinct values of a column, a search service's matches.

| Key | | |
| --- | --- | --- |
| `url` | required | a [request target](nodes.md#addresses), over the page's `params`, the form's `values` and the `query` declared here |
| `query` | none | the [query parameters](conditions.md#query-parameters) of the page `url` reads, as `query` |
| `pageSize` | `25` | options per request, 1 to 100, sent as `limit` |

```yaml
kind: Ui.PickerField
property: region
options:
  kind: Ui.EndpointOptions
  model: { kind: Telo.JsonSchema, schema: { type: object, required: [value], properties: { value: { type: string } } } }
  value: !path "row.value"
  label: !cel "row.value"
  query: { from: { type: string }, to: { type: string } }
  url: { path: /api/regions, queryParams: { from: !cel "query.from", to: !cel "query.to" } }
```

| Request | Answer |
| --- | --- |
| `GET <url>` with `search` — what the viewer typed, left out while nothing is —, `limit`, and `cursor` for a page after the first | `{ "choices": [<a record of model>], "next": <the next page's cursor, or null> }` |

`search`, `limit` and `cursor` are the field's own, so a `url` writing one is
`UI_OPTION_PARAMETER_RESERVED`. An answer may hold no choice and still name a
`next`: it is read on, five times in a row at most, then when the viewer asks. No
label is ever asked for: a chosen value no page held is labelled by `label` over a
record holding only that value, and stays chosen.

### How options are read

- Options are read page by page by `next` as the list scrolls, at most one page
  per scroll.
- A search is sent after the typing pause a filter bar's `apply: typing` uses,
  or at once on Enter; an answer to an older search is discarded.
- In a box of chips, Enter after typing adds the first option whose label or hint contains the text,
  ignoring case, unless it is chosen already; any other option the source answers is reached with the
  arrow keys or the pointer, and Enter with none highlighted adds nothing and submits nothing.
- A chosen value of a collection with no label in hand — an edit's record, a model default, a
  kept value — is labelled by one request filtering `value` with `in`, in
  batches of `pageSize`; a value the request does not return is dropped.
  A write under the collection's path, and the field shown again after being
  hidden, look every chosen value up again.
- While a filter it reads holds nothing, a collection's source reads nothing and offers
  nothing. When one changes, it reads again from its first page, and the chosen
  values are held to it by the same `in` lookup: values still offered are kept,
  the rest dropped.
- Where a read of the same options fails, those drawn stay, and so do the labels of
  the chosen values. After a 401, 403, 404 or 410 both go until an answer comes,
  whatever fails in between; so do the options where a search or a filter had
  changed, since they answered another question. A chosen value is never dropped by
  a failure: with no label it is shown as itself. A lookup that failed is made again
  when the filters change, at the next write under the path, or when the field is
  shown again.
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

- `fields` lists the properties kept; omitted, every property a field shows.
  A property that is never kept — a file, a list of files, a
  [password](#passwords), a property the model marks `writeOnly: true` — is left
  out of an omitted `fields`, and
  naming one in `fields` is `UI_STATE_FIELD_NOT_KEPT` (twin
  `ERR_UI_STATE_FIELD_NOT_KEPT`). Only values are kept, and `initialValues`
  never holds a file.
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
| `UI_FIELD_CONTROL_UNSUPPORTED` | input, choice and key–value fields | the control does not fit the property, or the map's values |
| `UI_FIELD_BLANK_UNSUPPORTED` | input fields | `allowBlank` over a property the empty text cannot be entered in |
| `UI_FIELD_OPTION_VALUE_MISMATCH` | choice and picker fields | the source's `value` type is not the property's (or its items') |
| `UI_DATE_RANGE_PROPERTY_INVALID` | date range | the property is not an object of exactly `from` / `to`, both `format: date` or both `format: date-time` |
| `UI_DATE_RANGE_DEFAULT_CONFLICT` | date range | the field's `default` beside a model `default` on the property |
| `UI_DATE_RANGE_PRESET_UNKNOWN` | date range | `default` names no preset its `presets` hold, or it names no `presets` |
| `UI_DATE_RANGE_DEFAULT_UNAVAILABLE` | date range | `default` names a preset with an open end beside `maximumLength` |
| `UI_DATE_RANGE_PRESET_FINER_THAN_DAY` | date range | its `presets` hold one of minutes or hours, and the property holds dates |
| `UI_FIELD_VALUE_MODEL_MISMATCH` | parsed text | the property is not a reference to the shape `valueModel` names |
| `UI_KEY_VALUE_PROPERTY_INVALID` | key–value field | the property is not a map: an object with no `properties` and an `additionalProperties` schema |
| `UI_FIELD_MODEL_MISMATCH` | object, repeater and union fields | the property is not an object, or `model` does not fit it — a repeater's, the records of the list or the map; a union field's variant, no shape the property allows |
| `UI_REPEATER_PROPERTY_INVALID` | repeater field | the property is neither a list of records nor a map of them |
| `UI_UNION_VARIANT_MISMATCH` | union field | a variant's `model` does not fix the discriminator to the variant's key |
| `UI_FILE_PROPERTY_INVALID` | file field | the property is neither a byte stream nor a list of them |
| `UI_OPTION_SEARCH_NOT_ACCEPTED` | collection options | a written `search` is not a filter pair the endpoint's collection declares |
| `UI_OPTION_VALUE_NOT_FILTERABLE` | collection options | `value` is not `row.<property>` for a property the collection declares with `in` |
| `UI_SOURCE_FILTER_NOT_ACCEPTED` | collection options | a `filters` key names a property the collection does not accept with `eq` |
| `UI_OPTION_PARAMETER_RESERVED` | endpoint options | `url` writes `search`, `limit` or `cursor`, which the field sends itself |

The form and prompt rules are listed on [`Ui.Form`](form.md#refused); a prompt
is judged by them as a form is, and an object field's nested fields by the same
rules over its `model`. Each has its `ERR_` twin, raised when the form,
the prompt or the option source is first read.

## What a renderer receives

A field is its kind's spec, tagged on `type`, `group` and `visible` present when
declared. Every field carries `label` (a text record — the property's `title`,
else its name) and `description` (the property's `description` as a text record,
drawn as a hint under the control, or `null`); every field but `parsedText` and `keyValue` carries `labels`, the label of each
value an enumeration of the property offers (`[{ value, label }]` — a `const`
branch's `title`, else the value itself; `[]` when the property is no
enumeration):

| `type` | Members |
| --- | --- |
| `input` | `property`, `label`, `description`, `labels`, `control` |
| `choice` | `property`, `label`, `description`, `labels`, `control`, `options` |
| `picker` | `property`, `label`, `description`, `labels`, `options`, `surface` (an overlay spec) |
| `dateRange` | `property`, `label`, `description`, `labels`, `presets`, `default`, `maximumLength?`, `warnLongerThan?`, `weekNumbers`, `timeZone?`, `surface` (an overlay spec) |
| `parsedText` | `property`, `label`, `description`, `parse`, `format` (each an [address](nodes.md#addresses) with its parameters) — drawn with the text control |
| `object` | `property`, `label`, `description`, `labels`, `model` (the closed schema), `fields`, `groups` — the nested fields, concrete, drawn as a fieldset |
| `repeater` | `property`, `label`, `description`, `labels`, `keyed` (`true` for a map, derived from the model, never written), `model` (the closed schema of one row), `fields`, `groups`, `present` — the nested fields, concrete, drawn once per row |
| `union` | `property`, `label`, `description`, `labels`, `discriminator`, `variants` (`[{ value, label, model, fields, groups }]` in the written order, `model` the closed schema, `fields` concrete), `present` |
| `keyValue` | `property`, `label`, `description`, `control` — drawn from the existing controls, one row per entry |
| `file` | `property`, `label`, `description`, `labels`, `display`, `multiple` (`true` for a list property, derived from the model, never written), `mediaTypes` and `maxBytes` (`null` where the field sets none) — drawn with the file control |

A date range's `presets` is the [presets as a renderer receives them](date-range-presets.md#what-a-renderer-receives),
or `null` when it names none, and `default` the field's own, `null` when it
writes none. The two dates a viewer types are the property's `from` and `to`.
See [Texts and translation](texts.md#what-a-renderer-receives).

An option source is `{ type: collection, schema, value, label, hint?, to?,
basePath, filters, pageSize, search? }`, `value` a `{ root, path }` and the rest [delegated values](conditions.md#what-a-renderer-receives), `to` a [`Ui.DestinationSpec`](presses.md#what-a-renderer-receives) and `basePath` the endpoint's literal path or its [template](collection-endpoint.md#a-templated-base-path). `search` is absent when nothing is searched, `{ type: filter, property, operator }` for a written pair — sent as `<property>.<operator>=<text>` — and `{ type: text }` where the collection declares `query.search`, the text sent as `search=<text>`. The form node carries `groups` (empty when none) and `state` — `{ key?, address,
store, fields }`, `store` `{ type: memory }` when none is named; a call's prompt
spec carries `groups` alone.

`options` is an option source's spec, tagged on `type`: `collection` with
`schema`, `value`, `label`, `hint?`, `to?`, `basePath`, `filters`, `pageSize` and
`search?`, or `endpoint` with the same first five, `query`, `url` and `pageSize`.
