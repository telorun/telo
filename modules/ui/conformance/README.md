# Conformance rows

Data files a renderer's tests read, so every renderer answers what `ui`
answers. Each is one JSON object, `{ description, rows }`, every row carrying a
`name` and the case's inputs and expected outcome. All twenty-nine ship with the
module through `files:`. `clock.json` has `scenarios` and `offsets` instead of `rows`;
`date-ranges.json` has `presets` beside its `rows`, and `listing-reads.json`
`bars`; `addresses.json` has `props`. `form-parameters.json` has `now`, `timeZone` and `forms` beside its `rows`. `file-extensions.json` is a table, not rows: `{ description, source,
extensions }`.

| File | Pins |
| --- | --- |
| `match.json` | what a `Ui.Match` condition holds for a value |
| `control-fits.json` | which control fits which property, the rule `Ui.controlFits` states |
| `variant-refusals.json` | which variant of a union field a property cannot hold: it holds no object, or no shape it allows fits the variant's model |
| `file-cardinality.json` | how many files a property holds, read as declared, the rule `Ui.fileCardinality` states |
| `never-kept.json` | which properties an address or a state store never keeps, the rule `Ui.neverKept` states |
| `listing-reads.json` | the exact requests a listing's read plan sends, and the parameters a filter bar's held values send |
| `addresses.json` | the text an address or request target resolves to, or the parameter it is unresolved for; and what a component receives for each of its properties, a declared address included |
| `current-location.json` | whether a link to an address is marked as the current location |
| `invalidations.json` | which readers an invalidation entry, with its `*` / `**` segments, reads again |
| `filter-tokens.json` | how text typed into a search-box filter bar becomes the bar's values |
| `template-bindings.json` | the body a query's `input.body` template resolves to from the roots it reads |
| `merge-patch.json` | the merge patch an edit form sends, what it holds once its record is read again, the `If-Match` its own save carries, and the one any other write carries while a node reading its path is shown |
| `write-order.json` | the paths a write names, when two writes conflict, and the order writes are sent, dropped and announced in for each way a write ends |
| `form-writes.json` | when entered values settle, what a form's `form` root holds, and when its `autosave` sends, a write dropped, refused or flushed and a read again included; an `autosave` row's `stored` is the record saved where its `start` differs, and a `reread` step's `addressed` says only the page's address tells what is held from what was read |
| `form-parameters.json` | how a form with `parameters` reads the page's address and writes it: values and lists as text and back, presets, two instants in a zone, what is cleared and what is ignored |
| `form-placement.json` | what `form` and `data` read in a content tree under a query that follows a form: the record the drawn answer was read for, not a newer settled one, and in `failure` the answer still drawn, or null |
| `toasts.json` | how long a toast stays, how many show at once, which toasts are one, and what a toast's call does when pressed, dismissed or dropped while pending, its inputs failing or holding nothing included |
| `delegated-outcomes.json` | the three outcomes of a delegated expression over its roots: a value, nothing, a failure |
| `integer-binding.json` | how a root's JSON numbers are put in the representation its schema declares before an expression reads them |
| `enablement.json` | which rule's message an enablement shows, an erroring or null rule counting as failing, and the wire form of one rule or a list |
| `clock.json` | the cadence of the `clock` root: ticks, batching, redraw only on a changed result, deferral under hidden content, and the server-offset estimate |
| `defaults.json` | the chains by which an application's defaults fill a control step, a page width and every other member an element leaves out |
| `date-ranges.json` | a date range preset resolved against the server's clock in the delivered zone, what makes a preset unavailable, week numbers, stepping, the first instant of a day, and how a held range is written and read back |
| `parsed-text.json` | what a parsed-text field shows, holds and asks its `parse` and `format` routes for, and whether a submission over it waits, is blocked or goes |
| `held-values.json` | what a form field does with a stored value its control cannot enter, one of another branch of a union: shown read-only, sent unchanged, removable, replaceable by a value of the entered branch, still held to the model |
| `repeater.json` | what a repeater field sends and refuses: each row sent whole with the members no nested field enters kept as read, rows added, removed and moved with the order sent, a map's empty, repeated or pattern-refused key refused before anything is sent |
| `union.json` | what a union field sends and refuses: a stored record matched to its variant by the discriminator, the chosen variant alone checked and sent, what each variant held kept while another is chosen, nothing chosen leaving the property out, a stored variant not offered sent unchanged |
| `issue-landing.json` | the field an issue of a 400 problem lands on, a field nested in an object field, a union's variant or a repeater's row included, or that it lands under the form |
| `file-extensions.json` | the closed table from a file name's extension to the media type a file is judged by, generated from the IANA-registered types of a pinned `mime-db` |
| `file-admission.json` | the media type a picked or dropped file is worked out to, which `mediaTypes` it matches, the picker's filter, and which files a file field admits into its value and what it shows for the rest |
| `presentation.json` | the text a value is drawn as wherever a renderer draws one — a value column, a field column's read-only text, a `value` node, a `list` column, an inline object or key-value field's button: members, entries and items, the three-leaf bound and `valueMore`, skipped empty parts, code point key order |

## `listing-reads.json`

One row is one read of a listing — one value of the plan's product: a group, a
shown period, a tree level — and one event on it. Its members:

| Member | |
| --- | --- |
| `name` | what the row shows |
| `listing` | what every read of the listing carries: `basePath`, `pageSize`, `filters` (the listing's own, as the `[name, value]` pairs sent), `bar` (the filter bar's, in the bar's order), `sort` (the viewer's: one property, `-` before it for descending; absent for none), and `paging` (the listing's, which only a `refused` reload depends on) |
| `reads` | the layout spec's `reads`, as `ui` produces it |
| `read` | which read of the product: `group` (a group's value, as sent), `period` (`{ from, to }`, the shown period's first and last moment, as sent), `parent` (the key of the record whose children are read; absent for the roots) |
| `event` | `open` (the read's first page), `more` (its next page), `reload` (the pages loaded, read again), `values` (one page of the grouping's values) |
| `loaded` | with `more` and `reload`: the `next` each page loaded so far answered, in order |
| `refused` | with `reload`, `true` where the read was last refused with 401, 403, 404 or 410, so none of its pages is drawn: it reads those loaded again from the first, at most ten, and under `pages` the first alone |
| `answers` | with `reload`: the `next` each refetched page answers, in order |
| `relations` | with `values` over a relation: each relation's source, `{ basePath, pageSize }`, by the key `reads.groups.relation` names |
| `requests` | what is sent, in order, each `{ path, params }`: the app-relative path and the query parameters as `[name, value]` pairs in the order sent |

A request's parameters come in one order: `limit`, then `cursor`, then `sort`
(or `facet`, which carries no sort), then the listing's filters, the bar's, and
last what the plan adds — the group's `<property>=<value>`, the period's bounds
(`<start>.gte` and `<start>.lte`, or with `end` the overlap pair `<start>.lte`
and `<end>.gte`), and the tree level (`<parent>.absent=true` for the roots,
`<parent>=<key>` for a record's children).

A reload refetches the pages loaded from the first, each with the cursor the
refetch before it answered, since a cursor is opaque, and stops at an answer
with no `next`. With more than 10 pages loaded in one read it refetches the
first page alone.

`ui` produces the rows' requests through the functions `@telorun/ui` exports
(`pageRequest`, `reloadRequests`, `valuesRequest`); its own unit test holds them
to every row.

### `bars`

One row is a filter bar's held values and the parameters they send when a
listing reads the first page of a sequence — what a row's `listing.bar` is. Its
members:

| Member | |
| --- | --- |
| `name` | what the row shows |
| `now` | the page's server clock when the first page is read (RFC 3339) |
| `timeZone` | the zone delivered with the page |
| `device` | what the viewer's device reports, its own `now` and `timeZone`; nothing may read it, and `ui`'s runner sets the process's clock and zone to it |
| `fields` | the bar's filters, as much of each wire entry as the parameters read: `{ type: value, property, operator, schema }` or `{ type: dateRange, property, format, presets, maximumLength? }`, `presets` `{ items, weekStart }` or `null` |
| `holding` | the bar's values by filter key — the property, with `.<operator>` unless it is `eq`, or `.range` for a date range — each a list of texts as the address spells them |
| `params` | the `[name, value]` pairs sent, in the bar's order |

The rules the rows pin:

- A plain filter sends `<property>` under `eq`, else `<property>.<operator>`,
  one pair per value, as held.
- A value spelled `now<sign><count><unit>` on a `date` or `date-time` filter
  with `eq`, `gt`, `gte`, `lt` or `lte` is resolved in the delivered zone:
  `minute` and `hour` move the instant; `day` and `week` the zone's calendar day,
  keeping its clock time; `month` and `year` the calendar month, the day held to
  the shorter month's last. A clock reading a daylight-saving change skips is
  the instant the clock before the change would show it, and one it repeats the
  earlier. A `date-time` filter is sent the instant in UTC with milliseconds
  (`2026-03-28T13:00:00.000Z`), a `date` one that moment's day in the zone. On
  any other filter the spelling is sent as written.
- A date range holds a preset's name or `<from>/<to>`, `..` for an open end, read
  as `date-ranges.json` reads a written range; a name resolves against `now` in
  the zone. Over `date` it sends `<property>.gte` the first day and
  `<property>.lte` the last; over `date-time`, `<property>.gte` the first
  instant of the first day and `<property>.lt` the first instant of the day
  after the last, in the zone, in UTC without milliseconds; two instants held, or a
  preset of minutes or hours, are sent as they are. An open end sends
  nothing for its side. A range that is dropped, cleared, holds no day or is
  longer than `maximumLength` sends nothing.

Every later page of the sequence sends the same values; a reload or a change of
the bar's values starts a new one. `ui`'s own unit test holds `barParams` to
every row.

## `addresses.json`

One row is one address in the wire form `ui` produces (`{ path, pathParams,
queryParams }`, every member a delegated binding: `{ expression, chain? }` or
`{ value }`), the `roots` its expressions read from (`schemas` saying what each is
typed from), and
either `url` — the text it resolves to — or `unresolved`, the `parameter` the
`ERR_UI_ADDRESS_UNRESOLVED` error names (`path` when the whole address, or a
path read from data, is unusable). The rules the rows pin:

- A literal `path` is a template; a `{name}` segment is replaced by the value of
  `pathParams.<name>`, percent-encoded as one segment so only RFC 3986's
  unreserved characters stay, a whole `.` or `..` becoming `%2E` / `%2E%2E`.
  An integer is its decimal; an empty, null, absent or non-text value is
  unresolved.
- A `path` read from data — an expression of any kind — is used as it is, never
  expanded as a template and never a wildcard. One yielding a whole address (a
  map of `path`, `pathParams` and `queryParams`) is expanded as that address
  written out.
- A member holding nothing (null, or a plain chain with a missing step) leaves a
  path parameter unresolved and a query parameter out; a member whose expression
  fails leaves the whole address unresolved, for that parameter.
- `queryParams` follow in declaration order, form-urlencoded; null, absent and
  empty lists are left out, a list repeats its key, a boolean is `true` or
  `false`, a number its JSON text. They are appended after the path's own query
  and before its fragment.
- The result is held to the address rule: under the mount, or an `https:`,
  `http:` or `mailto:` address.

A row of `props` is one component's properties: the `schema` its export declares
them with, the values as `written` at the placement, what `ui` hands a renderer
(`carried`: an address for each property whose own schema is a `$ref` to
`Ui.RequestTarget`, the written value for every other), the `roots`, and what
the component receives (`delivered`). A declared address is received as the text
above, and is absent when it does not resolve; an address inside another shape
is received as written. A row with `records` is a layout's: `delivered` is
`{ once, records }`, a property reading `row` being received per record.

## `current-location.json`

One row is the text an address resolves to, the viewer's `location` (`path`
under the mount, and `search`), and whether a link to it is `current`. The
rules the rows pin: an app-relative address is current when its path equals the
current path exactly (the fragment ignored) and its query equals the current
one once every parameter named `_telo*` is set aside — key order free, each
key's values compared as an ordered list, an absent key absent. An `https:`,
`http:` or `mailto:` address is never current. A parameter the application did
not write unmarks the link. Only a renderer draws links, so only renderers read
this file.

## `invalidations.json`

One row is an `invalidates` entry in the wire form (`address`, with `roots` for
its chains), the encoded app-relative `path` a reader is keyed by, and whether
it `match`es, so the reader reads again. A pattern is matched segment by
segment against the resolved, encoded path with its query left out: a `*`
segment is exactly one non-empty segment, a `**` segment any number of them,
none included (`/a/7/**` covers `/a/7`). A segment is a wildcard only when the
whole segment is `*` or `**` in a literal template: a `{name}` value is
encoded, so a star in it is text, and a path read from data is exact. An entry
with no wildcard matches only its own path. Only renderers read this file.

## `filter-tokens.json`

`{ description, fields, rows }`. `fields` is the bar the rows are read over
unless a row brings its own: each filter is `{ property, operator, schema,
labels?, relation? }` — `labels` the text each listed value is shown as,
`relation` set where its values are records of another collection. A filter
is named in a row by its key: the property, with `.<operator>` unless the
operator is `eq`.

| Member | |
| --- | --- |
| `name` | what the row shows |
| `fields` | the bar's filters, where the row does not use the file's |
| `typed` | the text in the box |
| `holding` | the bar's values before the text is read, by filter key; absent for an empty bar |
| `result` | the reading: `kind` `text` (no property named), `open` (a property and operator, no value yet), `query` (a relation's property: `query` is the text for its records, never a value), `token` (`values` the filter would hold) or `invalid` (`reason`, and the filter's key where the property and operator were found); `field` is the filter's key |
| `after` | with a `token`: the bar's values once it is committed — the filter holds the token's values and nothing it held |

A token is `<property><operator><value>`, read from the text alone. The
property is matched ignoring case. `:` picks the property's `contains` filter,
else its `in`, else its `eq`; `=` its `in`, else its `eq`; `>`, `>=`, `<` and
`<=` its `gt`, `gte`, `lt` and `lte`. Under `in` commas separate values, and
each is matched by its value or its label, ignoring case; under every other
operator the whole text is one value, commas and spaces included. A relation's
text is never a value. The reasons: `unknown-property` (the bar has no filter
on it), `operator-unsupported` (none of its filters takes the operator),
`value-not-listed` (an enumeration or boolean value that is not listed) and
`value-invalid` (not a number, or not a date). Only renderers read this file.

A row's `fields` may hold a date range, `{ property, type: dateRange, schema,
presets, maximumLength? }`, each preset `{ name, label, from, to }` with a bound
as `date-ranges.json` writes it; its key is `<property>.range`. `:` picks a
property's date range before any other of its filters. Its value is a preset's
name or label, matched ignoring case and held as the name, or an interval
`<from>/<to>` with `..` for an open end, held as written — of two instants where the
property is a `date-time`, whose length is left to the bar; a name its presets lack
is `value-not-listed`, and an interval holding a day that does not exist,
ending before it starts or longer than `maximumLength` — a preset with an open
end beside it included — is `value-invalid`. A range owns its property's
comparisons, so `>`, `>=`, `<` and `<=` on it are `operator-unsupported`. With
nothing after `:` the reading is `open`.

## `template-bindings.json`

One row is one body template in the wire form `ui` produces for a query's
`input.body` — a delegated binding (`{ expression, chain? }` or `{ value }`), or a `{ map }` /
`{ list }` of templates, to any depth — the `roots` its chains read from, and
either `body`, the value sent, or `omitted: true` when no body is. The rules the
rows pin:

- An expression is the value it evaluates to over the roots; a plain chain is
  the value its path names.
- An expression holding nothing — a missing member, a missing root, or `null` — leaves
  its member (or its list item) out of the body; `false`, `0` and `""` are values.
- A `value` is sent as written, `null` included.
- A map is sent even when every member was left out; a list keeps the order of
  the items that remain.
- A whole body that is an expression holding nothing is no body.

`ui` resolves no body itself — it hands the template through in its wire form —
so these rows bind the renderer, whose tests read them.

## `merge-patch.json`

Four kinds of row, told apart by `kind`.

A `patch` row is one edit form: the `properties` it shows, the record it
`start`ed from, the record `entered` (what its shown controls hold, a control with
no value absent) and the `patch` sent. It may carry `model`, the form's model
(absent: nothing is refused or required), `controls`, what the controls held over
the starting record (absent: the record itself), and `record`, what `values`
then holds. An object whose members `model` declares is an object field, its
declared members the nested fields; any other value is one field's. The rules the rows pin:

- A field is unchanged while its control holds what it held over the starting
  record. It then holds the stored value exactly as read where the control makes
  something of it and the model accepts it, else what the control holds; a
  changed one holds what its control does.
- An unchanged field is not named, unless the model refuses its stored value, a
  required one missing included: it is sent as its control holds it, `null` for
  nothing. Within an object field each member follows the same two rules, and a
  member no nested field enters is never named.
- A changed property whose entered value differs from the stored one is
  sent with the entered value; equal values are compared by content — a list
  item by item in order, an object member by member in any key order.
- A shown property with no entered value that the record held is sent as
  `null`; one it never held (or held as `null`) is left out. A removed object
  member or map entry is `null` within the property's own patch.
- `false`, `0` and `""` are values.
- A property the form does not show is never named.
- A form that changed nothing sends `{}`.

A `reread` row is one edit form whose record is read again: the `properties` it
shows, the record it `start`ed from, what was `entered`, the record `read`, what
the form `holds` then and the `patch` a save sends. A shown property whose
changed, by the patch rule above, keeps what
was entered (an emptied one stays empty); every other takes the value read. The
patch is then measured against the record read, so a save never sends back a
change the form did not make.

An `edit` row is one edit form over the record at one path, showing `properties`,
as a sequence of `steps`: the record is `read` (`record`, and `etag` where the
answer carried one), the first read starting the form and each later one leaving
the fields as `holds` where given; the viewer `enter`s values (`null` empties a
field); a `save` sends `patch` where given and carries `ifMatch` (absent: none);
the save is `stored`, answered with `etag` and, where given, the stored
`record`; or it is `refused` with a 412. A save marked `whole` sends every
property, as a mutation bound from all of them does, and one that `awaits` a read
is made before that read and sent after it. The row may carry `model`, and a read
its `controls`, as a `patch` row does; `holds` and `enter` are then what the
controls hold, and a step's `record` what `values` does. `overwrites` on a
`refused`, `read` or `enter` step lists the properties a save would overwrite a
change with. The rules the rows pin:

- The form holds, per property, the server's value the input was made against,
  and the strong `ETag` of the read they came from: its validator.
- A read moves both. A property conflicts when the value read is neither the one
  the input was made against nor the one held; with a conflict that property and
  the validator stay, and every other property still moves. A field left alone
  always moves, so it never conflicts.
- A read with the form's own `ETag`, or with no strong one, or while the form
  holds none, is taken as it is.
- A stored save makes the stored record, or without one the values sent, what
  the input is made against, and its `ETag` the validator; only a field edited
  since counts as typed. A field the save left alone, or one a read has moved
  since, stays as it was read while the save was in flight. A property the
  save's patch did not name, edited since and changed by the answer, conflicts as
  it would in a read: it and the validator stay.
- A refused save keeps the validator and accepts the change to every field the
  viewer changed: reads after it are taken as they are, and the same save then
  carries the newest one's `ETag`. A field left alone is not accepted: a `whole`
  save made before a read that changes one, and sent after it, carries the
  `ETag` it was refused with.
- After a refusal a save would overwrite a property when the server's value is no
  longer the one the input was made against before it and is not what the form
  holds now; until a read follows, that is every property the viewer changed.
- A save is judged as it is sent, by the values it sends, from what the form held
  when it was made to the newest read.

A `precondition` row is any other write, one with no validator of its own, as a
sequence of `steps`: a node reading a path is
`shown`, then `hidden`, `revealed` or `closed`; a read of a path starts
(`reading`); a change announced at the path makes its validator `stale`; an `answered` response
(`method`, `path`, `status`, and `etag` where it carried one) ends a read of
that path in flight; or a `request` and the `ifMatch` it carries (absent: none),
with `waits` when a read of its path is in flight. A path is the encoded
app-relative request path, its query left out. The rules the rows pin:

- A validator is kept for a path while a node reading it is mounted, shown or
  hidden, and is dropped with the last one closed, so a closed record page never
  refuses a later write. An answer at a path no node reads keeps nothing.
- A `PATCH`, `PUT` or `DELETE` carries the validator kept for its path only
  while at least one node reading it is shown; no other method does, and a path
  with none kept sends none. A hidden node's record is not what the viewer acts
  on, so what it kept is not sent, and is sent again once a node is shown.
- A `GET`, `PATCH` or `PUT` answer in the 2xx range replaces the kept
  validator with its `ETag`, and drops it when it has none. A `POST` answer is
  about another path and keeps nothing.
- A 2xx `DELETE` answer and a 404 drop the validator; a 412 keeps it, so a press
  made before the reader has read again is refused again.
- A change announced (`stale`) while every node reading the path is hidden drops
  its validator: the read made when one is shown brings the next. While one is
  shown it drops nothing, that node reading again.
- A `PATCH`, `PUT` or `DELETE` waits while a read of its path is in flight, held
  behind another write or not, and carries what that read answers with.

A renderer applies a 412 as the page's own failure, announcing the path as
changed so its readers read again; that is exercised by the renderer's own tests.

## `write-order.json`

Three kinds of row, told apart by `kind`. Paths are compared as invalidation
compares them: resolved, encoded and app-relative, the query left out, a
wildcard matching segment-wise.

A `names` row is one write in the wire form `ui` produces — `method`, `url`,
`invalidates`, and `record`, the address `<basePath>/<key value>` of the
listing's record it was made on — over `roots`, and the `names` it names, each
`{ path, wildcard }`:

- a `PUT`, `PATCH` or `DELETE` names its url path; a `POST` does not, since its
  url names the handler, not what it changes;
- each `invalidates` entry is named, a `*` / `**` segment of a literal template
  as a pattern, and an entry reading `result` is left out;
- a write made on a listing's record names the record's address. A listing's own
  path, announced after its writes, is not named.

A `conflict` row is two writes' names, `a` and `b`, and whether they
`conflict`: a path one names equals, matches or overlaps a path the other names
(two patterns overlap when one path matches both).

An `order` row is a sequence of `steps` over `writes`, each resolved: `method`,
`url`, `invalidates` as paths (a `*` / `**` segment a pattern), `record`, and
`also`, a listing's own path. A `make` step makes a write; an `answer` step
answers one with `status` (`null`: no answer at all). Each step lists the
writes `sent` during it, in order, the writes `dropped` and the paths
`announced`; an absent list is empty. The rules the rows pin:

- A write is held while an earlier write it conflicts with is in flight or held,
  and sent once every one of those has succeeded.
- A write **succeeded** with a 2xx, its body refused by the output model or not:
  the writes held behind it go on, and it announces its url path, its names and
  `also`.
- A write is **refused** with a 4xx: every write held behind it, directly or
  behind another held write, is dropped unsent, and nothing is announced.
- A write's outcome is **unknown** with no answer or any other status: the held
  writes are dropped the same way, and it announces as a success does, so every
  reader of its paths reads again. A renderer sets no deadline of its own.
- A write made after one was refused is new, and is sent as usual.

Only renderers read this file.

## `form-writes.json`

Three kinds of row, told apart by `kind`, each a sequence of `steps`: a step
says what happened and what is expected right after it.

A `settle` row is the settle rule over `pause` milliseconds. A step is a
`change` (`choice` or `typed`), a `commit` (Enter, leaving a field, releasing a
slider) or an `elapse` of milliseconds, and `settled` counts the settles so far.
A choice or a commit settles at once, typed text once `pause` passes with no
other change; each typed change starts the pause again, and a settle ends
whatever pause was waiting.

A `form` row is what a form's `form` root holds over its `schema` (the form's
`model`). A step is a `settle` of a record, a `start` at an address (where its
`initialValues` are read) or an `unplace` (the form's last placement on the page
leaves it); `holds` is the record `form` reads, `null` for none, and `placed`
whether the form is on the page. A settled record the schema refuses keeps the
last valid one; before the first valid one `form` holds nothing; a start at
another address than the one before discards the record.

An `autosave` row is one form's `autosave` over its mutation's input model
`schema`, starting from the bound record `start`, with `debounce` milliseconds.
A step is a `change` of the bound record (`how`: `choice` or `typed`), an
`elapse`, a `commit`, a `hide` (the page became hidden), a `retry` (the retry
button), a `discard` (the unsaved question answered by leaving), a `reread`
(the record the form starts from was read again, the bound record of what was
read, `holds` the record the form binds since, where the read changed it), a
`flush` (a submit waiting for what is not saved) or an `answer` to the oldest
write in flight (`acknowledged`, `failed`, `refused` — a 412 at the path the form
reads — or `dropped`: held behind a write that did not succeed and never sent).
`overwrites` on a `reread` or a `change` says whether saving would overwrite the
change the form was refused for: `true` from a refusal until a step says
otherwise. `flushed` is what the last `flush` came to, `null` while it waits. In a row
marked `queued` a write is held behind another write until a `begin` step
starts it — that write succeeding — and takes its record then; elsewhere a
write starts as it is sent. `sent` lists the records sent during the step (none
when absent); `state` is the form's
`data-state` for its writes and `unsaved` whether they leave it unsaved, each
checked where given. The rules the rows pin:

- A record is sent when it is valid against the schema and, while a write is
  pending (in flight or held behind another write), differs from that pending
  record; with none pending, it differs from the baseline. The baseline is the
  newest record acknowledged — `start` at first, or a record `reread` with no
  write pending — and a failure clears it. So a change back to the baseline
  while a write is pending is held (or replaces the held record) and sent when
  that write answers.
- A choice sends at once, typed text after `debounce`, and a commit or a hidden
  page sends what waits.
- A write held behind another to start takes every change made meanwhile, so
  it goes once, with the newest record. One `dropped` behind a write that did
  not succeed is a failure: the form stays unsaved, and nothing is sent until a
  value changes or `retry`.
- A change made while a write is in flight is held, the newest replacing older,
  and sent when the write answers, whether it succeeded or failed, unless it was
  `refused`; a change to
  a record that cannot be sent drops what was held. No write is aborted or
  reordered, and nothing is sent again but by a change or `retry`. A change a
  read again alone made is not the viewer's: it is not sent after a failure, and
  one held behind a write is dropped where that write fails.
- A refused write drops what was held. While saving would overwrite the change
  it was refused for, nothing is sent but by `retry` or a `flush`, which send the
  newest record; the next change then saves as usual. Once a `reread` or a
  `change` leaves nothing to overwrite, the newest record is sent by itself, or
  nothing where it equals the baseline. A write sent by itself and refused too,
  or refused while a `flush` waits for it, is not repeated: once nothing would be
  overwritten the next change, `retry` or `flush` sends.
- A `flush` sends the record where it differs from the baseline, whatever failed
  before and whatever was read since, and comes to `true` once the last write is
  acknowledged, or at once where none is needed, else `false`.
- `state` is `submitting` while a write is in flight or held, `error` after a
  failure until the next change or retry — after a refusal, for as long as saving
  would overwrite a change — else `idle`. `unsaved` holds while
  the record differs from the baseline, a write waits, is in flight or held, a
  refusal stands, or
  the last write failed with none acknowledged since.

A renderer applies the rows with its own timers; the requests a write makes are
the mutation contract's, exercised by the renderer's own tests.

## `parsed-text.json`

Each row is one parsed-text field over the typing `pause`, a sequence of
`steps`: a step says what happened and what is expected right after it. A step
is a `start` (the field is placed holding that value, `null` for none), a
`type` of text, an `elapse` of milliseconds, a `commit` (Enter, leaving the
field), a `follow` (the form holds that entry now — a held value, another
placement's) or an `answer` to the request sent `answer`-th in the row, `with`
`{ value }` or `{ text }` for a success and `{ refused }` for a failure,
carrying the text the field shows. `sent` lists the requests sent during the
step (none when absent), each `{ parse: <text> }` or `{ format: <value> }`;
`entry` is what the field holds — `text`, `value` (absent for none), `phase`
and `error` — and `readiness` what a submission over it does, each checked
where given.

- A held value is formatted once for its text; until the answer the phase is
  `held`, and a failure keeps the value held with the failure as `error`.
- Typed text is read once typing pauses, or at a commit; while it is not read
  the phase is `typing` and the value is the one held before.
- The answer for older text than the field shows, or for a value no longer
  held, is dropped: the latest edit wins.
- Empty text leaves the value absent with no request, and text the value was
  last read from or written as asks nothing.
- A submission is `waiting` while the phase is `typing`, `blocked` once a text
  was refused (`refused`, `error` its words), and `ready` otherwise.

Only `value` is the record's: it is what a write sends and what kept state
keeps; the text is never sent or kept. The requests are `POST { text }`
answering `{ value }` and `POST { value }` answering `{ text }`; a `400` whose
issue points at `/body/text` is worded as the renderer's validation words that
issue, any other failure as its problem's `detail` or what its status stands for.

## `toasts.json`

One row is one board of toasts, a sequence of `steps`; each step says what
happened and carries `shown`, the texts of the toasts shown right after it, oldest
first, and `busy` where it matters, the texts whose call is pending. A toast is
written `{ tone, text, link?, call? }`, `link` as `{ label, to }` and `call` as
`{ label, mutation, inputs, onSuccess?, onFailure? }`, the two lists holding the
toasts the call posts. A step is one of:

| Step | Happens |
| --- | --- |
| `post` | a toast is posted |
| `elapse` | milliseconds pass |
| `pause` | the toaster reports a pause (`true` while the pointer is over it or the focus is inside) or ends it |
| `hidden` | the document becomes hidden, or visible again |
| `dismiss` | the first toast with this text is dismissed |
| `press` | the call of the toast with this text is pressed and left pending |
| `answer` | the oldest pending call is answered, `success` or `failure`, and posts its list |

The rules the rows pin: an `info` or `success` toast with no `link` and no `call`
leaves after 6000 ms, its timer standing still while a pause is reported or the
document is hidden, and every other toast stays until dismissed. At most three
are shown: a fourth drops the oldest toast that leaves on its own, else the
oldest. A toast equal to one shown (tone, text, link destination, and a call's
mutation and inputs) is not added, and restarts the timer of the one shown. A
call pending takes no second press; its success withdraws the toast, its
failure leaves the toast pressable again, and a toast dismissed or dropped while
its call is pending changes nothing about the call: its list is still posted.
A call's `inputs` are the values when the toast was posted; an input written
`{ "fails": true }` fails when the call is pressed and one written `{ "nothing":
true }` holds nothing. A press carries `sent`, whether the request left: a
failing input sends nothing and is a failure, so `onFailure` runs, or with none
the default danger toast reads "`<input>`: Unavailable"; an input holding nothing
is left out and the rest is sent.

## Delegated values

`delegated-outcomes.json`, `integer-binding.json` and `enablement.json` pin what
evaluating a delegated value means, whatever evaluates it. A value is an
expression (source text, with `chain` where it is a plain member chain), a fixed
`{ value }`, or a `{ map }` / `{ list }` of those. Before an expression reads a
root its JSON is put in the representation the root's schema declares, once, so
an `integer` property is an int64 (`integer-binding.json`); every result leaves
as plain JSON.

An expression has one of three outcomes. **A value.** **Nothing**: the result is
null, or the expression is a plain chain and a step or the root of it is
missing. **A failure**: any other evaluation error — a missing member inside a
larger expression is `no_such_key` — or a result its site cannot use.

| Site | Nothing | Failure |
| --- | --- | --- |
| `visible` | not drawn | not drawn |
| enablement `condition` | failing | failing |
| `value` / `time` / `markdown` value, column value | empty | `value-error` |
| `Ui.BoundText` values | formatted as an absent value is | the whole text becomes `value-error` |
| `list.rows` | empty list | `value-error` in place of the list |
| `annotations.rows` / `line` | no control | no control; the text stays |
| `annotations.count` | no badge | `value-error` in the badge |
| `timeZone` | the delivered zone | `value-error` for that time, never another zone |
| relation / option `label` | the value's own text | the text `valueUnavailable` |
| relation / option `hint` | none | the text `valueUnavailable` |
| style rule `by` | `default` | `default` |
| `Ui.Component.props` | prop absent | `value-error` in place of the component |
| `Ui.ComponentLayout.props`, fixed | prop absent | `value-error` in place of the layout |
| `Ui.ComponentLayout.props`, per record | prop absent | that prop absent for that record |
| address `path` / `pathParams` | unresolved, goes nowhere | the same, `ERR_UI_ADDRESS_UNRESOLVED` |
| address `queryParams` | parameter left out | the whole address is unresolved |
| request target, `CollectionSource.basePath` | not sent | not sent; the existing failure is drawn |
| invalidation target | entry skipped | entry skipped |
| query body leaf | member or item left out | not sent; the query draws `failure` with `ERR_UI_REQUEST_FAILED`, no `status` |
| a whole query body | no body | as above |
| `Listing` / `CollectionOptions` `filters` | reads nothing, silently | reads nothing and draws the `error` part, `ERR_UI_ADDRESS_UNRESOLVED`, `data.parameter` the property |
| call, move, toast-call inputs | input left out, record then held to the input model | nothing sent; outcome `ERR_UI_MUTATION_INPUT_INVALID` |
| form `onSubmit.inputs` / `autosave.inputs` | left out, held to the model | nothing sent; the finding is drawn as a `form-error` |
| form `record.key` | existing unresolved error, nothing sent | the same |
| form `initialValues` | address / store / defaults | the form is replaced by its `error` part, `ERR_UI_NODE_INVALID` |

A press always shows a failure: the call's own `failure` tree, or its `confirm`
/ `prompt` dialog, shows `error.code` with the message "`<input>`: Unavailable";
`onFailure` runs; a toast call's default danger toast appears. Where only text
can be drawn (accessible names, option labels, toasts, document titles), the
keyed text `valueUnavailable` stands alone. A literal null is still sent as
written; only an expression's null is nothing. Every failure is logged to the
console once per held document, distinct expression and message, with its
`expression` and every location the document's locations resource names for it
(none when that cannot be read, which the entry says), and the page around it
still renders.

## `delegated-outcomes.json`

One row is an `expression`, the `roots` it reads (plain JSON; `schemas` what each
is typed from), the `site` it sits at (`any`, or `boolean` where only a boolean
is usable) and its `outcome`: `value` with the `value`, `nothing`, or `failure`
with the engine's `code` where the row states it.

## `integer-binding.json`

One row is an `expression` over `roots` and `schemas`, and the `result` as plain
JSON, or `outcome: failure` where the expression does not evaluate.

## `enablement.json`

One row is `rules` (each an `expression` and the `message` shown while it does not
hold) over `roots`, and the `enabled` answer with the `message` shown when not.
A rule holds only when its expression evaluates to `true`; the first failing
rule's message is shown. A row with `authored` and `wire` pins the normalization:
one rule written alone, or a list, is always a list on the wire.

## `defaults.json`

A row is `chain: size` with the `element`, its `own` step, the `holder`'s step
and the application's `defaults`, or `chain: member` with the `element`, the
`member` (a key path inside its entry), its `own` value and `defaults`; `result`
is the value the chain ends at. A null is omitted; a written `false` is kept.

## `clock.json`

`scenarios` run on a fake clock: one row is a `start` instant, the `seconds` run,
the `sites` reading `clock` (`now`, or `dateIn` a `timeZone`; `count` of each, and
`hiddenUntil` where they sit under content that is not yet drawn), and what must
result: `evaluations`, `batches`, `redraws` and the instants they happened at. A
renderer ticks once on each whole second of the corrected clock, evaluates every
site in one batch and redraws only where a result changed; a hidden site is
evaluated once when drawn, and no tick runs while the document is hidden. `offsets`
pin the estimate of the server's clock from the `telo-clock-now` header of a document
(RFC 3339, milliseconds, `Z`, the server's instant as it sent the reply): `now -
(sent + received) / 2` with an uncertainty of `(received - sent) / 2 + 1`; of the
samples in order the smallest round trip is kept, unless a new sample's interval
does not overlap the kept one's, which replaces it whatever its round trip; the
offset is applied only beyond the kept sample's uncertainty.

`ui`'s own unit tests hold every row to a reference reading over `@telorun/cel`;
`ui-react` holds its evaluator and scheduler to the same rows.

## `date-ranges.json`

`{ description, presets, rows }`. `presets` are the items the rows name, each
`{ name, from?, to? }` as `Ui.DateRangePresets` declares it: a bound is a day
or `{ period, offset? }`, an absent one open. A row's `kind` says what it pins;
`now` is the page's server clock (RFC 3339) and `timeZone` the zone delivered
with the page, from which today is the day `now` falls on there. A row's
`device` is what the viewer's device reports — its own clock and zone — and
nothing may read it: an answer depending on it fails the row.

| `kind` | Members | Pins |
| --- | --- | --- |
| `resolve` | `now`, `timeZone`, `weekStart`, `preset`, `range` | the `{ from, to }` days a preset holds — of one of minutes or hours, those it touches —, `null` for an open end |
| `instants` | `now`, `timeZone`, `weekStart`, `preset`, `range` | the `{ from, to }` instants a preset runs between, `to` the first after it |
| `unavailable` | `now`, `timeZone`, `weekStart`, `preset`, `maximumLength?`, `requires?`, `unavailable` | why a preset cannot be chosen: `empty`, `openEnded`, `tooLong`, or `null` |
| `weekNumber` | `day`, `weekStart`, `week` | the number of the week holding a day |
| `weekLabel` | `range`, `weekStart`, `week` | the number a range of one whole week is labelled with, or `null` |
| `step` | `now`, `timeZone`, `weekStart`, `held`, `direction`, `maximumLength?`, `result` | the range a step moves to, or `null` where stepping is disabled |
| `dayStart` | `day`, `timeZone`, `instant` | the first instant of a day in a zone, RFC 3339 in UTC |
| `write` | `held`, `text` | how a held range is written in an address or a store |
| `read` | `text`, `names`, `instants?`, `read` | what written text reads as, two instants taken where `instants` is true: `{ held }`, `{ cleared: true }` or `{ dropped: true }` |
| `kept` | `kept`, `names`, `read` | what a form's kept value reads as: `{ held }` or `{ dropped: true }` |

The rules the rows pin:

- A `minute` or an `hour` is the one holding `now`: it starts at the last instant
  the zone's clock reads a whole one at, ends at the next, and is moved by elapsed
  time.
- A bound names the period holding now moved by `offset` periods; a range runs
  from the first day of the `from` period through the last day of the `to`
  period. A `week` starts on `weekStart`; a quarter and a half-year start in
  January.
- A preset is `empty` where it starts after it ends, `openEnded` where an end the
  property `requires` is open, and `tooLong` where it is longer than
  `maximumLength` — every open range is. A range is longer than `{ unit, count }`
  when it reaches the day `count` units after its start, a month's day past a
  shorter month's end taking that month's last day. Two instants are longer when
  they pass that day at the time of day they start at, and never while they span no
  more than `count` times 24 hours, or 7 times that.
- Weeks starting on Monday are numbered by ISO 8601. Weeks starting on Saturday
  or Sunday count the week holding 1 January as 1, a week running into the next
  year included.
- A `held` range is a preset's name or `{ from, to }`. A preset whose two bounds
  share a `period` steps by the periods it spans; any other range by the largest
  of `year`, `halfYear`, `quarter`, `month`, `week` whose whole run its days are,
  else by its length in days. Two instants, and a preset with a bound finer than a
  day, step by their own length into two instants. A step is disabled on an open range, a range
  holding no day, a name no preset carries, and where the result is longer than
  `maximumLength`.
- The first instant of a day is the earliest instant whose day in the zone is
  that day or later, so a day whose midnight a daylight-saving change skips
  starts when its clock does.
- A held range is written as the name, or `<from>/<to>` with `..` for an open
  end. Read back, empty text is cleared; a name no preset carries, a day that
  does not exist, a reversed interval and one open at both ends are dropped. A
  form keeps the name or `{ from, to }` and reads it back by the same rules.

`ui`'s own unit test holds every row to the functions `@telorun/ui` exports
(`presetRange`, `presetUnavailable`, `weekNumber`, `wholeWeekNumber`,
`stepRange`, `dayStartInstant`, `writeHeldRange`, `readHeldRange`,
`readKeptRange`, over `dayIn`); a renderer holds its own to the same rows.

## `issue-landing.json`

Each row is a field tree and one issue `pointer`. A field is `{ property, type,
fields?, keyed?, variants? }`, `fields` the nested fields of an `object` or `repeater` field,
`keyed` a repeater over a map, `variants` a union field's, each `{ fields }`. `at` is the place
the issue lands on, or `null` where it lands under the form:

- An issue within the body lands on the field its pointer names after `/body`,
  and a pointer going on below a field that is no object field lands on it.
- Below an object field the pointer's next segment names a nested field, and so
  on down: the issue lands on the deepest field the pointer names, the object
  field itself where no nested field is named.
- Below a repeater the pointer's next segment names a row, a list's index or a
  map's key, whether or not such a row is held, and the segment after it a field
  nested in the row: the issue lands on that field, on the row where no nested
  field is named, on the repeater itself where no row is.
- A place is its properties joined by `/`, a repeater's row between, each segment written with `~` as
  `~0` and `/` as `~1`.
- An issue outside the body, or naming no field, lands under the form.

## `repeater.json`

Each row is one repeater field and what is entered into it: `property` and its
`schema` as the form's model declares it, `field` (`keyed`, the row `model` and
the nested `fields` as the wire carries them), the stored value `read`, and the
`edits` applied in order. An edit is `add` (`key` for a map; `set` the entered
text of nested properties), `remove` or `move` (`at`; `by` of -1 or 1), `set`
(`at`, `property`, the entered text `value`) or `key` (`at`, the map row's new
`key`). A row ends in `sent`, the record the form sends, or in `findings`, the
places the model, the key rules or a row refuse — each with the key of the text
that words it — so that nothing is sent:

- A row is sent whole: the nested fields' values over the members of the stored
  row no nested field enters, which are kept as read. A nested field emptied is
  left out of its row, a list or a map with no rows out of the record.
- A list is sent in the order of its rows, a map's rows under their keys in the
  same order.
- A map row's key is held to the property's `propertyNames`, at the row's place;
  an empty or a repeated key is refused at the property, with `emptyKey` and
  `duplicateKey`, and a row with no key is never sent.

## `file-extensions.json`

`extensions` maps an extension, in lower case and without its dot, to one media
type; `source` names the `mime-db` version and the registrations it was taken
from (`iana` only). An extension several registered types list goes to the one
whose subtype carries no `vnd.`, `prs.`, `x.` or `x-` facet, then to the one
outside `application/`, then to the first in code-point order — so `.mp4` is
`video/mp4` and `.js` `text/javascript`. The table is generated and checked
against its source, never edited by hand; a renderer reads it as it is. The same
script writes, and `--check` holds equal, the copy `ui-react` bundles beside its
source (`nodejs/src/browser/file-extensions.json`).

## `file-admission.json`

Four kinds of row, told apart by `kind`.

A `mediaType` row is one `file`, its `name` and the `type` the browser reports
(`""` for none), with the `mediaType` Telo works it out to and the `contentType`
its part is sent with:

- The extension is the text after the name's last dot, in lower case; a dot
  opening the name starts none, and a name ending in a dot has none.
- The media type is the one `file-extensions.json` maps the extension to; else
  the browser's type, in lower case and without its parameters, when it is not
  empty; else none (`null`).
- The part's `Content-Type` is the media type, `application/octet-stream` when
  there is none.

A `match` row is a worked-out `mediaType` against a field's `mediaTypes`
(`accepted`): an entry matches its own type exactly, `type/*` every subtype of
`type`, and `*/*` everything; the type matches when one entry does.

A `picker` row is the filter the picker opens with for a field's `mediaTypes`
(`null` for none written): each entry, followed by `.` and every extension the
table maps to it, in the table's order. When an entry is `*/*` or the table maps
no extension to it, or the field writes no `mediaTypes`, `accept` is `null`: no
filter is set.

An `admit` row is one file field: `field` holds `multiple` (a list property),
`mediaTypes` and `maxBytes` (`null` where the field sets none) and, for a list,
the model's `maxItems` (`null` for none). `files` are every file of the row —
`name` (unique in the row), the browser's `type` and `size` in bytes — and
`value` what the field holds at the start: a list of names, or for a single file
a name or `null`. Each step is one of:

| Step | Happens |
| --- | --- |
| `choose` | the named files are picked or dropped onto the field, in that order |
| `remove` | the named file is removed from the field |
| `replace` | the form's values are replaced (an `again` after submit, new initial values) and the field holds this value |

and is followed by the `value` right after it and the `findings` shown, each a
`keyword` and its `params` — `mediaTypes` (`name`, `allowed`: the field's
`mediaTypes` as written, the text joining them with `, `), `maxBytes` (`name`,
`limit` in bytes, the text writing it with the shared size formatter) and
`maxItems` (`limit`). The rules the rows pin:

- Each chosen file is checked in order: `mediaTypes`, then `maxBytes` (a file of
  exactly `maxBytes` passes), the first failure its one finding. A file with no
  media type passes `mediaTypes`. A refused file never enters the value.
- On a list, passing files are appended until the value holds `maxItems`; every
  passing file beyond is refused, under one `maxItems` finding after every
  file's own. A refused file takes no place.
- On a single file, one passing file replaces the one held; a failing file is
  refused with the held one kept; several files at once are refused whole, the
  held one kept, with the one finding `maxItems` with `limit` 1.
- Findings are replaced by the next `choose`'s (none when every file passed) and
  cleared by a `remove` or a `replace`. They are drawn after the model's own
  findings, never block a submit, and are not the model's: the value they leave
  is valid.

The words of each finding are `ui`'s validation texts keyed by `keyword`.
