# Store contract

A backend provides a kind extending `AiConversation.Store` whose instance has these methods. A store is recognised by its methods, never by having imported this module's code; `@telorun/ai-conversation` offers the TypeScript types, the coded-error constructors (`conflict`, `conversationNotFound`, `entryNotFound`, `toolCallNotFound`, `taskNotFound`, `subagentRunNotFound`, `cursorInvalid`, `attachmentNotFound`), `sameOwner` and the id minting as a convenience. Each method takes the invocation context last.

| Method | Contract |
| --- | --- |
| `create({ id, owner, title? })` | Insert a header of `owner` (`{ issuer, subject }` or null): version 1, not archived, no turn. An `id` that already exists answers its header unchanged. |
| `read(id)` | The header, else `ERR_CONVERSATION_NOT_FOUND`. |
| `list({ owner, query?, archived?, direction, limit, cursor? })` | The headers of `owner` — those without one for null, every header for `all` — ordered by `updatedAt` then id, newest first for `desc` and oldest first for `asc`; an absent `archived` lists both kinds; `total` is the number of matches; an unreadable cursor is `ERR_CONVERSATION_CURSOR_INVALID`. |
| `update({ conversation, version, title?, archived? })` | One write conditional on the version; bumps it and `updatedAt`. Stale: `ERR_CONVERSATION_CONFLICT`; unknown: `NOT_FOUND`. |
| `admit({ conversation, version, turn, attachments, expiredBefore })` | One atomic write: the header write `update` makes, conditional on the version, setting `turn`; then each named attachment bound to the conversation (rule below). A row that does not qualify rolls the whole write back with `ERR_CONVERSATION_ATTACHMENT_NOT_FOUND`, `data: { attachment }`. |
| `transfer({ from, to })` | One atomic write moving every conversation of `from` to `to` and answering `{ count }`; 0 when `from` has none. Each moved header's `version` is raised; `updatedAt`, `turn`, entries, tasks and attachments are untouched, so a turn being written goes on. |
| `delete(id)` | Remove header, entries, approvals, tasks, subagent runs and their entries, and release the conversation's attachments, atomically. |
| `entries({ conversation, through?, limit, cursor? })` | A branch page as described in [operations](./operations.md). Each page must cost a bounded number of index reads whatever the conversation's size; one index on (conversation, parent, sequence) answers siblings and the latest-appended child. |
| `append({ conversation, id, parent, turn, message, attachments, notifiedTasks })` | Atomically: fence on the header's current turn, assign the next sequence, compute depth from the parent, refuse a parent with an undecided approval, bind each attachment (rule below, without the cutoff), insert, and mark each id of `notifiedTasks` as told by this entry when it is this conversation's task, ended and not yet told; any other id marks nothing. Not conditional on the version. |
| `recordApproval({ conversation, turn, id, entry, toolCallId, decision? })` | Fenced as `append`; `toolCallId` names a call of the entry's `toolCalls` or `textCalls`. Request and decision as described in [operations](./operations.md). |
| `appendSubagentEntry({ conversation, id, turn, run, entry, message, attachments })` | Atomically: fence on the header's current turn as `append` does, take the next sequence of the same counter and move `updatedAt`; record `run` with its first entry; bind each attachment (rule below, without the cutoff); insert the entry as the run's next. [Subagent runs](#subagent-runs) has the rest. |
| `subagentEntries({ conversation, id, limit, cursor? })` | A page of the entries of the run `id`, newest first, `{ rows, total, next }`, `total` being how many the run has. Unknown conversation: `NOT_FOUND`; a run the conversation does not have, another conversation's included: `ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`; an unreadable cursor: `ERR_CONVERSATION_CURSOR_INVALID`. |
| `createTask({ id, conversation, turn, entry, toolCallId, name })` | Atomically: fence on the header's current turn as `append` does, require the entry and its tool call, insert a `running` task. A tool call of an entry has at most one task, running or ended. An `id` already recorded for this conversation, entry and tool call answers the task unchanged; an `id` recorded for another call, or another `id` for a call that has a task, is `ERR_CONVERSATION_CONFLICT`. The storage enforces both, whichever replica writes. |
| `settleTask({ id, state, content, attachments })` | Atomically and conditional on the task being `running`: set `state`, `content` and the end instant, and bind each attachment to the task's conversation (rule below, without the cutoff). A task that has ended is answered unchanged and nothing is bound; an unbindable attachment leaves the task running. Unknown `id`: `ERR_CONVERSATION_TASK_NOT_FOUND`. |
| `readTask({ conversation, id })` | The task, else `ERR_CONVERSATION_TASK_NOT_FOUND` — unknown and another conversation's alike. |
| `pendingTasks(conversation)` | `{ tasks }`: the conversation's tasks that are running, or have ended and are marked told by no entry, oldest first. Unknown conversation: `NOT_FOUND`. |
| `registerAttachment({ id, name?, binding? })` | Insert a pending row (no conversation, not released) and answer its record. With `binding: { conversation, turn }`, atomically: fence on the header's current turn as `append` does, then insert the row bound to that conversation. An `id` that already exists answers its record unchanged only while it is unreleased and as this call would have left it — pending without `binding`, bound to `binding.conversation` with it; otherwise `ERR_CONVERSATION_ATTACHMENT_NOT_FOUND`, `data: { attachment }`. |
| `readAttachment(id)` | The record `{ id, conversation, name, createdAt, boundAt }`, `conversation` and `boundAt` null while pending. Unknown or released: `ERR_CONVERSATION_ATTACHMENT_NOT_FOUND`. |
| `expireAttachments({ expiredBefore, limit })` | Release up to `limit` pending rows registered before `expiredBefore`, then answer `{ ids }`: up to `limit` released rows. |
| `forgetAttachments({ ids })` | Delete the named rows, released ones only. |

## Owners

A header carries `owner`, `{ issuer, subject }` or null. Two owners are equal when both members are: a null `issuer` equals only a null one, which a SQL backend compares with `IS NULL`. A store filters `list` and `transfer` by it and judges nothing else: no other method takes an owner.

A store lacking `transfer`, or any other method, is refused where a `store` slot names it, with `ERR_REF_UNRESOLVED` naming what is missing. `resolveConversationStore` is that resolution for a controller.

## Tasks

A task is `{ id, conversation, entry, turn, toolCallId, name, state, content, startedAt, endedAt }`, `content` and `endedAt` null while it runs; `createTask`, `settleTask`, `readTask`, `pendingTasks` and an entry's `tasks` all answer that shape. The `id` is the caller's (`tsk_…`) and unique in the store; a key the store keeps beside it is never answered. Which entry first told the model is stored and never answered either. The mark says that some branch was told: whether a given branch was is read from that branch's `task-notification` parts.

A row of `entries` carries `tasks`, those its tool calls started, at most one per call.

## Subagent runs

A run is `{ id, name, toolCallId, parentId? }`, recorded by `appendSubagentEntry` under the `entry` holding the call that started it: an entry of the transcript when `run.parentId` is absent, else an entry of that run in the same conversation. With the run's first entry:

- an `entry` not found there is `ERR_CONVERSATION_ENTRY_NOT_FOUND`;
- an `entry` whose `toolCalls` lack `run.toolCallId` is `ERR_CONVERSATION_TOOL_CALL_NOT_FOUND` (a text call starts no run);
- a tool call of an entry has at most one run, which the storage enforces, so another run id for it is `ERR_CONVERSATION_CONFLICT`.

A later entry whose run names another conversation, `entry`, `toolCallId`, `name` or `parentId` than the recorded one is `ERR_CONVERSATION_CONFLICT`.

A run's entry is an entry row: `parent` is the run's previous entry (null for its first), `depth` its place in the run from 1, `sequence` its place in the conversation's append order, `siblings` `{ position: 1, count: 1, previous: null, next: null }`, and `subagentRuns` the runs its own calls started; it carries no `approvals` or `tasks`. `appendSubagentEntry` answers that row. **No read of the transcript answers a run's entry**: `entries` rows only name, in `subagentRuns`, the runs their calls started. A run's page must cost what it returns, whatever the run's length.

## Attachments

A row is **pending** (no conversation, not released), **bound** (a conversation, not released) or **released** (`released_at` set, by expiry or by the conversation's deletion). A row registered with a `binding` is bound from the start and never pending. A bind names a row that is unreleased and either pending — and for `admit`, registered at or after `expiredBefore` — or already bound to this conversation; its `boundAt` is kept once set. A bind and a release are each one conditional write the database enforces on the row, so of the two racing for one row exactly one takes effect, whatever the replicas' clocks. `expiredBefore` means the same on `admit` and on `expireAttachments`. A store keeps no file bytes: whoever reads `expireAttachments` removes each file's bytes before calling `forgetAttachments`.

A store stores and answers; the operations own input contracts, id minting (`att_…` included) and the retryable wrapping of storage failures.
