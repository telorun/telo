# AI Conversation

Persists branching chat transcripts for any AI agent consumer. A conversation is a header (owner, title, archived flag, latest turn, version) and a forest of `Ai.Message` entries, each naming its parent, with the background tasks their tool calls started and the steps of their subagent runs. Editing or regenerating a message appends a sibling and keeps the old branch. This module is the backend-neutral half: the `AiConversation.Store` abstract, twenty operations over it and the store contract a backend implements. Keep the data with [`ai-conversation-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai-conversation-sql/).

## Why use this

- **Conversations have owners** — each belongs to the issuer and subject that started it, or to nobody; `List` answers one owner's, the unowned ones or `all`, and `Transfer` moves everything one owner has to another, as when a visitor signs in.
- **Branches are kept** — a regenerated reply or an edited first message is a sibling; every row carries `siblings: { position, count, previous, next }`, the same whichever branch it is read through.
- **A superseded run cannot write** — `turn` is a fencing token. `Append` and `RecordApproval` are refused with `ERR_CONVERSATION_CONFLICT` unless they name the header's current turn; a rename mid-turn does not break it because appends are not conditional on the header version.
- **Approvals are recorded once** — a gated tool call's decision can be set once, nothing can be appended beneath an undecided approval, and decisions read back with the transcript.
- **A file belongs to one conversation** — an upload is registered pending and bound in the same transaction as the write that first refers to it, so no conversation can name, read or delete another's file; deleting a conversation releases its files at once, and an expiry pass removes them with every upload no message sent.
- **Background tool runs are recorded** — a task ends once, whoever settles it first, and keeps what the model is to be told until a `task-notification` entry tells it.
- **Subagent work is kept beside the transcript** — each run's messages are stored under the call that started it, read a page at a time, and never part of a branch.
- **Constant-cost paging** — `Entries` and `List` page by opaque cursor `{ rows, total, next }`.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `AiConversation.Store` | Provider (abstract) | Where conversations live. Implemented by a backend. |
| `AiConversation.Create` | Operation | New conversation of an owner or of none, optionally titled. |
| `AiConversation.Transfer` | Operation | Move every conversation of one owner to another. |
| `AiConversation.Read` | Operation | One conversation's header. |
| `AiConversation.List` | Operation | One owner's headers, the unowned ones or all, most recently active first; filter by title text and archived. |
| `AiConversation.Entries` | Operation | One branch, leaf toward root, a page at a time. |
| `AiConversation.Append` | Operation | Add a message under a parent (or as a root) for a turn. |
| `AiConversation.Update` | Operation | Title, archived; conditional on the version. |
| `AiConversation.Admit` | Operation | Admit a turn and bind the files its message names; conditional on the version. |
| `AiConversation.Delete` | Operation | Remove a conversation with everything in it, releasing its files. |
| `AiConversation.RecordApproval` | Operation | Record a tool-call approval request or its decision. |
| `AiConversation.AppendSubagentEntry` | Operation | Add a message to a subagent's run, recording the run. |
| `AiConversation.SubagentEntries` | Operation | A run's messages, newest first, a page at a time. |
| `AiConversation.CreateTask` | Operation | Record a background task on the tool call that started it. |
| `AiConversation.SettleTask` | Operation | End a task with its outcome, binding the files it made. |
| `AiConversation.ReadTask` | Operation | One task of a conversation. |
| `AiConversation.PendingTasks` | Operation | Tasks the model has still to be told of. |
| `AiConversation.RegisterAttachment` | Operation | Register a file as pending, or bound to a running turn's conversation. |
| `AiConversation.ReadAttachment` | Operation | A file's record: the conversation holding it, its name. |
| `AiConversation.ExpireAttachments` | Operation | Release expired pending files; list released ones. |
| `AiConversation.ForgetAttachments` | Operation | Delete the records of released files. |

Exact inputs, outputs and codes: [operations](./docs/operations.md). The contract a backend implements: [store contract](./docs/store-contract.md).

## Example

```yaml
imports:
  AiConversation: oci://ghcr.io/telorun/ai-conversation@<version>
  AiConversationSql: oci://ghcr.io/telorun/ai-conversation-sql@<version>
---
kind: AiConversationSql.Store
metadata: { name: store }
connection: !ref db
---
kind: AiConversation.Append
metadata: { name: append }
store: !ref store
---
# Which conversations a caller means is always written: an owner, null or `all`.
kind: AiConversation.List
metadata: { name: everyone }
store: !ref store
```
