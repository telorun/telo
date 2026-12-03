---
status: draft
priority: medium
depends-on: []
packages: [analyzer/nodejs, kernel/nodejs, modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, examples/ui-showcase, apps/hub, apps/authoring-agent, docs]
refinement: not-started
---

# Editing a value where it is shown

## Problem

Changing one value of a record means opening its edit page. Marking a task done, moving a status, rating an item or reassigning a row is: press the row's edit button, find the field, change it, submit, close. A listing can show a boolean as text but not as a checkbox the viewer ticks.

Home Assistant's tile card takes `features:` — a toggle, a slider, a select — that act on the entity in place, and every data grid marks a column editable. A Telo listing should offer the same, with what a control may edit still judged before the app runs.

## Constraints

None.

## Surface

**Added**

- `field` — key on a `Ui.TableLayout` column: a property name or a `Ui.Field` kind; the cell is drawn as that field's control.
- `fields` — key on `Ui.ListLayout`, `Ui.CardLayout`, `Ui.BoardLayout`, `Ui.CalendarLayout`, `Ui.TimelineLayout`, `Ui.TreeLayout` and `Ui.ComponentLayout`: a list of property names and `Ui.Field` kinds, drawn in each record's actions before its row actions.
- `Ui.InlineEdit` — exported named shape of one inline field (a property name or a `Ui.Field` reference), behind every `fields` entry and a column's `field`.
- `inputs` object form on `x-telo-ref` — a map from input member to where the slot's call takes it: a Relative JSON Pointer from the slot's value, or `{ input: <JSON Pointer> }`, a member of the inputs the declaring resource is itself called with.
- `resolveInputs` — key on an `x-telo-referrer-rules` entry: JSON Pointers into the inputs the slot reaching the resource passes, bound as `inputs`.
- `X_TELO_REF_INVALID_INPUTS` (twin `ERR_X_TELO_REF_INVALID_INPUTS`) — a malformed `inputs` location, or an `input` member the kind's `inputType` does not declare.
- `UI_COLUMN_FIELD_VALUE_MISMATCH` (twin `ERR_UI_COLUMN_FIELD_VALUE_MISMATCH`) — a column with `field` whose `value` is not exactly `row.<the field's property>`.
- Styling part `inline-edit`, carrying `data-pending` and `data-invalid`.
- Keyed texts `inlineSaving` and `inlineFailed` in `Ui.Translations` and its fourteen translations.
- Wire: `field` on a table column spec and `fields` on each of the seven layout specs, each entry a field spec; `[]` and absent when none is written.

**Changed**

- `referrer` on an `x-telo-referrer-rules` entry — may be omitted beside `resolveInputs`.
- `actions` — member of a record in the layout contract `ui_react_layouts-2`: also holds the record's inline fields, ahead of its row actions; `null` only when there is neither.
- `UI_WRITE_UNDECLARED`, `UI_WRITE_SHAPE_MISMATCH` — also reported for a layout's inline fields.
- `UI_FIELD_DUPLICATE` — also reported for two inline fields of one layout entering one property.
- `UI_FIELD_GROUP_UNKNOWN` — also reported for an inline field with a `group`, since a layout declares no groups.
- The referrer rules of `Ui.InputField`, `Ui.ChoiceField`, `Ui.PickerField` and `Ui.DateRangeField` — one rule per code over `inputs.model` instead of a pair filtered on `Self.Form` / `Self.Prompt`; codes unchanged.

**Removed**

- None.

## Solution

**Editability is declared where the control is drawn.** A table column says `field: blocked`, and its cell is a checkbox. A layout whose record is a free node tree has no column to mark, so it takes `fields: [blocked, assigneeEmail]`. An entry is a property name, which is exactly `{ kind: Ui.InputField, property: <name> }`, or any field kind: a select over an option source, a picker of related records. A relation property named bare is entered with a picker from the listing's presentation, as on a form. Both keys are the one shape `Ui.InlineEdit`, which binds the field's `values` to the row.

**Drawn inside the record's actions.** In every layout but the table, the renderer draws a record's inline fields inside the `actions` element it already hands each record, ahead of the row actions; `rowActionsDisplay` folds only the row actions into a menu, never a field. A component of `Ui.ComponentLayout` already places `actions`, so it gains inline fields with no rebuild: the layout contract stays `ui_react_layouts-2`, whose growth rule admits this because nothing a component reads or must do changes.

**Judged against what the collection accepts.** An inline field writes through the listing's collection's `schemas.update`. A collection declaring none is `UI_WRITE_UNDECLARED`; a property it does not declare, or declares with another type than the listing's `model`, is `UI_WRITE_SHAPE_MISMATCH` — the codes a form's write already uses. The key is judged like every property, so it is refused exactly where `schemas.update` omits it. A column's `field` must enter the property its `value` shows (`UI_COLUMN_FIELD_VALUE_MISMATCH`); a column with `to` or `cell` takes no `field` (`SCHEMA_VIOLATION`); a field's `group` is `UI_FIELD_GROUP_UNKNOWN`.

**Each field kind judges its own fit, whoever invokes it.** A field's fit depends only on the `model` it is invoked with, but today each field kind's rules name its owner (`referrer: Self.Form`, `Self.Prompt`) and read the owner's `/model` — and a layout holds no model; the listing does. So the analyzer gains a generic capability, and `ui` adopts it:

- A `use: call` slot may declare what its call passes, as the object form of `x-telo-ref.inputs`: each input member mapped to a location in the declaring resource (a Relative JSON Pointer that may continue past reference slots, as a rule's `resolve:` does), or to `{ input: <pointer> }`, a member of the inputs the declaring resource is itself called with — resolved at each of its call sites through that site's `inputs`, at any depth of forwarding. The existing pointer form (the sibling holding an authored argument map) keeps its meaning.
- A referrer rule with `resolveInputs: [<pointer>…]` binds `inputs` to what the slot reaching the resource passes, each pointer resolved one level as `resolve:` resolves. Without `referrer:` it judges every referrer whose slot passes the named members; each distinct resolved binding is judged once, reported at the referrer's slot, naming the call that supplied the input. A slot passing nothing the rule resolves, or a forwarding cycle, skips the rule (`REFERRER_RULE_SKIPPED`, information); misuse is `REFERRER_RULE_INVALID`.
- `Ui.Form.fields` and `Ui.Prompt.fields` declare `inputs: { model: <the owner's model> }`; `Ui.Listing.layout` and `compact` declare `inputs: { model, collection: <the presentation's source collection> }`; `Ui.InlineEdit` declares `inputs: { model: { input: /collection/schemas/update } }`.
- The four field kinds of `ui` state each rule once, over `inputs.model`. A field kind of another module does the same once and is judged in a form, a prompt and a layout with no change to `ui`; one still filtering on `Self.Form` / `Self.Prompt` is judged in a layout only at run time.

At run time the layout invokes each inline field with `{ model: <the collection's update shape> }` and raises `ERR_<code>` for its problems, as a form does, and raises the `ERR_UI_WRITE_*` twins itself.

**What it sends.** `PATCH <basePath>/<key value>` with a merge-patch body (`application/merge-patch+json`, as a form's edit) of one member, `{ <property>: <value> }`, an emptied field as `null`. There is no read first, and nothing the list did not select can be cleared. It carries `If-Match` under the page-wide validator rule — when something on the page read that record's own address — and not otherwise: the list's rows carry no validator. The answer replaces the row, and `<basePath>` and `<basePath>/<key value>` are announced as after any write.

**When it sends.** A field drawn by a control reporting `onCommit` in the controls contract sends on commit — Enter or leaving a text box, letting go of a slider — with Escape reverting; a field drawn by any other control sends on change. No control is added to the contract; each is drawn with its field's label as its accessible name and, in a table, without a visible label beside the column header.

**While pending** the control shows the entered value, busy and disabled. **On failure** it reverts: a 400 issue whose pointer names the property is drawn on the control, a `412` re-reads the listing and says the record changed, anything else is drawn as the row's failure, as a row action's is.

**Per row.** The field's `visible` condition is read over the row as `values`; where it does not hold, a table cell draws the value read-only and a record's actions leave the field out.

**Controls and themes.** Inline controls carry the `inline-edit` part; `UiReactConformance.CheckTheme` gains a scene drawing each inline control, so every theme is held to them. A layout vector pins that a component placing `actions` draws the inline control before the row actions.

**Before / after.** Before, marking a task blocked is four presses through its edit page. After, `field: blocked` on the column draws a checkbox in every row, and ticking one sends `PATCH /api/tasks/7` with `{ "blocked": true }`.

## Examples

### The collection an inline field writes to

Nothing here is new: an inline field writes through the update shape the collection already declares for its edit page. The tasks below are the showcase's.

```yaml
kind: Telo.JsonSchema
metadata: { name: TaskDraft }
schema:
  type: object
  additionalProperties: false
  required: [title, projectCode]
  properties:
    title: { type: string, title: Task, minLength: 1, maxLength: 80 }
    projectCode: { type: string, title: Project, pattern: "^[A-Z]{2,4}-[0-9]+$" }
    assigneeEmail: { type: string, title: Assignee }
    status:
      type: string
      title: Status
      enum: [todo, doing, review, done]
      oneOf:
        - { const: todo, title: To do }
        - { const: doing, title: In progress }
        - { const: review, title: In review }
        - { const: done, title: Finished }
      default: todo
    priority: { type: integer, title: Priority, minimum: 1, maximum: 5, default: 3 }
    dueOn: { type: string, title: Due, format: date }
    blocked: { type: boolean, title: Blocked, default: false }
---
# What a PATCH is held to once merged: the columns that may not be null.
kind: Telo.JsonSchema
metadata: { name: TaskEdit }
extends: TaskDraft
schema: { type: object, required: [status, priority, blocked] }
---
kind: Telo.JsonSchema
metadata: { name: Task }
extends: TaskEdit
schema: { type: object, required: [id], properties: { id: { type: integer } } }
---
kind: Crud.Collection
metadata: { name: tasks }
model: !ref Task
table: !ref tasksTable
schemas: { list: !ref Task, create: !ref TaskDraft, update: !ref TaskEdit }
query:
  filters:
    - { property: status, operator: eq }
    - { property: assigneeEmail, operator: eq }
  sort: [{ property: title }, { property: priority }, { property: dueOn }]
---
kind: CrudUi.CollectionSource
metadata: { name: tasksSource }
collection: !ref tasks
basePath: /api/tasks
---
kind: Ui.CollectionPresentation
metadata: { name: tasksPresentation }
source: !ref tasksSource
---
# The active team, searched by name; the assignee is stored by e-mail.
kind: Ui.CollectionOptions
metadata: { name: teamOptions }
model: !ref Person
value: !path "row.email"
label: !cel "row.name"
source: !ref peopleSource
filters: { active: true }
search: { property: name, operator: contains }
```

### A task table edited in place, a list below the breakpoint

Every kind of control in one table: a select, a slider that stops being editable once the task is done, a picker of people in a popover, a date and a checkbox. On a phone the same listing is a list, each record carrying its checkbox and its assignee beside its edit button.

```yaml
kind: Ui.Listing
metadata: { name: taskTable }
presentation: !ref tasksPresentation
model: !ref Task
edit:
  to:
    kind: Ui.OpenPage
    page: !ref taskPage
    pathParams: { id: !cel "row.id" }
layout:
  kind: Ui.TableLayout
  columns:
    # Read-only, a link to the task's page.
    - value: !cel "row.title"
      to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
    # Sent when an option is chosen.
    - value: !cel "row.status"
      field: { kind: Ui.InputField, property: status, control: select }
    # Sent when the slider is let go; drawn as text in a finished task's row.
    - value: !cel "row.priority"
      field:
        kind: Ui.InputField
        property: priority
        control: slider
        visible: !cel "values.status != 'done'"
    # Sent when a person is picked; the cell shows the person's name.
    - value: !cel "row.assigneeEmail"
      field:
        kind: Ui.PickerField
        property: assigneeEmail
        options: !ref teamOptions
        surface: { kind: Ui.Popover, side: bottom, align: start }
    # A date box: sent on Enter or when it loses focus, Escape reverts.
    - { value: !cel "row.dueOn", field: dueOn }
    # A checkbox, sent when ticked.
    - { value: !cel "row.blocked", field: blocked }
compact:
  kind: Ui.ListLayout
  content:
    type: stack
    children:
      - { type: value, value: !cel "row.title" }
      - { type: value, value: !cel "row.dueOn", style: muted }
  fields:
    - blocked
    - { kind: Ui.PickerField, property: assigneeEmail, options: !ref teamOptions }
```

Ticking `blocked` on task 7 sends `PATCH /api/tasks/7` with `{ "blocked": true }`; picking Ada sends `{ "assigneeEmail": "ada@acme.test" }`. Every listing over `/api/tasks` on the page reads again.

### A board whose cards are assigned in place

The board moves a card between statuses with its own `move` — a status is the column, so it is not also an inline field. Each card carries the fields that are not its column.

```yaml
kind: Ui.Listing
metadata: { name: taskBoard }
presentation: !ref tasksPresentation
model: !ref Task
pageSize: 10
layout:
  kind: Ui.BoardLayout
  groups: { property: status }
  content:
    type: stack
    children:
      - { type: value, value: !cel "row.title" }
      - { type: value, value: !cel "row.projectCode", style: muted }
  fields:
    - { kind: Ui.PickerField, property: assigneeEmail, options: !ref teamOptions, surface: { kind: Ui.Popover } }
    - { kind: Ui.InputField, property: priority, control: slider }
    - blocked
  move:
    mutation:
      kind: Ui.Mutation
      inputModel: !ref TaskMove
      method: PATCH
      url: { path: "/api/tasks/{id}", pathParams: { id: !cel "input.id" } }
    inputs: { id: !cel "row.id", status: !cel "to.status" }
---
kind: Telo.JsonSchema
metadata: { name: TaskMove }
schema:
  type: object
  additionalProperties: false
  required: [id, status]
  properties:
    id: { type: integer }
    status: { type: string, enum: [todo, doing, review, done] }
```

### A component layout, unchanged

The component was built against `ui_react_layouts-2` before this change and places `record.actions` where its records show their buttons. Writing `fields:` is all it takes: the checkbox and the picker arrive inside that element, before the row actions, with no rebuild.

```yaml
kind: Ui.Listing
metadata: { name: sprintStrip }
presentation: !ref tasksPresentation
model: !ref Task
layout:
  kind: Ui.ComponentLayout
  component: !ref Widgets.sprintStrip
  props: { title: !cel "row.title", due: !cel "row.dueOn" }
  fields:
    - blocked
    - { kind: Ui.PickerField, property: assigneeEmail, options: !ref teamOptions }
```

### A field kind of another module

A star rating, shipped by a library that imports `ui`. Its rule is written once, over the model it is invoked with, so it is judged in a form, a prompt and any layout's inline fields alike; before this change it was filtered on `Ui.Form` and read the form's `/model`, which left it unjudged everywhere else.

```yaml
kind: Telo.Library
metadata:
  name: Stars
  version: 1.1.0
  description: >-
    A star rating for forms and listings: a bounded number entered by
    pressing one of a row of stars.
imports:
  Ui: oci://ghcr.io/telorun/ui@0.18.0
exports:
  kinds: [Rating]
---
kind: Telo.Definition
metadata:
  name: Rating
  description: >-
    Enters a number with a declared minimum and maximum as a row of stars.
    A property without both bounds is refused before the app runs.
capability: Telo.Invocable
extends: Ui.Field
controllers: [pkg:telo/local/js?path=./nodejs/stars.mjs&local_path=./nodejs/src/index.ts#Rating]
schema:
  type: object
  additionalProperties: false
  properties: {}
  x-telo-referrer-rules:
    - resolveInputs: [/model]
      condition: !cel >-
        !has(inputs.model.properties) || !(self.property in inputs.model.properties)
        || Ui.controlFits('slider', inputs.model.properties[self.property], null)
      code: STARS_RATING_UNBOUNDED
      message: rates a property that is not a number declaring `minimum` and `maximum`.
```

Placed inline, it is judged against the tasks' update shape:

```yaml
kind: Ui.Listing
metadata: { name: taskCards }
presentation: !ref tasksPresentation
model: !ref Task
layout:
  kind: Ui.CardLayout
  size: sm
  content: { type: value, value: !cel "row.title" }
  fields:
    - { kind: Stars.Rating, property: priority }
```

### How `ui` wires it

What a module author sees of the new annotation keys, on `ui`'s own kinds. A listing says what it calls its layout with; the inline-field slot forwards the collection's update shape from those inputs as the field's `model`; a form says the same of its own `model`.

```yaml
# Ui.Listing
layout:
  x-telo-ref:
    kind: Self.ListingLayout
    use: call
    inputs: { model: 1/model, collection: 1/presentation/source/collection }
---
# Ui.InlineEdit, the shape behind `field` and `fields`
anyOf:
  - { title: Property, type: string }
  - title: Field
    x-telo-ref:
      kind: Self.Field
      use: call
      inputs: { model: { input: /collection/schemas/update } }
---
# Ui.Form, an item of `fields`
x-telo-ref: { kind: Self.Field, use: call, inputs: { model: 2/model } }
```

### What is refused before the app runs

Each against the tasks above; each also fails a consumer's run with its `ERR_` twin.

```yaml
layout:
  kind: Ui.TableLayout
  columns:
    # UI_WRITE_SHAPE_MISMATCH — TaskEdit declares no `id`.
    - { value: !cel "row.id", field: id }
    # UI_COLUMN_FIELD_VALUE_MISMATCH — the column shows `title` and edits `status`.
    - { value: !cel "row.title", field: status }
    # UI_FIELD_CONTROL_UNSUPPORTED — `toggle` needs a boolean.
    - value: !cel "row.status"
      field: { kind: Ui.InputField, property: status, control: toggle }
    # STARS_RATING_UNBOUNDED — `title` is not a bounded number.
    - value: !cel "row.title"
      field: { kind: Stars.Rating, property: title }
    # UI_FIELD_GROUP_UNKNOWN — a layout declares no groups.
    - value: !cel "row.blocked"
      field: { kind: Ui.InputField, property: blocked, group: flags }
    # SCHEMA_VIOLATION — a column with `to` takes no `field`.
    - value: !cel "row.dueOn"
      to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
      field: dueOn
```

A listing over a collection with no `schemas.update` — a read-only report, say — and any inline field is `UI_WRITE_UNDECLARED`; two entries of one layout entering `blocked` are `UI_FIELD_DUPLICATE`.

## Decisions

- **Marked at the place, not listed elsewhere and matched by expression.** A list of property names apart from the layout needs the layout searched for a cell showing each, and a warning when none does; the column is the only thing that knows where the control is drawn.
- **A layout-level list for node-tree layouts, not a key on the `value` node.** A `value` node is drawn in trees no listing owns — a reader's, an action's answer — where an edit would have no collection to write to and nothing to judge it.
- **Inside the renderer-drawn `actions`, not a new record member.** A `fields` member with a host component to place would be `ui_react_layouts-3`, rebuilding every component, and a component that forgot to place it would drop a declared control where nothing can see it.
- **A rule over the caller's inputs, not rules per owner.** A field kind adding a rule per owner kind grows with every owner of every module and cannot reach an owner it does not import; a rule on the listing cannot judge another module's field kind.
- **The write-shape codes, not a code of its own.** An inline field is one more writer the update shape governs; a second code would name the same fix twice.
- **The field is declared here, not borrowed from an edit form.** A record's edit screen is a page of its own; a cell depending on a form elsewhere would break when that page changes.
- **A one-member `PATCH`.** The row is the list shape, narrower than the record; anything that sends more than the edited property either reads first or clears what the list did not select.
- **No optimistic success.** The control shows the entered value while pending but never as saved; a refusal reverts, so the screen never shows a value the server did not accept.
- **Disabled while pending**, not queued: a queued change would be sent over a row the first change's answer has already replaced.
- **A write that is not a property's value stays an action.** A status transition with its own route is a row action or a board's `move`.

## Verify

- A task table with `field: blocked` draws `blocked` as a checkbox; ticking it sends exactly `PATCH /api/tasks/7` with `{ "blocked": true }` and no `GET`, and every listing over `/api/tasks` reads again.
- A list shape that omits `notes`: after a flip the record still holds its `notes`.
- `fields: [blocked]` on a card layout draws the checkbox among each card's actions, before its row actions; with `rowActionsDisplay: menu` it stays outside the menu.
- A `Ui.ComponentLayout` whose component, built before the change, places only `actions` still starts and draws the inline control before its row actions, and passes the layout vector.
- A 400 with `data.issues` at `/body/blocked` reverts the checkbox and shows the message on it; a 500 reverts and shows the row failure; a `412` reverts and the listing reads again.
- A slider sends once on release, not while dragging; a text input sends on Enter, not per keystroke; Escape reverts without sending.
- A row whose `visible` condition fails draws the value as text.
- `fields: [{ kind: Ui.InputField, property: status, control: toggle }]` on a card layout over a collection whose update shape types `status` as a string is `UI_FIELD_CONTROL_UNSUPPORTED` at that entry.
- A test field kind in another library with one `resolveInputs` rule is judged in a form, a prompt and a layout with no edit to `ui`; one named layout used by two listings reports a misfit once per listing whose update shape it misfits.
- A property `schemas.update` omits — `field: id` over a `Crud.Collection` included — is `UI_WRITE_SHAPE_MISMATCH`; `fields: [blocked]` over a collection with no `schemas.update` is `UI_WRITE_UNDECLARED`; a column showing `row.title` with `field: blocked` is `UI_COLUMN_FIELD_VALUE_MISMATCH`; two entries for one property are `UI_FIELD_DUPLICATE`; an inline field with `group` is `UI_FIELD_GROUP_UNKNOWN` — each refused at the declaring library and failing a consumer's run with the twin.
- An `inputs` location naming an `input` member the kind's `inputType` lacks is `X_TELO_REF_INVALID_INPUTS` at check and `ERR_X_TELO_REF_INVALID_INPUTS` at registration.
- `CheckTheme` passes for both built-in themes with the inline scene.

## Bookkeeping

Docs: `listing-layouts.md`, `field-kinds.md` (a third-party field kind's single rule), `form.md` and `listing.md` code tables; `ui-react` `layouts-abi.md` (the `actions` row, and a line under "How the generation grows") and `styling.md`; `docs/extend/referrer-rules.md` (a `resolveInputs` section) and the `x-telo-ref` reference; the `x-telo-ref` and referrer-rule lines in the root `CLAUDE.md` and `analyzer/nodejs/CLAUDE.md`. The part list; default-theme, `ui-react-radix` and showcase `brand.css` styles; the keyed texts in all fourteen catalogs; a showcase table and board with inline fields and tests under its `tests/`; the hub `build-ui` guide — at 32,760 of its 32,768 bytes, so the inline-field text replaces wording cut elsewhere in it — the primer, `modules/CLAUDE.md`; ledger entries under Standard library, "Edit a value where it is shown", and under For module authors, for a field kind's rule judged wherever it is placed; `Added` fragments (`telo release add`) for `kernel`, `analyzer`, `ui`, `ui-react`, `ui-react-radix`, `ui-react-conformance` — the `ui-react` one covering its code entries `@telorun/ui-react` and `@telorun/ui-react-contract`. `telo release floor` with the change, since `ui` adopts the new keys.
