---
status: done
priority: medium
depends-on: []
packages: [analyzer/nodejs, analyzer/rust, kernel/nodejs, kernel/rust, modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, modules/metrics-ui, modules/crud-ui, examples/ui-gallery, examples/report-console, examples/draw-shapes-agent, apps/hub, apps/authoring-agent, docs]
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
| 10 | An earlier write is refused (a `4xx`) while later writes held behind it wait | The held writes are not sent: they were made assuming the earlier one succeeded (a `disable` after a refused `enable` would fail too). Each writer says why, and the server's value stays shown. |
| 11 | An earlier write gets no answer, or a `5xx` | Its outcome is unknown, so the writes held behind it are not sent, and every reader of the paths it names reads again, so each control shows what the server holds. |
| 12 | One record shown in two places (a table and a board, a table and its page in a panel) | Edits from either place are ordered against each other, and both places show the server's value afterwards. |
| 13 | The record's page was open earlier and is now closed; someone else changes the record; the viewer then edits it inline or deletes it from the listing | The write is not refused because of the closed page's stale validator. |
| 14 | The record's page is open in a panel, holding a form, while the viewer edits that record inline | The panel shows the new value, and a later save from the panel does not send the inline edit back. |
| 15 | An inline edit on page 12 of a listing with 12 pages loaded | The edited row shows the server's value afterwards, although a reload refetches only the first page. |
| 16 | Another tab or another viewer writes the same record | Only the server can order these. While the record is shown, a stale write is refused with a `412` rather than silently overwriting. |
| 17 | Writes whose order matters across different targets (adding a member, `POST /api/projects/7/members`, then archiving the project, `POST /api/projects/7/archive`), or an API that refuses overlapping calls | The first are ordered because their `invalidates` name a common path (`/api/projects/7/**`). The second is the server's to serialize at its route: a page cannot stop a second tab, viewer or replica from overlapping. |

## Constraints

None.

## Surface

**Added**

- `Ui.TableColumn` — abstract `Telo.Invocable` every table column kind extends: `header?`, `style?`. Called with `{ model, collection, relations }`, it answers `{ problems, spec?, assets }`.
- `Ui.ValueColumn` — a column showing a value: `value`, `to?`. A bare property name in `columns` is exactly `{ kind: Ui.ValueColumn, value: !cel "row.<name>" }`.
- `Ui.ComponentColumn` — a column drawing a component per row: `cell`.
- `Ui.FieldColumn` — a column whose cell is an inline field: `field`, a `Ui.InlineEdit`. Its header, sort and read-only text come from the property.
- `Ui.ColumnEntry`, `Ui.TableColumnAnswer` — exported named shapes: one `columns` entry (a property name or a column kind), and what a column kind answers.
- `fields` — key on `Ui.ListLayout`, `Ui.CardLayout`, `Ui.BoardLayout`, `Ui.CalendarLayout`, `Ui.TimelineLayout` and `Ui.TreeLayout`: a list of property names and `Ui.Field` kinds, drawn beside each record's row actions.
- `Ui.InlineEdit` — exported named shape of one inline field (a property name or a `Ui.Field` reference), behind every `fields` entry and a field column's `field`.
- `passes` — key on `x-telo-ref` of a `use: call` slot: a map from input member to where the call takes it, a Relative JSON Pointer from the slot's value or `{ inputs: <JSON Pointer> }`, a member of the inputs the declaring resource is itself called with by its direct caller.
- `resolveInputs` — key on an `x-telo-referrer-rules` entry: JSON Pointers into what the slot reaching the resource passes, bound as `inputs`.
- `X_TELO_REF_INVALID_PASSES` (twin `ERR_X_TELO_REF_INVALID_PASSES`) — a `passes` location that is malformed, that climbs above the kind document, that reaches no property the declaring kind's schema declares (walked as a rule's `resolve:` pointer is), or an `{ inputs: }` pointer naming a member the declaring kind's `inputType` lacks; or a member key the slot kind's closed `inputType` does not declare.
- Styling parts `row-field` (one inline control, in a cell or a record) and `row-fields` (a record's inline fields). `row-field` carries the existing `data-pending` (entered and not yet applied) and `data-invalid` (what it holds is refused) states, with their meaning unchanged.
- Wire: a table column spec is tagged on `type` (`value`, `component`, `field`), and the `field` branch carries the inline field spec. `fields` on the six layout specs above holds inline field specs, `[]` when none is written. An inline field spec is a form's field spec of any `type` but `file` (`$defs/InlineField` of `Ui.SpecNode`).
- `ERR_UI_REQUEST_NOT_SENT` — the `error.code` of a write dropped unsent because a write it was held behind was refused or ended with no known outcome; `error.status` is absent.
- Keyed text `requestNotSent` in `Ui.Translations` and the fourteen `Ui.<language>Translations` — "Not sent, because the change made before it was not confirmed."
- Keyed texts `valueMember` ("{$name}: {$value}"), `valueSeparator` (", ") and `valueMore` ("+{$count} more", with plural cases) in `Ui.Translations` and the fourteen `Ui.<language>Translations` — one member or entry of a value drawn as text, the separator between its parts, and the count of those left out.
- `present` — required member of the `object` and `keyValue` field specs on the wire: how the property's value is presented as text.
- `update` — member of the `listing` node on the wire: the collection's `schemas.update`, self-contained, present when the collection declares one. An inline field's property is typed and held by it; the node's `schema` stays the shape the record's `values` root is typed by.
- `conformance/presentation.json` in `ui`, run by `ui-react`: the text every renderer draws a value as.

**Changed**

- `columns` on `Ui.TableLayout` — each entry a property name or a `Ui.TableColumn` kind. A key another column kind declares is `SCHEMA_VIOLATION`. A `ui` library migration rewrites a column holding `cell` to `kind: Ui.ComponentColumn` and any other written column to `kind: Ui.ValueColumn`.
- `referrer` on an `x-telo-referrer-rules` entry — may be omitted beside `resolveInputs`.
- `in` on an `x-telo-referrer-rules` entry — as on a resource rule: a collection of the declaring resource, binding `this` and `key`, each verdict anchored at its element; exclusive with `peers`.
- A `Ui.Form` editing a record — when its query rereads the record's address, the form's baseline becomes the record read, and every field the viewer has not changed takes the new value.
- `UI_WRITE_UNDECLARED`, `UI_WRITE_SHAPE_MISMATCH`, `UI_LAYOUT_PROPERTY_UNKNOWN` — also reported for an inline field. `UI_WRITE_SHAPE_MISMATCH` is also reported for an inline field over a property the update shape types as a file or a list of files.
- `UI_FIELD_GROUP_UNKNOWN` — also reported for an inline field.
- `UI_LAYOUT_PROPERTY_UNKNOWN` — also reported for a property name in a table's `columns` the listing's model does not declare, twinned by `ERR_UI_LAYOUT_PROPERTY_UNKNOWN` when the listing is first read.
- Every wire `present` (on `Ui.ValueColumn` and `Ui.FieldColumn` column specs, the `value` and `time` nodes and both `list` column branches) — an open object becomes the closed, recursive `$defs/Presentation` of `Ui.SpecNode`: a scalar's `type` and `format`, an object's `members` and `additionalProperties`, a list's `items`.
- The referrer rules of `Ui.InputField`, `Ui.ChoiceField`, `Ui.PickerField`, `Ui.DateRangeField`, `Ui.ParsedTextField`, `Ui.ObjectField`, `Ui.KeyValueField`, `Ui.FileField` and `MetricsUi.ExpressionField` — one rule per code over `inputs.model` instead of one per owner (`Form`, `Prompt`, `ObjectField`). Codes unchanged.
- The page's validator rule — a path's `ETag` is kept while a query node reading that resolved path is mounted, and dropped with the last one. It is sent as `If-Match` on a `PATCH`, `PUT` or `DELETE` to the path only while such a node is shown. A change announced there while every such node is hidden drops it. A write to a path whose read is in flight waits for that read. This holds for forms, mutation calls, inline fields and a listing's delete alike.
- `invalidates` on `Ui.Mutation` — besides announcing, it orders writes: writes naming a common path (a `PUT`, `PATCH` or `DELETE`'s `url`, their `invalidates`, a listing row's address) are sent one at a time, in order, and a write held behind one that does not succeed is not sent.
- A write that gets no answer or a `5xx` — announces the paths it names as a `2xx` does, so their readers read again.
- `collection` input of `Ui.ListingLayout` — a closed object (`model`, `key`, `query`, `relations`, optional `identity`) that now also carries `schemas: { create?, update? }`.
- Keyed text `saving` in `Ui.Translations` — drawn while any write is awaited, an inline field's included.

**Removed**

- `concurrency` on `Ui.Mutation`, and its member on `Ui.MutationSpec` on the wire — rewritten away by a `ui` library migration. `Ui.MutationSpec.id` stays, naming the declaration.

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
  - **Need:** a card layout with two bad `fields` entries must give two findings, one at each entry. A referrer rule gives one verdict at the listing's `layout:` slot, naming no entry.
  - **Existing vocabulary:** `peers:` iterates the referrer's collection, not the declaring resource's. A rule's `message` is static, so it cannot name the entries that failed.
  - **A module:** a rule's binding and anchoring are the analyzer's.
  - **Widening an existing term:** this is the widening. `in:` keeps every promise it makes on a resource rule.
  - **Replacing one:** nothing it could replace.
  - **Future uses:** `UI_LAYOUT_*`-style rules of any layout kind over its own entries and the listing's collection, such as a board's per-column `groups` entry against the collection's facets.
  - **Editor:** the same annotation keyword schemas that offer `in:` on resource rules. No new editor work.

## Impact

- **Performance:** each `resolveInputs` rule is judged once per distinct binding a referrer slot passes, which is one per listing for a layout's fields. `passes` resolves one level of forwarding at each call site during check and load. Nothing is added per request. The renderer draws one control per inline cell and keeps one set of unsettled writes with the paths each names.
- **Complexity:**
  - A new analyzer binding (`passes` plus `resolveInputs`, and `in:` on referrer rules), with Rust and kernel twins.
  - A form's baseline that follows a reread.
  - About thirty `ui` field rules rewritten as nine.
  - Four inline-field rules on each of six record layouts and on `Ui.FieldColumn`.
  - The table column abstract with three column kinds and a migration.
  - A closed `collection` input, and `fields` on six layouts.
  - One write-ordering rule in the renderer replacing `concurrency`.
  - Validators kept with mounted reads and sent with shown ones.
  - A popover editor for nested and map fields.
  - One presentation of nested values shared by every value drawn as text.
  - Two styling parts, and a conformance scene for every theme.

## Solution

**Editability is declared where the control is drawn.** A table column `{ kind: Ui.FieldColumn, field: blocked }` is a checkbox. That column has no `value`: its header, sort and read-only text all come from the property. A layout whose record is a node tree has no column to mark, so it takes `fields: [blocked, assigneeEmail]`. An entry is a property name, which is exactly `{ kind: Ui.InputField, property: <name> }`, or any field kind: a select over an option source, a picker of related records. A relation property named bare is entered with a picker from the listing's presentation, as on a form. Both keys hold the one shape `Ui.InlineEdit`.

**Drawn beside the row actions.** In every built-in layout but the table, the renderer draws a record's inline fields in a `row-fields` element ahead of its row actions. `rowActionsDisplay: menu` folds only the row actions, never a field. Inline controls never sit inside a record's `content` tree. `Ui.ComponentLayout` takes no `fields`, so the layout contract `ui_react_layouts-2` is unchanged.

**A table column is a kind.** `Ui.TableLayout.columns` lists property names and kinds under the abstract `Ui.TableColumn` (`header?`, `style?`). The table calls each with the `{ model, collection, relations }` the listing called it with (`passes`), and each answers `{ problems, spec?, assets }`:

- `Ui.ValueColumn` — `value` and `to?`, over `row` and `params`. Its header, sort, relation label and presentation come from the property its value names. A bare property name is exactly `{ kind: Ui.ValueColumn, value: !cel "row.<name>" }`.
- `Ui.ComponentColumn` — `cell`, a `Ui.Component` drawn per row.
- `Ui.FieldColumn` — `field`, a `Ui.InlineEdit`.

A key another column kind declares is `SCHEMA_VIOLATION`, with no rule. A column kind of another module extends `Ui.TableColumn`, answers one of the three column specs, and is placed with no change to `ui`. On the wire a column spec is tagged on `type` (`value`, `component`, `field`), one to one with the kind. A `ui` library migration rewrites a written column holding `cell` to `kind: Ui.ComponentColumn` and any other to `kind: Ui.ValueColumn`, and `telo migrate` writes it back.

**Judged against what the collection accepts.** An inline field writes through the listing's collection's `schemas.update`. Four rules judge it. They are stated once on `Ui.FieldColumn` and once on each of the six record layouts:

- `UI_WRITE_UNDECLARED`, `UI_WRITE_SHAPE_MISMATCH` and `UI_LAYOUT_PROPERTY_UNKNOWN` are referrer rules with `resolveInputs: [/model, /collection]` and no `referrer:`, with `in: /fields` on the six layouts. They are judged wherever a listing calls the layout, and the table passes its call on to each column.
- `UI_FIELD_GROUP_UNKNOWN` is a resource rule, with the same `in:` on the six layouts.

Each finding is anchored at its entry:

- for a layout written inline, `layout.columns[<n>]` or `compact.fields[<n>]`;
- for a named layout of the analysed modules, the entry in the layout's own document, the message naming the listing;
- for a layout a dependency wrote, the listing's slot.

At run time one shared function, called by `Ui.FieldColumn` and the six layouts, raises the `ERR_` twins. The codes mean what they already mean:

- a collection declaring no `schemas.update` is `UI_WRITE_UNDECLARED`;
- a property the listing's `model` lacks is `UI_LAYOUT_PROPERTY_UNKNOWN`, reported alone;
- a property the model declares that the update shape omits, types differently, or types as a file or a list of files (which a merge patch cannot carry) is `UI_WRITE_SHAPE_MISMATCH`;
- a field's `group` is `UI_FIELD_GROUP_UNKNOWN`, since a layout declares no groups.

A property name in `columns` the listing's model does not declare is `UI_LAYOUT_PROPERTY_UNKNOWN`, stated once on `Ui.TableLayout`.

`listing-layouts.md` tells the author of a layout with its own controller to take `fields` as `Ui.InlineEdit` and state the four rules. A `CrudUi.Admin` forwards its `layout` whole to its listing, so the listing's forward view judges the layout's own entries there, at the author's path. Admin needs no change: the analyzer counts a forward view among a declaration's referrers (below), so a column of a layout written inline at an Admin, or of a named layout the Admin references, is judged through the listing entry that calls it.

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

  An `{ inputs: }` location is read off the holder's callers, which are its referrers and nothing else. The referrers of a declaration are the declarations whose written reference names it — for one written inline, the declaration it is written in, at its written slot — and every forward view of those declarations that carries that reference forward. Plain and keyed analysis read this one rule: a keyed run reads each view as a region of the union's views, through its consumer, and builds none.

  A referrer-rule message names each declaration by what its author wrote. A finding about an inline declaration is reported at its top-level holder, under the holder's label, at the place written in full. An inline caller is "the inline <Kind> at '<place>'", a forward view "the <Kind> entry '<entry>'", each with " of <holder>" where it is not the declaration reported at. No generated name or view name reaches a message.
- **How `ui` adopts it.**
  - `Ui.Form.fields`, `Ui.Prompt.fields` and `Ui.ObjectField.fields` declare `passes: { model: 2/model }`.
  - `Ui.Listing.layout` and `compact` declare `passes: { model: 1/model, collection: 1/source/collection, relations: 1/source/relations }`. The layout abstract's `inputType` types `collection` as a closed object of what the listing passes at run time, which now includes `schemas`, so the binding is read onto those members. Once a slot's `passes` names members, every required member of the slot kind's contract must be named, so `relations` is passed too.
  - `Ui.TableLayout.columns` declares `passes: { model: { inputs: /model }, collection: { inputs: /collection }, relations: { inputs: /relations } }`, handing each column kind the call the table received.
  - `Ui.InlineEdit`'s field slot declares `passes: { model: { inputs: /collection/schemas/update } }`. `X_TELO_REF_INVALID_PASSES` checks every segment of the pointer, so a kind embedding `Ui.InlineEdit` must take `collection.schemas.update` in its own `inputType`.
- **Field kinds.** All eight field kinds of `ui` and `MetricsUi.ExpressionField` state each rule once, over `inputs.model`. A property written as a reference to a named shape keeps its canonical `{ $ref }` there, as the controller receives it, so `UI_FIELD_VALUE_MODEL_MISMATCH` is judged inline too. A field kind of another module does the same once, and is judged in a form, a prompt, a nested object field and a layout with no change to `ui`. A kind still filtering on `Ui.Form` / `Ui.Prompt` is judged in a layout only at run time. `field-kinds.md` says so and shows the one-rule form.

At run time the layout calls each inline field with `{ model: <the collection's update shape> }` and raises `ERR_<code>` for its problems, as a form does. It also raises the `ERR_UI_WRITE_*` and `ERR_UI_LAYOUT_PROPERTY_UNKNOWN` twins itself.

**What it sends.** `PATCH <basePath>/<key value>`, `application/merge-patch+json` as a form's edit is, with a one-member body: `{ <property>: <value> }`, or `null` for an emptied field. There is no read first, and nothing the list did not select can be cleared. `If-Match` is sent only while a node reading `<basePath>/<key value>` is shown, such as the record's page open in a panel beside the listing. A table on its own sends none, since a one-member patch depends on no other member. A 2xx updates the path's validator from its `ETag`. The listing then reloads as it does after its own item writes. `<basePath>` and `<basePath>/<key value>` are announced, and the loaded pages are refetched by the existing reload rule. With more than 10 pages loaded, a record beyond the first page is replaced from the write's answer, as after an edit or a move. A `204` carries no record, so the entered value stays drawn there. Until the reload lands, the control shows its entered value.

**A validator describes what is shown.**

- **Kept.** The renderer keeps, per resolved path, the `ETag` of the latest answer there (a query's `GET`, a `PATCH` or a `PUT`) while a query node reading the path is mounted. It drops the validator with the last such node.
- **Sent.** It sends the validator as `If-Match` on a `PATCH`, `PUT` or `DELETE` to the path only while at least one such node is shown.
- **Hidden.** A hidden node keeps its record and its validator, which still agree when it is shown again. A change announced at the path while every such node is hidden drops the validator, and the read runs again once one is shown.
- **Waiting.** A `PATCH`, `PUT` or `DELETE` to a path whose read is in flight waits for it and carries its `ETag`. So does a write queued behind one that announced its path.
- **Listings.** A listing's read keeps no validator: its answer is a page of a collection, not the record at any path.

So neither a closed nor a hidden record page refuses a later write to that record, a shown one always guards it, and the viewer's own action never earns them a false `412`.

**Writes that name one path go one at a time.** This holds for every method and every writer: inline fields, forms, mutation calls, moves and deletes. A write names:

- for a `PUT`, `PATCH` or `DELETE`, its resolved `url` path. A `POST`'s url names the handler, not what it changes, so creates on one collection and moves naming their card in the body do not wait on each other;
- each resolved `invalidates` entry, with a `*` / `**` entry as its pattern;
- for a write made on a listing's record (a row action, an inline field, a move, the listing's delete), that record's address `<basePath>/<key value>`.

Paths are compared as invalidation compares them: resolved, encoded and app-relative, with the query left out and a wildcard matching segment-wise. Two writes conflict when a path one names equals, matches or overlaps a path the other names. A write is held while an earlier write it conflicts with is in flight or held. It is sent once every one of those has succeeded, carrying the validator current when it is sent. A write ends in one of three ways:

- **succeeded**: a `2xx`, including a body its `outputModel` refuses. The writes held behind it go on.
- **refused**: a `4xx`. Nothing changed, so every write held behind it, directly or behind another held write, is dropped unsent.
- **unknown**: no answer, or a `5xx`. Held writes are dropped the same way, and the paths the write names are announced as after a `2xx`, along with a listing's own reload, so every reader of them reads again and each control shows what the server holds. The renderer sets no deadline of its own: aborting a request does not stop the server, so a write given up on could still land after writes sent once it was given up.

A write found at its turn to be unmakable — its record fails its schema, or its url does not resolve — sends nothing. It is neither refused nor unknown: the writes held behind it go on, and nothing is announced.

A dropped write is its writer's failure, with `error.code` `ERR_UI_REQUEST_NOT_SENT`, no `status`, and the text `requestNotSent`. A writer shows only the first of its writes that did not succeed. So a tick that is refused, followed by an untick that is dropped, shows the tick's refusal, and the box shows the server's value, which is the untick the viewer wanted. Writes made after a failure is drawn are new and are sent as usual.

A write's paths leave out two things: the listing's implicit `basePath` announcement, which would put every write of a table in one queue, and an `invalidates` entry that reads `result`.

So tick-then-untick lands in order. So do `/archive` and `/restore` on one row, and `/my-feature/enable` and `/my-feature/disable` from two buttons that both invalidate `/my-feature`. Edits to different records still go out together. `Ui.Mutation` loses `concurrency`. `parallel` is no longer true, and `serial` ordered writes by the declaration they came from, on one page only. Writes whose order matters across targets name a common path in `invalidates`. An API that refuses overlapping calls serializes them at its route, as a lease or lock around the handler does, which holds across tabs, viewers and replicas as a page queue cannot.

**Every field is drawn inline but a file.**

- A field whose spec one control draws (`input`, `choice`, `picker`, `dateRange`, `parsedText`) is drawn in the cell or in `row-fields`.
- A field drawn with several controls (`object`, `keyValue`) is drawn as a button showing the property's value as every value is presented as text: an object's members in declared order as "title: value", a map's entries in key order as "key: value", the first three joined by `valueSeparator` and the rest counted by `valueMore`. The button's accessible name is the field's label followed by that text, and an empty value shows the label alone. The button opens a `Ui.Popover` anchored to it, holding the field as a form draws it. It sends when the popover closes holding a changed value its model accepts. A value the model refuses keeps the popover open with its issues drawn, and Escape reverts. Its write is the nested merge patch of the property, with a removed member or map entry sent as `null`.
- A file cannot travel in a merge patch, so an inline field over one is `UI_WRITE_SHAPE_MISMATCH`, and no `file` spec reaches a renderer inline.

None of this depends on which field kind is placed.

**When it sends.** A field drawn by a control reporting `onCommit` in the controls contract sends on commit: Enter or leaving a text box, or letting go of a slider. Escape reverts it. A field drawn by any other control sends on change. No control is added to the contract. Each control is drawn with its field's label as its accessible name; in a table there is no visible label beside the column header.

**While pending** the control shows the entered value. Its `row-field` part carries `data-pending` and `aria-busy="true"`, and the control keeps focus and keyboard. It is neither native `disabled` nor `aria-disabled`, and `saving` is its busy text.

**On failure** the control reverts:

- a 400 issue whose pointer names the property is drawn on the control (`data-invalid`);
- a `412` rereads the listing and says the record changed (`requestPreconditionFailed`);
- anything else is drawn as the row's failure, as a row action's is (`requestFailed`);
- a write dropped behind one that did not succeed is drawn as the row's failure (`requestNotSent`), and the control shows the server's value once any reread lands.

**Per row.** The field's `visible` is read over the row as `values`, typed by the listing's `model`. Where it does not hold, a table cell draws the value as text and a record's `row-fields` leave the field out. The text is the option's label for an option-source field, otherwise what a value column presents for `row.<property>`.

**The record's form beside it.** When an inline write changes a record whose page is open in a panel, the panel's query rereads it. The form's baseline becomes the record read, and every field the viewer has not changed takes the new value; typed values are kept. A save from the panel then diffs against the record its validator describes, so it never sends back an inline edit it did not make.

**Controls and themes.** `UiReact.CheckTheme`, from `ui-react-conformance`, gains a scene drawing each inline control, so every theme is held to `row-field` and `row-fields`. `conformance/write-order.json` pins, for every renderer, what a write names, when two conflict and the send order. A renderer vector pins the reload after an inline write and the read-only fallback.

**Before / after.** Before, marking a task blocked takes four presses through its edit page. After, `{ kind: Ui.FieldColumn, field: blocked }` on a column draws a checkbox in every row, and ticking one sends `PATCH /api/tasks/7` with `{ "blocked": true }`.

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
          - kind: Ui.ValueColumn
            value: !cel "row.title"
            to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
          # Sent when an option is chosen.
          - kind: Ui.FieldColumn
            field: { kind: Ui.InputField, property: status, control: select }
          # Sent when the slider is let go; text in a finished task's row.
          - kind: Ui.FieldColumn
            field:
              kind: Ui.InputField
              property: priority
              control: slider
              visible: !cel "values.status != 'done'"
          # Sent when a person is picked; shows the person's name.
          - kind: Ui.FieldColumn
            field:
              kind: Ui.PickerField
              property: assigneeEmail
              options: !ref teamOptions
              surface: { kind: Ui.Popover, side: bottom, align: start }
          # A date box: sent on Enter or when it loses focus, Escape reverts.
          - { kind: Ui.FieldColumn, field: dueOn }
          # A checkbox, sent when ticked.
          - { kind: Ui.FieldColumn, header: Blocked?, field: blocked }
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
          - kind: Ui.ValueColumn
            value: !cel "row.title"
            to: { kind: Ui.OpenPage, page: !ref taskPage, pathParams: { id: !cel "row.id" } }
          - status
          - priority
          - assigneeEmail
          - dueOn
          - { kind: Ui.ValueColumn, header: Blocked?, value: !cel "row.blocked" }
```

After, `tasksPage` in `telo.yaml` above: each property that should be edited becomes `{ kind: Ui.FieldColumn, field: <property> }`, which has no `value`. Writing `value` on a field column is `SCHEMA_VIOLATION`.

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

`ui` declares its own slots the same way. `Ui.Form`, `Ui.Prompt` and `Ui.ObjectField` pass `{ model: 2/model }` to their fields. `Ui.Listing` passes `{ model: 1/model, collection: 1/source/collection }` to `layout` and `compact`. `Ui.TableLayout` passes the call it received to each column kind: `{ model: { inputs: /model }, collection: { inputs: /collection }, relations: { inputs: /relations } }`. `Ui.InlineEdit` passes `{ model: { inputs: /collection/schemas/update } }` to its field.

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
                    - { kind: Ui.FieldColumn, field: id }
                    # UI_LAYOUT_PROPERTY_UNKNOWN — Task has no `notes`; reported alone.
                    - { kind: Ui.FieldColumn, field: notes }
                    # UI_FIELD_CONTROL_UNSUPPORTED — `toggle` needs a boolean.
                    - kind: Ui.FieldColumn
                      field: { kind: Ui.InputField, property: status, control: toggle }
                    # STARS_RATING_UNBOUNDED — `title` is not a bounded number.
                    - kind: Ui.FieldColumn
                      field: { kind: Stars.Rating, property: title }
                    # UI_FIELD_GROUP_UNKNOWN — a layout declares no groups.
                    - kind: Ui.FieldColumn
                      field: { kind: Ui.InputField, property: blocked, group: flags }
                    # SCHEMA_VIOLATION — a field column takes no `value`.
                    - kind: Ui.FieldColumn
                      field: dueOn
                      value: !cel "row.dueOn"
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
- **A field column has no `value`.** `Ui.FieldColumn` states the property once, so it cannot show one property and edit another. A cell computing an expression while editing a property is not offered.
- **A layout-level list for node-tree layouts, not a key on the `value` node.** A `value` node is drawn in trees no listing owns, such as a reader's or an action's answer. An edit there would have no collection to write to and nothing to judge it.
- **Beside the row actions, never in a component layout.** Putting inline fields in a component's `actions` would change what that member holds, and a component that hides or folds `actions` would hide editors. A new record member needs `ui_react_layouts-3`, which rebuilds every component layout.
- **Rules over the call's inputs, not one per owner.** A layout holds no model, so an owner-filtered rule cannot judge a field placed in one. A rule per owner also grows with every owner of every module.
- **The inline rules sit on `Ui.FieldColumn` and on each record layout, not on `Ui.Listing`.** A listing would have to read keys specific to each variant, a layout of another module would go unjudged, and the listing would grow with every layout. On a table, the field column judges itself against the call the table passes on. No intermediate abstract carries them across the six record layouts: an abstract may not name `fields`, which only its children declare, and those kinds cut across the other shared groups (`move`, `groups`, `span`).
- **One finding per bad entry, at the entry.** A verdict at the listing's `layout:` slot names no column and hides every bad entry but one, and a rule's message is static, so it cannot list them. `in:` already means this on resource rules, so referrer rules take it rather than a second word.
- **A form's baseline follows a reread of its record.** Diffing against the record the form started from would leave the panel showing a value the server no longer holds. Re-entering that start value would then send nothing, so the viewer's intent is silently lost.
- **The write-shape codes, not a code of their own.** An inline field is one more writer the update shape governs. A second code would name the same fix twice.
- **The field is declared here, not borrowed from an edit form.** A record's edit screen is a page of its own, and a cell depending on a form elsewhere would break when that page changes.
- **A one-member `PATCH`.** The row is the list shape, narrower than the record. Anything that sends more than the edited property either reads first or clears what the list did not select.
- **An inline write reloads as every listing write does.** A rule of its own would contradict the listing's reload rule. Beyond 10 loaded pages only the first page is refetched, and a record further down is replaced from the write's answer. An inline write that discarded its answer would show the old value there after a successful write.
- **No optimistic success.** While pending, the control shows the entered value but never as saved. A refusal reverts it, so the screen never shows a value the server did not accept.
- **A validator is kept with a mounted read and sent with a shown one.** Each alternative fails:
  - A validator kept after its read is gone refuses every later write of that record once someone else changes it, and nothing rereads it. A listing's delete hits this today.
  - Sending it from a hidden reader refuses a write the viewer made against a record they are not looking at.
  - Dropping it on hide leaves a node shown again drawing a record with no validator, which costs a reread per reveal or sends the write unguarded.
  - Dropping it only on a `412` still refuses the first write.
  - Never sending one from inline fields drops the guard even while the record is shown.
  - Per-row validators in list answers would ask every collection server for them.
- **Writes are ordered by the paths they name, not refused while pending.** A write cannot know the validator its predecessor will leave, and two writes to one target depend on their order (tick then untick, enable then disable). Disabling the control instead would drop the viewer's second edit and take its focus. Other keys lose:
  - **Method alone:** a `POST` action's URL is not its target.
  - **A URL convention:** targets often sit in the body or the query.
  - **A page-wide order:** an upload or a long call would hold every later write, and with no optimistic local state there is nothing to replay in order.
  - **An explicit `actsOn` or concurrency group:** opt-in, a misspelled group splits a queue with nothing to report it, and inline fields have no mutation to carry it. `invalidates` already says what a write changes, and a page that shows the change goes visibly stale without it.
  - **A queue per mutation (`concurrency: serial`, a client mutation scope):** it orders by the declaration a write came from, not by what the write changes, so it serializes unrelated records and still overlaps across tabs, viewers and replicas.
- **A write held behind one that did not succeed is dropped, not sent.** It was made against a state the server never confirmed, and sending it applies an intent the viewer never had. Resending after a reread is the viewer's choice, never the renderer's.
- **A write that is not a property's value stays an action.** A status transition with its own route is a row action or a board's `move`.
- **A table column is a kind.** Value, component and field columns take different keys (`to` only on a value column, `field` only on a field column), so each is a kind under `Ui.TableColumn`. `kind` is the one discriminator `ui` lets an author write for slot values. `header` and `style`, taken by every column, sit on the abstract. A `oneOf` of keys loses three ways:
  - no module could add a column type;
  - every inline rule would guard on which key is present;
  - an editor would get one object holding every key.

  A bare property name keeps the common column as short as a form's field.
- **No duplicate check on inline fields.** Two inline controls of one property each write it at once and both show the record's value, so nothing conflicts as two entries of one form record do. On a table the check would also make the table read a key only one column kind declares.
- **Every field is drawn inline, and a file is refused by its type.** Whether a field fits a cell is decided by the value it edits, not by its kind:
  - a nested record or a map is edited in a popover from the cell, as data grids edit values too large for a cell;
  - a file is refused because the merge patch an inline write sends cannot carry bytes.

  A marker or an abstract declaring drawability loses: it is a claim beside the spec the kind answers, which nothing can hold it to, and single inheritance cannot carry a second such axis. Narrowing each kind's `outputType` loses too: a kind that keeps `Ui.Field`'s answer would pass `telo check` and fail at run.
- **A nested value is summarized, never shown as JSON.** Each part is shown with its name, because a member may be a boolean or a number. At most three parts are drawn and the rest are counted, so a cell and its accessible name stay bounded. `ui` builds the presentation from the shape and `conformance/presentation.json` pins the text, so every renderer draws the same. A member shown in full is a `Ui.ValueColumn` over `row.<property>.<member>`. A label with a count loses: for an object the count is the size of its schema, and the viewer must open each cell to read it.

## Verify

- `columns: [title, { kind: Ui.FieldColumn, field: blocked }]` draws a read-only title column and a checkbox column. Ticking a box sends exactly `PATCH /api/tasks/7` with `{ "blocked": true }` and no `GET`, and every listing over `/api/tasks` reads again.
- A `value` on a `Ui.FieldColumn`, and a `field` on a `Ui.ValueColumn`, are each `SCHEMA_VIOLATION` at that key. No resource or referrer rule states which keys may be present.
- A manifest with `{ value: …, to: … }` and `{ cell: … }` columns loads unchanged. `telo migrate` rewrites them to `kind: Ui.ValueColumn` and `kind: Ui.ComponentColumn` across `examples/`, `crud-ui` and `metrics-ui`.
- A column kind declared in another module, extending `Ui.TableColumn` and answering a `value` column spec, is accepted in `columns` with no change to `ui`.
- `row.nope` in a `Ui.ValueColumn`'s `value` is `CEL_UNKNOWN_FIELD`, and so is `values.nope` in a field column's `visible`. A property name in `columns` the model does not declare is `UI_LAYOUT_PROPERTY_UNKNOWN`.
- A list shape that omits `notes`: after a flip the record still holds its `notes`.
- In a listing with 12 pages loaded, an inline tick on page 12 shows the server's value once its answer arrives. Against a server answering `204`, it keeps the entered value.
- `fields: [blocked]` on a card layout draws the checkbox in `row-fields`, before the card's row actions. With `rowActionsDisplay: menu` it stays outside the menu.
- On a board card, `blocked` and `priority` changed within 50 ms send two `PATCH`es in order, and both succeed. With task 7's page open in a panel beside the board, the second carries the first answer's `ETag`. Ticking then unticking quickly leaves the server unticked.
- Open task 7's page, close it, let another session change task 7, then tick `blocked` in the table: the `PATCH` carries no `If-Match` and succeeds. A listing delete after the same sequence succeeds.
- Task 7's page is open in a panel with its form hidden by a false `visible`, and another session changes task 7. An inline tick sends no `If-Match` and succeeds. Showing the form again reads task 7 again, and a save pressed before that read answers waits for it and carries its `ETag`.
- With the form hidden and nothing written in this tab, another session changes task 7. Showing the form again and saving sends the kept `If-Match`, gets `412`, and keeps what was typed.
- A listing's delete of task 7, with no query node reading `/api/tasks/7`, sends no `If-Match`.
- `conformance/merge-patch.json` has rows for kept while hidden, not sent while hidden, dropped on an announcement while hidden, and a write waiting for a read of its path in flight.
- With task 7's page open in a panel, a forced `412` reverts the checkbox and rereads the panel and the listing. The next tick carries the panel's new `ETag` and succeeds.
- `/my-feature/enable` then `/my-feature/disable` from two buttons, each invalidating `/my-feature`: the second is sent only after the first answers, and the feature ends disabled.
- Archive on task 7's row, then an inline tick on that row: the `PATCH` waits for the archive. With task 7's page open, it carries the reread's `ETag` and gets no `412`.
- Inline edits of tasks 7 and 8 are in flight together. A slow upload from task 7's row does not delay task 8's edit. `POST /api/import` (invalidating `/api/accounts`) does not delay `PATCH /api/accounts/3`.
- `concurrency:` in a manifest is removed by `telo migrate` (in `examples/report-console`, its radix fixture and `examples/draw-shapes-agent`) and is `SCHEMA_VIOLATION` afterwards. `Ui.MutationSpec` carries no `concurrency`.
- `POST /api/projects/7/members` then `POST /api/projects/7/archive`, each invalidating `/api/projects/7/**`: the archive is sent after the member answers.
- Three creates from the create page (`POST /api/projects`) are in flight together. Two moves of task 7 and one of task 8 through `POST /api/tasks/move` on a board: task 8's move is not held, and task 7's second move is sent after its first answers.
- Tick then untick `blocked` within a round trip, the tick answered `400`: exactly one `PATCH` is sent, the box shows unticked, and the tick's issue is drawn on it.
- `/my-feature/enable` answered `409`, with `/my-feature/disable` held behind it: `disable` is never sent, and its button's `failure` draws `ERR_UI_REQUEST_NOT_SENT` with the `requestNotSent` text.
- Write A answered `400`, B held behind A, C held behind B only, D unrelated: B and C are never sent, and D is.
- The server drops the connection on a tick, with an untick held behind it: the untick is never sent, `GET /api/tasks/7` and the listing read again, and the box shows the reread value. The same holds for a `503`.
- A `2xx` whose body `outputModel` refuses: the write held behind it is sent.
- An autosave dropped behind a refused write leaves the form unsaved and sends nothing until a value changes.
- `write-order.json` passes on `ui-react`, including the rows where two wildcard patterns overlap.
- A 400 with `data.issues` at `/body/dueOn` reverts the date box and shows the message on it. A 500 reverts and shows the row failure.
- A pending checkbox keeps keyboard focus and carries `aria-busy="true"`.
- A slider sends once on release, not while dragging. A text input sends on Enter, not per keystroke. Escape reverts without sending.
- A row whose `visible` condition fails draws the value as text. In a picker column that text is the person's name.
- `fields: [{ kind: Ui.InputField, property: status, control: toggle }]` on a card layout is `UI_FIELD_CONTROL_UNSUPPORTED` at that entry.
- `Stars.Rating` with its single `resolveInputs` rule reports `STARS_RATING_UNBOUNDED` on `title` in a form, a prompt, a nested object field, a table column and a card layout, with no edit to `ui`. `inputs.modle` in its condition is `CEL_UNKNOWN_FIELD`.
- One named card layout used by two listings reports `UI_WRITE_SHAPE_MISMATCH` once per listing whose update shape it misfits.
- A nested `Ui.ObjectField` whose field asks `toggle` of a string is `UI_FIELD_CONTROL_UNSUPPORTED`, as before. So is a `MetricsUi.ExpressionField` over a property that is not an expression tree.
- Each refusal in `refused.yaml` is reported by `telo check` at its entry, and each fails a run with its `ERR_` twin. `{ kind: Ui.FieldColumn, field: notes }` yields exactly one diagnostic, `UI_LAYOUT_PROPERTY_UNKNOWN`, and `{ kind: Ui.FieldColumn, field: id }` exactly one, `UI_WRITE_SHAPE_MISMATCH`. Moved onto a list, board, calendar, timeline and tree layout, each table refusal reports the same code.
- A `CrudUi.Admin` whose inline table layout holds `{ kind: Ui.FieldColumn, field: id }` reports `REFERRER_RULE_VIOLATED` with rule `UI_WRITE_SHAPE_MISMATCH` at `layout.columns[0]`, called through the `Ui.Listing` entry `listing`, and fails a run with `ERR_UI_WRITE_SHAPE_MISMATCH`. An unsupported control in that column's `field` is reported at `layout.columns[0].field`. The same Admin with the table as a named `Ui.TableLayout` (`layout: !ref table`) reports the finding at the table's own `columns[0]`, the message naming the listing entry.
- An analyzer corpus fixture forwarding an inline holder into an entry whose slot `passes` `{ inputs: }` on — one hop and two, and a named holder — passes the configuration differential, relation-site parity and by-name parity, raising no internal `DoorRefusal`. A relation key builds no view, and holds nothing whole by name for it.
- No `REFERRER_RULE_*` message in the corpus names a generated declaration or a forward view, nor contains `→`.
- Two `Ui.FieldColumn`s and two `fields` entries editing `blocked` raise no finding, and both controls show the server's value after either is ticked.
- A table with two bad columns gives two findings, at `layout.columns[0]` and `layout.columns[1]`. A named card layout used by two listings over different collections gives one finding per listing and bad entry, on the layout's own line, each message naming its listing. `in: /colums` on a test kind is `REFERRER_RULE_INVALID` at the kind, and `in:` beside `peers:` is too.
- After ticking `blocked` inline with task 7's page open in a panel, the panel's checkbox shows ticked. A title save from the panel then sends only `{ "title": … }`, with the latest `ETag`.
- `{ inputs: /collection/schemas/updat }`, `2/modle`, a pointer climbing above the kind document, `1/source/collectio` and a member key `modle` in a `passes` are each `X_TELO_REF_INVALID_PASSES` at check and `ERR_X_TELO_REF_INVALID_PASSES` at registration, and no `CONTRACT_*` appears at a call site. `1/source/collection/schemas` checks clean. `tests/check-run-agreement.yaml` pins it, and a field rule over `inputs.model.properties` refusing at check and at run, on both kernels. `inputs.collection.schemas.updat` in a rule condition is `CEL_UNKNOWN_FIELD`.
- At run time an inline field's `model` is the collection's effective update shape.
- `CheckTheme` passes for both themes with an inline object field's and key–value field's popover in the inline scene.
- An inline `Ui.ObjectField` over `address` (declared `street` titled Street, then `city` titled City) holding `{ "city": "Oslo", "street": "Main 1" }` draws `Street: Main 1, City: Oslo` on its button. The button's accessible name is `Address Street: Main 1, City: Oslo`. Its popover holds the nested fields. Closing it after changing `city` sends `{ "address": { "city": … } }`. Escape sends nothing. A refused nested value keeps the popover open with its issue drawn.
- An inline `Ui.KeyValueField`: removing entry `b` sends `{ "labels": { "b": null } }`.
- A `Ui.ValueColumn` over `row.address`, a `value` node over `data.address` and a `list` column over it draw the same text. No cell over an object or list ever draws text starting with `{` or `[`.
- An inline `Ui.KeyValueField` over a map of 40 entries draws `a: 1, b: 2, c: 3, +37 more`, the three smallest keys in code point order. It reads the same whatever order the server's JSON lists them in. With `lang: de`, the German set's `valueMember`, `valueSeparator` and `valueMore` are used.
- A list property `["x", "y"]` in a value column draws `x, y`. A boolean member draws `Blocked: Yes`, an enum member its option's label, and a `format: date` member its formatted date.
- An object whose members are all null draws nothing in a value column. Inline, its button shows `Address` and is named `Address`.
- A tree shape whose `children` items reference the shape itself serves its page, and its presentation is finite. A value nested ten levels deep draws at most three leaves.
- `conformance/presentation.json` passes on `ui-react`. A spec holding a member `present` does not declare fails `Ui.SpecNode`'s spec schema test.
- `valueMember`, `valueSeparator` and `valueMore` are in `Ui.Translations` and all fourteen `Ui.<language>Translations`, and the translations test passes.
- An inline field is typed by the update shape, not the list shape: an update shape `priority: { type: integer, minimum: 1, maximum: 5 }` over a list shape `{ type: integer }` draws a slider bounded 1 to 5, and emptying a nested `city` the update shape requires keeps the popover open with the issue drawn instead of sending.
- A held write whose record fails its schema, or whose url does not resolve, at its turn sends nothing, and the write held behind it is sent; nothing is announced for it (`conformance/write-order.json`).
- A bare property name in a table's `columns` the model does not declare is `ERR_UI_LAYOUT_PROPERTY_UNKNOWN` when the listing is first read.
- An inline `Ui.FileField` over a property the update shape types as a byte stream is `UI_WRITE_SHAPE_MISMATCH` at check and `ERR_UI_WRITE_SHAPE_MISMATCH` when the listing is first read. Over a string it is `UI_FILE_PROPERTY_INVALID`. No inline field ever draws `ERR_UI_NODE_INVALID`.
- Inline, a `Ui.ParsedTextField` whose property is not `valueModel`'s shape is `UI_FIELD_VALUE_MODEL_MISMATCH` at check. The same holds for an object field that does not fit its property (`UI_FIELD_MODEL_MISMATCH`) and a key–value field over a non-map (`UI_KEY_VALUE_PROPERTY_INVALID`). Each rule reports in a form, a prompt and an object field as before.
- In VS Code, completion offers `passes` on an `x-telo-ref` and `resolveInputs` on a referrer rule, each with its hover text.
- In studio's generic schema form, a table column offers a property name or a column kind, showing only the chosen kind's keys. A `field` or `fields` entry offers a property name or a field kind's form. No studio change.

## Bookkeeping

- **Docs:** `listing-layouts.md` (`fields`, the column kinds, the content-tree limit), `field-kinds.md` (a field kind's one rule over `inputs.model`, and what an owner-filtered rule misses), the `form.md` and `listing.md` code tables and validator texts, `listing.md` § "Nested values in a cell" (and the same line in `listing-layouts.md`, `field-kinds.md` and `nodes.md`), and `mutation.md` § "Pressing and `concurrency`", renamed "Pressing", and its wire table (validators tied to shown reads; writes ordered by the paths they name; a held write dropped behind one that did not succeed; `concurrency` gone, `id` the declaration's identity). `ui-react`'s `app.md`. `crud-ui`'s `admin.md`: inline fields in a forwarded layout. In `ui-react`, `styling.md` (`row-field`, `row-fields`). `docs/extend/referrer-rules.md` gets a `resolveInputs` section stating how it differs from `resolve:`, and an `in:` section: `this` exists only under `in:`, as on resource rules, with the anchoring rule. `form.md` § "What it starts from", § "What it sends" and the `autosave` baseline: a reread moves the baseline, and a dropped autosave is not resent until a value changes; the `x-telo-ref` reference gets `passes`. The `x-telo-ref` and referrer-rule lines in the root `CLAUDE.md` and `analyzer/nodejs/CLAUDE.md`.
- **Data, styles and tests:** the part list; the styles of the default theme, `ui-react-radix` and `examples/ui-gallery`; the `saving` description in `Ui.Translations`; `analyzer/check-conformance/` rows for each `X_TELO_REF_INVALID_PASSES` case, an invalid `in:` and `in:` beside `peers:`; `conformance/merge-patch.json` and `form-writes.json` rows for a reread with untouched and with typed fields; the rows of `conformance/merge-patch.json` for the validator lifetime; `modules/ui/conformance/write-order.json`, run by `ui-react`; a `migrations:` entry on the `ui` library removing `concurrency`, with `examples/report-console`, its radix fixture, its `tests/serves-the-console.yaml` expected wire and `examples/draw-shapes-agent` rewritten; `requestNotSent`, `valueMember`, `valueSeparator` and `valueMore` in `Ui.Translations`, the fourteen `Ui.<language>Translations` and the `texts.md` table; `conformance/presentation.json`; `ERR_UI_REQUEST_NOT_SENT` in the `record-contract.md` and `mutation-contract.md` outcome tables; `write-order.json` rows for each outcome class, the transitive drop, a `2xx` whose answer `outputModel` refuses, the announcement on an unknown outcome and a write found unmakable at its turn; a `crud-ui` manifest test for an Admin layout with inline fields. A `ui` library migration rewrites a written column to `Ui.ValueColumn` or `Ui.ComponentColumn`, and every in-repo table is rewritten; in-repo columns that pair `value` with an edit become `Ui.FieldColumn`. `examples/ui-gallery` gets a table and a board with inline fields and tests under its `tests/`.
- **Guides:** the hub `build-ui` guide, which is at 32,760 of its 32,768 bytes, so the inline-field text replaces wording cut elsewhere in it. The primer and `modules/CLAUDE.md`, including its validator paragraph and `concurrency` clause.
- **Benefits ledger:** "Edit a value where it is shown" under Standard library. Under For module authors, a field kind's rule judged wherever the field is placed.
- **Release:** `Added` fragments (`telo release add`) for `kernel`, `analyzer`, `ui`, `ui-react`, `ui-react-radix`, `ui-react-conformance`, `metrics-ui` and `crud-ui`. The `ui` and `ui-react` fragments describe the removal of `concurrency` and where each former use goes. The `ui-react` fragment covers its code entries `@telorun/ui-react` and `@telorun/ui-react-contract`. Run `telo release floor` with the change, since `ui` and `metrics-ui` adopt the new keys.
