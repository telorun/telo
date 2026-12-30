# Store layout

Six tables, named `<tablePrefix>` + `schema`, `conversations`, `entries`, `approvals`, `attachments`, `tasks` (default prefix `ai_conversation_`; the prefix must be a plain identifier).

| Table | Holds |
| --- | --- |
| `schema` | One row: the recorded schema version. |
| `conversations` | The header: id, `owner_issuer` and `owner_subject` (both null for a conversation without an owner; `owner_issuer` alone null for an owner with no issuer), title, archived, turn, version, `next_sequence` (the last sequence handed out), created and updated as epoch milliseconds. Indexed on (`owner_subject`, `owner_issuer`, `updated_at`, id) for one owner's listing, and on (`archived`, `updated_at`, id) and (`updated_at`, id) for a listing of every conversation. |
| `entries` | One row per entry: id, conversation, parent (`''` for a root, so the branch index can use plain equality), `seq`, `depth`, turn, the message as JSON, created. Unique on (conversation, `seq`); indexed on (conversation, parent, `seq`). |
| `approvals` | One row per gated tool call: id, entry, tool call id, requested-at, and once decided the decision, decided-at and deciding turn. Unique per (conversation, entry, tool call). |
| `attachments` | One row per file: id (the public `att_…` id), `conversation_id` (null while pending), `name`, `created_at`, `bound_at` and `released_at` (both null until set). Indexed on (`conversation_id`, `released_at`, `created_at`) for the release on delete and the scan for expired pending files, and on (`released_at`) for the scan for released ones. |
| `tasks` | One row per background task: `task_key` (a UUIDv7 the store mints, the primary key, never answered), `id` (the public `tsk_…` id, unique), `conversation_id`, `entry_id`, `tool_call_id`, `name`, `turn`, `state`, `content` as JSON, `started_at`, `ended_at` (both null while running) and `told_entry_id` (the entry that first told the model; null until then). Unique per (`conversation_id`, `entry_id`, `tool_call_id`), which also serves a branch page, and on (`conversation_id`, `told_entry_id`, `started_at`) for the pending tasks. |

Timestamps are written by the process (`Date.now()`), so keep hosts on NTP; ordering within a conversation uses `seq`, never a timestamp.

## Schema versions

The version is recorded in `<prefix>schema`. This module writes **version 5**. **Version 0** is any state before a version was recorded: no tables at all, or tables with no version row. Starting over version 0 runs the version-1 step — idempotent `CREATE … IF NOT EXISTS` for every table and index — then version 2, which adds the (`updated_at`, id) index the unfiltered listing orders by, then version 3, which adds the `attachments` table and its indexes, then version 4, which adds the `tasks` table and its indexes, then version 5, which adds the two owner columns and their index; a database runs every step above the version it records, so one at version 4 runs version 5 alone. Each then records the new version, so existing rows are kept, and all steps run in one transaction. Version 3 adds no rows for files stored before it: they read as not found and nothing removes them. Version 4 changes no existing table. Version 5 leaves every existing conversation without an owner: it is served to callers with no principal, and `List` with `owner: all` finds it. A recorded version above 5 is refused (`ERR_CONVERSATION_SCHEMA_NEWER`) with the tables untouched.

With `createTables: false` nothing is created or upgraded: the recorded version must be exactly the current one (`ERR_CONVERSATION_SCHEMA_OUTDATED` for an older one, `ERR_CONVERSATION_SCHEMA_NEWER` for a newer one), and a missing schema table is the database's own error. Replicas starting at the same moment may collide creating or upgrading the tables on PostgreSQL; the loser rolls back and runs the pass again from the version the winner recorded, and a second failure is reported as it is.

## Concurrency

`Append`, `RecordApproval` and `CreateTask` run in a transaction whose first statement is a guarded `UPDATE` of the header row (`WHERE turn = <named turn>`): it fences, takes the row lock that serialises writers of one conversation, and hands out the next sequence. `Update` is one statement conditional on the version; `Admit` is that statement plus the binds, in one transaction.

`SettleTask` is one transaction whose first statement is an `UPDATE` of the task row conditional on `state = 'running'`, so of two settlements one takes effect; its binds follow, and a refused one rolls the settlement back. An `Append` marks told tasks by one `UPDATE` in its own transaction, over the conversation's ended and unmarked rows. `Transfer` is one `UPDATE` of every header row of the named owner, which also raises each row's version, so a rename or an admission read under the old owner conflicts and reads again; it leaves `turn` and `updated_at`, so a turn being written goes on and a listing keeps its order. `Delete` removes the task rows before it releases the files, which waits out a settlement in progress.

A bind (in `Admit`, `Append` and `SettleTask`) and a release (in `Delete` and `ExpireAttachments`) are each a conditional `UPDATE` of the attachment row carrying the whole condition — unreleased, and pending or this conversation's for a bind; pending and unbound for a release. Of a bind and a release racing for one row, the second re-checks its condition against the row the first committed, so a file is bound or released, never both. A bind that matches no row rolls its whole write back with `ERR_CONVERSATION_ATTACHMENT_NOT_FOUND`. A registration with a `binding` runs in one transaction: the header `UPDATE` fencing on the turn, as an append's, then an `INSERT` of the row already bound. A registration whose id exists inserts nothing and answers the row only when it is unreleased and pending (without a binding) or bound to the binding's conversation (with one); any other is `ERR_CONVERSATION_ATTACHMENT_NOT_FOUND`. `ForgetAttachments` deletes only released rows.

## Trade-offs

- A `Entries` call with `through` finds the leaf with a recursive statement over the entries below that entry, so it costs the length of that sub-branch (not the conversation's size); repeat `through` with a cursor so `total` stays the same branch's length. Without `through` the leaf is one index read.
- `List` orders by `updatedAt`; a conversation that moves while a client pages may be skipped or repeated, as with any keyset over a changing key.
- Title search is a case-insensitive substring scan.
