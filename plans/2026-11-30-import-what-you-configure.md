---
status: done
priority: medium
depends-on: [2026-11-07-contract-first-discovery.md]
packages: [analyzer, kernel, cli, modules, apps/hub, apps/studio, apps/authoring-agent, docs, examples, starters, blueprints]
refinement: not-ready
---

# Import what you configure, never the contract behind it

## Problem

A backend module declares the store, queue or channel, and the operations on it live in the contract module, so an application imports both. The contract is never a choice the application made.

- An outbox on PostgreSQL takes five imports: `postgres`, `sql`, `queue`, `queue-sql`, `queue-postgres`. Two are configured: `postgres` and `queue-postgres`.
- Most example, starter and blueprint applications on SQLite import `sql` beside `sqlite` only to reach `Query`, `Command` or `Transaction`, and a few import it without using it.
- The rule that a backend re-exports its contracts is written in `CLAUDE.md` and `modules/CLAUDE.md`, but it asks every backend author to hand-copy a set of kinds that its own manifest already determines, and to re-copy it at every contract release. No module except `tesseract` does.

Two defects stand in the way:
- **The hub hides re-exports.** `get_kinds` for `tesseract`'s `Language` answers `# NOT DEFINED by this module`, so an agent imports the contract.
- **`queue` and `queue-sql` both declare `Enqueue` and `EnqueueMany`**, so a queue engine cannot re-export both (`EXPORT_KIND_DUPLICATE`).

## Constraints

None.

## Surface

**Added**
- `reexport` — boolean key on a `Telo.Library` import entry (`imports: { <Alias>: { source, reexport: true } }`): the library re-exports that contract's selected kinds and shapes.
- `reexports: [{ name, list, owner: { ref, name, version } }]` — member of `telo module manifest --json` for a library, listing every re-exported kind (`list: kinds`) and shape or instance (`list: resources`), hand-written or computed.
- `QueueSql.TransactionalEnqueue`, `QueueSql.TransactionalEnqueueMany` — the outbox pair's new names.
- `QUEUE_SQL_ENQUEUE_RENAMED` — library migration on `queue-sql` from the old names.
- `get_kinds` lines: on a backend, `# <Kind>: re-exported from <Owner> (<ref>@<version>)`, suffixed `, definition not indexed` until the owner version is ingested; on an owner, `# <Kind>: re-exported by <Name> (<ref>), …`.
- `reexportedBy: [{ ref, name }]` — member of `search_resources` kind and instance hits.
- `reexportsFrom: [{ ref, name }]` — member of `find_implementations` rows.

**Changed**
- Every analyzer diagnostic and `ERR_` message names a kind as the file spells it, followed once by the owner's canonical name when the two differ (`Postgres.Query (Sql.Query)`); a kind the file cannot spell is named canonically.
- `EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE` — also raised for a name a `reexport` import brings, reported at that import and naming both owners.
- `get_kinds` on a backend's ref answers a kind it re-exports under that backend's header and import line, and its `It exports:` list includes re-exports.
- Studio's palette lists each import's re-exports and writes the alias the kind was picked under.

**Removed**
- `QueueSql.Enqueue`, `QueueSql.EnqueueMany` — left unoccupied.

## Impact

**Performance** — One selection pass per library at load, over kinds already loaded, proportional to the library's own kinds and its contracts' kinds; the hub computes nothing and the `LIBRARY INDEX:` does not grow.
**Complexity** — One selection reader in each of the Node and Rust analyzers held to one shared vector set, an alias-aware kind printer in both, one import key, one CLI report member, owner auto-registration at hub ingest, and a Studio palette rule; about 40 modules gain `reexport: true` on one or two imports instead of roughly 300 hand-kept entries.

## Solution

### The rule

A *contract* of library L is any module declaring an abstract on the `extends` chain of one of L's concrete kinds.

L's *selection* starts with L's own concrete kinds and grows until nothing more joins. Each step uses one test — a kind *is or extends* another:
1. **Operation** — a contract's concrete kind joins when it has a single-valued reference slot (a property, not a list item) whose declared kind is a contract kind that a selected kind is or extends. A slot typed by a capability or a `Telo.*` kind never counts.
2. **Closed variant** — a contract's concrete kind joins when it extends a contract abstract that types a reference slot of a selected kind, and no kind of L extends that abstract (`Container.LogReady`).
3. **Zone** — a contract's concrete kind joins when one of its zone requirements (at the schema root or a field) names a kind that a selected kind is or extends (`Durable.Sleep`, which requires `Durable.Run`, through `DurableLocal.Workflow`). A requirement naming no kind never counts here, and nothing joins for sharing a module.

### Re-exporting a contract

A library marks an import `reexport: true`. Every load — checkout or published, Node or Rust — computes the selection and re-exports, wherever the owner is a marked import and exports it, what the four rules below bring. Nothing is hand-copied or materialized: when a contract gains an operation, a backend picks it up by bumping that import, and the pin change already forces its release.

- **Slots read through named shapes.** A kind's reference slots include those inside a named shape its schema reaches through a non-local `$ref`, transitively, each slot's kind resolved in the shape's own module; a slot is single-valued only along a path that is single-valued all the way. This one reading serves the three selection steps and the bring (`StoredManager.route` reaches `Receiver`, `EscalationPolicy` and `TimeInterval`; `Query.expr` reaches `Metrics.Instrument`, whose variants are then closed).
- **The brought set is closed.** Every selected kind is brought, and so is every concrete kind a selected kind's slot declares; a kind brought that way from a marked import brings the concrete kinds its own slots declare in turn, until nothing more is added.
- **Names come from every brought kind's whole document.** Shapes and instances are collected from every selected or brought kind: each `$ref` or `!ref` in its schema, status, contract (`inputType` / `outputType` / `params` / `returns`) and template bodies (`resources`, `invoke`, `run`, `provide`, `mount`, `targets`) — a `!ref` to a resource the template declares itself excepted — then, transitively, what each brought shape or instance names (`Notification` through `Receiver`; the events an operation's template announces).
- **Ready-made instances come with their kinds.** An instance a marked import's module exports is brought when its kind is selected or brought, whether or not that kind is exported (`Metrics.dispatchDuration`, a `RuntimeHistogram`).

- The flag sits on the import, so it can name only a real import and needs no refusal of its own; an `Application` import has no `reexport` key (`SCHEMA_VIOLATION`). Hand-written qualified entries (`exports.kinds: [Alias.Kind]`) stay valid beside it.
- Only the selection is brought, never abstracts or a contract's other kinds, so same-named kinds (`Connection`, `Table`, `Schema`) do not collide the way a whole-module re-export would.
- The computed entries join the library's export tables, keeping the owner's kind identity: zones, rules, co-referrers and slots work unchanged, and an app importing both modules is unaffected. No renaming: a diagnostic would print a name the reader did not write. A computed name that collides with an own kind or another marked import's is `EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE` at the import, naming both owners; the author unmarks the import or renames the less generic kind.
- A shared half (`queue-sql`, `api-key-sql`, `idempotency-sql`, `graph-layers-sql`, `alert-rules-sql`, `alerting-sql`, `metrics-sql`) marks nothing: applications never import one, and its engines mark it.
- Both analyzers run one conformance vector set for the selection (each step, two hops, collisions, an empty selection, slots inside shapes, a closed bring, a template body's `!ref`, a ready-made instance).

### Printed names

An alias reaches the canonical kind, so `Postgres.Query` is `Sql.Query` and takes any engine's connection, and `OpenAi.Text` takes any provider's model. A message names a kind as the reader can find it: a kind written at the site as written, plus the canonical name in parentheses when it differs; a kind the file did not write but can reach (a slot's expected kind) under the first alias in `imports:` order that exports it, the same way; a kind the file cannot spell, canonically. The rule is general — it also covers an alias differing from a module's name (`Queue.Enqueue (Queues.Enqueue)`).

Studio's palette lists each import's exports, re-exports included, and writes the alias the kind was picked under; a slot's picker lists each canonical kind once, under the first import in `imports:` order that exports it.

Verify: a fixture importing only `postgres` with a mismatched `connection` names its subject and expected kind in the file's spelling, with the canonical name in parentheses; the same fixture in Studio adds `Postgres.Query` from the palette.

### Contracts by module

Each row marks the listed imports `reexport: true`; the kinds are what the rule yields, checked by Verify. Shapes come with them.

| Module | Marked imports | Re-exported kinds |
| --- | --- | --- |
| `sqlite`, `postgres` | `sql` | `Query`, `Command`, `Transaction`, `Selection` |
| `broadcast-postgres` | `broadcast` | `Publish`, `Subscription` |
| `queue-postgres`, `queue-sqlite` | `queue`, `queue-sql` | `Enqueue`, `EnqueueMany`, `Worker`, `Stats`, `Status`, `List`, `Cancel`, `Requeue`, `Drain`; `TransactionalEnqueue`, `TransactionalEnqueueMany` (shapes include `EnqueueItem`, `GroupBy`) |
| `idempotency-postgres`, `idempotency-sqlite` | `idempotency-sql` | `Once` |
| `api-key-postgres`, `api-key-sqlite` | `api-key` | `Issue`, `List`, `Revoke`, `Rotate` — not `Verifier`, whose `sources` is a list; an application configuring it imports `api-key` |
| `identity-postgres`, `identity-sqlite` | `identity` | `CreateUser`, `GetUser`, `ListUsers`, `UpdateUser`, `SetPassword`, `DeleteUser` (shape `User`) |
| `authz-postgres`, `authz-sqlite` | `authz` | `Assign`, `Unassign`, `ListAssignments` (shape `Assignment`) |
| `alerting-postgres`, `alerting-sqlite` | `alerting`, `alerting-sql` | `StoredManager`, `Dispatcher`, `PostAlerts`, `ListAlerts`, `ListAlertGroups`, `Silence`, `ExpireSilence`, `ListSilences`, `Acknowledge`, `Unacknowledge`, `ListNotifications`, `Receiver`, `EscalationPolicy`, `TimeInterval` (shapes `Route`, `Matcher`, `InhibitRule`, `PostableAlert`, `Notification`; every event) |
| `alerting-http` | `alerting` | `PostAlerts`, `ListAlerts`, `ListAlertGroups`, `Silence`, `ExpireSilence`, `ListSilences`, `Acknowledge`, `Unacknowledge` — not `Dispatcher` or `ListNotifications`, which take a stored manager |
| `alert-rules-postgres`, `alert-rules-sqlite` | `alert-rules`, `alert-rules-sql` | `RuleGroup`, `AlertingRule`, `RecordingRule`, `Ruler`, `Evaluator`, `SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `Preview`, `ListGroups`, `GetRuleVersion`, `GetGroup` |
| `metrics-postgres`, `metrics-sqlite` | `metrics`, `metrics-sql` | every instrument, `Record`, `Write`, `StoreSink`, every query kind, `Maintenance` (shape `Expression`, `PointsPurged`, the runtime's instruments) |
| `prometheus` | `metrics` | every instrument, `Record`, `Write`, every query kind (shape `Expression`, the runtime's instruments) |
| `graph-sql` | `graph` | the twelve graph operations |
| `graph-layers-current-*` | `graph`, `graph-layers` | the twelve; `RetractNode`, `RetractRelationship`, the four conflict kinds |
| `graph-layers-drafts-*` | `graph`, `graph-layers` | the current strategy's; the six drafting kinds |
| `graph-layers-revisions-*` | `graph`, `graph-layers` | the drafts strategy's; the five revision kinds |
| `vector-store-memory`, `vector-store-pgvector` | `vector-store` | `Record`, `Match`, `Removal` |
| `cache-memory`, `cache-redis` | `cache` | `Lookup`, `Entry`, `View` |
| `blob-fs` | `blob` | `Put`, `Get`, `Head`, `Delete` |
| `docker` | `container` | `Instance`, `Port`, `LogReady` |
| `durable-local` | `durable` | `Sleep`, `Await`, `Value` |
| `durable-journal-file`, `durable-journal-postgres` | `durable-local`, `durable` | `Workflow`, `Deliver`, `Status`, `Result`, `Cancel`, `Resumer`, `Schedule`, `Resume`; `Sleep`, `Await`, `Value` |
| `record-stream-sql` | `record-stream` | the eight `Journal*` kinds |
| `ai-conversation-sql` | `ai-conversation` | the thirteen conversation operations |
| `app` | `channel` | `SendLine`, `ReadUntil`, `End` |
| `openai`, `anthropic` | `ai` | `Text`, `TextStream`, `Agent`, `AgentStream`, `Buffered`, `Tools`, `StructuredOutput`; `Image` (`openai` only). Their own shapes are `OpenAIAcceptedContent` / `AnthropicAcceptedContent`, so `AcceptedContent` is `ai`'s |
| `tesseract` | `tesseract-model` | none — `Language`, `OrientationModel` as shapes; its hand entries go |
| `mail-resend` | `mail` | none — shapes `Message`, `Address`, `Recipients`, `Attachment`, `SendResult`, which `mail` names |
| `sms-twilio` | `sms` | none — shapes `Message`, `PhoneNumber`, `SendResult`, which `sms` names |
| `ai-chat`, `brave`, `kagi`, `tavily`, `exa`, `searxng`, `auth-*` | their contract | none — shapes only |
| the codecs | `codec` | nothing today; the mark stays so a later contract shape reaches them |

A row for a module not yet in the tree when this plan is built (`identity-*`, `authz-*`) is applied by the plan that creates the module.

A durable application imports only its journal (and its database). `Durable.Idempotent` requires no zone and has no reference slot, so it is not re-exported; an application using it imports `durable`.

Before: `postgres` + `sql` + `queue` + `queue-sql` + `queue-postgres`. After: `postgres` + `queue-postgres`.
Verify: the vector set passes in both analyzers; no stdlib manifest hand-lists a contract kind or shape; adding an operation to `queue` without touching `queue-sqlite` lets a test importing only `queue-sqlite` declare it, on both kernels; per row, a test importing only that module and what it configures declares a re-exported kind; a test importing only `mail-resend` types a sequence with its message shape; adding an unrelated concrete kind to a fixture `durable` changes no backend's exports; a fixture third-party library marking an import gets its selection.

### Queue names

The transactional pair in `queue-sql` is renamed `TransactionalEnqueue` / `TransactionalEnqueueMany` — the operation is an enqueue that requires a transaction; "outbox" is the pattern and goes in the description. The engines then expose `Enqueue` / `EnqueueMany` (joins a transaction that is open) beside the transactional pair (requires one). The old names stay unoccupied in `queue-sql`: reusing one would turn an outbox into a plain enqueue silently. The library migration `QUEUE_SQL_ENQUEUE_RENAMED` rewrites a declared `QueueSql.Enqueue` / `EnqueueMany`; a third-party `extends: QueueSql.Enqueue` is `EXTENDS_UNKNOWN_TARGET`.
Verify: an old manifest loads as the transactional kind and is still refused outside a transaction (`ZONE_REQUIREMENT_UNSATISFIED` at check, `ERR_ZONE_REQUIRED` at run).

### Hub and agent

- The hub computes nothing: ingest reads the `reexports` member of `telo module manifest --json`, which for a library with a marked import loads the import closure as it already does for an application. An import the CLI cannot read fails that version's ingest with `last_error`.
- Ingest registers every reported owner ref it does not track. Until that owner version is indexed, `get_kinds` answers `# <Kind>: re-exported from <Owner> (<ref>@<version>), definition not indexed`.
- `get_kinds` on a backend's ref answers a re-exported kind, read at the version the backend pins; on an owner's kind it adds `# <Kind>: re-exported by <Name> (<ref>), …`.
- `search_resources` kind and instance hits carry `reexportedBy`; there is no second hit and ranking is unchanged. `find_implementations` rows carry `reexportsFrom` — the backend's marked imports, never the kind list. `list_libraries` gains nothing, so the `LIBRARY INDEX:` stays its size. HTTP routes keep their shape.
- The authoring agent, before importing a contract for an operation, reads its hit's `reexportedBy` or the `re-exported by` line of `get_kinds`, and writes the kind under the chosen backend's alias.

Verify: hub integration tests for `Enqueue` and `TransactionalEnqueue` on `queue-postgres` and a two-hop re-export; ingesting `durable-journal-postgres` alone on an empty hub ends with `durable-local` and `durable` tracked and `get_kinds` answering `Sleep` under the journal's ref; `find_implementations` for `Queues.Queue` shows `queue-postgres` with `reexportsFrom` naming `queue` and `queue-sql`; the `LIBRARY INDEX:` is the same size before and after the stdlib adopts the flag; for "outbox on Postgres" the agent imports `postgres` and `queue-postgres` only.

### Documentation and manifests

- `CLAUDE.md` ("One import instead of two") and `modules/CLAUDE.md`: the rule paragraph becomes the rule and `reexport` above; the "same change" sentence goes; the sentence on libraries that own wiring and export instances stays. `analyzer/nodejs/CLAUDE.md` documents the key, the reader and the printing rule; the hub README and package guide document `reexports` ingest.
- Updated with it: the primer, the `design-library` and `write-integration-tests` guides, `docs/extend/` on library exports, `durable-local`'s README and docs (applications import the journal), each changed module's README and docs, and every document naming `QueueSql.Enqueue`.
- `docs/guides/what-you-get.md` gains **One import per backend**: configuring a store, queue, engine or journal imports that module alone, and every operation on it is written under its alias.
- Examples, starters and blueprints drop imports the rule makes unnecessary, and the unused `sql` (`api-integration`, `todo-app`, `url-shortener`, `starters/apps/todo`, `starters/libs/repository`) and `run` (`starters/apps/ai-agent-service`) imports.
- Fragments for every changed unit; `telo release floor` run over the modules that adopt the key.

## Examples

### A backend marks its contracts

`queue-postgres`, before and after. The `Queues` import is new: only a direct import can be marked.

```yaml
# before
kind: Telo.Library
metadata: { name: QueuePostgres, version: 0.6.0 }
imports: { QueueSql: ../queue-sql, Postgres: ../postgres }
exports: { kinds: [Table, Queue] }
```

```yaml
# after
kind: Telo.Library
metadata: { name: QueuePostgres, version: 0.7.0 }
imports:
  Queues: { source: ../queue, reexport: true }
  QueueSql: { source: ../queue-sql, reexport: true }
  Postgres: ../postgres
exports: { kinds: [Table, Queue] }
```

Refused while `queue-sql` still declares the old names:

```
$ telo check modules/queue-postgres/telo.yaml
error EXPORT_KIND_DUPLICATE telo.yaml:6 — 'Enqueue' is re-exported from both Queues (import Queues) and QueueSql (import QueueSql)
error EXPORT_KIND_DUPLICATE telo.yaml:6 — 'EnqueueMany' is re-exported from both Queues (import Queues) and QueueSql (import QueueSql)
```

### An outbox application, before

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@0.13.2
  Sql: oci://ghcr.io/telorun/sql@0.31.6
  Queue: oci://ghcr.io/telorun/queue@0.5.0
  QueueSql: oci://ghcr.io/telorun/queue-sql@0.5.0
  QueuePostgres: oci://ghcr.io/telorun/queue-postgres@0.6.0
needs: { databaseAccess: { kind: Postgres.DatabaseAccess } }
targets: [!ref appSchema, !ref confirmationWorker, !ref placeSampleOrder]
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: QueuePostgres.Table
metadata: { name: messages }
table: queue_messages
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables:
  - { kind: Postgres.Table, table: orders, columns: { id: { type: text, primaryKey: true } } }
  - !ref messages
---
kind: QueuePostgres.Queue
metadata: { name: confirmations }
connection: !ref db
schema: !ref appSchema
table: !ref messages
name: confirmations
retention: 24h
messageType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [orderId], properties: { orderId: { type: string } } }
---
kind: Telo.Sequence
metadata: { name: placeSampleOrder }
steps:
  - name: place
    invoke:
      kind: Sql.Transaction
      connection: !ref db
      steps:
        kind: Telo.Sequence
        inputType:
          kind: Telo.JsonSchema
          schema: { type: object, required: [id], properties: { id: { type: string } } }
        steps:
          - name: order
            invoke: { kind: Sql.Command, connection: !ref db }
            inputs: { sql: !sql "INSERT INTO orders (id) VALUES (${{ inputs.id }})" }
          - name: confirmation
            invoke: { kind: QueueSql.Enqueue, queue: !ref confirmations }
            inputs: { message: { orderId: !cel "inputs.id" } }
    inputs: { id: !cel "uuidv4()" }
  - name: audit
    invoke: { kind: Queue.Enqueue, queue: !ref confirmations }
    inputs: { message: { orderId: audit }, id: audit-sample }
---
kind: Queue.Worker
metadata: { name: confirmationWorker }
queue: !ref confirmations
invoke: { kind: Sql.Query, connection: !ref db }
inputs: { sql: !sql "SELECT id FROM orders WHERE id = ${{ message.orderId }}" }
timeout: 1m
retry: { attempts: 3 }
```

`telo migrate` rewrites the one `QueueSql.Enqueue` site of this file:

```
$ telo migrate orders.yaml
orders.yaml: QUEUE_SQL_ENQUEUE_RENAMED — QueueSql.Enqueue → QueueSql.TransactionalEnqueue (1 site)
```

### The same application, after

Two imports; every kind written under the alias of the module it configures. `Queue.TransactionalEnqueue` must sit inside the transaction; `Queue.Enqueue` outside it joins none.

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@0.14.0
  Queue: oci://ghcr.io/telorun/queue-postgres@0.7.0
needs: { databaseAccess: { kind: Postgres.DatabaseAccess } }
targets: [!ref appSchema, !ref confirmationWorker, !ref placeSampleOrder]
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Queue.Table
metadata: { name: messages }
table: queue_messages
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables:
  - { kind: Postgres.Table, table: orders, columns: { id: { type: text, primaryKey: true } } }
  - !ref messages
---
kind: Queue.Queue
metadata: { name: confirmations }
connection: !ref db
schema: !ref appSchema
table: !ref messages
name: confirmations
retention: 24h
messageType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [orderId], properties: { orderId: { type: string } } }
---
kind: Telo.Sequence
metadata: { name: placeSampleOrder }
steps:
  - name: place
    invoke:
      kind: Postgres.Transaction
      connection: !ref db
      steps:
        kind: Telo.Sequence
        inputType:
          kind: Telo.JsonSchema
          schema: { type: object, required: [id], properties: { id: { type: string } } }
        steps:
          - name: order
            invoke: { kind: Postgres.Command, connection: !ref db }
            inputs: { sql: !sql "INSERT INTO orders (id) VALUES (${{ inputs.id }})" }
          - name: confirmation
            invoke: { kind: Queue.TransactionalEnqueue, queue: !ref confirmations }
            inputs: { message: { orderId: !cel "inputs.id" } }
    inputs: { id: !cel "uuidv4()" }
  - name: audit
    invoke: { kind: Queue.Enqueue, queue: !ref confirmations }
    inputs: { message: { orderId: audit }, id: audit-sample }
---
kind: Queue.Worker
metadata: { name: confirmationWorker }
queue: !ref confirmations
invoke: { kind: Postgres.Query, connection: !ref db }
inputs: { sql: !sql "SELECT id FROM orders WHERE id = ${{ message.orderId }}" }
timeout: 1m
retry: { attempts: 3 }
```

Refused cases, printed in the file's spelling:

```
$ telo check orders.yaml        # the confirmation step moved beside audit
error ZONE_REQUIREMENT_UNSATISFIED orders.yaml:62 — Queue.TransactionalEnqueue (QueueSql.TransactionalEnqueue) requires an atomic zone on 'db': the message would be stored apart from the data written in the same transaction

$ telo check orders.yaml        # the worker's invoke written { kind: Postgres.Query, connection: !ref messages }
error REFERENCE_KIND_MISMATCH orders.yaml:68 — Postgres.Query (Sql.Query) connection expects Postgres.Connection (Sql.Connection); 'messages' is a Queue.Table (QueuePostgres.Table)

$ telo check acme-outbox/telo.yaml      # a third-party Telo.Definition with extends: QueueSql.Enqueue
error EXTENDS_UNKNOWN_TARGET telo.yaml:12 — 'QueueSql.Enqueue' is not a kind of QueueSql

$ telo check orders.yaml        # imports: { Queue: { source: oci://ghcr.io/telorun/queue-postgres@0.7.0, reexport: true } }
error SCHEMA_VIOLATION orders.yaml:5 — imports.Queue: property 'reexport' is not allowed on an Application import
```

### A durable application on one import

The zone step brings `Sleep` with the journal; the workflow, its journal and the wait are all written under one alias.

```yaml
kind: Telo.Application
metadata: { name: Reminders, version: 1.0.0 }
imports:
  Durable: oci://ghcr.io/telorun/durable-journal-file@0.10.0
variables:
  runsDir: { env: RUNS_DIR, type: Telo.HostPath, default: ./runs }
targets: [!ref remind]
---
kind: Durable.Workflow
metadata: { name: remind }
journal: { kind: Durable.Journal, directory: !cel "variables.runsDir" }
steps:
  - name: wait
    invoke: { kind: Durable.Sleep, for: 10m }
  - name: done
    invoke: { kind: Telo.Value, value: { reminded: true } }
```

### Both aliases, one kind

An application that also imports the contract may write one kind through either alias; both are `Sql.Query`.

```yaml
kind: Telo.Application
metadata: { name: Reports, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@0.14.0
  Sql: oci://ghcr.io/telorun/sql@0.31.6
needs: { databaseAccess: { kind: Postgres.DatabaseAccess } }
targets: [!ref report]
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Telo.Sequence
metadata: { name: report }
steps:
  - name: viaBackend
    invoke: { kind: Postgres.Query, connection: !ref db }
    inputs: { sql: !sql "SELECT 1 AS one" }
  - name: viaContract
    invoke: { kind: Sql.Query, connection: !ref db }
    inputs: { sql: !sql "SELECT 2 AS two" }
```

```
$ telo check reports.yaml
reports.yaml: no diagnostics
```

### CLI report and hub

After `queue-postgres` 0.7.0 is published:

```
$ telo module manifest --json modules/queue-postgres | jq '.reexports[:3]'
[
  { "name": "Enqueue", "list": "kinds",
    "owner": { "ref": "oci://ghcr.io/telorun/queue", "name": "Queues", "version": "0.6.0" } },
  { "name": "TransactionalEnqueue", "list": "kinds",
    "owner": { "ref": "oci://ghcr.io/telorun/queue-sql", "name": "QueueSql", "version": "0.6.0" } },
  { "name": "EnqueueItem", "list": "resources",
    "owner": { "ref": "oci://ghcr.io/telorun/queue", "name": "Queues", "version": "0.6.0" } }
]
```

```
→ get_kinds { "ref": "oci://ghcr.io/telorun/queue-postgres@0.7.0", "kinds": ["Enqueue"] }
← # QueuePostgres 0.7.0 — imports: Queue: oci://ghcr.io/telorun/queue-postgres@0.7.0#sha256:4c1e9a7d0b2f5e8c3a6d9f1b4e7a0c3d6f9b2e5a8c1d4f7b0e3a6c9d2f5b8e1a
  # Enqueue: re-exported from Queues (oci://ghcr.io/telorun/queue@0.6.0)
  # It exports: Table, Queue, Enqueue, EnqueueMany, Worker, Stats, Status, List, Cancel, Requeue, TransactionalEnqueue, TransactionalEnqueueMany
  kind: Telo.Definition
  metadata: { name: Enqueue, description: "Adds a message to a queue; returns its id and whether it was stored." }
  capability: Telo.Invocable
  schema: { type: object, additionalProperties: false, required: [queue], properties: { queue: { x-telo-ref: { kind: Self.Queue, use: dependency } } } }

→ get_kinds { "ref": "oci://acme.example/registry/acme-queue@1.2.0", "kinds": ["Enqueue"] }
← # AcmeQueue 1.2.0 — imports: Queue: oci://acme.example/registry/acme-queue@1.2.0#sha256:9e2b6d1f4a8c0e3b7d5f2a9c6e1b4d8f0a3c7e5b9d2f6a1c4e8b0d3f7a5c9e2b
  # Enqueue: re-exported from AcmeQueueContract (oci://acme.example/registry/acme-queue-contract@0.3.0), definition not indexed

→ get_kinds { "ref": "oci://ghcr.io/telorun/queue@0.6.0", "kinds": ["Enqueue"] }
← # Queues 0.6.0 — imports: Queues: oci://ghcr.io/telorun/queue@0.6.0#sha256:1a7c3e9b5d2f8a4c6e0b3d7f9a1c5e8b2d4f6a0c3e7b9d1f5a8c2e4b6d0f3a7c
  # Enqueue: re-exported by QueuePostgres (oci://ghcr.io/telorun/queue-postgres), QueueSqlite (oci://ghcr.io/telorun/queue-sqlite)

→ find_implementations { "kind": "Queues.Queue" }
← [ { "ref": "oci://ghcr.io/telorun/queue-postgres", "name": "QueuePostgres", "kind": "Queue",
      "reexportsFrom": [ { "ref": "oci://ghcr.io/telorun/queue", "name": "Queues" },
                         { "ref": "oci://ghcr.io/telorun/queue-sql", "name": "QueueSql" } ] },
    { "ref": "oci://ghcr.io/telorun/queue-sqlite", "name": "QueueSqlite", "kind": "Queue",
      "reexportsFrom": [ { "ref": "oci://ghcr.io/telorun/queue", "name": "Queues" },
                         { "ref": "oci://ghcr.io/telorun/queue-sql", "name": "QueueSql" } ] } ]

→ search_resources { "queries": ["pause a durable workflow"] }
← kind hit Durable.Sleep, "reexportedBy": [ { "ref": "oci://ghcr.io/telorun/durable-local", "name": "DurableLocal" },
                                            { "ref": "oci://ghcr.io/telorun/durable-journal-file", "name": "DurableJournalFile" },
                                            { "ref": "oci://ghcr.io/telorun/durable-journal-postgres", "name": "DurableJournalPostgres" } ]
```
