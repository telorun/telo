---
status: draft
priority: medium
depends-on: [2026-11-07-contract-first-discovery.md]
packages: [modules, analyzer, kernel, apps/hub, apps/authoring-agent, docs, examples, starters, blueprints]
refinement: not-started
---

# Import what you configure, never the contract behind it

## Problem

A backend module declares the store, queue or channel, and the operations on it live in the contract module, so an application imports both. The contract is never a choice the application made.

- An outbox on PostgreSQL takes five imports: `postgres`, `sql`, `queue`, `queue-sql`, `queue-postgres`. Two are configured: `postgres` and `queue-postgres`.
- 26 of the 49 example, starter and blueprint applications import `sql` beside `sqlite` only to reach `Query`, `Command` or `Transaction`, or without using it at all.
- `CLAUDE.md` calls this normal and forbids re-exporting kinds. The runtime supports re-export, and only `tesseract` uses it.

Three defects stand in the way, each reproduced on the current tree except where noted:
- **One name, two kinds.** `exports.kinds: [SQLite.Table, QueueSqlite.Table]` passes `telo check`. A consumer's `C.Table` then passes check and fails at boot with `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, because the two halves pick different kinds.
- **Re-exported shapes.** `!ref Re.Item`, where `Re` re-exports `Own.Item`, passes `telo check` and fails at run with `Type "telo:Re/Item" not found in schema registry`. `telo://Re/Item` does not resolve in either half.
- **The hub hides re-exports.** `get_kinds` for `tesseract`'s `Language` answers `NOT DEFINED by this module`, so an agent imports the contract.

`queue` and `queue-sql` both declare `Enqueue` and `EnqueueMany`, so a queue engine cannot re-export both (from the manifests, not a run).

## Constraints

None.

## Surface

**Added**
- `exports.kinds` and `exports.resources` entries of the modules under Solution, "Re-exports by module".
- `QueueSql.TransactionalEnqueue`, `QueueSql.TransactionalEnqueueMany` — the outbox pair's new names.
- `QUEUE_TRANSACTIONAL_ENQUEUE_RENAMED` — migration on `queue-sql` from the old names.
- `EXPORT_KIND_DUPLICATE` / `ERR_EXPORT_KIND_DUPLICATE` — two `exports.kinds` entries with one name.
- `EXPORT_RESOURCE_DUPLICATE` / `ERR_EXPORT_RESOURCE_DUPLICATE` — the same for `exports.resources`.
- `get_kinds` line `# <Kind>: re-exported from <OwnerModule> (<owner ref>@<version>)`, and `# RE-EXPORTED, OWNER NOT TRACKED: <Kind> (<ref>)`.
- `search_resources` kind-hit member and `list_libraries` entry member `reexportedBy`; `find_implementations` row member `reexports`.

**Changed**
- `!ref <Alias>.<Shape>` and `telo://<Alias>/<Shape>` for a re-exported shape — resolve to the owner's shape.
- `get_kinds` for a re-exported kind — answered under the re-exporting module's header and import line; `It exports:` lists re-exports.

**Removed**
- `QueueSql.Enqueue`, `QueueSql.EnqueueMany`.

## Solution

### The rule

A *contract* of a module is a module declaring an abstract that one of its concrete kinds extends, directly or through shared halves. The backend re-exports:
- every concrete kind with a reference slot for a kind the backend declares, or for a kind already selected;
- every concrete kind that fills a slot of a selected kind, where the backend has no variant of its own (`Container.LogReady`);
- every concrete kind of a contract whose zone the backend provides (`Durable.*`);
- every shape a selected kind's inputs or outputs name, and every exported instance.

It never re-exports an abstract, an in-memory variant, a utility with no slot for the backend, anything inherited from a concrete kind, or another backend's kinds. A connection, table or journal engine is configured by the application and imported.

A re-export keeps the owner's kind identity, so zones, rules, co-referrers and reference slots work unchanged. Each backend imports every contract it re-exports directly. Shared halves re-export nothing.

### Re-exports by module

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
| `http-server` | from `http-dispatch`: `HostCookie`, `SecureCookie`, `UnprefixedCookie` | — |
| `ai-chat` | — | from `conversation`: `conversations`, `Spec`, `AttachmentOffer`, `Operations`, `Event`, `Entry`, `TurnRequest`, `TurnStarted`, `ConversationSummary`, `ConversationPage`, `EntryPage`, `ConversationPatch`, `Attachment`, `Part`, `Usage`, `Problem` |

Unchanged:

| Module | Why |
| --- | --- |
| `kv-store-*` | `kv-store` exports no operation |
| `mail-resend`, `sms-twilio`, `brave`, `kagi`, `tavily`, `exa`, `searxng`, the codecs | the abstract is itself what the application calls |
| `tesseract` | already re-exports `Language` and `OrientationModel` |
| `durable-journal-file`, `durable-journal-postgres` | their contract, `durable-local`, is a backend the application chose |
| `crud` | `data-model` exports only an abstract |
| `openai`, `anthropic`, `embedding`, `ai-mcp`, `crud-ui`, `ui`, `ui-*` | a feature combined with parts chosen separately |
| `lease`, `session`, `idempotency`, `one-time`, `oauth-client`, `identity`, `protection`, `auth-*`, `authz` | the same; `auth` has no operations |
| `queue-sql`, `api-key-sql`, `idempotency-sql`, `graph-layers-sql` | shared halves; no application imports them |

Before: `postgres` + `sql` + `queue` + `queue-sql` + `queue-postgres`. After: `postgres` + `queue-postgres`.
Verify: for each changed module, a test importing only it and what it configures declares every re-exported kind, and one kind declared through both aliases is one canonical kind in diagnostics.

### Queue names

The transactional pair in `queue-sql` is renamed, and the engines expose `Enqueue` / `EnqueueMany` (joins a transaction that is open) beside `TransactionalEnqueue` / `TransactionalEnqueueMany` (requires one). The old names stay unoccupied in `queue-sql`, since reusing one would turn an outbox into a plain enqueue silently. The library migration rewrites a declared `QueueSql.Enqueue`; a third-party `extends: QueueSql.Enqueue` fails loudly.
Verify: an old manifest loads as the transactional kind and is still refused outside a transaction.

### Export names and shapes

- Two entries of one list with one name are an error at the second, naming both, even when both lead to one owner. A kind and a shape may share a name. Both kernels raise it where they build the export table, so a dependency is refused too. The Rust analyzer reports it beside `INVALID_EXPORT`, with a conformance vector.
- A re-exported shape resolves to its owner's identity through any number of hops, in both halves.

Verify: agreement rows for the duplicate as entry and as dependency, and for a re-exported shape used by `!ref` and by `telo://` at one and two hops.

### Hub and agent

- `get_kinds` on a backend's ref answers a re-exported kind, read at the version the backend pins.
- `search_resources` and `list_libraries` mark the owner with `reexportedBy`; there is no second hit and ranking is unchanged. `find_implementations` gives each backend row its `reexports`. HTTP routes keep their shape.
- The authoring agent writes every operation in a chosen backend's `reexports` under that backend's alias.

Verify: hub integration tests for `Enqueue` and `TransactionalEnqueue` on `queue-postgres`, an untracked owner, and a two-hop re-export; for "outbox on Postgres" the agent imports `postgres` and `queue-postgres` only.

### Documentation and manifests

- `CLAUDE.md`: the "One import instead of two" bullet becomes the rule above. It keeps the sentence on libraries that own wiring and export instances, and says a default never weakens a guarantee.
- `modules/CLAUDE.md`: the rule, and that a new contract operation is added to every backend's `exports` in the same change.
- Updated with it: the primer, the `design-library` and `write-integration-tests` guides, each changed module's README and docs, and every document naming `QueueSql.Enqueue`.
- Examples, starters and blueprints drop imports the rule makes unnecessary, and the unused `sql` (`api-integration`, `todo-app`, `url-shortener`, `starters/apps/todo`, `starters/libs/repository`) and `run` (`starters/apps/ai-agent-service`) imports.
- Fragments for every changed unit; `telo release floor` run over the result.

## Decisions

- **Re-export, not thin child kinds** — a child splits the kind's identity and lists each operation once per engine.
- **No renaming in `exports`** — a diagnostic would print a name the reader did not write.
- **`TransactionalEnqueue`, not `OutboxEnqueue`** — the operation is an enqueue, and the outbox is the pattern; the word goes in its description.
- **Direct imports, not chains through a shared half** — each list is readable in one file.
- **Shapes travel with operations** — otherwise typing a contract with `ApiKey.Owner` brings the contract import back.
- **No wildcard and no drift check** — a wildcard publishes abstracts and in-memory variants, and lets a contract release collide with a backend. A missed operation is recoverable by importing the contract.
- **Contract-first discovery ships first** — these hub members attach to its rows and `abstracts` lists.

## Complete example after the change

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  Postgres: oci://ghcr.io/telorun/postgres@<version>
  Queue: oci://ghcr.io/telorun/queue-postgres@<version>
needs: { databaseAccess: { kind: Postgres.DatabaseAccess } }
targets: [!ref appSchema, !ref confirmationWorker, !ref placeSampleOrder]
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: Postgres.Table
metadata: { name: orders }
table: orders
columns: { id: { type: text, primaryKey: true } }
---
kind: Queue.Table
metadata: { name: messages }
table: queue_messages
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref orders, !ref messages]
---
kind: Telo.JsonSchema
metadata: { name: Confirmation }
schema: { type: object, required: [orderId], properties: { orderId: { type: string } } }
---
kind: Queue.Queue
metadata: { name: confirmations }
connection: !ref db
schema: !ref appSchema
table: !ref messages
name: confirmations
retention: 24h
messageType: !ref Confirmation
---
kind: Postgres.Transaction
metadata: { name: placeOrder }
connection: !ref db
steps: !ref placeOrderSteps
inputs: { id: !cel "inputs.id" }
---
kind: Telo.Sequence
metadata: { name: placeOrderSteps }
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
---
kind: Telo.Sequence
metadata: { name: placeSampleOrder }
steps:
  - name: place
    invoke: !ref placeOrder
    inputs: { id: !cel "uuidv4()" }
---
kind: Queue.Worker
metadata: { name: confirmationWorker }
queue: !ref confirmations
invoke: { kind: Postgres.Query, connection: !ref db }
inputs: { sql: !sql "SELECT id FROM orders WHERE id = ${{ message.orderId }}" }
timeout: 1m
retry: { attempts: 3 }
```
