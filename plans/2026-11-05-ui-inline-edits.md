---
status: draft
priority: medium
depends-on: []
packages: [analyzer/nodejs, analyzer/rust, kernel/nodejs, kernel/rust, modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, modules/metrics-ui, modules/crud-ui, examples/ui-gallery, examples/report-console, apps/hub, apps/authoring-agent, docs]
refinement: not-ready
---

# Editing a value where it is shown

## Problem

Changing one value of a record means opening its edit page. Marking a task done, moving a status, rating an item or reassigning a row is: press the row's edit button, find the field, change it, submit, close. A listing can show a boolean as text but not as a checkbox the viewer ticks.

Home Assistant's tile card takes `features:` — a toggle, a slider, a select — that act on the entity in place, and every data grid marks a column editable. A Telo listing should offer the same, with what a control may edit still judged before the app runs.

**Writes made close together.** Editing in place makes the viewer write faster than a round trip, often to a record shown elsewhere on the same page. Browsers do not keep requests in order over a connection pool, and replicas behind a balancer commit concurrently. Each case below must hold:

| # | Case | What must hold |
|---|---|---|
| 1 | Tick, then untick, one inline checkbox within a round trip | The server ends with the last choice. |
| 2 | Two different inline fields of one record changed quickly, with the record's page open in a panel | Both land, and the second is not refused with a `412` the first write caused. |
| 3 | A row action (`POST /api/tasks/7/archive`), then an inline edit on that row (`PATCH /api/tasks/7`) | The edit is sent after the action. |
| 4 | Two actions on one record through different URLs (`POST /api/projects/7/archive`, then `/restore`) | They land in the order pressed. |
| 5 | A singleton the URL does not name, from two buttons (`POST /my-feature/enable`, then `/my-feature/disable`) | They land in the order pressed. |
| 6 | Actions naming their record in the body on one shared URL (`POST /api/tasks/move`) | Moves of different cards do not wait on each other. Two moves of one card land in order. |
| 7 | Several creates on one collection (`POST /api/projects`) | They run at once; creates do not depend on each other. |
| 8 | A slow write (a file upload, a long action) while the viewer edits something unrelated | The unrelated edit is not held up. |
| 9 | One toggle pressed twice from two places | They land in the order pressed. |
| 10 | An earlier write fails while later writes to the same target wait behind it | The later writes are not sent: they were made assuming the earlier one succeeded (a `disable` after a failed `enable` would fail too). Each control reverts and says so. |
| 11 | An earlier write gets no answer or times out | Its outcome is unknown, so the writes behind it are not sent, and the target is read again. |
| 12 | One record shown in two places (a table and a board, a table and its page in a panel) | Edits from either place are ordered against each other, and both places show the server's value afterwards. |
| 13 | The record's page was open earlier and is now closed; someone else changes the record; the viewer then edits it inline or deletes it from the listing | The write is not refused because of the closed page's stale validator. |
| 14 | The record's page is open in a panel, holding a form, while the viewer edits that record inline | The panel shows the new value, and a later save from the panel does not send the inline edit back. |
| 15 | An inline edit on page 12 of a listing with 12 pages loaded | The edited row shows the server's value afterwards, although a reload refetches only the first page. |
| 16 | Another tab or another viewer writes the same record | Only the server can order these. While the record is shown, a stale write is refused with a `412` rather than silently overwriting. |
| 17 | A mutation whose calls must never overlap (an API that refuses concurrent calls, sends whose order matters across targets) | The author can say so, as `concurrency: serial` does today. |

## Constraints

None.

## Surface

**Added**

- `field` — key of a `Ui.TableLayout` column's third branch `{ header?, field, style? }`: a property name or a `Ui.Field` kind; the cell is that field's control, and its header, sort and read-only text come from the property.
- `fields` — key on `Ui.ListLayout`, `Ui.CardLayout`, `Ui.BoardLayout`, `Ui.CalendarLayout`, `Ui.TimelineLayout` and `Ui.TreeLayout`: a list of property names and `Ui.Field` kinds, drawn beside each record's row actions.
- `Ui.InlineEdit` — exported named shape of one inline field (a property name or a `Ui.Field` reference), behind every `fields` entry and a column's `field`.
- `passes` — key on `x-telo-ref` of a `use: call` slot: a map from input member to where the call takes it, a Relative JSON Pointer from the slot's value or `{ inputs: <JSON Pointer> }`, a member of the inputs the declaring resource is itself called with by its direct caller.
- `resolveInputs` — key on an `x-telo-referrer-rules` entry: JSON Pointers into what the slot reaching the resource passes, bound as `inputs`.
- `X_TELO_REF_INVALID_PASSES` (twin `ERR_X_TELO_REF_INVALID_PASSES`) — a `passes` location that is malformed, that climbs above the kind document, that reaches no property the declaring kind's schema declares (walked as a rule's `resolve:` pointer is), or an `{ inputs: }` pointer naming a member the declaring kind's `inputType` lacks; or a member key the slot kind's closed `inputType` does not declare.
- Styling parts `row-field` (one inline control, in a cell or a record) and `row-fields` (a record's inline fields). `row-field` carries the existing `data-pending` (entered and not yet applied) and `data-invalid` (what it holds is refused) states, with their meaning unchanged.
- Wire: `field` on a table column spec and `fields` on the six layout specs above, each entry the field spec a form's field already carries; `[]` when none is written.

**Changed**

- A `Ui.TableLayout` column — three closed branches, `{ header?, value, to?, style? }`, `{ header?, cell, style? }` and `{ header?, field, style? }`; a key of another branch is `SCHEMA_VIOLATION`.
- `referrer` on an `x-telo-referrer-rules` entry — may be omitted beside `resolveInputs`.
- `in` on an `x-telo-referrer-rules` entry — as on a resource rule: a collection of the declaring resource, binding `this` and `key`, each verdict anchored at its element; exclusive with `peers`.
- A `Ui.Form` editing a record — when its query rereads the record's address, the form's baseline becomes the record read, and every field the viewer has not changed takes the new value.
- `UI_WRITE_UNDECLARED`, `UI_WRITE_SHAPE_MISMATCH`, `UI_LAYOUT_PROPERTY_UNKNOWN` — also reported for a layout's inline fields.
- `UI_FIELD_DUPLICATE`, `UI_FIELD_GROUP_UNKNOWN` — also reported for a layout's inline fields.
- The referrer rules of `Ui.InputField`, `Ui.ChoiceField`, `Ui.PickerField`, `Ui.DateRangeField` and `MetricsUi.ExpressionField` — one rule per code over `inputs.model` instead of one per owner (`Form`, `Prompt`, `ObjectField`); codes unchanged.
- The page's validator rule — `If-Match` is sent on a `PATCH`, `PUT` or `DELETE` only while a node reading that resolved path is shown, carrying the `ETag` of the latest answer there; the validator is dropped with the last such read, for forms, mutation calls and a listing's delete alike.
- `invalidates` on `Ui.Mutation` — besides announcing, it orders writes: writes naming a common path (their `url`, their `invalidates`, a listing row's address) are sent one at a time, in order.
- `collection` input of `Ui.ListingLayout` — a closed object (`model`, `key`, `query`, `relations`, optional `identity`) that now also carries `schemas: { create?, update? }`.
- Keyed text `saving` in `Ui.Translations` — drawn while any write is awaited, an inline field's included.

**Removed**

- `concurrency` on `Ui.Mutation`, and its member on `Ui.MutationSpec` on the wire — rewritten away by a `ui` library migration.

## Vocabulary

`+2 −0`

- **`passes`** on `x-telo-ref`.
  - **Need:** `Ui.Listing` calls its layout with `{ model, collection }`, and a field placed in a layout's `fields` is called with `{ model: <the collection's update shape> }`. Nothing static says what a `use: call` slot passes, so a field kind's rule cannot judge a field placed in a layout: the layout holds no model.
  - **Existing vocabulary:** `x-telo-ref.inputs` names a sibling holding an authored argument map; a slot may need both an authored map and holder-passed members, so one key with two exclusive shapes loses. `resolve:` reads the referrer's own declaration, and a layout's declaration holds no model.
  - **A module:** the forwarding crosses the slot between two resources, which only the analyzer reads.
  - **Widening an existing term:** that is the `inputs` object form, rejected above.
  - **Replacing one:** nothing it could replace.
  - **Future uses:** a module's own field owner, such as the `Settings.Panel` below, a panel kind whose `fields:` call `Ui.Field` kinds over its `model`. It declares `passes: { model: 2/model }`, and every field kind's rule judges its fields with no change to `ui` or to the field kinds.
  - **Editor:** completion and hover come from the analyzer's annotation keyword schemas, the reader that already serves every `x-telo-ref` key. No new editor work.
- **`resolveInputs`** on an `x-telo-referrer-rules` entry, with `referrer` optional beside it.
  - **Need:** the `Stars.Rating` rule below, judged in a form, a prompt, a nested object field and a layout's `fields` from one rule.
  - **Existing vocabulary:** a rule per owner kind needs one copy per owner, and the owner has to be one the field's module can name. A third module's layout is out of its reach.
  - **A module:** a rule's binding is the analyzer's.
  - **Widening an existing term:** `resolve:` binds the referrer's declaration as written, and the call's inputs are values typed by `inputType`. One key binding both would make `referrer` mean two things.
  - **Replacing one:** `resolve:` stays for rules over a referrer's own fields.
  - **Future uses:** the `Settings.Panel` above, whose fields `Stars.Rating` judges from its one rule. The four `ui` field kinds drop from three copies of each rule to one.
  - **Editor:** the same annotation keyword schemas. No new editor work.
- **`in`** on an `x-telo-referrer-rules` entry, widened from resource rules.
  - **Need:** the task tracker's refused table, where two bad `field` columns must give two findings, one at each column. A referrer rule gives one verdict at the listing's `layout:` slot, naming no column.
  - **Existing vocabulary:** `peers:` iterates the referrer's collection, not the declaring resource's. A rule's `message` is static, so it cannot name the entries that failed.
  - **A module:** a rule's binding and anchoring are the analyzer's.
  - **Widening an existing term:** this is the widening. `in:` keeps every promise it makes on a resource rule.
  - **Replacing one:** nothing it could replace.
  - **Future uses:** `UI_LAYOUT_*`-style rules of any layout kind over its own entries and the listing's collection, such as a board's per-column `groups` entry against the collection's facets.
  - **Editor:** the same annotation keyword schemas that offer `in:` on resource rules. No new editor work.

## Impact

- **Performance:** each `resolveInputs` rule is judged once per distinct binding a referrer slot passes, which is one per listing for a layout's fields. `passes` resolves one level of forwarding at each call site during check and load. Nothing is added per request. The renderer draws one control per inline cell and keeps one set of unsettled writes with the paths each names.
- **Complexity:** a new analyzer binding (`passes` plus `resolveInputs`, and `in:` on referrer rules) with Rust and kernel twins. A form's baseline that follows a reread. About fifteen `ui` field rules rewritten as five. Five inline-field rules copied on each of seven layout kinds. A closed column union and a closed `collection` input. `fields` on six layouts. One write-ordering rule in the renderer replacing `concurrency`, and validators tied to shown reads. Two styling parts, and a conformance scene for every theme.

## Solution

**Editability is declared where the control is drawn.** A table column `{ field: blocked }` is a checkbox. That column has no `value`: its header, sort and read-only text all come from the property. A layout whose record is a node tree has no column to mark, so it takes `fields: [blocked, assigneeEmail]`. An entry is a property name, which is exactly `{ kind: Ui.InputField, property: <name> }`, or any field kind: a select over an option source, a picker of related records. A relation property named bare is entered with a picker from the listing's presentation, as on a form. Both keys hold the one shape `Ui.InlineEdit`.

**Drawn beside the row actions.** In every built-in layout but the table, the renderer draws a record's inline fields in a `row-fields` element ahead of its row actions. `rowActionsDisplay: menu` folds only the row actions, never a field. Inline controls never sit inside a record's `content` tree. `Ui.ComponentLayout` takes no `fields`, so the layout contract `ui_react_layouts-2` is unchanged.

**Judged against what the collection accepts.** An inline field writes through the listing's collection's `schemas.update`. Each layout kind taking inline fields (the table and the six above) states five rules once:

- `UI_WRITE_UNDECLARED`, `UI_WRITE_SHAPE_MISMATCH` and `UI_LAYOUT_PROPERTY_UNKNOWN` are referrer rules with `resolveInputs: [/model, /collection]`, no `referrer:`, and `in: /columns` on the table (guarded for columns with no `field`) or `in: /fields` on the six others. They are judged wherever a listing calls the layout.
- `UI_FIELD_DUPLICATE` and `UI_FIELD_GROUP_UNKNOWN` are resource rules with the same `in:`, as on `Ui.Form`.

Each finding is anchored at its entry. That is `layout.columns[<n>]` or `compact.fields[<n>]` for a layout written inline. For a named layout of the analysed modules it is the entry in the layout's own document, with the message naming the listing. For a layout a dependency wrote it is the listing's slot.

All seven controllers raise the `ERR_` twins through one shared function. The codes mean what they already mean:

- a collection declaring no `schemas.update` is `UI_WRITE_UNDECLARED`;
- a property the listing's `model` lacks is `UI_LAYOUT_PROPERTY_UNKNOWN`, reported alone;
- a property the model declares that the update shape omits, or types differently, is `UI_WRITE_SHAPE_MISMATCH`;
- two entries entering one property are `UI_FIELD_DUPLICATE`;
- a field's `group` is `UI_FIELD_GROUP_UNKNOWN`, since a layout declares no groups.

`listing-layouts.md` tells the author of a layout with its own controller to take `fields` as `Ui.InlineEdit` and state the five rules. A `CrudUi.Admin` forwards its `layout` whole to its listing, so the listing's forward view judges the fields there, at the author's path. Admin needs no change.

**Each field kind judges its own fit, whoever calls it.** A field's fit depends only on the `model` it is called with. Today each field kind's rules name the owner (`referrer: Self.Form`, `Self.Prompt`, `Self.ObjectField`) and read that owner's `/model`. A layout holds no model, so the analyzer gains a generic capability that `ui` adopts:

- **`passes`.** A `use: call` slot may declare what its call passes, as `x-telo-ref.passes`. Each input member maps to one of two locations:
  - a Relative JSON Pointer from the slot's value, which may continue past reference slots as a rule's `resolve:` does;
  - `{ inputs: <JSON Pointer> }`, a member of the inputs the declaring resource is called with, read through its direct caller's `passes`.

  Members `passes` names count as supplied by the holder, so the existing `CONTRACT_*` call-site codes apply. `X_TELO_REF_INVALID_PASSES` refuses, at the kind:
  - a location that reaches nothing, walked as a rule's `resolve:` pointer is;
  - a member key the slot kind's `inputType` does not declare.

  A typo there never switches a rule off silently. `x-telo-ref.inputs` keeps its meaning.
- **`resolveInputs`.** A referrer rule with `resolveInputs: [<pointer>…]` binds `inputs` to the values the slot passes, as the target's controller receives them. A schema reference anywhere in the binding is read as its effective JSON Schema, with `extends` folded. Any other reference is read as its declaration, as `resolve:` reads one. `inputs` is typed from the declaring kind's `inputType`, so a misspelled member is `CEL_UNKNOWN_FIELD`.

  Without `referrer:`, the rule judges every referrer whose slot passes the named members, and a slot passing none of them is outside it. Each distinct binding is judged once and reported at the referrer's slot, or under `in:` at each element. Misuse is `REFERRER_RULE_INVALID`.
- **How `ui` adopts it.**
  - `Ui.Form.fields`, `Ui.Prompt.fields` and `Ui.ObjectField.fields` declare `passes: { model: 2/model }`.
  - `Ui.Listing.layout` and `compact` declare `passes: { model: 1/model, collection: 1/source/collection }`. The layout abstract's `inputType` types `collection` as a closed object of what the listing passes at run time, which now includes `schemas`, so the binding is read onto those members.
  - `Ui.InlineEdit`'s field slot declares `passes: { model: { inputs: /collection/schemas/update } }`. `X_TELO_REF_INVALID_PASSES` checks every segment of the pointer, so a kind embedding `Ui.InlineEdit` must take `collection.schemas.update` in its own `inputType`.
- **Field kinds.** The four field kinds of `ui` and `MetricsUi.ExpressionField` state each rule once, over `inputs.model`. A field kind of another module does the same once, and is judged in a form, a prompt, a nested object field and a layout with no change to `ui`.

  A kind still filtering on `Ui.Form` / `Ui.Prompt` is judged in a layout only at run time. `field-kinds.md` says so and shows the one-rule form.

At run time the layout calls each inline field with `{ model: <the collection's update shape> }` and raises `ERR_<code>` for its problems, as a form does. It also raises the `ERR_UI_WRITE_*` and `ERR_UI_LAYOUT_PROPERTY_UNKNOWN` twins itself.

**What it sends.** `PATCH <basePath>/<key value>`, `application/merge-patch+json` as a form's edit is, with a one-member body: `{ <property>: <value> }`, or `null` for an emptied field. There is no read first, and nothing the list did not select can be cleared. `If-Match` is sent only while a node reading `<basePath>/<key value>` is shown, such as the record's page open in a panel beside the listing. A table on its own sends none, since a one-member patch depends on no other member. A 2xx updates the path's validator from its `ETag`. The listing then reloads as it does after its own item writes. `<basePath>` and `<basePath>/<key value>` are announced, and the loaded pages are refetched by the existing reload rule. With more than 10 pages loaded, a record beyond the first page is replaced from the write's answer, as after an edit or a move. A `204` carries no record, so the entered value stays drawn there. Until the reload lands, the control shows its entered value.

**A validator lives with the read it came from.** This replaces the page-wide rule for every write. The renderer sends `If-Match` on a `PATCH`, `PUT` or `DELETE` only while a node reading that resolved path is shown. The validator is the `ETag` of the latest answer there, from the read or from a write, and it is dropped with the last such read. So a closed record page never refuses a later write to that record. A write queued behind one that announced its path with no `ETag` for it, such as a `POST` action, waits for the reread that announcement starts and carries that reread's `ETag`. So the viewer's own action never earns them a false `412`.

**Writes that name one path go one at a time.** This holds for every method and every writer: inline fields, forms, mutation calls, moves and deletes. A write names:

- its resolved `url` path;
- each resolved `invalidates` entry, with a `*` / `**` entry as its pattern;
- for a write made on a listing's record (a row action, an inline field, a move, the listing's delete), that record's address `<basePath>/<key value>`.

Paths are compared as invalidation compares them: resolved, encoded and app-relative, with the query left out and a wildcard matching segment-wise. Two writes conflict when a path one names equals, matches or overlaps a path the other names. A write is sent once every earlier write it conflicts with has settled: an answer, no answer or a timeout. A failure does not cancel the writes behind it. Each write carries the validator current when it is sent.

A write's paths leave out two things: the listing's implicit `basePath` announcement, which would put every write of a table in one queue, and an `invalidates` entry that reads `result`.

So tick-then-untick lands in order. So do `/archive` and `/restore` on one row, and `/my-feature/enable` and `/my-feature/disable` from two buttons that both invalidate `/my-feature`. Edits to different records still go out together. `Ui.Mutation` loses `concurrency`: `parallel` would no longer be true, and ordering across different targets is ordering the whole page.

**When it sends.** A field drawn by a control reporting `onCommit` in the controls contract sends on commit: Enter or leaving a text box, or letting go of a slider. Escape reverts it. A field drawn by any other control sends on change. No control is added to the contract. Each control is drawn with its field's label as its accessible name; in a table there is no visible label beside the column header.

**While pending** the control shows the entered value. Its `row-field` part carries `data-pending` and `aria-busy="true"`, and the control keeps focus and keyboard. It is neither native `disabled` nor `aria-disabled`, and `saving` is its busy text.

**On failure** the control reverts:

- a 400 issue whose pointer names the property is drawn on the control (`data-invalid`);
- a `412` rereads the listing and says the record changed (`requestPreconditionFailed`);
- anything else is drawn as the row's failure, as a row action's is (`requestFailed`).

**Per row.** The field's `visible` is read over the row as `values`, typed by the listing's `model`. Where it does not hold, a table cell draws the value as text and a record's `row-fields` leave the field out. The text is the option's label for an option-source field, otherwise what a value column presents for `row.<property>`.

**The record's form beside it.** When an inline write changes a record whose page is open in a panel, the panel's query rereads it. The form's baseline becomes the record read, and every field the viewer has not changed takes the new value; typed values are kept. A save from the panel then diffs against the record its validator describes, so it never sends back an inline edit it did not make.

**Controls and themes.** `UiReact.CheckTheme`, from `ui-react-conformance`, gains a scene drawing each inline control, so every theme is held to `row-field` and `row-fields`. `conformance/write-order.json` pins, for every renderer, what a write names, when two conflict and the send order. A renderer vector pins the reload after an inline write and the read-only fallback.

**Before / after.** Before, marking a task blocked takes four presses through its edit page. After, `{ field: blocked }` on a column draws a checkbox in every row, and ticking one sends `PATCH /api/tasks/7` with `{ "blocked": true }`.

## Examples

### A task tracker edited in place

The data and the edit page live in a partial file, so the refused case below can reuse them. Nothing in it is new: an inline field writes through the update shape the collection already declares.

`tasks.yaml`:

```yaml
kind: Telo.JsonSchema
metadata: { name: TaskDraft }
schema:
  type: object
  additionalProperties: false
  required: [title]
  properties:
    title: { type: string, title: Task, minLength: 1, maxLength: 80 }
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
kind: Telo.JsonSchema
metadata: { name: PersonDraft }
schema:
  type: object
  additionalProperties: false
  required: [name, email]
  properties:
    name: { type: string, title: Name, minLength: 1 }
    email: { type: string, title: E-mail, minLength: 3 }
---
kind: Telo.JsonSchema
metadata: { name: Person }
extends: PersonDraft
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
kind: Crud.Collection
metadata: { name: people }
model: !ref Person
table: !ref peopleTable
schemas: { list: !ref Person, create: !ref PersonDraft, update: !ref PersonDraft }
query:
  filters:
    - { property: email, operator: in }
    - { property: name, operator: contains }
  sort: [{ property: name }]
---
kind: CrudUi.CollectionSource
metadata: { name: tasksSource }
collection: !ref tasks
basePath: /api/tasks
---
# The team, searched by name; a task's assignee is stored by e-mail.
kind: Ui.CollectionOptions
metadata: { name: teamOptions }
model: !ref Person
value: !path "row.email"
label: !cel "row.name"
endpoint: { kind: CrudUi.CollectionSource, collection: !ref people, basePath: /api/people }
search: { property: name, operator: contains }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Table
metadata: { name: tasksTable }
table: tasks
columns:
  id: { type: integer, primaryKey: true, identity: always }
  title: { type: text, nullable: false }
  assignee_email: { type: text }
  status: { type: text, nullable: false, default: todo }
  priority: { type: integer, nullable: false, default: 3 }
  due_on: { type: text }
  blocked: { type: integer, nullable: false, default: 0 }
---
kind: SQLite.Table
metadata: { name: peopleTable }
table: people
columns:
  id: { type: integer, primaryKey: true, identity: always }
  name: { type: text, nullable: false }
  email: { type: text, nullable: false, unique: true }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref tasksTable, !ref peopleTable]
---
kind: Ui.Page
metadata: { name: taskPage }
path: /tasks/{id}
width: contained
title: Task
children:
  - type: query
    query:
      kind: Ui.Query
      model: !ref Task
      url: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
    content:
      - type: composite
        ref:
          kind: Ui.Form
          model: !ref TaskEdit
          record: { source: !ref tasksSource, key: !cel "data.id" }
          initialValues: !cel "data"
```

`telo.yaml` uses every kind of control. The table has a select, a slider that stops being editable once a task is done, a picker of people in a popover, a date and a checkbox. Below the breakpoint the same listing is a list, each record carrying its checkbox and assignee beside its edit button. The board does not edit its column property, `status`. The cards rate with another module's field kind.

```yaml
kind: Telo.Application
metadata:
  name: TaskTracker
  version: 1.0.0
  description: |
    A team's tasks edited where they are shown: a table, a board and cards
    whose statuses, priorities, assignees, due dates and blocked flags change
    in place, over the tasks API on one port.
lang: en
imports:
  Http: ../../modules/http-server
  SQLite: ../../modules/sqlite
  Crud: ../../modules/crud
  CrudUi: ../../modules/crud-ui
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
  Stars: oci://ghcr.io/acme/stars@1.1.0
include: [./tasks.yaml]
targets:
  - !ref migrate
  - !ref server
  - name: openApp
    invoke: !ref openApp
    inputs:
      url: !cel "resources.site != null ? resources.site.url : resources.server.status.localUrl"
ports: { http: { env: PORT, protocol: http, default: 8090 } }
needs: { site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: tasks.db
---
kind: Ui.Page
metadata: { name: tasksPage }
path: /
title: Tasks
children:
  - type: composite
    ref:
      kind: Ui.Listing
      source: !ref tasksSource
      model: !ref Task
      edit: { to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } } }
      layout:
        kind: Ui.TableLayout
        columns:
          # Read-only, a link to the task's page.
          - value: !cel "row.title"
            to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
          # Sent when an option is chosen.
          - field: { kind: Ui.InputField, property: status, control: select }
          # Sent when the slider is let go; text in a finished task's row.
          - field:
              kind: Ui.InputField
              property: priority
              control: slider
              visible: !cel "values.status != 'done'"
          # Sent when a person is picked; shows the person's name.
          - field:
              kind: Ui.PickerField
              property: assigneeEmail
              options: !ref teamOptions
              surface: { kind: Ui.Popover, side: bottom, align: start }
          # A date box: sent on Enter or when it loses focus, Escape reverts.
          - { field: dueOn }
          # A checkbox, sent when ticked.
          - { header: Blocked?, field: blocked }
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
---
kind: Ui.Page
metadata: { name: boardPage }
path: /board
title: Board
children:
  - type: composite
    ref:
      kind: Ui.Listing
      source: !ref tasksSource
      model: !ref Task
      layout:
        kind: Ui.BoardLayout
        groups: { property: status }
        content: { type: value, value: !cel "row.title" }
        fields:
          - { kind: Ui.PickerField, property: assigneeEmail, options: !ref teamOptions, surface: { kind: Ui.Popover } }
          - { kind: Ui.InputField, property: priority, control: slider }
          - blocked
---
kind: Ui.Page
metadata: { name: cardsPage }
path: /cards
title: Priorities
children:
  - type: composite
    ref:
      kind: Ui.Listing
      source: !ref tasksSource
      model: !ref Task
      layout:
        kind: Ui.CardLayout
        size: sm
        content: { type: value, value: !cel "row.title" }
        fields:
          - { kind: Stars.Rating, property: priority }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
openapi: { info: { title: Tasks API, version: 1.0.0 } }
mounts:
  - path: /api/tasks
    mount: { kind: Crud.Api, connection: !ref db, plural: tasks, singular: task, collection: !ref tasks }
  - path: /api/people
    mount: { kind: Crud.Api, connection: !ref db, plural: people, singular: person, collection: !ref people }
  - path: /
    mount:
      kind: UiReact.App
      title: Tasks
      theme: !ref UiReact.defaultTheme
      pages: [!ref tasksPage, !ref boardPage, !ref cardsPage, !ref taskPage]
      layout:
        kind: Ui.PageLayout
        header:
          - type: pane
            ref:
              kind: Ui.Navbar
              title: Tasks
              navigation:
                items:
                  - { type: page, page: !ref tasksPage }
                  - { type: page, page: !ref boardPage }
                  - { type: page, page: !ref cardsPage }
---
kind: Telo.OpenUrl
metadata: { name: openApp }
```

### A table column, before and after

Before, `tasksPage` showed every value as text. Each change went through the edit page:

```yaml
kind: Ui.Page
metadata: { name: tasksPage }
path: /
title: Tasks
children:
  - type: composite
    ref:
      kind: Ui.Listing
      source: !ref tasksSource
      model: !ref Task
      edit: { to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } } }
      layout:
        kind: Ui.TableLayout
        columns:
          - value: !cel "row.title"
            to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
          - value: !cel "row.status"
          - value: !cel "row.priority"
          - value: !cel "row.assigneeEmail"
          - value: !cel "row.dueOn"
          - { header: Blocked?, value: !cel "row.blocked" }
```

After, `tasksPage` in `telo.yaml` above: each `{ value: !cel "row.<property>" }` that should be edited becomes a `{ field: <property> }` column with no `value`. Writing `value` beside `field` is `SCHEMA_VIOLATION`.

### What it sends

Ticking `blocked` on task 7 in the table, with task 7's page open in a panel beside it, so a node reading `/api/tasks/7` is shown:

```http
PATCH /api/tasks/7 HTTP/1.1
Content-Type: application/merge-patch+json
If-Match: "9f2c41"

{ "blocked": true }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
ETag: "a07d13"

{ "id": 7, "title": "Ship the importer", "status": "doing", "priority": 2, "blocked": true }
```

The listing reloads as after any of its own writes, and the panel reading `/api/tasks/7` reads again. Picking Ada right after sends `{ "assigneeEmail": "ada@acme.test" }` once the first answer is in, carrying `If-Match: "a07d13"`. With the panel closed, the same ticks send no `If-Match`.

A refused date reverts the date box and draws the issue on it:

```http
HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Bad Request", "status": 400, "detail": "The request body is not valid.", "code": "ERR_INPUT_INVALID",
  "data": { "issues": [ { "pointer": "/body/dueOn", "keyword": "format", "params": { "format": "date" } } ] } }
```

With the panel open, someone else changed the task first. The control reverts, the panel and the listing read again, and the row says the record changed. The next tick carries the panel's new `ETag`:

```http
HTTP/1.1 412 Precondition Failed
Content-Type: application/problem+json

{ "type": "about:blank", "title": "Precondition Failed", "status": 412, "detail": "The task changed since it was read.", "code": "ERR_CRUD_PRECONDITION_FAILED" }
```

### A field kind of another module

A star rating, shipped by a library that imports `ui`. Before, it had one rule per owner, each reading that owner's `/model`. It was judged in forms, prompts and object fields, and never in a layout:

```yaml
kind: Telo.Library
metadata:
  name: Stars
  version: 1.0.0
  description: >-
    A star rating for forms: a bounded number entered by pressing one of a row
    of stars.
imports:
  Ui: oci://ghcr.io/telorun/ui@0.20.0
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
    - referrer: Ui.Form
      resolve: [/model]
      condition: !cel >-
        cel.bind(m, has(referrer.model.schema) ? referrer.model.schema : referrer.model,
          !has(m.properties) || !(self.property in m.properties)
          || Ui.controlFits('slider', m.properties[self.property], null))
      code: STARS_RATING_UNBOUNDED
      message: rates a property that is not a number declaring `minimum` and `maximum`.
    - referrer: Ui.Prompt
      resolve: [/model]
      condition: !cel >-
        cel.bind(m, has(referrer.model.schema) ? referrer.model.schema : referrer.model,
          !has(m.properties) || !(self.property in m.properties)
          || Ui.controlFits('slider', m.properties[self.property], null))
      code: STARS_RATING_UNBOUNDED
      message: rates a property that is not a number declaring `minimum` and `maximum`.
    - referrer: Ui.ObjectField
      resolve: [/model]
      condition: !cel >-
        cel.bind(m, has(referrer.model.schema) ? referrer.model.schema : referrer.model,
          !has(m.properties) || !(self.property in m.properties)
          || Ui.controlFits('slider', m.properties[self.property], null))
      code: STARS_RATING_UNBOUNDED
      message: rates a property that is not a number declaring `minimum` and `maximum`.
```

After, it has one rule over the model it is called with, judged wherever it is placed, the task tracker's cards included:

```yaml
kind: Telo.Library
metadata:
  name: Stars
  version: 1.1.0
  description: >-
    A star rating for forms and listings: a bounded number entered by pressing
    one of a row of stars.
imports:
  Ui: oci://ghcr.io/telorun/ui@0.21.0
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

### How a module author declares what a call passes

A settings panel from another module that holds fields like a form. Its `fields` slot says the call passes the panel's `model`. So `Ui.InputField`, `Stars.Rating` and every other field kind judge the panel's fields from their one rule, with no change to `ui` or to them.

```yaml
kind: Telo.Library
metadata:
  name: Settings
  version: 0.1.0
  description: >-
    A settings panel: a titled block of fields over one record's shape, each
    drawn by any form field kind and judged against the shape before the app
    runs.
imports:
  Ui: oci://ghcr.io/telorun/ui@0.21.0
exports:
  kinds: [Panel]
---
kind: Telo.Definition
metadata:
  name: Panel
  description: >-
    Draws a titled block of fields over a record shape. A field that does not
    fit the shape is refused before the app runs, whichever module its kind is
    from.
capability: Telo.Provider
extends: Ui.Composite
controllers: [pkg:telo/local/js?path=./nodejs/settings.mjs&local_path=./nodejs/src/index.ts#Panel]
schema:
  type: object
  additionalProperties: false
  required: [title, model, fields]
  properties:
    title: { $ref: "telo://manifest#/$defs/Text" }
    model:
      x-telo-ref: { kind: Telo.Type, use: schema }
    fields:
      type: array
      items:
        anyOf:
          - { title: Property, type: string }
          - title: Field
            x-telo-ref: { kind: Ui.Field, use: call, passes: { model: 2/model } }
```

A misspelled location is refused at the kind, at `telo check` and at registration, rather than silently leaving every field unjudged:

```yaml
kind: Telo.Library
metadata:
  name: Settings
  version: 0.1.0
  description: >-
    A settings panel: a titled block of fields over one record's shape, each
    drawn by any form field kind and judged against the shape before the app
    runs.
imports:
  Ui: oci://ghcr.io/telorun/ui@0.21.0
exports:
  kinds: [Panel]
---
kind: Telo.Definition
metadata:
  name: Panel
  description: >-
    Draws a titled block of fields over a record shape. A field that does not
    fit the shape is refused before the app runs, whichever module its kind is
    from.
capability: Telo.Provider
extends: Ui.Composite
controllers: [pkg:telo/local/js?path=./nodejs/settings.mjs&local_path=./nodejs/src/index.ts#Panel]
schema:
  type: object
  additionalProperties: false
  required: [title, model, fields]
  properties:
    title: { $ref: "telo://manifest#/$defs/Text" }
    model:
      x-telo-ref: { kind: Telo.Type, use: schema }
    fields:
      type: array
      items:
        anyOf:
          - { title: Property, type: string }
          - title: Field
            # X_TELO_REF_INVALID_PASSES — passes.model: `2/modle` reaches no property of Settings.Panel.
            x-telo-ref: { kind: Ui.Field, use: call, passes: { model: 2/modle } }
```

`ui` declares its own slots the same way. `Ui.Form`, `Ui.Prompt` and `Ui.ObjectField` pass `{ model: 2/model }` to their fields. `Ui.Listing` passes `{ model: 1/model, collection: 1/source/collection }` to `layout` and `compact`. `Ui.InlineEdit` passes `{ model: { inputs: /collection/schemas/update } }` to its field.

### What is refused before the app runs

`refused.yaml`, beside `telo.yaml`, reuses the same data and adds a read-only report over the tasks. Each refusal is the only finding at its entry, and each also fails a run with its `ERR_` twin.

```yaml
kind: Telo.Application
metadata:
  name: RefusedTasks
  version: 1.0.0
  description: |
    Inline fields the tasks' update shape and list shape refuse.
lang: en
imports:
  Http: ../../modules/http-server
  SQLite: ../../modules/sqlite
  Crud: ../../modules/crud
  CrudUi: ../../modules/crud-ui
  DataModel: ../../modules/data-model
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
  Stars: oci://ghcr.io/acme/stars@1.1.0
include: [./tasks.yaml]
targets: [!ref migrate, !ref server]
ports: { http: { env: PORT, protocol: http, default: 8091 } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: tasks.db
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/tasks
    mount: { kind: Crud.Api, connection: !ref db, plural: tasks, singular: task, collection: !ref tasks }
  - path: /api/people
    mount: { kind: Crud.Api, connection: !ref db, plural: people, singular: person, collection: !ref people }
  - path: /
    mount:
      kind: UiReact.App
      title: Refused
      theme: !ref UiReact.defaultTheme
      pages:
        - !ref taskPage
        - kind: Ui.Page
          path: /
          title: Refused
          children:
            - type: composite
              ref:
                kind: Ui.Listing
                source: !ref tasksSource
                model: !ref Task
                layout:
                  kind: Ui.TableLayout
                  columns:
                    # UI_WRITE_SHAPE_MISMATCH — TaskEdit declares no `id`.
                    - { field: id }
                    # UI_LAYOUT_PROPERTY_UNKNOWN — Task has no `notes`; reported alone.
                    - { field: notes }
                    # UI_FIELD_CONTROL_UNSUPPORTED — `toggle` needs a boolean.
                    - field: { kind: Ui.InputField, property: status, control: toggle }
                    # STARS_RATING_UNBOUNDED — `title` is not a bounded number.
                    - field: { kind: Stars.Rating, property: title }
                    # UI_FIELD_GROUP_UNKNOWN — a layout declares no groups.
                    - field: { kind: Ui.InputField, property: blocked, group: flags }
                    # UI_FIELD_DUPLICATE — a second entry entering `blocked`.
                    - { field: blocked }
                    # SCHEMA_VIOLATION — a field column takes no `value` or `to`.
                    - value: !cel "row.dueOn"
                      to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
                      field: dueOn
            - type: composite
              ref:
                kind: Ui.Listing
                # A report over the tasks: listed, never written. It declares no `schemas.update`.
                source:
                  kind: Ui.CollectionSource
                  basePath: /api/tasks
                  collection:
                    kind: DataModel.Collection
                    model: !ref Task
                    key: id
                    query: { filters: [], sort: [] }
                model: !ref Task
                layout:
                  kind: Ui.CardLayout
                  content: { type: value, value: !cel "row.title" }
                  # UI_WRITE_UNDECLARED — the report declares no `schemas.update`.
                  fields: [blocked]
```

## Decisions

- **Marked at the place, not listed elsewhere and matched by expression.** A list of property names kept apart from the layout would need the layout searched for a cell showing each one, and a warning when none does. The column is the only thing that knows where the control is drawn.
- **A field column has no `value`.** It states the property once, so it cannot show one property and edit another. A cell computing an expression while editing a property is not offered.
- **A layout-level list for node-tree layouts, not a key on the `value` node.** A `value` node is drawn in trees no listing owns, such as a reader's or an action's answer. An edit there would have no collection to write to and nothing to judge it.
- **Beside the row actions, never in a component layout.** Putting inline fields in a component's `actions` would change what that member holds, and a component that hides or folds `actions` would hide editors. A new record member needs `ui_react_layouts-3`, which rebuilds every component layout.
- **Rules over the call's inputs, not one per owner.** A layout holds no model, so an owner-filtered rule cannot judge a field placed in one. A rule per owner also grows with every owner of every module.
- **The inline rules sit on each layout kind, not on `Ui.Listing`.** A listing would have to read `columns[].field` and `fields`, which are specific to each variant. A layout of another module would then go unjudged, and the listing would grow with every layout. No intermediate abstract carries them either: an abstract may not name `fields` or `columns`, which only its children declare, and the kinds taking inline fields cut across the other shared groups (`move`, `groups`, `span`).
- **One finding per bad entry, at the entry.** A verdict at the listing's `layout:` slot names no column and hides every bad entry but one, and a rule's message is static, so it cannot list them. `in:` already means this on resource rules, so referrer rules take it rather than a second word.
- **A form's baseline follows a reread of its record.** Diffing against the record the form started from would leave the panel showing a value the server no longer holds. Re-entering that start value would then send nothing, so the viewer's intent is silently lost.
- **The write-shape codes, not a code of their own.** An inline field is one more writer the update shape governs. A second code would name the same fix twice.
- **The field is declared here, not borrowed from an edit form.** A record's edit screen is a page of its own, and a cell depending on a form elsewhere would break when that page changes.
- **A one-member `PATCH`.** The row is the list shape, narrower than the record. Anything that sends more than the edited property either reads first or clears what the list did not select.
- **An inline write reloads as every listing write does.** A rule of its own would contradict the listing's reload rule. Beyond 10 loaded pages only the first page is refetched, and a record further down is replaced from the write's answer. An inline write that discarded its answer would show the old value there after a successful write.
- **No optimistic success.** While pending, the control shows the entered value but never as saved. A refusal reverts it, so the screen never shows a value the server did not accept.
- **A validator lives with a shown read, not with the page.** A validator kept after its read is gone refuses every later write of that record once someone else changes it, and nothing rereads it. A listing's delete hits this today. Dropping the validator only on a 412 still refuses the first write. Never sending one from inline fields drops the guard even while the record is shown. Per-row validators in list answers would ask every collection server for them.
- **Writes are ordered by the paths they name, not refused while pending.** A write cannot know the validator its predecessor will leave, and two writes to one target depend on their order (tick then untick, enable then disable). Disabling the control instead would drop the viewer's second edit and take its focus. Other keys lose:
  - **Method alone:** a `POST` action's URL is not its target.
  - **A URL convention:** targets often sit in the body or the query.
  - **A page-wide order:** an upload or a long call would hold every later write, and with no optimistic local state there is nothing to replay in order.
  - **An explicit `actsOn` or concurrency group:** opt-in, a misspelled group splits a queue with nothing to report it, and inline fields have no mutation to carry it. `invalidates` already says what a write changes, and a page that shows the change goes visibly stale without it.
- **A write that is not a property's value stays an action.** A status transition with its own route is a row action or a board's `move`.

## Verify

- `{ field: blocked }` in a task table draws a checkbox. Ticking it sends exactly `PATCH /api/tasks/7` with `{ "blocked": true }` and no `GET`, and every listing over `/api/tasks` reads again.
- A list shape that omits `notes`: after a flip the record still holds its `notes`.
- In a listing with 12 pages loaded, an inline tick on page 12 shows the server's value once its answer arrives. Against a server answering `204`, it keeps the entered value.
- `fields: [blocked]` on a card layout draws the checkbox in `row-fields`, before the card's row actions. With `rowActionsDisplay: menu` it stays outside the menu.
- On a board card, `blocked` and `priority` changed within 50 ms send two `PATCH`es in order, and both succeed. With task 7's page open in a panel beside the board, the second carries the first answer's `ETag`. Ticking then unticking quickly leaves the server unticked.
- Open task 7's page, close it, let another session change task 7, then tick `blocked` in the table: the `PATCH` carries no `If-Match` and succeeds. A listing delete after the same sequence succeeds.
- With task 7's page open in a panel, a forced `412` reverts the checkbox and rereads the panel and the listing. The next tick carries the panel's new `ETag` and succeeds.
- `/my-feature/enable` then `/my-feature/disable` from two buttons, each invalidating `/my-feature`: the second is sent only after the first answers, and the feature ends disabled.
- Archive on task 7's row, then an inline tick on that row: the `PATCH` waits for the archive. With task 7's page open, it carries the reread's `ETag` and gets no `412`.
- Inline edits of tasks 7 and 8 are in flight together. A slow upload from task 7's row does not delay task 8's edit. `POST /api/import` (invalidating `/api/accounts`) does not delay `PATCH /api/accounts/3`.
- `concurrency:` in a manifest is removed by `telo migrate` and is `SCHEMA_VIOLATION` afterwards.
- `write-order.json` passes on `ui-react`, including the rows where two wildcard patterns overlap.
- A 400 with `data.issues` at `/body/dueOn` reverts the date box and shows the message on it. A 500 reverts and shows the row failure.
- A pending checkbox keeps keyboard focus and carries `aria-busy="true"`.
- A slider sends once on release, not while dragging. A text input sends on Enter, not per keystroke. Escape reverts without sending.
- A row whose `visible` condition fails draws the value as text. In a picker column that text is the person's name.
- `values.nope` in an inline field's `visible` is `CEL_UNKNOWN_FIELD`.
- `fields: [{ kind: Ui.InputField, property: status, control: toggle }]` on a card layout is `UI_FIELD_CONTROL_UNSUPPORTED` at that entry.
- `Stars.Rating` with its single `resolveInputs` rule reports `STARS_RATING_UNBOUNDED` on `title` in a form, a prompt, a nested object field, a table column and a card layout, with no edit to `ui`. `inputs.modle` in its condition is `CEL_UNKNOWN_FIELD`.
- One named card layout used by two listings reports `UI_WRITE_SHAPE_MISMATCH` once per listing whose update shape it misfits.
- A nested `Ui.ObjectField` whose field asks `toggle` of a string is `UI_FIELD_CONTROL_UNSUPPORTED`, as before. So is a `MetricsUi.ExpressionField` over a property that is not an expression tree.
- Each refusal in `refused.yaml` is reported by `telo check` at its entry, and each fails a run with its `ERR_` twin. `{ field: notes }` yields exactly one diagnostic, `UI_LAYOUT_PROPERTY_UNKNOWN`, and `{ field: id }` exactly one, `UI_WRITE_SHAPE_MISMATCH`. Moved onto a list, board, calendar, timeline and tree layout, each table refusal reports the same code.
- A `CrudUi.Admin` whose table layout holds `{ field: id }` reports `UI_WRITE_SHAPE_MISMATCH` at `layout.columns[0]`, and fails a run with `ERR_UI_WRITE_SHAPE_MISMATCH`.
- A table with two bad columns gives two findings, at `layout.columns[0]` and `layout.columns[1]`. A named card layout used by two listings over different collections gives one finding per listing and bad entry, on the layout's own line, each message naming its listing. `in: /colums` on a test kind is `REFERRER_RULE_INVALID` at the kind, and `in:` beside `peers:` is too.
- After ticking `blocked` inline with task 7's page open in a panel, the panel's checkbox shows ticked. A title save from the panel then sends only `{ "title": … }`, with the latest `ETag`.
- `{ inputs: /collection/schemas/updat }`, `2/modle`, a pointer climbing above the kind document, `1/source/collectio` and a member key `modle` in a `passes` are each `X_TELO_REF_INVALID_PASSES` at check and `ERR_X_TELO_REF_INVALID_PASSES` at registration, and no `CONTRACT_*` appears at a call site. `1/source/collection/schemas` checks clean. `tests/check-run-agreement.yaml` pins it, and a field rule over `inputs.model.properties` refusing at check and at run, on both kernels. `inputs.collection.schemas.updat` in a rule condition is `CEL_UNKNOWN_FIELD`.
- At run time an inline field's `model` is the collection's effective update shape.
- `CheckTheme` passes for `UiReact.defaultTheme` and `ui-react-radix`'s theme with the inline scene.
- In VS Code, completion offers `passes` on an `x-telo-ref` and `resolveInputs` on a referrer rule, each with its hover text.
- In studio's generic schema form, a table column offers the three branches, and a `field` or `fields` entry offers a property name or a field kind's form, with no studio change.

## Bookkeeping

- **Docs:** `listing-layouts.md` (`fields`, the field column, the content-tree limit), `field-kinds.md` (a field kind's one rule over `inputs.model`, and what an owner-filtered rule misses), the `form.md` and `listing.md` code tables and validator texts, and `mutation.md` § "Pressing and `concurrency`" and its wire table (validators tied to shown reads; writes ordered by the paths they name; `concurrency` gone). `ui-react`'s `app.md`. `crud-ui`'s `admin.md`: inline fields in a forwarded layout. In `ui-react`, `styling.md` (`row-field`, `row-fields`). `docs/extend/referrer-rules.md` gets a `resolveInputs` section stating how it differs from `resolve:`, and an `in:` section: `this` exists only under `in:`, as on resource rules, with the anchoring rule. `form.md` § "What it starts from", § "What it sends" and the `autosave` baseline: a reread moves the baseline; the `x-telo-ref` reference gets `passes`. The `x-telo-ref` and referrer-rule lines in the root `CLAUDE.md` and `analyzer/nodejs/CLAUDE.md`.
- **Data, styles and tests:** the part list; the styles of the default theme, `ui-react-radix` and `examples/ui-gallery`; the `saving` description in `Ui.Translations`; `analyzer/check-conformance/` rows for each `X_TELO_REF_INVALID_PASSES` case, an invalid `in:` and `in:` beside `peers:`; `conformance/merge-patch.json` and `form-writes.json` rows for a reread with untouched and with typed fields; the rows of `conformance/merge-patch.json` for the validator lifetime; `modules/ui/conformance/write-order.json`, run by `ui-react`; a `migrations:` entry on the `ui` library removing `concurrency`, with `examples/report-console` and its radix fixture rewritten; a `crud-ui` manifest test for an Admin layout with inline fields. In-repo columns that pair `value` with an edit move to the field branch. `examples/ui-gallery` gets a table and a board with inline fields and tests under its `tests/`.
- **Guides:** the hub `build-ui` guide, which is at 32,760 of its 32,768 bytes, so the inline-field text replaces wording cut elsewhere in it. The primer and `modules/CLAUDE.md`, including its validator paragraph and `concurrency` clause.
- **Benefits ledger:** "Edit a value where it is shown" under Standard library. Under For module authors, a field kind's rule judged wherever the field is placed.
- **Release:** `Added` fragments (`telo release add`) for `kernel`, `analyzer`, `ui`, `ui-react`, `ui-react-radix`, `ui-react-conformance`, `metrics-ui` and `crud-ui`. The `ui` and `ui-react` fragments describe the removal of `concurrency`. The `ui-react` fragment covers its code entries `@telorun/ui-react` and `@telorun/ui-react-contract`. Run `telo release floor` with the change, since `ui` and `metrics-ui` adopt the new keys.
