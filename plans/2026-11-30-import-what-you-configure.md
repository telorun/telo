---
status: draft
priority: medium
depends-on: [2026-11-07-contract-first-discovery.md]
packages: [modules, apps/hub, apps/authoring-agent, docs, examples, starters, blueprints]
refinement: in-progress
---

# Import what you configure, never the contract behind it

## Problem

A backend module declares the store, queue or channel, and the operations on it live in the contract module, so an application imports both. The contract is never a choice the application made.

- An outbox on PostgreSQL takes five imports: `postgres`, `sql`, `queue`, `queue-sql`, `queue-postgres`. Two are configured: `postgres` and `queue-postgres`.
- Most example, starter and blueprint applications on SQLite import `sql` beside `sqlite` only to reach `Query`, `Command` or `Transaction`, and a few import it without using it.
- The rule that a backend re-exports its contracts is already written in `CLAUDE.md` and `modules/CLAUDE.md`, but its wording leaves "which kinds" to judgement, and no module except `tesseract` applies it.

Two defects stand in the way:
- **The hub hides re-exports.** `get_kinds` for `tesseract`'s `Language` answers `# NOT DEFINED by this module`, so an agent imports the contract.
- **`queue` and `queue-sql` both declare `Enqueue` and `EnqueueMany`**, so a queue engine cannot re-export both (`EXPORT_KIND_DUPLICATE`).

## Constraints

None.

## Surface

**Added**
- `exports.kinds` and `exports.resources` entries of the modules under Solution, "Re-exports by module".
- `QueueSql.TransactionalEnqueue`, `QueueSql.TransactionalEnqueueMany` — the outbox pair's new names.
- `QUEUE_SQL_ENQUEUE_RENAMED` — library migration on `queue-sql` from the old names.
- `get_kinds` lines `# <Kind>: re-exported from <OwnerModule> (<owner ref>@<version>)` and `# RE-EXPORTED, OWNER NOT TRACKED: <Kind> (<ref>)`.
- `reexportedBy: [{ ref, name }]` — member of `search_resources` kind and instance hits and of `list_libraries` entries.
- `reexportsFrom: [{ ref, name }]` — member of `find_implementations` rows.

**Changed**
- `get_kinds` on a backend's ref answers a kind it re-exports under that backend's header and import line, and its `It exports:` list includes re-exports.

**Removed**
- `QueueSql.Enqueue`, `QueueSql.EnqueueMany` — left unoccupied.

## Impact

**Performance** — None: re-exports resolve through the existing export tables at load; hub derivations are read-time joins over stored rows.
**Complexity** — About 25 hand-written export lists (roughly 300 entries) that a contract change must update, held by one repo test and its shared-half exclusion list; the hub keeps re-exported resource owners at ingest and two wire members.

## Solution

### The rule

A *contract* of library L is any module declaring an abstract on the `extends` chain of one of L's concrete kinds.

L's *selection* starts with L's own concrete kinds and grows until nothing more joins:
1. **Operation** — a contract's concrete kind joins when it has a single-valued reference slot (a property, not a list item) whose declared kind is a contract kind that a selected kind is or extends. A slot typed by a capability or a `Telo.*` kind never counts.
2. **Closed variant** — a contract's concrete kind joins when it extends a contract abstract that types a reference slot of a selected kind, and no kind of L extends that abstract (`Container.LogReady`).
3. **Zone** — every concrete kind of a module whose zone a kind of L provides joins (`Durable.*`).

L lists in `exports.kinds` its selection minus its own kinds, and in `exports.resources` every shape or instance owned by a contract that a selected kind names (its resolved `inputType` / `outputType`, a `$ref`, or a slot's declared kind). Nothing else, and no wildcard: a wildcard publishes abstracts and same-named kinds (`Connection`, `Table`, `Schema`) and turns every SQL engine into `EXPORT_KIND_DUPLICATE`.

The only exception is a *shared half* — a library applications do not import, whose engines re-export (`queue-sql`, `api-key-sql`, `idempotency-sql`, `graph-layers-sql`). It re-exports nothing; the manifests cannot show this, so it is written in the test's exclusion list with a reason.

A re-export keeps the owner's kind identity (not a thin child kind, which would split identity and list each operation once per engine), so zones, rules, co-referrers and reference slots work unchanged and an app importing both modules is unaffected. No renaming in `exports`: a diagnostic would print a name the reader did not write. Each module imports every contract it re-exports directly, so each list is readable in one file. An alias reaches the canonical kind, so `Postgres.Query` is `Sql.Query` and accepts any engine's connection; the docs say so.

### Re-exports by module

The rule decides every row; the table is the expected result the test reproduces.

| Module | `exports.kinds` adds | `exports.resources` adds |
| --- | --- | --- |
| `sqlite`, `postgres` | from `sql`: `Query`, `Command`, `Transaction`, `Selection` | — |
| `broadcast-postgres` | from `broadcast`: `Publish`, `Subscription` | — |
| `queue-postgres`, `queue-sqlite` | from `queue`: `Enqueue`, `EnqueueMany`, `Worker`, `Stats`, `Status`, `List`, `Cancel`, `Requeue`; from `queue-sql`: `TransactionalEnqueue`, `TransactionalEnqueueMany` | from `queue`: `EnqueueItem` |
| `idempotency-postgres`, `idempotency-sqlite` | from `idempotency-sql`: `Once` | — |
| `api-key-postgres`, `api-key-sqlite` | from `api-key`: `Verifier`, `Issue`, `List`, `Revoke`, `Rotate` | from `api-key`: `Owner`, `KeyRecord` |
| `graph-sql` | from `graph`: `CreateNode`, `MergeNode`, `UpdateNode`, `DeleteNode`, `GetNode`, `FindNodes`, `CreateRelationship`, `MergeRelationship`, `UpdateRelationship`, `DeleteRelationship`, `FindRelationships`, `Traverse` | — |
| `graph-layers-current-postgres`, `graph-layers-current-sqlite` | the 12 of `graph-sql`; from `graph-layers`: `RetractNode`, `RetractRelationship` | — |
| `graph-layers-drafts-postgres`, `graph-layers-drafts-sqlite` | all of the current strategy's; from `graph-layers`: `OpenDraft`, `DraftSession`, `Publish`, `DiscardDraft`, `RebaseDraft`, `ListDrafts`, `NodeConflicts`, `RelationshipConflicts`, `ResolveNodeConflict`, `ResolveRelationshipConflict` | from `graph-layers`: `Actor` |
| `graph-layers-revisions-postgres`, `graph-layers-revisions-sqlite` | all of the drafts strategy's; from `graph-layers`: `ListRevisions`, `PinBase`, `UnpinBase`, `ListBases`, `LabelRevision` | from `graph-layers`: `Actor`, `PinnedBase` |
| `vector-store-memory`, `vector-store-pgvector` | from `vector-store`: `Record`, `Match`, `Removal` | — |
| `cache-memory`, `cache-redis` | from `cache`: `Lookup`, `Entry`, `View` | — |
| `blob-fs` | from `blob`: `Put`, `Get`, `Head`, `Delete` | from `blob`: `Key` |
| `docker` | from `container`: `Instance`, `Port`, `LogReady` | — |
| `durable-local` | from `durable`: `Idempotent`, `Sleep`, `Await`, `Value` | — |
| `record-stream-sql` | from `record-stream`: `Journal`, `JournalSink`, `JournalClaim`, `JournalSource`, `JournalRead`, `JournalRemoval`, `JournalCancel`, `JournalExpiry` | — |
| `ai-conversation-sql` | from `ai-conversation`: `Create`, `Read`, `List`, `Entries`, `Append`, `Update`, `Admit`, `Delete`, `RecordApproval`, `RegisterAttachment`, `ReadAttachment`, `ExpireAttachments`, `ForgetAttachments` | from `ai-conversation`: `Header`, `EntryRow`, `Siblings`, `Approval`, `Attachment` |
| `app` | from `channel`: `SendLine`, `ReadUntil`, `End` | — |
| `openai`, `anthropic` | from `ai`: `Text`, `TextStream`, `Agent`, `AgentStream`, `Image`, `Buffered`, `Tools` | the `ai` shapes these name |
| `ai-chat` | — | the `conversation` shapes its own kinds name |
| `mail-resend`, `sms-twilio`, `brave`, `kagi`, `tavily`, `exa`, `searxng`, the codecs, `auth-*` | — | the contract shapes their own kinds name |

Selecting nothing: `kv-store-*` (`kv-store` exports no operation), `tesseract` (already re-exports `Language` and `OrientationModel`), `durable-journal-file` / `durable-journal-postgres` (their contract is `durable-local`, a backend the application chose and imports), `crud`, `http-server`, `ai-mcp`, `ui-*` (only list slots or no contract operation), and the shared halves.

**Drift test.** A repo test in the module suite derives every stdlib library's selection from the analyzer's registry and asserts its re-export entries equal it in both directions, naming the library and the kind. Its exclusion list holds shared halves only. A collision the rule produces fails the test and is resolved by renaming the less generic kind, never by an exclusion. `modules/CLAUDE.md` keeps "a new contract operation joins every backend's `exports` in the same change"; the test enforces it.

Before: `postgres` + `sql` + `queue` + `queue-sql` + `queue-postgres`. After: `postgres` + `queue-postgres`.
Verify: the drift test passes with an exclusion list naming only shared halves; adding an operation to `queue` without touching `queue-sqlite` fails it; for each changed module a test importing only it and what it configures declares a re-exported kind; an app importing only `openai` checks clean with `OpenAi.Text`.

### Queue names

The transactional pair in `queue-sql` is renamed `TransactionalEnqueue` / `TransactionalEnqueueMany` — the operation is an enqueue that requires a transaction; "outbox" is the pattern and goes in the description. The engines then expose `Enqueue` / `EnqueueMany` (joins a transaction that is open) beside the transactional pair (requires one). The old names stay unoccupied in `queue-sql`: reusing one would turn an outbox into a plain enqueue silently. The library migration `QUEUE_SQL_ENQUEUE_RENAMED` rewrites a declared `QueueSql.Enqueue` / `EnqueueMany`; a third-party `extends: QueueSql.Enqueue` is `EXTENDS_UNKNOWN_TARGET`.
Verify: an old manifest loads as the transactional kind and is still refused outside a transaction (`ZONE_REQUIREMENT_UNSATISFIED` at check, `ERR_ZONE_REQUIRED` at run).

### Hub and agent

- Ingest records re-exported resource owners beside re-exported kinds.
- `get_kinds` on a backend's ref answers a re-exported kind, read at the version the backend pins; an owner the hub does not track answers `# RE-EXPORTED, OWNER NOT TRACKED`.
- `search_resources` kind and instance hits and `list_libraries` entries carry `reexportedBy`; there is no second hit and ranking is unchanged.
- `find_implementations` rows carry `reexportsFrom` — the modules a backend re-exports kinds or shapes from, never the kind list, which `get_kinds` on the backend answers. HTTP routes keep their shape.
- The authoring agent writes a kind under the chosen backend's alias when its hit lists that backend in `reexportedBy`; `get_kinds` on the backend is authoritative.

Verify: hub integration tests for `Enqueue` and `TransactionalEnqueue` on `queue-postgres`, an untracked owner, and a two-hop re-export; `find_implementations` for `Queue.Queue` shows `queue-postgres` with `reexportsFrom` naming `queue` and `queue-sql`; for "outbox on Postgres" the agent imports `postgres` and `queue-postgres` only.

### Documentation and manifests

- `CLAUDE.md` ("One import instead of two") and `modules/CLAUDE.md`: the rule paragraph is replaced by the rule above, the drift test named; the sentence on libraries that own wiring and export instances stays.
- Updated with it: the primer, the `design-library` and `write-integration-tests` guides, each changed module's README and docs, and every document naming `QueueSql.Enqueue`.
- `docs/guides/what-you-get.md` gains **One import per backend**: configuring a store, queue or engine imports that module alone, and every operation on it is written under its alias.
- Examples, starters and blueprints drop imports the rule makes unnecessary, and the unused `sql` (`api-integration`, `todo-app`, `url-shortener`, `starters/apps/todo`, `starters/libs/repository`) and `run` (`starters/apps/ai-agent-service`) imports.
- Fragments for every changed unit; `telo release floor` run over the result.

## Examples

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
---
kind: Queue.Worker
metadata: { name: confirmationWorker }
queue: !ref confirmations
invoke: { kind: Sql.Query, connection: !ref db }
inputs: { sql: !sql "SELECT id FROM orders WHERE id = ${{ message.orderId }}" }
timeout: 1m
retry: { attempts: 3 }
```

### The same application, after

Two imports. `Queue.TransactionalEnqueue` must sit inside the transaction; `Queue.Enqueue` outside it takes the shape `Queue.EnqueueItem` re-exported by `queue-postgres`.

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@0.13.2
  Queue: oci://ghcr.io/telorun/queue-postgres@0.6.0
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
    inputs: { id: sample-1 }
  - name: resend
    invoke:
      kind: Telo.Sequence
      inputType: !ref Queue.EnqueueItem
      steps:
        - name: enqueue
          invoke: { kind: Queue.Enqueue, queue: !ref confirmations }
          inputs: { message: !cel "inputs.message", id: !cel "inputs.id" }
    inputs: { message: { orderId: sample-1 }, id: resend-sample-1 }
---
kind: Queue.Worker
metadata: { name: confirmationWorker }
queue: !ref confirmations
invoke: { kind: Postgres.Query, connection: !ref db }
inputs: { sql: !sql "SELECT id FROM orders WHERE id = ${{ message.orderId }}" }
timeout: 1m
retry: { attempts: 3 }
```

### Both aliases, one kind

An application that also imports the contract declares one kind through either alias; diagnostics print the canonical name.

```yaml
kind: Telo.Application
metadata: { name: Reports, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@0.13.2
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
    inputs: { sql: !sql "SELECT ${{ steps.viaBackend.result.rows[0].missing }}" }
```

```
$ telo check reports.yaml
error CEL_UNKNOWN_FIELD reports.yaml:20 — Sql.Query result row has no field 'missing'
```

### Refusals

```
$ telo check orders-outside.yaml        # Queue.TransactionalEnqueue as a top-level step, no transaction
error ZONE_REQUIREMENT_UNSATISFIED orders-outside.yaml:31 — QueueSql.TransactionalEnqueue requires an atomic zone on 'db': the message would be stored apart from the data written in the same transaction

$ telo check legacy-extension.yaml      # a third-party Telo.Definition with extends: QueueSql.Enqueue
error EXTENDS_UNKNOWN_TARGET legacy-extension.yaml:12 — 'QueueSql.Enqueue' is not a kind of QueueSql

$ telo migrate legacy-outbox.yaml       # an application declaring kind: QueueSql.Enqueue
legacy-outbox.yaml: QUEUE_SQL_ENQUEUE_RENAMED — QueueSql.Enqueue → QueueSql.TransactionalEnqueue (2 sites)
```

### Hub

```
→ get_kinds { "ref": "oci://ghcr.io/telorun/queue-postgres@0.7.0", "kinds": ["Enqueue", "TransactionalEnqueue", "Table"] }
← # queue-postgres 0.7.0
  imports:  Queue: oci://ghcr.io/telorun/queue-postgres@0.7.0#sha256:<pin>
  # Enqueue: re-exported from Queues (oci://ghcr.io/telorun/queue@0.6.0)
  # TransactionalEnqueue: re-exported from QueueSql (oci://ghcr.io/telorun/queue-sql@0.6.0)
  <three Telo.Definition documents>

→ find_implementations { "kind": "Queues.Queue" }
← [ { "ref": "oci://ghcr.io/telorun/queue-postgres", "name": "QueuePostgres", "kind": "Queue",
      "reexportsFrom": [ { "ref": "oci://ghcr.io/telorun/queue", "name": "Queues" },
                         { "ref": "oci://ghcr.io/telorun/queue-sql", "name": "QueueSql" } ] }, … ]

→ search_resources { "queries": ["enqueue a message"] }
← kind hit Queues.Enqueue, "reexportedBy": [ { "ref": "oci://ghcr.io/telorun/queue-postgres", "name": "QueuePostgres" },
                                             { "ref": "oci://ghcr.io/telorun/queue-sqlite", "name": "QueueSqlite" } ]
```
