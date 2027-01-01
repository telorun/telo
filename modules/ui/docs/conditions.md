# Conditions

What a page shows can depend on data the browser holds — a record a
[query view](nodes.md#query-views)'s read, a query parameter in the address,
what a form holds now. A **condition** says so as a boolean CEL expression, and
the renderer evaluates it in the browser. `telo check` types it before the
application runs.

```yaml
visible: !cel "!data.signedIn"
```

## `when` and `visible`

Two keys, two moments:

| Key | Decided | Reads | Means |
| --- | --- | --- | --- |
| `when` | on the server — per request on a page's own nodes, once at creation inside a composite | evaluated CEL: `request` (on a page), `variables`, `resources` | whether the node is **delivered**: one that is not is not sent and has no state |
| `visible` | in the browser, whenever what it reads changes | the roots the place it is written binds, `clock` and `locale`, and `variables` | whether a delivered node is **drawn** |

Both may sit on one node. `when` never reads a browser root, and `visible` never
reads `request` — `telo check` refuses either (`CEL_UNKNOWN_IDENTIFIER`). The key
is `visible` everywhere a node, a form field, a field group or a list column
can be hidden; a `shown` key is a `SCHEMA_VIOLATION`.

Content whose `visible` does not hold stays mounted, out of sight: a form keeps
what was typed, a listing keeps its page, a component keeps its state, and
nothing inside starts a request; one already in flight completes into the kept
state. Shown again, everything inside that reads — a [query](query.md), a
listing, a field's options, a chat — reads once more:

- what was drawn stays drawn until the new answer is in, and stays when that
  read fails, the failure beside it, unless the answer was a 401, 403, 404 or 410:
  the viewer may no longer see it, or it is gone;
- a form over a record keeps each field the viewer typed in, and gives every
  untouched one what the server now holds.

A tab of a [`Ui.Tabs`](nodes.md#tabs) that is not the chosen one is out of sight
in the same way.

## `Ui.Condition`

A boolean `!cel`, delegated to `Ui.Renderer`: the renderer evaluates it, over the
roots in scope. A missing step of a plain chain (`data.signedIn` where the record
has no `signedIn`) is **nothing**, and so is a null result; any other evaluation
error, or a result that is no boolean, is a **failure**. Neither draws the node:
a `visible` that does not evaluate to `true` is not drawn. A failure is also
logged once to the console, with the expression and where it was written.

## What a delegated expression may call

Every pure function of the catalog, and the functions of the libraries
`Ui.Renderer` names: `json`, `base64Encode` and `base64Decode`. A function of
another library is `FUNCTION_CALL_UNBOUND`, naming the library and `Ui.Renderer`:
*`sha256` belongs to the `hashing` library, which `Ui.Renderer` does not supply.*
`hmac`, `joinPath`, `now()`, `today()` and the `uuid` functions fail the same way,
and so does a call of a module's function (`Ui.controlFits(…)`). `secrets`,
`needs`, `resources`, `ports`, `request`, `inputs`, `steps`, `self` and `module` are
`CEL_UNKNOWN_IDENTIFIER`; `variables` may be read and is written into the
expression as a literal.

A root is read as the plain JSON the browser holds — a `Telo.Timestamp` member is
its RFC 3339 string, so `timestamp(row.dueAt) < clock.now` — and an `integer`
property is an int64 (`row.count + 1` is integer arithmetic). A read through a
value that may be null needs its guard (`CEL_NULLABLE_ACCESS`).

## `clock` and `locale`

`Ui.Renderer` puts two roots in scope at every delegated site:

| Root | Holds |
| --- | --- |
| `clock.now` | the server's current instant as the page estimates it, in whole seconds, advancing once per second |
| `locale.lang` | the language the document is drawn in |
| `locale.timeZone` | the zone the server resolved for the request, the application's `timeZone` |

Today in the viewer's zone is `dateIn(clock.now, locale.timeZone)`; a site reading
`clock` is evaluated again once per second and redrawn only when its result
changes, so that expression redraws at midnight. `clock.today` and
`clock.timeZone` do not exist. `locale` is fixed for a document, and neither root says who is looking: whether content is delivered at all is the route's
(`authorization:`, or `when` over `request.principal`), and who is signed in is a
query over a route that answers per person (`data.signedIn`).

The same two decide every date range: a
[preset](date-range-presets.md#a-presets-bounds) resolves, steps and is judged
available against `clock.now` read in `locale.timeZone`, never the device's own
clock or zone.

## Enablement

`Ui.Enablement` is `enabled` on a [call](mutation.md#calls), a `Ui.Move` and a
form's `onSubmit`: one rule, or a non-empty list of them.

```yaml
enabled:
  - condition: !cel "row.month != null"
    message: Choose a month first.
  - condition: !cel "!row.archived && size(row.tags) < variables.maxTags"
    message: { text: "Already archived by {$name}.", values: { name: !cel "row.archivedBy" } }
```

`condition` is a delegated boolean and `message` a required, non-empty
`Ui.BoundText`. The control can be pressed while every condition holds; otherwise
the first failing rule's message is shown, as a tooltip on a control that stays
focusable with `aria-disabled="true"`. A condition that holds nothing or fails
counts as failing, and the rule shows its own message. On the wire an enablement
is always a list. [`conformance/enablement.json`](../conformance/enablement.json)
pins the order and the failures.

## What a value holding nothing or failing means

Every delegated value has one of three outcomes — a value, nothing, a failure —
and each site decides what the last two draw; the table is in
[`conformance/README.md`](../conformance/README.md#delegated-values) and the rows
in [`delegated-outcomes.json`](../conformance/delegated-outcomes.json).

## The profile for form validation

`Ui.Match` is the closed keyword set a renderer interprets as data for a form's
validation and for a page's declared query parameters:

| Keywords | |
| --- | --- |
| `type`, `const`, `enum` | what the value is |
| `not`, `allOf`, `anyOf` | combinations |
| `required`, `properties` | an object's members (members present only) |
| `additionalProperties`, `propertyNames` | a schema every member `properties` does not name must hold, and one every key must hold; a boolean `additionalProperties` is not in the profile, so a closed model is judged as before |
| `items`, `minItems`, `maxItems`, `uniqueItems` | a list (`items` is one schema) |
| `minLength`, `maxLength`, `pattern` | a string; lengths count characters, `pattern` is an [`re2-pattern`](https://telo.run/docs/extend/telo-formats) searched in the text |
| `format` | a string, `date` or `date-time`: holds only for text of that RFC 3339 form (a full-date; an instant with an offset), and for any value that is not a string. A page query parameter or a form value declared with it reads as absent when its text is not of the form |
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf` | a number |

Any other keyword (`if`, `$ref`, …) is a `SCHEMA_VIOLATION` where it is written.
`pattern` is held to the subset RE2 and a browser match alike, so `.` and `\s` are
refused — write an explicit class (`[^\n]`, `[ \t]`). What each keyword means is
pinned by the rows in [`conformance/match.json`](../conformance/match.json).

## Roots

A root is in scope inside what binds it, and in every [element](elements.md)
placed there, inline or by `!ref`, at any depth: a table named by `!ref` in a
query view's `content` reads that view's `data`. A tree drawn over roots of its
own — a form's answer — reads those alone.

| Root | Where |
| --- | --- |
| `data` | inside a [query view](nodes.md#query-views)'s `content`, typed from the query's `model`; and in its `failure`, where it is null when no answer stays drawn |
| `error` | inside a query view's or a [call's](mutation.md#the-answer) `failure`: a `Ui.RequestError` |
| `result` | inside a call's `result` and `onSuccess`, a form's `onSubmit` / `autosave` `result` and its `onSuccess`, and a mutation's `invalidates`: the answer, typed from `outputModel` |
| `input` | inside a mutation's `url` and `invalidates` and a call's `result`, `failure` and `onSuccess`: the record sent, typed from `inputModel` |
| `prompt` | at a call's `inputs`, where the call has a `prompt`: what was entered, typed from the prompt's `model` |
| `form` | in the `url` and `input.body` of a query that names a form, the trees of the nodes drawing it, and the `filters` and row actions of a listing that names one: the form's settled, valid record, typed from its `model` |
| `query` | wherever the resource or the page declares `query:` (a page, a query, a listing's row actions); with none declared it is closed and empty |
| `params` | where a page path declares variables |
| `values` | a form's field `visible`, its `onSubmit.enabled`, `inputs`, `result` and `failure` and its `autosave`'s, and its `onSuccess`, typed from the model |
| `row` | a list's cells and row actions, a listing's row actions and layouts; typed as an element of what the list's `rows` names, or from the listing's model |
| `conversation`, `chat` | a chat's `header` |
| `clock`, `locale` | every delegated site, whatever else is in scope |

A root is read only by a delegated value — a condition, a `Ui.Value` or `Ui.List`,
a query's `url` — and never by an expression the server evaluates: `!cel "data.x"`
in a `Ui.Text`'s `text` is `CEL_UNKNOWN_IDENTIFIER`.

## Query parameters

`Ui.QueryParameters` declares the query parameters a page or a query reads, each
a string schema, or a list of strings for a key given more than once:

```yaml
query:
  signin: { type: string, enum: [denied, expired] }
  tag: { type: array, items: { type: string } }
```

An entry is a `Ui.Match` over `type: string` or `type: array` of strings. A name
is a Telo name — letters, digits and `_`, not a CEL keyword — and does not begin
`_telo`, which the renderer keeps for the keys it writes itself. In the browser a
parameter the address leaves out is missing, a scalar given more than once counts
as missing, and a value its declaration refuses is missing.

## What a renderer receives

A condition arrives as a delegated value: `{ expression, location?, chain? }`,
`expression` canonical CEL source with `variables` written in as literals, never
folded, `chain: { root, path }` present exactly when the expression is a plain
member chain, `location` where it was written. `location` is what a renderer's
controller receives and never serves: it takes `location` out of every document it
serves, so a document's digest does not depend on the line a value was written on,
and answers where each expression is written on request. A fixed `true` is
`{ value: true }`.
An enablement arrives as `[{ condition, message }]`. A field that names a place
rather than computing a value (an option source's `value`, a `command` node's
`command`) is written `!path` and arrives as `{ root, path }`.
