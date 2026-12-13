---
status: draft
priority: medium
depends-on: []
packages: [modules/data-model, modules/http-server, modules/ui, modules/ui-react, modules/crud, examples/todo-app, apps/hub, apps/authoring-agent, docs]
refinement: not-started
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
- `UiReact.App.invalidationChannel` — the `Broadcast.Channel` whose invalidations the App checks against each viewer's reads.
- `Crud.Api.invalidationChannel` — the `Broadcast.Channel` each successful write is announced on.
- `subscriptions` request body on `<mount>/_telo/ui/events` — `[{ id, method, target, accept, body?, digest, age }]`, at most 256: the reads a tab's screens hold.
- `invalidate` event on `<mount>/_telo/ui/events` — `{ subscriptions }`, the ids of this stream's subscriptions whose re-read as the viewer changed, one event per 100 ms window.
- `ERR_UI_EVENT_SUBSCRIPTIONS_INVALID` — 400 for a malformed or over-bound `subscriptions` body, or a `target` under `<mount>/_telo/`.
- `UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` / `ERR_UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` — the App's `invalidationChannel` carries another message type.
- `modules/ui-react/conformance/revalidation.json` — the vectors pinning the App's matching, pacing and replay.

**Changed**

- `<mount>/_telo/ui/events` — opened with `POST` instead of `GET`; carries `invalidate` beside `hello`; answers 503 `ERR_BROADCAST_UNAVAILABLE` when the channel cannot be subscribed.
- The browser's event stream — replaced (make-before-break, at most once a second) when the set of reads changes, closed after 30 s hidden, and retried with jitter and a cap instead of a fixed delay.
- `Http.Server` mount contract — a mount may dispatch a request through its own server on behalf of an inbound request, inheriting its credentials, `Origin`, client address and proved certificate, the whole pipeline running.

**Removed**

None.


## Vocabulary

None. Every term is module surface (`data-model`, `ui-react`, `crud`).

## Impact

- **Performance:** an announced write costs, per open tab holding a covered read, one in-process read as that viewer (at most one per subscription per 2 s after the previous ended, 10 s deadline) and, only when its body changed, the browser's own read — about twice the reads of a changed result, none in the browser for an unchanged or refused one; matching a window costs paths × depth plus matches, independent of how many streams are open; each write through a `Crud.Api` with `invalidationChannel` awaits one publish, bounded at 2 s.
- **Complexity:** a dispatch-on-behalf seam in the `Http.Server` mount contract (Node and Rust); in the App a subscription registry with a segment index, a revalidation scheduler (pacing, deadline, retry, drop), streaming SHA-256, a per-replica replay record and one rule with its twin; in the browser body hashing, the subscription list and stream replacement; in `crud` a guarded publish step per write route; one vector file.


## Solution

**One message type, owned by the collection contract.** `data-model` exports `DataModel.Invalidation`: `{ paths }`, one to 64 server-absolute request paths, each literal or with a whole `*` / `**` segment — the grammar `invalidates` already has (`/api/tasks/**` covers `/api/tasks` and every path beneath it). `data-model` imports nothing. `ui-react` gains imports of `data-model` and `broadcast`; `crud` gains `broadcast` and `log`. Neither imports the other.

**The App re-reads as the viewer; no published path reaches a browser.** `UiReact.App` gains `invalidationChannel`, a reference to a `Broadcast.Channel` whose `messageType` is `DataModel.Invalidation`. A tab opens its event stream with `POST <mount>/_telo/ui/events` and a JSON body `{ subscriptions }` listing the reads its screens hold, at most 256: each `{ id, method, target, accept, body?, digest, age }` — `method` `GET`, `QUERY` or `POST`; `target` the server-absolute request target, path and query; `body` the JSON a `QUERY` or `POST` read sent; `digest` the lowercase hex SHA-256 of the last body received; `age` the seconds since that body was last known current. Credentials, `Accept-Language`, `Origin` and the connection's facts come from the stream request itself. A malformed body, a bound exceeded or a target under `<mount>/_telo/` is 400 `ERR_UI_EVENT_SUBSCRIPTIONS_INVALID`; an App with no `invalidationChannel` ignores the subscriptions.

A `Telo.Mount` has no run phase, so the App subscribes to the channel when a stream opens and closes the subscription with it; the backend shares its connection (a PostgreSQL channel holds one `LISTEN` per replica). `hello` is written once the subscription is live; a channel that cannot be subscribed answers 503 `application/problem+json` with `ERR_BROADCAST_UNAVAILABLE`, logging the backend's failure as the cause. Each message is decoded with `@telorun/broadcast`'s payload codec and held to `DataModel.Invalidation`.

Published paths and subscription targets are both server-absolute, so they match directly by `DataModel.Invalidation`'s grammar; each replica indexes subscriptions by path segment. A covered subscription is read again server-side, as the viewer, through the server that serves it — authentication, origin check, authorization, guard and handler all run, through the `Http.Server` seam that lets a mount dispatch a request on behalf of an inbound one. At most one such read is in flight per subscription, starting no earlier than 2 s after the previous ended, with a 10 s deadline, cancelled when the stream closes; the body is hashed as it streams, never buffered, and becomes the baseline. A 2xx whose digest changed puts the subscription's `id` into the stream's next `invalidate` event, `{ subscriptions: [id…] }`, one per 100 ms window. A refusal (a 4xx other than 408 or 429) drops the subscription and sends nothing; a 408, 429, 5xx or the deadline sends nothing and retries at the next paced slot. A channel `gap`, a window over 256 paths or an unreadable message (logged as `ERR_BROADCAST_MESSAGE_INVALID`) re-reads every subscription on the replica, paced.

**Replay.** Each replica remembers the paths it received in the last 10 minutes (deduplicated, latest receipt per path, at most 4096) and since when its channel subscription has been continuously live. A subscription is read again once on registration when a covering path arrived within its `age`, or when its `age` reaches past that coverage — so a write landing between a read and its registration is caught, and a reconnect or a tab shown again re-reads only what changed.

**The browser.** The renderer hashes each read's body and sends the reads its screens hold as subscriptions; when the set changes it replaces the stream, at most once a second, keeping the old one until the new one's `hello` (a carried-over subscription gets `age` 15, a new one the seconds since its read began). It closes the stream after 30 s hidden, so reads on the viewer's behalf do not keep an idle session alive, and reopens it with ages when shown; a retry backs off with jitter and a cap. An `invalidate` re-reads the named reads under the existing reload rule — a query once for all the nodes drawing it; a listing's loaded pages refetched in order, the first page only past ten, records matched by key, so scroll, focus, open forms and entered values stay. A tab's own writes, `focus`, `unauthorized`, `reloadEvery` and request changes behave as before.

**Publishing.** Anything may publish on the channel with `Broadcast.Publish` — a route's handler, a queue worker, a scheduled job; a publisher that cannot name a path exactly publishes a wildcard, and may publish record paths, since no published path leaves the server. `Crud.Api` gains `invalidationChannel`, a reference to the channel. When it is set, each write route's handler in the API's template is an inline `Telo.Sequence`: the write step; then a `try:` step, run when the write answered 2xx (`POST` always; `PUT`, `PATCH` and `DELETE` when a row was written), invoking an inline `Broadcast.Publish` on `self.invalidationChannel` with the step grammar's `timeout: 2s` and the message `{ paths: ["<collection path>/**"] }`; its `catch:` emits a log record at error level carrying the failure's code and the request's trace ids. The sequence's outputs are the write's, so the routes' answers are unchanged; when `invalidationChannel` is unset the template contributes no publish step. The collection path is computed from the route's `request.path`: the query and a trailing `/` stripped, the last segment dropped on the record routes, an empty result sent as `/**`. So the API never needs to know where it is mounted; one path covers the listing, its facets and every record reader beneath it. A write answering 4xx publishes nothing; a publish that fails, is refused or times out leaves the write and its 2xx standing. The message is held to the channel's `messageType` by the `Broadcast.Publish` call-site contract: a channel of another type on `Crud.Api.invalidationChannel` is `CONTRACT_INPUTS_MISMATCH` at check, reported at the `Crud.Api` resource naming its body entry, and `ERR_INPUT_INVALID` at the publish.

**Rules**, pinned both ways in `ui-react`'s tests:

- `UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` — the App's `invalidationChannel` whose `messageType` is not `DataModel.Invalidation`; twinned by `ERR_UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` when the App is created.
- A path breaking the grammar is refused by `DataModel.Invalidation`'s own schema, judged at the `Broadcast.Publish` call: `CONTRACT_INPUTS_MISMATCH` for a literal, `ERR_INPUT_INVALID` at the publish for a computed one.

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
pages:
  - kind: Ui.Page
    path: /
    title: Todos
    children:
      - type: composite
        ref:
          kind: Ui.Listing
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

After: the App, the API and the hourly sweep share one channel. A todo one viewer ticks (`PATCH /admin/api/todos/7`) is ticked on the other's screen within one read; the sweep, which writes the table directly, announces the collection itself. The channel is named because three resources reference it.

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
pages:
  - kind: Ui.Page
    path: /
    title: Todos
    children:
      - type: composite
        ref:
          kind: Ui.Listing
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

A viewer's tab opens its stream with the two reads its page holds — the listing's first page and a facet count — and receives a notice after another viewer's `PATCH /admin/api/todos/7` (the API published `/admin/api/todos/**`; the App re-read both as this viewer, and only the listing's body changed):

```http
POST /admin/_telo/ui/events HTTP/1.1
Accept: text/event-stream
Content-Type: application/json
Cookie: session=4bX9tq

{"subscriptions":[
  {"id":"q1","method":"GET","target":"/admin/api/todos?limit=50&sort=text","accept":"application/json","digest":"9f2c41d07a6be3c5d8e1f0a2b4c6d8e0f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1","age":2},
  {"id":"q2","method":"GET","target":"/admin/api/todos?facet=isDone","accept":"application/json","digest":"2d7a90c3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9","age":2}
]}

HTTP/1.1 200 OK
Content-Type: text/event-stream

event: hello
data: {"bundle":"b3f1c2"}

event: invalidate
data: {"subscriptions":["q1"]}
```

A viewer whose session has ended gets nothing for that write: the App's re-read of `q1` answered 401, so the subscription was dropped and no event was sent.

Refused subscription lists:

```http
POST /admin/_telo/ui/events HTTP/1.1
Accept: text/event-stream
Content-Type: application/json

{"subscriptions":[{"id":"q1","method":"GET","target":"/admin/_telo/ui/page?path=%2F","accept":"application/json","digest":"9f2c41d07a6be3c5d8e1f0a2b4c6d8e0f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1","age":0}]}

HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{"type":"about:blank","title":"Bad Request","status":400,"code":"ERR_UI_EVENT_SUBSCRIPTIONS_INVALID","detail":"Subscription q1 targets a path under /admin/_telo/."}
```

When the channel cannot be subscribed (a PostgreSQL channel whose database is down):

```http
POST /admin/_telo/ui/events HTTP/1.1
Accept: text/event-stream
Content-Type: application/json

{"subscriptions":[]}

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
error CONTRACT_INPUTS_MISMATCH telo.yaml (Crud.Api in server mounts[0]; body entry publish, field inputs.message)
  The message does not fit the channel's messageType.
error CONTRACT_INPUTS_MISMATCH telo.yaml (Schedule.Interval sweepDone, step announce, field inputs.message)
  The message does not fit the channel's messageType.
```

A path outside the grammar in a publisher's literal message, such as `inputs: { message: { paths: [/admin/api/todos**] } }` in the sweep, is `CONTRACT_INPUTS_MISMATCH` at that step.

## Decisions

- **No published path reaches a browser; the read decides.** Only the route serving a path knows whether, and what, a given viewer may read there — its mount's `authentication:` and `authorization:`, its own `authorization:`, its guard, an `Authz.Authorize` in its handler, a `Crud.Reader` `scope` per principal. So the App re-reads each covered subscription as the viewer and notices only a changed 2xx; the stream tells a viewer nothing polling would not. Sign-out, a session end, a role edit or an unassignment takes effect at the next announced change, with no re-authorization timer. Rejected: filtering by the documents delivered to the viewer (a delivered page does not mean its routes answer the viewer, and scoped collections leak across tenants); checking each path against the serving route's policy (cannot judge a wildcard, never sees handler-level authorization or row scope, couples the App to the server's route table); an audience in the message judged by a policy the App references (restates every route's authorization in a second place that drifts); authorizing a topic at join (a path's content varies by viewer, so the grant still leaks between tenants). Making the signed-in-viewer plan a prerequisite was weighed and is not needed: the App never reads `request.principal`.
- **Paths, never data.** A notice names a subscription; each screen re-reads it through its own routes, under the viewer's own authentication and authorization. Sending the new bodies would duplicate the read shapes into a second wire.
- **Published after the commit, best-effort, bounded.** A hint must leave only after the data it points at is readable, which only "publish after commit" guarantees on every backend. Rejected: running the write and its publish in one transaction — with a memory channel or a channel on another connection the hint arrives before the commit and the re-read sees the old row; a hint-bus failure would fail a user's write; and every write would serialize on notifying commits. The publish is awaited under a 2 s timeout so a stalled bus slows writes rather than holding them open; a lost hint is the at-most-once loss the channel already documents.
- **The publish is a template step, not controller code.** Only a real `Broadcast.Publish` call site gets the channel's type checked statically, and a step is what a visual editor and a second-language kernel can read.
- **`Crud.Api` announces its collection.** One write changes the listing, its facets and every record reader beneath the collection, and only `<collection path>/**` covers them all.
- **A subscription per open stream, opened before `hello`.** A mount has no run phase in which to subscribe, and an idle replica then holds nothing. Rejected: subscribing in `register` (external I/O at init, and a failed subscribe leaves every screen silently stale), and a separate Service or relay resource every author would declare and list in `targets:`.
- **The server paces, the browser does not.** At most one re-read per subscription per 2 s after the previous ended, so a bulk import costs each viewer one read per 2 s plus read time however fast it writes, and a slower database is asked less; the 100 ms window caps each stream at ten events a second. Neither has an author key, since no author can know the right value. Rejected: a gap counted from a read's start, which returns to back-to-back reads exactly when reads are slow; a per-node `reloadOn: [changes]`, which would state a fact about a collection once per reader.
- **The channel is a trust boundary for load.** Whoever may publish on it can make the App read on every viewer's behalf; sharing a channel between applications grants that. It carries no information to viewers.
- **A viewer's own write is announced twice** — locally and by the echo — costing at most one extra server-side read per affected subscription. Rejected: tagging writes with a tab identity, which every publisher would then have to carry through its handlers.
- **A gap, an overflow or an unreadable message re-reads every subscription, paced.** At-most-once delivery cannot say what was missed.
- **Only reads served by the stream's own `Http.Server` are live.** A read to another origin or behind a path-splitting proxy is never re-read; it stays on `reloadEvery`.
- **Complements `reloadEvery`** rather than replacing it: a timer suits data no publisher announces.

Bookkeeping: `data-model` lists `Invalidation` in `exports.resources` and its `metadata.description` gains the invalidation message; `http-server` specifies the dispatch-on-behalf seam in its mount-contract docs, for the Node and Rust kernels; docs (`data-model` new `invalidation.md`; `ui` `query.md`, `listing.md` "When it reads", `action.md` "After a success", new `invalidations.md` with the warning that a hand publisher's literal path repeats the API's server path, which nothing checks — a moved mount leaves screens stale; `ui-react` `app.md` stating the guarantee, the limit to reads its own server serves and that a body differing on every read reports each covering announcement, `urls.md` § Events with the `POST` body, the `invalidate` event, the 400, the 503 and the retry backoff; `crud` `api.md`, stating the published path and the 2 s bound); `examples/todo-app` gains a `Broadcast.MemoryChannel` shared by its App and `Crud.Api`, with a test under its `tests/` that reads the App's event stream after a write through the API; `modules/ui-react/tests/integration/` gains the two-instance test, starting PostgreSQL itself through `modules/postgres/tests/__fixtures__/container`, running two `App.Instance` children on that database and a `BroadcastPostgres.Channel` on it, and reading one's event stream after the other writes; the hub `build-ui` guide (within its 32768-byte bound), the primer, `modules/CLAUDE.md`; a ledger entry under Standard library, "Screens that update when anyone writes"; `Added` fragments for `data-model`, `http-server`, `ui`, `ui-react`, `crud`. `requires:` floors where the previous published CLI, run against a module's own file with the block stripped, rejects it.

## Verify

- Two `App.Instance` children on one PostgreSQL database: a `PATCH /admin/api/tasks/7` through one instance's `Crud.Api` produces, on a stream opened against the other, an `invalidate` naming exactly the subscriptions whose re-read changed — a listing of `/admin/api/tasks` and a detail read of `/admin/api/tasks/7` — and none whose body is unchanged.
- **Tenant isolation:** a reader route scoping rows per principal and two signed-in viewers: writes by one never produce an `invalidate` on the other's stream, while the writer's second tab gets exactly one.
- **Refusal at the route:** a route whose `authorization:` denies viewer B, and a handler whose `Authz.Authorize` denies B: B's stream receives nothing for any number of writes, and the subscription is dropped.
- **Sign-out:** after signing out in another tab, the next write produces no event on the old stream.
- **Anonymous:** an anonymous viewer on a mount with no `authentication:` hears only about routes that answer anonymous requests.
- **No paths on the wire:** a hand publisher of `/api/salaries/42` reaches only subscriptions whose re-read changed; no event payload holds anything but ids the stream registered.
- **Replay:** a write committed between a read and its registration is reported through `age`; a tab hidden for 5 minutes and shown again re-reads only the subscriptions that changed; a replica with no prior coverage re-reads every subscription once.
- **Load:** 1,000 writes a second give at most one server-side re-read per subscription per 2 s plus read time and at most ten events a second per stream; with reads slowed to 5 s, each subscription is re-read at most once per 7 s; on 10,000 streams on one replica, the cost of matching a window does not grow with the number of streams — each pinned by `revalidation.json`.
- **Bounds:** 257 subscriptions, or a target under `<mount>/_telo/`, is 400 `ERR_UI_EVENT_SUBSCRIPTIONS_INVALID`; a body that streams forever ends at the 10 s deadline with memory flat.
- `PATCH /admin/api/todos/7?x=1` publishes exactly `/admin/api/todos/**`; a 404 or 412 write publishes nothing; a `Crud.Api` without `invalidationChannel` has no `Broadcast.Publish` among its entries.
- With a `Broadcast.MemoryChannel`, the re-read after a write sees the written row.
- A channel whose `maxBytes` is too small for the message still answers the write 2xx, and the log shows one error record carrying `ERR_BROADCAST_MESSAGE_TOO_LARGE` with the request's trace id; with a channel whose publish never resolves, a `PATCH` answers 2xx within 2 s plus the write time and the log shows one `ERR_STEP_TIMEOUT` record.
- An App with no open event stream holds no subscription (no `LISTEN` on PostgreSQL); with PostgreSQL stopped the stream answers 503 `ERR_BROADCAST_UNAVAILABLE`, and after it restarts the tab reconnects and re-reads only what changed, with no process restart.
- In the browser, a list open in two tabs: ticking a todo in one ticks it in the other with one listing reload, and the second tab's open edit form keeps its entered values; the hourly sweep's announcement removes swept rows from both.
- A channel of another message type on `UiReact.App.invalidationChannel` is `UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` at check and `ERR_UI_INVALIDATION_CHANNEL_MESSAGE_TYPE_MISMATCH` at boot; on `Crud.Api.invalidationChannel` it is `CONTRACT_INPUTS_MISMATCH`.
