---
status: draft
priority: medium
depends-on: []
packages: [modules/data-model, modules/broadcast, modules/ui, modules/ui-react, modules/crud, examples/todo-app, apps/hub, docs]
refinement: ready
---

# Screens that update when anyone writes

## Problem

A screen re-reads only after its own tab writes. When an action answers 2xx, the renderer announces the paths it wrote and every `Ui.Query`, `Ui.Listing` and `Ui.Chat` reading one of them reads again — but the announcement lives in that tab's memory. Another tab, another viewer, a worker or a scheduled job changing the same records leaves every other screen stale until the viewer reloads or refocuses the window (`reloadOn: [focus]`). A timed re-read (`reloadEvery` on `Ui.Query` and `Ui.Listing`) polls on an interval; it costs a read per tick whether or not anything changed, and is still late by up to one interval.

`UiReact.App` already holds a server-sent event stream open to every tab (`<mount>/_telo/ui/events`); today it carries only `hello`, used to reload the page when the renderer bundle changes and to refetch the documents after a reconnect.

## Constraints

None.

## Surface

**Added**

- `DataModel.Invalidation` — the message type: `{ paths }`, one to 64 server-absolute request paths.
- `UiReact.App.invalidationChannel` — the `Broadcast.Channel` whose announced paths the App forwards to its open tabs.
- `Crud.Api.invalidationChannel` — the `Broadcast.Channel` each successful write is announced on.
- `invalidate` event on `<mount>/_telo/ui/events` — `{ paths }`, one to 64 app-relative paths a tab reads again; `["/**"]` means anything may have changed.
- `live` on the `hello` event — `true` when this stream announces changes; absent on an App with no `invalidationChannel`.
- `UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` / `ERR_UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` — the App's `invalidationChannel` carries another message type.

**Changed**

- `<mount>/_telo/ui/events` — carries `invalidate` beside `hello`; answers 503 `ERR_BROADCAST_UNAVAILABLE` when the App's channel cannot be subscribed.
- `Ui.Listing` — a server announcement arriving while any of its reads is in flight (first page, page turn, "Load more", reload) does not discard it: it finishes, draws, then the listing reads once more. A change the tab itself made still restarts it.
- Choice lists (`Ui.CollectionOptions`, `Ui.EndpointOptions`, relations, and `values: present` filters) — an open list told of a change, or shown again, reads its loaded pages again in order, at most ten, and draws them together, instead of returning to its first page.

**Removed**

None.

## Vocabulary

None. Every term is module surface (`data-model`, `ui-react`, `crud`).

## Impact

- **Performance:** each announcement costs every open tab holding a covered read one ordinary browser read of it, at most one round per tab every 5 s, whether or not the result differs for that viewer; the App sends at most one frame a second, encoded once for all its streams; each reconnect of a live App repeats every mounted read once, spread over the round's random delay, and an ordinary page load repeats none; an open choice list the viewer has scrolled repeats its loaded pages, at most ten, instead of one; each write through a `Crud.Api` with `invalidationChannel` starts one background publish and does not wait for it.
- **Complexity:** in the App one channel subscription, one frame builder (mount stripping, merging, a bound) and one rule with its twin; in the browser one paced queue in front of the existing re-read, one pending flag per listing, and one page count and re-read loop shared by the two choice-list readers; in `crud` one detached publish shared by the write routes.

## Solution

**One message type, owned by the collection contract.** `data-model` exports `DataModel.Invalidation`: `{ paths }`, one to 64 server-absolute request paths, each literal or with a whole `*` / `**` segment — the grammar `invalidates` already has (`/api/tasks/**` covers `/api/tasks` and every path beneath it). `data-model` imports nothing. `ui-react` gains imports of `data-model` and `broadcast`; `crud` gains `broadcast` and `run`. Neither imports the other.

**The App forwards the paths; each tab re-reads as itself.** `UiReact.App` gains `invalidationChannel`, a reference to a `Broadcast.Channel` whose `messageType` is `DataModel.Invalidation`. The event stream stays the `GET` it is. The App rewrites each announced path from server-absolute to app-relative by removing its own mount, drops a path that can cover nothing beneath that mount, and sends the rest as `invalidate`. A tab handles those paths exactly as the `invalidates` of its own mutation: every `Ui.Query`, `Ui.Listing` and `Ui.Chat` holding a read they cover reads again through its own route. So a record deleted or withdrawn from the viewer answers 404 or 403 and leaves the screen, as on any re-read. Scroll, focus, open forms and entered values stay.

`["/**"]` is the one "anything may have changed" value. The App sends it for a channel `gap`, for a message it cannot read (logged as `ERR_BROADCAST_MESSAGE_INVALID`) and for more than 64 distinct paths in one frame.

**One channel subscription per App per replica.** It opens with the first event stream, since a `Telo.Mount` has no run phase, and is held until the App's streams close at shutdown. Streams opening together share one attempt; a failed attempt is not remembered. A channel that cannot be subscribed answers the stream 503 `application/problem+json` with `ERR_BROADCAST_UNAVAILABLE`, logging the backend's failure as the cause, and the renderer's existing retry opens it again.

**Nothing is replayed.** `hello` is written once the subscription is live and carries `live: true`; on it a tab in which anything mounted holds a read queues `/**` as an ordinary round, so what was read before the stream was live is read again. On an ordinary page load `hello` arrives before the page is drawn, nothing is held, and nothing is read twice. The same rule repairs a dropped connection, a restarted server and a channel that was down. An App with no channel sends no `live`, and its tabs re-read nothing on `hello`.

**Pacing.** The App sends the first announcement at once and merges those of the following second into the next frame. A tab collects arriving paths and announces them to its readers in a round: after a random 0 to 1 s, and no sooner than 5 s after its previous round — the floor `reloadEvery` has. A hidden tab only collects; its round runs when it is shown again. A failed re-read is not retried: the old answer stays until the next trigger. A listing with any read in flight when a round reaches it finishes that read, draws it, then reads once more, however many rounds arrived meanwhile. An open choice list a round reaches reads the pages it has loaded again, in order from the first and at most ten, a page turn in flight included, and draws them together, so the viewer keeps their place; the same holds for the tab's own write and for coming back into sight. A list closed meanwhile reads its first page when next opened. Otherwise a tab's own writes, `focus`, `unauthorized`, `reloadEvery` and request changes behave as before.

**Publishing.** Anything may publish on the channel with `Broadcast.Publish` — a route's handler, a queue worker, a scheduled job. `Crud.Api` gains `invalidationChannel`, a reference to the channel. When it is set, each write route's handler in the API's template is an inline `Telo.Sequence`: the write step; then a step, run when the write answered 2xx (`POST` always; `PUT`, `PATCH` and `DELETE` when a row was written), invoking the template's one `Run.Detach`, the entry `announcer`, whose target is an inline `Telo.Sequence` with a single `Broadcast.Publish` on `self.invalidationChannel` and the message `{ paths: ["<collection path>/**"] }`. The write's answer never waits for the publish. A publish that fails or is refused is logged by `Run.Detach` at error level (`background.task.error`) with the failure's code and without the request's trace id; one still running at shutdown is given 5 s, then abandoned with a warning. The sequence's outputs are the write's, so the routes' answers are unchanged; when `invalidationChannel` is unset the template contributes neither. The collection path is computed from the route's `request.path`: the query and a trailing `/` stripped, the last segment dropped on the record routes, an empty result sent as `/**`. So the API never needs to know where it is mounted. A write answering 4xx publishes nothing.

**Refusals**, pinned both ways in tests:

- `UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` — the App's `invalidationChannel` whose `messageType` is not `DataModel.Invalidation`; twinned by `ERR_UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` when the App is created. A reference slot constrains a kind, never the type a channel carries, so no existing check reaches it.
- On `Crud.Api.invalidationChannel` a channel of another type is already refused by the `Broadcast.Publish` call-site contract: `CONTRACT_INPUTS_MISMATCH` at check, reported at the `Crud.Api` resource naming its body entry, and `ERR_INPUT_INVALID` at the publish.
- A path breaking the grammar is refused by `DataModel.Invalidation`'s own schema at the `Broadcast.Publish` call: `CONTRACT_INPUTS_MISMATCH` for a literal, `ERR_INPUT_INVALID` for a computed one.

## Example

Before: a todo list served at `/admin` beside its API, ticked done in place and swept hourly; a second viewer sees a ticked or swept todo only after a reload.

```yaml
kind: Telo.Application
metadata: { name: TodoAdmin, version: 1.0.0 }
lang: en
imports:
  Http: ../../modules/http-server
  SQLite: ../../modules/sqlite
  Crud: ../../modules/crud
  CrudUi: ../../modules/crud-ui
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
  Schedule: ../../modules/scheduler
targets: [!ref migrate, !ref server, !ref sweepDone]
ports: { http: { env: PORT, protocol: http, default: 8077 } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: todo.db
---
kind: Telo.JsonSchema
metadata: { name: NewTodo }
schema:
  type: object
  required: [text]
  additionalProperties: false
  properties: { text: { type: string, title: Task, minLength: 1 } }
---
kind: Telo.JsonSchema
metadata: { name: TodoEdit }
extends: NewTodo
schema:
  type: object
  required: [isDone]
  properties: { isDone: { type: boolean, title: Done } }
---
kind: Telo.JsonSchema
metadata: { name: Todo }
extends: TodoEdit
schema:
  type: object
  required: [id]
  properties: { id: { type: integer } }
---
kind: Crud.Collection
metadata: { name: todos }
model: !ref Todo
table: !ref todosTable
schemas: { list: !ref Todo, create: !ref NewTodo, update: !ref TodoEdit }
query: { filters: [{ property: isDone, operator: eq }], sort: [{ property: text }] }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Table
metadata: { name: todosTable }
table: todos
columns:
  id: { type: integer, primaryKey: true, identity: always }
  text: { type: text, nullable: false }
  is_done: { type: integer, nullable: false, default: 0 }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref todosTable]
---
kind: Schedule.Interval
metadata: { name: sweepDone }
every: 1h
invoke:
  kind: Telo.Sequence
  steps:
    - name: sweep
      invoke: { kind: SQLite.Command, connection: !ref db }
      inputs: { sql: !sql "DELETE FROM todos WHERE is_done = 1" }
---
kind: UiReact.App
metadata: { name: ui }
title: Todos
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Todos
      children:
        - kind: Ui.Listing
          source: { kind: CrudUi.CollectionSource, collection: !ref todos, basePath: /api/todos }
          model: !ref Todo
          layout: { kind: Ui.TableLayout, columns: [text, { kind: Ui.FieldColumn, field: isDone }] }
          delete: true
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /admin/api/todos
    mount: { kind: Crud.Api, connection: !ref db, plural: todos, singular: todo, collection: !ref todos }
  - { path: /admin, mount: !ref ui }
```

After: the App, the API and the hourly sweep share one channel. A todo one viewer ticks (`PATCH /admin/api/todos/7`) is ticked on the other's screen within about a second, or 6 s when that screen has just re-read; the sweep, which writes the table directly, announces the collection itself. The channel is named because three resources reference it.

```yaml
kind: Telo.Application
metadata: { name: TodoAdmin, version: 1.0.0 }
lang: en
imports:
  Http: ../../modules/http-server
  SQLite: ../../modules/sqlite
  Crud: ../../modules/crud
  CrudUi: ../../modules/crud-ui
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
  Schedule: ../../modules/scheduler
  Broadcast: ../../modules/broadcast
  DataModel: ../../modules/data-model
targets: [!ref migrate, !ref server, !ref sweepDone]
ports: { http: { env: PORT, protocol: http, default: 8077 } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: todo.db
---
kind: Broadcast.MemoryChannel
metadata: { name: todoInvalidations }
name: todo_invalidations
messageType: !ref DataModel.Invalidation
---
kind: Telo.JsonSchema
metadata: { name: NewTodo }
schema:
  type: object
  required: [text]
  additionalProperties: false
  properties: { text: { type: string, title: Task, minLength: 1 } }
---
kind: Telo.JsonSchema
metadata: { name: TodoEdit }
extends: NewTodo
schema:
  type: object
  required: [isDone]
  properties: { isDone: { type: boolean, title: Done } }
---
kind: Telo.JsonSchema
metadata: { name: Todo }
extends: TodoEdit
schema:
  type: object
  required: [id]
  properties: { id: { type: integer } }
---
kind: Crud.Collection
metadata: { name: todos }
model: !ref Todo
table: !ref todosTable
schemas: { list: !ref Todo, create: !ref NewTodo, update: !ref TodoEdit }
query: { filters: [{ property: isDone, operator: eq }], sort: [{ property: text }] }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Table
metadata: { name: todosTable }
table: todos
columns:
  id: { type: integer, primaryKey: true, identity: always }
  text: { type: text, nullable: false }
  is_done: { type: integer, nullable: false, default: 0 }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref todosTable]
---
# The sweep names the API's server path, as the mount entry below declares it.
kind: Schedule.Interval
metadata: { name: sweepDone }
every: 1h
invoke:
  kind: Telo.Sequence
  steps:
    - name: sweep
      invoke: { kind: SQLite.Command, connection: !ref db }
      inputs: { sql: !sql "DELETE FROM todos WHERE is_done = 1" }
    - name: announce
      invoke: { kind: Broadcast.Publish, channel: !ref todoInvalidations }
      inputs: { message: { paths: [/admin/api/todos/**] } }
---
kind: UiReact.App
metadata: { name: ui }
title: Todos
theme: !ref UiReact.defaultTheme
invalidationChannel: !ref todoInvalidations
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      path: /
      title: Todos
      children:
        - kind: Ui.Listing
          source: { kind: CrudUi.CollectionSource, collection: !ref todos, basePath: /api/todos }
          model: !ref Todo
          layout: { kind: Ui.TableLayout, columns: [text, { kind: Ui.FieldColumn, field: isDone }] }
          delete: true
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /admin/api/todos
    mount:
      kind: Crud.Api
      connection: !ref db
      plural: todos
      singular: todo
      collection: !ref todos
      invalidationChannel: !ref todoInvalidations
  - { path: /admin, mount: !ref ui }
```

A viewer's tab opens its stream, and another viewer sends `PATCH /admin/api/todos/7`. The API published `/admin/api/todos/**`; the App, mounted at `/admin`, sends it app-relative, and the tab reads its listing again:

```http
GET /admin/_telo/ui/events HTTP/1.1
Accept: text/event-stream
Cookie: session=4bX9tq

HTTP/1.1 200 OK
Content-Type: text/event-stream

event: hello
data: {"bundle":"b3f1c2","live":true}

event: invalidate
data: {"paths":["/api/todos/**"]}
```

Before, and still on an App with no `invalidationChannel`, the stream carries only `hello`:

```http
GET /admin/_telo/ui/events HTTP/1.1
Accept: text/event-stream
Cookie: session=4bX9tq

HTTP/1.1 200 OK
Content-Type: text/event-stream

event: hello
data: {"bundle":"b3f1c2"}
```

When the channel cannot be subscribed (a PostgreSQL channel whose database is down):

```http
GET /admin/_telo/ui/events HTTP/1.1
Accept: text/event-stream

HTTP/1.1 503 Service Unavailable
Content-Type: application/problem+json

{"type":"about:blank","title":"Service Unavailable","status":503,"code":"ERR_BROADCAST_UNAVAILABLE","detail":"The channel todo_invalidations could not be subscribed."}
```

Refused: the After manifest with the channel's message type replaced.

```yaml
kind: Broadcast.MemoryChannel
metadata: { name: todoInvalidations }
name: todo_invalidations
messageType: { kind: Telo.JsonSchema, schema: { type: object, required: [key], properties: { key: { type: string } } } }
```

```shell
$ telo check ./telo.yaml
error UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH telo.yaml (UiReact.App ui, invalidationChannel)
  `invalidationChannel` names a channel whose messageType is not DataModel.Invalidation.
error CONTRACT_INPUTS_MISMATCH telo.yaml (Crud.Api in server mounts[0]; body entry announcer, field inputs.message)
  The message does not fit the channel's messageType.
error CONTRACT_INPUTS_MISMATCH telo.yaml (Schedule.Interval sweepDone, step announce, field inputs.message)
  The message does not fit the channel's messageType.
```

A path outside the grammar in a publisher's literal message, such as `inputs: { message: { paths: [/admin/api/todos**] } }` in the sweep, is `CONTRACT_INPUTS_MISMATCH` at that step.

## Decisions

- **The client re-reads, on paths the server forwards.** The renderer already holds every read of its screens and the matcher for `invalidates`, so an announcement from elsewhere is one more source for it, and authentication, authorization, guards and row scope stay with the routes. Rejected:
  - the App re-reading each tab's reads as the viewer and sending only what changed — a second HTTP client that must imitate every credential, header and proxy rule, keeps idle sessions alive, spends the viewer's rate limits, and leaves a screen stale whenever its copy of what the tab last saw drifts;
  - the tab listing the paths it reads for the server to match — a list to resend on every navigation, a bound on it, and a window between a read and its registration, while a viewer can still name a guessable path;
  - a bare signal with no paths — one busy collection would repeat every read of every open tab;
  - forwarding server-absolute paths — an App would show its visitors the paths of another App sharing the channel;
  - filtering by the documents delivered to the viewer — a delivered page does not mean its routes answer the viewer;
  - checking each path against the serving route's policy — cannot judge a wildcard, never sees handler-level authorization or row scope, and couples the App to the server's route table;
  - an audience in the message judged by a policy the App references — restates every route's authorization in a second place that drifts;
  - authorizing a topic at join — a path's content varies by viewer, so the grant still discloses between tenants.
- **Announced paths and their timing are visible to everyone who can open the App's stream; content never is.** The stream has the App's own mount authentication and authorization, and `Crud.Api` announces a collection, never a record. A hand publisher names the collection too, never a record or a customer. Where the fact that something changed is itself confidential, the App leaves `invalidationChannel` off or has a channel of its own.
- **Paths, never data.** Sending the new bodies would duplicate the read shapes into a second wire and bypass each route's authorization.
- **Published after the commit, best-effort, never awaited.** A hint must leave only after the data it points at is readable. Rejected: running the write and its publish in one transaction — with a memory channel or a channel on another connection the hint arrives before the commit and the re-read sees the old row; a hint-bus failure would fail a user's write; and every write would serialize on notifying commits. The publish runs in the background, so a stalled bus never holds a write. Rejected: awaiting it under a step `timeout:`, which cancels a call and still waits for it, so it bounds nothing where a channel ignores cancellation. A lost hint is the at-most-once loss the channel already documents.
- **The publish is a template step, not controller code.** Only a real `Broadcast.Publish` call site, kept inside the detached sequence, gets the channel's type checked statically, and a step is what a visual editor and a second-language kernel can read.
- **`Crud.Api` announces its collection.** One write changes the listing, its facets and every record reader beneath the collection, and only `<collection path>/**` covers them all.
- **One subscription per App, opened by the first stream.** Rejected: one per open stream — every message decoded once per viewer; counting streams to release it — open and close races kept forever to free one idle listener the backend already shares; subscribing in `register` — external I/O at init, and a failed subscribe leaves every screen silently stale; a separate Service or relay resource every author would declare and list in `targets:`.
- **A stream without its channel is refused, not opened.** `hello` on a stream that announces nothing would leave a screen that looks live and is not.
- **Both sides pace, with no author key**, since no author can know the right value. The server's second protects it from a bulk import's thousand frames a second; the tab's 5 s protect the routes, and its random delay keeps every viewer from reading at one instant. Rejected: a per-node `reloadOn: [changes]`, which would state a fact about a collection once per reader.
- **A viewer's own write is announced twice** — locally and by the echo — costing one extra read per affected reader. Rejected: tagging writes with a tab identity, which every publisher would then have to carry through its handlers.
- **An unattended visible tab behaves like `reloadEvery`**: its reads count against rate limits and slide a session's idle expiry while others write; the absolute lifetime still ends it. Rejected: detecting an idle viewer, which breaks a wall display.
- **A stream announcement lets a listing's running read finish; the tab's own write restarts it.** Discarding on an announcement would lose a "Load more" press and never draw a list slower than a round; finishing on the tab's own write would draw an answer asked for before it, so a box just ticked would show unticked.
- **A choice list reloads as a listing does**, whoever announced the change. Rejected: returning to the first page, which on a busy collection would repeat every 5 s and keep later options out of reach; leaving the list stale until reopened, since inline fields and filter bars are never reopened.
- **A write still waits for every read of its path, one queued by an announcement included**, so it carries the newest `ETag` and a viewer's own action never earns the next one a `412`. The wait is at most two reads unless one record's read takes over 5 s each time under constant writes; no rule is added for that.
- **Complements `reloadEvery`** rather than replacing it: a timer suits data no publisher announces.

## Steps

- `data-model`: `Invalidation` in `exports.resources`, the invalidation message in `metadata.description`, new `docs/invalidation.md`.
- `broadcast`: the description of `ERR_BROADCAST_UNAVAILABLE` covers a channel that cannot be subscribed.
- `ui-react`: the key, the rule and its guard, the subscription, the frames, `hello.live`, the tab's rounds, the listing's one more read, and the choice lists' re-read of loaded pages, for option sources and facet values; `app.md`, `urls.md` § Events.
- `crud`: the key and the publish steps; `api.md`, stating the published path and that the answer does not wait for the publish.
- `ui`: `query.md`, `listing.md`, `mutation.md`, `field-kinds.md`, `filters.md`; the description in `conformance/invalidations.json` covers the event's paths, whose matching those rows already pin; new `live-updates.md`, linked from the first three, stating who sees announced paths, that a publisher names the collection, that live reads count against rate limits and slide a session, that an open stream outlives a sign-out though its reads are refused, and that a hand publisher repeats the API's server path, which nothing checks, so a moved mount leaves screens stale. A route that publishes by hand does it through `Run.Detach`, so a stalled channel never holds its answer.
- `examples/todo-app`: a `Broadcast.MemoryChannel` shared by its App and `Crud.Api`, a README step, and a test reading the App's event stream after a write through the API.
- `modules/ui-react/tests/integration/`: the two-instance test, starting PostgreSQL itself through `modules/postgres/tests/__fixtures__/container`.
- Primer: its broadcast section names refreshing another viewer's screen as a reason to publish and subscribe by hand; that phrase becomes a pointer to `invalidationChannel`. No new passage. The hub's `build-ui` guide gains one clause beside `reloadEvery`, with as many bytes trimmed from that section: it has 9 left of 32768. Everything else an agent needs is in the two keys' descriptions.
- Benefits ledger, under Standard library: "Screens that update when anyone writes".
- `Added` fragments for `data-model`, `broadcast`, `ui`, `ui-react`, `crud`; `telo release floor`.

## Verify

- Two `App.Instance` children on one PostgreSQL database, sharing a `BroadcastPostgres.Channel`: a `PATCH /admin/api/tasks/7` through one instance's `Crud.Api` sends exactly `{"paths":["/api/tasks/**"]}` on a stream opened against the other.
- An App at `/shop` sharing the channel with one at `/admin` never sends a path under `/admin`; `/**` announced by hand reaches both as `/**`.
- In the browser, a list open in two tabs: ticking a todo in one ticks it in the other, whose open edit form keeps its entered values; the hourly sweep's announcement removes swept rows from both; a detail page open on a record another viewer deletes stops showing it.
- **Reconnect:** stop the server, write to the database, start it again: the tab shows the change without a reload. An App with no channel sends no data read on a reconnect. A page load whose `hello` arrives before the page is drawn sends each data read once; a page whose stream is first refused with 503 and opens after it was drawn reads each mounted read once more.
- **Load:** at 1,000 writes a second a stream gets at most one frame a second and a tab runs at most one round per 5 s; 65 distinct paths within a second arrive as `["/**"]`; a listing whose first page, or whose reload, takes 7 s under continuous writes still draws it, then new rows.
- "Load more" pressed just before a round still appends its page; a todo the viewer ticks while an earlier reload is in flight never shows unticked again.
- A picker scrolled to its third page of 25 while another viewer writes that collection still offers all 75 options after the round, at the same scroll position, a renamed option showing its new name; the same for a `values: present` filter with more than one page. A page turn in flight when a round arrives is still drawn. A list with 12 pages loaded sends ten requests and scrolls on from there.
- A tab hidden for 5 minutes sends nothing, then runs one round when shown.
- 100 open streams hold one `LISTEN` on PostgreSQL, and an App whose stream was never opened holds none. With PostgreSQL stopped a new stream answers 503 `ERR_BROADCAST_UNAVAILABLE`; after it restarts the tab updates with no process restart.
- `PATCH /admin/api/todos/7?x=1` publishes exactly `/admin/api/todos/**`; a 404 or 412 write publishes nothing; a `Crud.Api` without `invalidationChannel` has no `Broadcast.Publish` among its entries.
- With a `Broadcast.MemoryChannel`, the re-read after a write sees the written row.
- A channel whose `maxBytes` is too small for the message still answers the write 2xx, and the log shows one `background.task.error` record carrying `ERR_BROADCAST_MESSAGE_TOO_LARGE`; with a channel whose publish is held until the test releases it, a `PATCH` answers 2xx while it is still held.
- A channel of another message type on `UiReact.App.invalidationChannel` is `UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` at check and `ERR_UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` at boot; on `Crud.Api.invalidationChannel` it is `CONTRACT_INPUTS_MISMATCH`.
